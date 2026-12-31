import type { WrittenBodyRow } from '@openzcad/document-core';
import type { PreparedBody } from '../../../../packages/viewport/src/render/preparedBody';
import { denseBodyNeedsPreparation } from '../components/viewer/bodyPreparationPolicy';
import { BODY_PREPARATION_TRIANGLES } from '../components/viewer/bodyPreparationPolicy';
import {
  ProjectionSender,
  projectionTransferables,
  type ProjectionPacket
} from '../lib/projectionStream';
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
import type {
  BodyId,
  FaceRecognitionSummary,
  ImportedFeatureReading,
  FeatureId,
  ProjectDocument,
  ProjectId,
  SketchId,
  StepProtocol,
  UnitSystem
} from '@openzcad/shared';
import type {
  BuildCancellationSignal,
  booleanEvolutionProbeNeeded,
  createExactKernelAdapter,
  DirectEditProfile,
  DrawingBodyTessellation,
  DrawingSectionBody,
  DrawingSectionPlane,
  DxfFaceSelector,
  estimateStructuredBytes,
  ExactSectionPlane,
  isPersistedHistorySession,
  kernelSnapshotBuildId,
  MeshExportScope,
  MeshQualityReport,
  MassPropertiesRead,
  DrawRowRequest,
  DrawRowResult,
  ExportBodySummary,
  ExactExportFailures,
  ExactExportPlan,
  ExactExportTarget,
  HistoryReplayReason,
  PersistedHistorySession,
  RebuildProgress,
  SectionBoundaryReport,
  SectionOutlineReport,
  SheetMetalFlatPattern,
  SketchPlanarOperation,
  SketchPlanarResult,
  SheetMetalFoldPreview,
  SketchSolveAnchor,
  SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import type { ValidationRebuild } from '../lib/validationRebuild';
import {
  substitutableOf,
  type ActiveRowOverride,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import {
  ExactRebuildCache,
  LatestBroadcastGate,
  geometryContentKey,
  lineageDemandCacheKey,
  rebindSketchGeometryForContent,
  cloneDerivedSharingBodyGeometry,
  derivedSizeOfSharingBodyGeometry
} from './exactRebuildCache';
import {
  GeometryWorkerQueue,
  MessageBarrier,
  type MessageBarrierMessage
} from './geometryWorkerQueue';
import {
  TopologyTransport,
  type TopologyJson,
  type TopologyPayload,
  type TopologyEncoding
} from '../lib/topologyTransport';
import { geometryYield } from './geometryYield';
import { geometryProgress } from './geometryProgress';
import {
  copyDerivedMeshBuffers,
  derivedMeshTransferables,
  unpackWorkerRequest
} from '../lib/meshTransport';
import {
  confirmExactSourceAvailable,
  resolveExactSourceBytes
} from '../lib/exactSourceResolver';
import { workerRefusalOf, type WorkerRefusal } from '../lib/workerRefusal';
import { documentFontsArrived, preloadDocumentFonts } from '../lib/textFonts';
import { KERNEL_BUILD } from '../lib/kernelBuild';
import { solvedConfigurationRow } from '../lib/sketch/parameterResolve';
import { exportFailureReader, rowExportScope } from '../lib/rowExportScope';
import {
  kernelSessionIdentity,
  loadKernelSession,
  MAX_KERNEL_SESSION_BYTES,
  noteKernelSessionRestoreFailure,
  saveKernelSession,
  touchKernelSession
} from '../lib/kernelSessionStore';
import {
  deviceStepTranslationStore,
  stepTranslationFormatOf
} from '../lib/stepTranslationStore';
import { KernelSessionPersistence } from './kernelSessionPersistence';
import { prefetchKernelBinary } from '@openzcad/kernel-adapter/kernel-binary-prefetch';
import {
  epochNow,
  kernelFetchSpans,
  WorkerReadinessTimeline,
  type WorkerReadiness
} from '../lib/workerReadiness';
import {
  measureSketchEntityFreedom,
  type SketchEntityFreedomReport
} from '../lib/sketch/entityFreedom';

/**
 * `step`, `stl`, and `dxf` produce text (STEP data, ASCII STL, DXF R12);
 * `stl-binary`, `3mf`, `obj`, `glb`, and `ply` produce bytes. Mesh formats
 * accept a deflection in millimetres — chordal tolerance after unit
 * scaling — defaulting to the adapter's standard export tessellation when
 * omitted. `dxf` exports a 2D outline and requires either a `face` (one
 * planar face's outline) or a `section` plane (the exact cross-section).
 * `svg` draws one saved sketch's exact curves and requires a `sketchId`.
 */
export type GeometryExportFormat =
  | 'step'
  | 'iges'
  | 'stl'
  | 'dxf'
  | 'svg'
  | 'stl-binary'
  | '3mf'
  | 'obj'
  | 'glb'
  | 'ply';

/** The export formats whose payload crosses back as transferred bytes. */
export type GeometryBinaryExportFormat = Extract<
  GeometryExportFormat,
  'stl-binary' | '3mf' | 'obj' | 'glb' | 'ply'
>;

type PreparedDisplay = { bodyId: BodyId; data: PreparedBody };

async function prepareDisplay(
  geometry: Pick<GeometryReadyState, 'bodyRepresentations'>,
  bodyId: BodyId | undefined,
  transfer: Set<ArrayBuffer>,
  retired: () => boolean
): Promise<PreparedDisplay | undefined> {
  const body = bodyId && geometry.bodyRepresentations[bodyId];
  if (!body || body.consumed || !denseBodyNeedsPreparation(body)) return;
  // A failed preparation still has the viewport's normal fallback. Collect
  // transferables from caller-owned data only, never from the result cache.
  try {
    const { prepareBody, preparationTransferables } =
      await import('../components/viewer/prepareBody');
    if (retired()) return;
    const data = prepareBody(body);
    for (const buffer of preparationTransferables([data])) transfer.add(buffer);
    return { bodyId: body.bodyId, data };
  } catch {
    return;
  }
}

export type GeometryWorkerRequest =
  | {
      /**
       * Worker-internal: re-runs a completed `sync` whose result drew a
       * released edit's body with its draft display mesh, so the adapter
       * swaps in the full-quality mesh. Never posted by the main thread.
       */
      type: 'refine-committed-display';
      document: ProjectDocument;
      requestId: string;
      sync: Extract<GeometryWorkerRequest, { type: 'sync' }>;
    }
  | {
      /**
       * Worker-internal (W01 S3): runs the analysis a live broadcast
       * published its imported bodies without, a budget at a time (see
       * `completePendingAnalysis`). Never posted by the main thread.
       */
      type: 'complete-analysis';
      serial: number;
      document: ProjectDocument;
      requestId: string;
      sync: Extract<GeometryWorkerRequest, { type: 'sync' }>;
    }
  | {
      type: 'refine-edit-preview';
      document: ProjectDocument;
      requestId: string;
      generation: number;
      profile?: boolean;
    }
  | {
      type: 'release-edit-preview';
      document: ProjectDocument;
      requestId: string;
    }
  | {
      type: 'preview-geometry';
      document: ProjectDocument;
      requestId: string;
      /** F06 (#2463): a configuration row's background check. */
      background?: boolean;
      deferTopology?: boolean;
      prepareBodyId?: BodyId;
      profile?: boolean;
      /** An edit's preview may propose carrying a hash-only selection. */
      proposeCarry?: boolean;
    }
  | {
      type: 'sync';
      prepareBodyId?: BodyId;
      document: ProjectDocument;
      requestId?: string;
      /** Optional reply encoding; older clients keep structured-clone topology. */
      topologyEncoding?: TopologyEncoding;
      analysis?: EditAnalysisRequest;
      /**
       * Transient lineage demand: body ids whose producing booleans must
       * probe. Present (even empty) only on the viewport's idle broadcast,
       * which opts into skipping the probe for unreferenced booleans; absent
       * means full lineage. UI state only — never part of the document, never
       * part of `canonicalProjectContentKey`, only of the rebuild cache key
       * and the adapter's history digest.
       */
      lineageDemand?: BodyId[];
      forceFull?: boolean;
      profile?: boolean;
      /**
       * An edit's validation may propose carrying a hash-only selection the
       * edit stranded; see `ExactKernelAdapter.syncDocument`. Keyed apart in
       * the result cache, so a plain rebuild never receives a carried result.
       */
      proposeCarry?: boolean;
      /**
       * The live broadcast of a document this device keeps as the current
       * user's own local project: only then does the worker offer it a
       * persisted kernel session or capture one of it. Unset (a shared
       * link's model, someone else's project, any one-off rebuild) means
       * neither, and a broadcast without it drops any scheduled capture.
       */
      persistSession?: boolean;
      /**
       * The session offered to this broadcast may be shown body by body
       * (`progressiveRestore` on the adapter): its viewer opens on a
       * remembered camera. Unset shows only the complete model.
       */
      progressiveRestore?: boolean;
      /**
       * #3000, a broadcast only: the main thread's count of the broadcasts
       * it has posted, echoed by `live-stalled` so a stall said of an
       * earlier broadcast is never read as one of a later.
       */
      liveSequence?: number;
    }
  | {
      type: 'export';
      requestId: string;
      document: ProjectDocument;
      bodyIds: BodyId[];
      format: GeometryExportFormat;
      deflection?: number;
      /** Mesh formats: the largest facet angle on curved faces, radians. */
      angularTolerance?: number;
      /**
       * The unit to write where the format carries one or holds bare
       * numbers (STEP, DXF, STL, 3MF, OBJ, PLY). Millimetres when unset.
       */
      units?: UnitSystem;
      /** One 'dxf' source: the planar face whose outline to export. */
      face?: DxfFaceSelector;
      /** The other 'dxf' source: the plane whose exact section to export. */
      section?: ExactSectionPlane;
      /** The third 'dxf' source, and the only 'svg' one: the saved sketch. */
      sketchId?: SketchId;
      /**
       * L09, the fourth 'dxf' source: the CNC-cut layout of `bodyIds` (every
       * shown body when empty or `allShownBodies`), with its part gap in mm.
       * Scoped as STEP and IGES are: the kernel's plan of `rowId` or of the
       * bodies (`exportCncLayout`).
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
      /**
       * 'step' only: `bodyIds` is the user's selection, so PMI on other
       * bodies is not reported as left out (#2258).
       */
      bodySelection?: boolean;
      /**
       * F06: ignore `bodyIds` and write every body the document itself shows
       * once built — a configuration that is not the displayed one, whose
       * bodies the caller cannot list.
       */
      allShownBodies?: boolean;
      /**
       * #2097, #2102, F06: another configuration row of `document` to
       * write, applied and solved here, as an opaque id. STEP, IGES and the
       * cut layout write the kernel's plan of it (`exportExact`,
       * `exportCncLayout`), as 'exact-export-plan' reads it before the
       * export; a mesh format writes the row as the same row build makes
       * it, or gives the same refusal (`exportConfigurationRow`, #2464).
       */
      rowId?: string;
      /**
       * #2463: STEP, IGES and 3MF of the active row: the parts the user
       * chose, for this export only, to write using the active
       * configuration instead of a pinned row that cannot be built.
       */
      activeRowFor?: ActiveRowOverride[];
    }
  | {
      /**
       * #2097, #2102, F06: what STEP and IGES of `document` would write, read
       * on demand by the export controls: the kernel's own plan
       * (`planExactExport`), which the 'step' and 'iges' exports write.
       */
      type: 'exact-export-plan';
      requestId: string;
      document: ProjectDocument;
      target: ExactExportTarget;
    }
  | {
      /**
       * The exact, kernel-computed section at one plane. Requested when the
       * section plane comes to rest, never while it is being dragged: the
       * viewport's clipped preview owns the drag.
       */
      type: 'section';
      requestId: string;
      document: ProjectDocument;
      plane: ExactSectionPlane;
      /**
       * The bodies to section. The caller names them because hiding and
       * isolating are device-local view state the document does not carry;
       * omitted, the adapter falls back to the document's own visibility
       * and would section a body the viewport is not showing.
       */
      bodyIds?: BodyId[];
      /**
       * Answer with the outline before its boundary is checked: regions
       * with curved faces come back `approximate` and `boundaryPending`,
       * and a `section-boundary` request with the report's token settles
       * them.
       */
      deferBoundaryCheck?: boolean;
    }
  | {
      /**
       * Settles the boundary check a `deferBoundaryCheck` section left
       * pending, on the same document.
       */
      type: 'section-boundary';
      requestId: string;
      document: ProjectDocument;
      token: string;
    }
  | {
      type: 'mesh-quality';
      requestId: string;
      document: ProjectDocument;
      bodyIds: BodyId[];
      deflection: number;
      angularTolerance?: number;
      /** The space the writer tessellates in; millimetres when unset. */
      units?: UnitSystem; /** F06: as for an export, every body the document shows. */
      allShownBodies?: boolean;
      /**
       * #2860: the rest of the export's request, as its 'export' requests
       * carry it: the row built from `document` (`rowId`), the parts chosen
       * to write using the active configuration, the formats written and
       * whether each body is a file of its own.
       */
      rowId?: string;
      activeRowFor?: ActiveRowOverride[];
      formats?: (GeometryBinaryExportFormat | 'stl')[];
      perBody?: boolean;
    }
  | {
      /**
       * D01 drawing projection input: each body meshed at its nominal
       * deflection in canonical order, independent of the display mesh's
       * held deflection, so a sheet draws the same lines however the model
       * was built (see the adapter's `drawingTessellation`).
       */
      type: 'drawing-tessellation';
      requestId: string;
      document: ProjectDocument;
      bodyIds: BodyId[];
      /**
       * D03: cut each body by this section plane first (the adapter's
       * `drawingSection`), keeping what lies behind it.
       */
      section?: DrawingSectionPlane;
    }
  | {
      /** Reads live mass data, restoring exact history for a stale cache hit. */
      type: 'mass-properties';
      requestId: string;
      document: ProjectDocument;
      bodyId: BodyId;
    }
  | {
      /**
       * F06: the bodies an export of this document writes, named and marked
       * when they are mesh references: an export dialog for a configuration
       * that is not shown lists and limits its formats from these.
       */
      type: 'export-bodies';
      requestId: string;
      document: ProjectDocument;
    }
  | {
      /**
       * F06 (#2463): everything Draw reads of row `rowId`, from one build
       * of it (`drawConfigurationRow`): its status, display bodies, the
       * views' tessellations and section cuts, and the bodies' mass.
       */
      type: 'draw-row';
      requestId: string;
      document: ProjectDocument;
      rowId: string;
      request: DrawRowRequest;
      /** #2552: a configuration row's background check. */
      background?: boolean;
    }
  | {
      /**
       * M16: a sheet-metal feature folded to a fraction of every bend, as a
       * view-only mesh (the adapter's `sheetMetalFoldPreview`).
       */
      type: 'sheet-metal-fold';
      requestId: string;
      document: ProjectDocument;
      featureId: FeatureId;
      fraction: number;
    }
  | {
      type: 'solve-sketch';
      requestId: string;
      document: ProjectDocument;
      sketchId: SketchId;
      anchor?: SketchSolveAnchor;
      /** F06 (#2463): a configuration row's background check. */
      background?: boolean;
    }
  | {
      /**
       * S03: how many freedoms each named entity keeps, measured as the
       * sketch's DOF less its DOF with that entity held. One document
       * transfer, one solve per entity, all here.
       */
      type: 'sketch-entity-freedom';
      requestId: string;
      document: ProjectDocument;
      sketchId: SketchId;
      objectIds: string[];
    }
  | {
      /**
       * AS04: exact pairwise interference between assembly components posed
       * by their matrices (the adapter's `assemblyInterference`, which runs
       * the M09 clash query). Read-only.
       */
      type: 'assembly-interference';
      requestId: string;
      document: ProjectDocument;
      operands: AssemblyInterferenceOperand[];
    }
  | {
      /**
       * AS04 through motion: the same clash query at each position of a
       * sweep (the adapter's `assemblyInterferenceSweep`). Read-only.
       */
      type: 'assembly-interference-sweep';
      requestId: string;
      document: ProjectDocument;
      components: AssemblySweepComponent[];
      positions: AssemblySweepPosition[];
      /** The sweep this request is one of: its row builds are shared. */
      sweep?: string;
    }
  | {
      /**
       * M09 analysis overlays: the exact per-face analysis of the named
       * bodies (the adapter's `surfaceAnalysis`). Read-only.
       */
      type: 'surface-analysis';
      requestId: string;
      document: ProjectDocument;
      bodyIds: BodyId[];
      analysis: SurfaceAnalysisRequest;
    }
  | {
      /** One planar sketch edit: corner fillet, corner chamfer, or offset. */
      type: 'sketch-2d-op';
      requestId: string;
      document: ProjectDocument;
      operation: SketchPlanarOperation;
    }
  | {
      /**
       * M16: a sheet-metal feature's flat pattern (outline loops, bend
       * centre lines and bend rows, in the blank's sketch coordinates and
       * document units) for the flat-pattern view. Display and export only.
       */
      type: 'sheet-metal-flat-pattern';
      requestId: string;
      document: ProjectDocument;
      featureId: FeatureId;
    }
  | {
      /**
       * On-demand per-face recognition of one imported STEP face (Phase D of
       * the imported STEP edit plan). Runs the existing
       * `recognizeImportedFeature` module against the rebuilt document and
       * answers with the recognized kind + dimensions, or the typed refusal
       * reason. Display-only: no document state changes, and the result never
       * enters the rebuild payload — the caller caches it additively.
       */
      type: 'recognize-imported-face';
      requestId: string;
      document: ProjectDocument;
      bodyId: BodyId;
      /** ADR-011 face hash of the selected face. */
      faceHash: number;
      /** Rebuild-local face identity the pick was made against. */
      topologyId?: string;
    }
  | {
      /**
       * The feature Remus's feature model reads at one face of an imported
       * body (`featureAt`) for the face panel: kind, dimensions, quality and
       * whether it can be deleted. Display-only, like
       * `recognize-imported-face`.
       */
      type: 'read-imported-feature';
      requestId: string;
      document: ProjectDocument;
      bodyId: BodyId;
      /** ADR-011 face hash of the selected face. */
      faceHash: number;
      /** Rebuild-local face identity the pick was made against. */
      topologyId?: string;
    }
  | {
      /**
       * Abandon a caller-owned request. A job still queued is skipped
       * without executing or posting anything; a job already running
       * completes (wasm cannot be interrupted) and the main thread discards
       * its result. Without an id, abandon the live broadcast and its retries.
       */
      type: 'cancel';
      requestId?: string;
      /** Returning to the library after saving an owned local project. */
      saveSessionFor?: ProjectId;
    }
  | {
      /**
       * The user is about to open a project: start fetching and compiling the
       * exact kernel now, so a cold start's download and compile overlap the
       * click instead of following it. Handled outside the queue, with no
       * reply; a failed load is retried by the next job that needs the kernel.
       */
      type: 'prepare-kernel';
    }
  | {
      /**
       * W01 S3: something on screen (the Inspector's volume and mass) asks
       * for these bodies' exact analysis, which the live model published
       * pending: the idle analysis runs them next. Handled outside the
       * queue, with no reply; the result arrives as a live projection.
       */
      type: 'analysis-demand';
      projectId: ProjectId;
      version: number;
      bodyIds: BodyId[];
    }
  | {
      /**
       * The main thread adopted a checked result or retained its ready
       * geometry across a presentation edit without another broadcast.
       * Handled outside the queue, with no reply. Idle work for this
       * same content can continue.
       */
      type: 'live-content';
      /** Identifies a checked result the main thread actually committed. */
      requestId?: string;
      projectId: ProjectId;
      /** `geometryContentKey` of the adopted document. */
      contentKey: string;
      /** A presentation edit retained the current broadcast at this version. */
      version?: number;
    }
  | {
      /**
       * Whether the live project may persist its kernel session changed
       * without its geometry changing (the app learned who owns it, or a
       * shared link of the same revision opened): the broadcast's
       * `persistSession`, applied to the project already live instead of
       * re-posting the document for a rebuild. False drops any scheduled
       * capture and warm-up and fences a running capture; true lets the
       * live result be captured once idle. Handled outside the queue, with
       * no reply, and never cancels idle work.
       */
      type: 'session-policy';
      projectId: ProjectId;
      persistSession: boolean;
    };

/**
 * #3000: the live model will not be built (or its draft display refined)
 * again without an edit or a reload: its rebuild failed with no retry, or
 * its retries for a font or a source ran out while online, or its draft's
 * refinement failed twice. Said once nothing the worker has scheduled (a
 * timed retry, a font still loading, the connection's return) can run it
 * again; a retry that does run says so with a new live state anyway.
 */
export interface LiveStalledMessage {
  type: 'live-stalled';
  projectId: ProjectId;
  version: number;
  /** The broadcast it is said of (`liveSequence` on its `sync`; 0: none). */
  liveSequence: number;
  /**
   * Set when only that content's draft display is stalled: the main thread
   * shows it under any version (a presentation edit keeps it).
   */
  contentKey?: string;
  /**
   * Human-readable: what failed and what to do. Empty takes a stall back:
   * the worker runs the model again after all (the connection returned, or
   * went, so its return will), or an idle run may still recover it.
   */
  reason: string;
}

export type GeometryWorkerPhase =
  'starting' | 'loading-remus' | 'rebuilding' | 'ready' | 'failed';

export interface GeometryWorkerState {
  type: 'state';
  phase: GeometryWorkerPhase;
  projectId?: ProjectId;
  version?: number;
  requestId?: string;
  /** The UI should retain its last valid projection but not treat it as exact. */
  stale: boolean;
  error?: string;
  progress?: RebuildProgress;
  /** This worker's first live `ready` only: where its time went. */
  readiness?: WorkerReadiness;
}

/**
 * Result messages are tagged with the source document's identity so the main
 * thread can discard responses that no longer match the current document.
 */
export type GeometrySyncResult =
  | {
      type: 'sync';
      ok: true;
      projectId: ProjectId;
      version: number;
      requestId?: string;
      transient?: boolean;
      /** A one-off check's history rebuild (see `ValidationRebuild`). */
      rebuild?: ValidationRebuild;
      derived: ProjectDocument['derived'];
      prepared?: PreparedDisplay;
      /** Topology placeholders are decoded before this result is adopted. */
      topologyJson?: TopologyPayload;
      topologyUndefined?: TopologyJson;
    }
  | {
      type: 'sync';
      ok: false;
      projectId: ProjectId;
      version: number;
      requestId?: string;
      error: string;
      /** The typed refusal behind the failure, when it was one. */
      refusal?: WorkerRefusal;
    };

export type GeometryExportResult =
  | {
      type: 'export';
      ok: true;
      requestId: string;
      format: 'step' | 'iges' | 'stl' | 'dxf' | 'svg';
      text: string;
      warnings: string[];
      /** #2463: the parts written using the active configuration. */
      substitutions?: readonly RowSubstitution[];
      /**
       * #2102, 'step'/'iges': the names of the mesh references the file
       * leaves out, which have no exact solid, and what the export says of
       * them (the plan's `note`).
       */
      omittedMeshReferences?: string[];
      meshReferenceNote?: string;
      /**
       * 'step'/'iges': how many bodies the file writes, which the export's
       * outcome counts, for another row as for the active one (#2102).
       */
      bodyCount?: number;
      /**
       * #2206, 'step': the chosen colour of each body the file writes (null
       * for the default), in the order it writes them.
       */
      bodyColors?: (string | null)[];
      /**
       * F02, 'step': the configuration row each of those bodies is written
       * from, and its body there; null for the active row.
       */
      bodyRows?: (WrittenBodyRow | null)[];
      /**
       * STEP and IGES: one sentence per body written with an outer shell in
       * separate parts that share no edge, naming the body. Kept apart from
       * `warnings`, which a STEP reads as its model PMI notes.
       */
      shellWarnings?: string[];
      /**
       * #2254, #2255: what the failures of the build this file was written
       * from keep out of it or mark in it, counted and said by the export
       * itself: STEP, IGES and the cut layout from the kernel's plan, a
       * configuration row's STL from that row's build. The outcome reads
       * this, never a scope the app held when the export began.
       */
      scope?: ExactExportFailures;
      /**
       * #2349, #2833, a section, face or CNC layout 'dxf': how many curves
       * the file writes as straight segments (ellipses, splines), however
       * exact the geometry they come from.
       */
      sampledCurves?: number;
    }
  | {
      type: 'export';
      ok: true;
      requestId: string;
      format: GeometryBinaryExportFormat;
      /** Transferred, not copied — a fine mesh export can be tens of MB. */
      data: Uint8Array<ArrayBuffer>;
      warnings: string[];
      /** #2463: the parts written using the active configuration. */
      substitutions?: readonly RowSubstitution[];
      /** A configuration row's file: how many bodies it holds. */
      bodyCount?: number;
      /** A configuration row's file: as for a text export's `scope`. */
      scope?: ExactExportFailures;
    }
  | {
      type: 'export';
      ok: false;
      requestId: string;
      format: GeometryExportFormat;
      error: string;
      /**
       * #2463: the parts pinned to a row that cannot be built which the
       * user may choose to export using the active configuration.
       */
      substitutable?: readonly RowSubstitution[];
    };

export type GeometryMeshQualityResult =
  | {
      type: 'mesh-quality';
      ok: true;
      requestId: string;
      report: MeshQualityReport;
    }
  | {
      type: 'mesh-quality';
      ok: false;
      requestId: string;
      error: string;
      /** #2860: `error` is the export's refusal of the request checked. */
      exportRefusal?: true;
    };

export type GeometryDrawingTessellationResult =
  | {
      type: 'drawing-tessellation';
      ok: true;
      requestId: string;
      /** Transferred, not copied. */
      bodies: Record<BodyId, DrawingBodyTessellation | DrawingSectionBody>;
    }
  | {
      type: 'drawing-tessellation';
      ok: false;
      requestId: string;
      error: string;
      /** #2900: the section plane crosses none of the bodies asked. */
      missed?: true;
    };

export type GeometryMassPropertiesResult =
  | {
      type: 'mass-properties';
      ok: true;
      requestId: string;
      result: MassPropertiesRead;
    }
  | { type: 'mass-properties'; ok: false; requestId: string; error: string };

export type GeometryExactExportPlanResult =
  | {
      type: 'exact-export-plan';
      ok: true;
      requestId: string;
      plan: ExactExportPlan;
    }
  | {
      type: 'exact-export-plan';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometryExportBodiesResult =
  | {
      type: 'export-bodies';
      ok: true;
      requestId: string;
      bodies: ExportBodySummary[];
    }
  | { type: 'export-bodies'; ok: false; requestId: string; error: string };

export type GeometryRowStatusResult =
  | {
      type: 'draw-row';
      ok: true;
      requestId: string;
      result: DrawRowResult;
    }
  | { type: 'draw-row'; ok: false; requestId: string; error: string };

export type GeometrySheetMetalFoldResult =
  | {
      type: 'sheet-metal-fold';
      ok: true;
      requestId: string;
      preview: SheetMetalFoldPreview;
    }
  | { type: 'sheet-metal-fold'; ok: false; requestId: string; error: string };

export type GeometrySectionResult =
  | {
      type: 'section';
      ok: true;
      requestId: string;
      report: SectionOutlineReport;
    }
  | { type: 'section'; ok: false; requestId: string; error: string }
  | {
      type: 'section-boundary';
      ok: true;
      requestId: string;
      report: SectionBoundaryReport;
    }
  | { type: 'section-boundary'; ok: false; requestId: string; error: string };

export type GeometryAssemblyInterferenceResult =
  | {
      type: 'assembly-interference';
      ok: true;
      requestId: string;
      report: AssemblyInterferenceReport;
    }
  | {
      type: 'assembly-interference';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometryAssemblySweepResult =
  | {
      type: 'assembly-interference-sweep';
      ok: true;
      requestId: string;
      report: AssemblySweepWorkerReport;
    }
  | {
      type: 'assembly-interference-sweep';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometrySurfaceAnalysisResult =
  | {
      type: 'surface-analysis';
      ok: true;
      requestId: string;
      report: SurfaceAnalysisReport;
    }
  | {
      type: 'surface-analysis';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometrySolveSketchResult =
  | {
      type: 'solve-sketch';
      ok: true;
      requestId: string;
      outcome: SketchSolveOutcome;
    }
  | { type: 'solve-sketch'; ok: false; requestId: string; error: string };

export type GeometrySketchEntityFreedomResult =
  | {
      type: 'sketch-entity-freedom';
      ok: true;
      requestId: string;
      /** Null when the sketch itself does not settle. */
      freedom: SketchEntityFreedomReport | null;
    }
  | {
      type: 'sketch-entity-freedom';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometrySketch2dOpResult =
  | {
      type: 'sketch-2d-op';
      ok: true;
      requestId: string;
      result: SketchPlanarResult;
    }
  | { type: 'sketch-2d-op'; ok: false; requestId: string; error: string };

/**
 * Per-face recognition answer. The `summary` is the wire form of the shared
 * `FaceRecognitionSummary`: recognized kind + dimensions, or the typed
 * refusal reason with display copy. Callers key it by body + face identity;
 * a missing entry means "never queried", never "refused".
 */
export type GeometryRecognizeImportedFaceResult =
  | {
      type: 'recognize-imported-face';
      ok: true;
      requestId: string;
      bodyId: BodyId;
      faceHash: number;
      summary: FaceRecognitionSummary;
    }
  | {
      type: 'recognize-imported-face';
      ok: false;
      requestId: string;
      error: string;
    };

/** The feature panel's reading of one imported face. */
export type GeometryReadImportedFeatureResult =
  | {
      type: 'read-imported-feature';
      ok: true;
      requestId: string;
      bodyId: BodyId;
      faceHash: number;
      reading: ImportedFeatureReading;
    }
  | {
      type: 'read-imported-feature';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometrySheetMetalFlatPatternResult =
  | {
      type: 'sheet-metal-flat-pattern';
      ok: true;
      requestId: string;
      pattern: SheetMetalFlatPattern;
    }
  | {
      type: 'sheet-metal-flat-pattern';
      ok: false;
      requestId: string;
      error: string;
    };

export type GeometryWorkerResult =
  /**
   * #2974: the worker asks to have this posted straight back, to know it
   * has read every message sent before it (`MessageBarrier`).
   */
  | MessageBarrierMessage
  | {
      /**
       * A text face a geometry preview was built without has loaded. A
       * preview is never run again by the worker, so whoever kept one (a
       * configuration row drawn beside the model) asks for it again.
       */
      type: 'fonts-arrived';
    }
  | {
      /**
       * #2554: an import source a read failed on for the moment (a cloud
       * download that did not come) has since been read, or the network is
       * back while one is awaited. Whoever kept a build that waited on it (a
       * configuration row drawn beside the model) asks for it again.
       */
      type: 'sources-arrived';
    }
  | LiveStalledMessage
  | {
      type: 'prepare-pattern-display';
      projectId: string;
      version: number;
      requestId?: string;
      vertices: Float32Array;
      indices: Uint32Array;
      offsets: Uint32Array;
    }
  | {
      type: 'direct-edit-profile';
      requestId?: string;
      operation: string;
      profile: DirectEditProfile;
    }
  | {
      type: 'preview-geometry';
      ok: true;
      requestId: string;
      geometry: GeometryReadyState;
      prepared?: PreparedDisplay;
      /** Worker-side durations, for drag tracing. */
      timings?: {
        queueMs: number;
        kernelMs: number;
        yields: number;
        yieldMs: number;
      };
    }
  | {
      type: 'preview-geometry';
      ok: false;
      requestId: string;
      error: string;
      /** The typed refusal behind the failure, when it was one. */
      refusal?: WorkerRefusal;
    }
  | {
      type: 'projection-delta';
      projectId: ProjectId;
      version: number;
      transient?: boolean;
      /**
       * Display geometry of a stored session restored body by body
       * (`progressiveRestore`): shown only while the project still opens on
       * a remembered camera (see `useGeometryWorker`).
       */
      restore?: true;
      analysisCompletion?: true;
      packet: ProjectionPacket;
    }
  | {
      type: 'geometry-ready';
      projectId: string;
      version: number;
      /** See the `projection-delta` field. */
      restore?: true;
      geometry: GeometryReadyState;
    }
  | {
      /**
       * The full-quality display of a result that drew a released edit's
       * body with its draft mesh. Identical to that result apart from the
       * display mesh, face triangle ranges and mesh-tightened box.
       */
      type: 'display-refined';
      prepared?: PreparedDisplay;
      projectId: ProjectId;
      version: number;
      /** `geometryContentKey` of the document this result was built for. */
      contentKey: string;
      derived: ProjectDocument['derived'];
    }
  | {
      type: 'projection';
      projectId: string;
      version: number;
      derived: ProjectDocument['derived'];
    }
  | GeometryWorkerState
  | GeometrySyncResult
  | GeometryExportResult
  | GeometryMeshQualityResult
  | GeometryDrawingTessellationResult
  | GeometryMassPropertiesResult
  | GeometryExportBodiesResult
  | GeometryRowStatusResult
  | GeometryExactExportPlanResult
  | GeometrySheetMetalFoldResult
  | GeometrySectionResult
  | GeometrySolveSketchResult
  | GeometrySketchEntityFreedomResult
  | GeometryAssemblyInterferenceResult
  | GeometryAssemblySweepResult
  | GeometrySurfaceAnalysisResult
  | GeometrySketch2dOpResult
  | GeometryRecognizeImportedFaceResult
  | GeometryReadImportedFeatureResult
  | GeometrySheetMetalFlatPatternResult;

type ExactKernel = Awaited<ReturnType<typeof createExactKernelAdapter>>;

/**
 * #2254, #2255: the plan reads its builds' failures as the model on screen
 * is read (`exportFailureReader`), so the plan a control shows and the
 * file both leave out, count and name the same bodies. F06 (#2464):
 * another row's sketches are solved by the adapter itself
 * (`solveConfigurationRowSketches`), for the plan, the file and its pinned
 * rows alike. #2458: a flat pattern reads its build the same way, and is
 * refused when its sheet folds from a broken linked projection.
 */
const EXACT_EXPORT_PLAN_OPTIONS = { failures: exportFailureReader };

/**
 * F06, #2254, #2255: a configuration row's mesh file is every body the row
 * shows, less the ones its own build holds back: read from that build, with
 * the reader the exact plan uses. A row a failure leaves nothing of is
 * refused, by reason. #2498: the printability check reads the same list.
 */
/**
 * #2860: `error`, thrown where a mesh export of the same request is
 * refused, marked as that refusal for the check (`exportRefusal`). A
 * cancellation is not one.
 */
function exportRefused(error: unknown): never {
  if (
    error instanceof Error &&
    (error as { category?: unknown }).category !== 'cancelled'
  )
    Object.assign(error, { exportRefusal: true });
  throw error;
}

async function rowMeshBodies(exact: ExactKernel, document: ProjectDocument) {
  const row = await exact.documentExportBuild(document);
  const scope = rowExportScope(document, row);
  return {
    bodyIds: row.bodies
      .map((body) => body.bodyId)
      .filter((bodyId) => !scope.excludedBodyIds.includes(bodyId)),
    scope
  };
}
/**
 * The steps behind this worker's first live `ready` (see
 * `lib/workerReadiness.ts`). Module evaluation reaches here once the static
 * imports above have loaded and run, which is what `boot` covers.
 */
const readiness = new WorkerReadinessTimeline(epochNow, {
  start: performance.timeOrigin,
  end: epochNow()
});
let exactKernelStatus: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
let exactKernelError: unknown;
let exactKernelPromise: Promise<ExactKernel | null> | null = null;
let booleanProbeNeeded: typeof booleanEvolutionProbeNeeded | undefined;
let rebuildMetrics: Record<string, number> = {};
/** Why the current job's history build replayed from the first feature. */
let rebuildReplayReason: HistoryReplayReason | undefined;
/** Persisted-session helpers from the loaded adapter module. */
let sessionModule:
  | {
      estimateStructuredBytes: typeof estimateStructuredBytes;
      isPersistedHistorySession: typeof isPersistedHistorySession;
      kernelSnapshotBuildId: typeof kernelSnapshotBuildId;
    }
  | undefined;
/** What the adapter made of the session offered to the running sync. */
let lastSessionRestore: 'restored' | 'rejected' | undefined;

/**
 * The kernel is a multi-megabyte wasm fetch plus compile; a stalled fetch
 * must fail the job (and clear the memoized promise so the next attempt
 * retries) rather than hang the queue forever.
 */
const KERNEL_LOAD_BUDGET_MS = 90_000;

/**
 * #2554: the import sources a read failed on for the moment, by checksum: a
 * cloud download that did not come, which a later read may get. Only the
 * live model's build is run again by the worker; a build kept past its
 * request (a configuration row Draw holds) is asked for again only when
 * told the source has been read (`sources-arrived`).
 */
const awaitedSources = new Set<string>();

/** Counts the network coming back (`ononline`). */
let networkReturns = 0;

function sourcesArrived(): void {
  self.postMessage({ type: 'sources-arrived' });
}

/**
 * An awaited source's bytes, or a stored translation of them, were read:
 * said once. Never on a check alone that the source could be read (a
 * download that then fails would be awaited again, and said again, on every
 * build its saying asks for).
 */
function sourceRead(checksumSha256: string): void {
  if (awaitedSources.delete(checksumSha256)) sourcesArrived();
}

/**
 * The reads of each source now out, by checksum: overlapping reads join
 * one download (`resolveExactSourceBytes`), so a network return is judged
 * against when the first of them began, never when a later one joined it.
 */
const sourceReads = new Map<
  string,
  { readers: number; returnsAtStart: number; announced: boolean }
>();

/** `resolveExactSourceBytes`, noting sources that fail and later come. */
const watchedSourceBytes: typeof resolveExactSourceBytes = async (
  ref,
  context
) => {
  const key = ref.checksumSha256;
  const reads = sourceReads.get(key) ?? {
    readers: 0,
    returnsAtStart: networkReturns,
    announced: false
  };
  reads.readers += 1;
  sourceReads.set(key, reads);
  try {
    const bytes = await resolveExactSourceBytes(ref, context);
    sourceRead(key);
    return bytes;
  } catch (error) {
    // A device-only source missing here never comes; a cancelled read
    // failed on nothing (a read still joined to it says what it must).
    if (
      !(error as { permanent?: unknown } | null)?.permanent &&
      !context.signal?.aborted
    ) {
      awaitedSources.add(key);
      // The network came back while this source's reads were failing (a
      // download that stalled through the outage): the return was said
      // before there was anything awaited to say it for, so it is said
      // now. Once for the reads that overlapped it: a read begun after the
      // return, joined to none begun before it, never says it again.
      if (networkReturns !== reads.returnsAtStart && !reads.announced) {
        reads.announced = true;
        sourcesArrived();
      }
    }
    throw error;
  } finally {
    reads.readers -= 1;
    if (reads.readers === 0 && sourceReads.get(key) === reads)
      sourceReads.delete(key);
  }
};

/**
 * `store`, noting an awaited source whose stored translation is read in
 * place of its bytes (W01): the build that reads it no longer waits on it.
 */
function watchedTranslations<T extends { load: StepTranslationLoad }>(
  store: T
): T {
  return {
    ...store,
    load: async (key) => {
      const translation = await store.load(key);
      if (translation) sourceRead(key.checksumSha256);
      return translation;
    }
  };
}

type StepTranslationLoad = NonNullable<
  ReturnType<typeof deviceStepTranslationStore>
>['load'];

function loadExactKernel(): Promise<ExactKernel | null> {
  if (exactKernelPromise) {
    return exactKernelPromise;
  }
  exactKernelStatus = 'loading';
  readiness.begin('kernel');
  const kernelLoadStartedMs = performance.now();
  // The core binary's fetch and compile run beside the module's chunks
  // instead of after them; its loader adopts the result.
  prefetchKernelBinary();
  const attempt = import('@openzcad/kernel-adapter/exact').then((module) => {
    booleanProbeNeeded =
      'booleanEvolutionProbeNeeded' in module
        ? module.booleanEvolutionProbeNeeded
        : undefined;
    sessionModule = module;
    const stepTranslations = deviceStepTranslationStore(
      stepTranslationFormatOf(
        'STEP_TRANSLATION_FORMAT' in module
          ? module.STEP_TRANSLATION_FORMAT
          : undefined
      )
    );
    return module.createExactKernelAdapter({
      resolveSourceBytes: watchedSourceBytes,
      // W01: an import's STEP translation is read from this device's store
      // instead of translating its source again on every reopen, for a
      // source the resolver would serve right now.
      ...(stepTranslations
        ? {
            stepTranslations: watchedTranslations(stepTranslations),
            sourceAvailable: confirmExactSourceAvailable
          }
        : {}),
      // F06 (#2464): every build of another configuration row (an export's
      // named or pinned rows, an interference check's pinned rows) solves
      // the sketches that row's values drive, as Assemble's viewport builds
      // it. An adapter without it builds no other row.
      solveConfigurationRowSketches: solvedConfigurationRow,
      // Unchanged bodies keep their buffer identity from sync to sync, so the
      // projection diff and the result cache skip them; see
      // `cloneDerivedSharingBodyGeometry` for the immutability this needs.
      shareRetainedMeasurements: true,
      onRebuildCacheEvent: (event) => {
        if (event.sessionRestore) lastSessionRestore = event.sessionRestore;
        rebuildReplayReason = event.replayReason;
        rebuildMetrics = {
          replayedFeatures: event.replayed,
          restoredFeatures: event.restored,
          reusedPrimitives: event.reusedPrimitives ?? 0,
          measuredBodies: event.remeasured,
          reusedMeasurements: event.reusedMeasurements,
          ...(event.checkpointMemory
            ? {
                allocatedWasmBytes:
                  event.checkpointMemory.linearMemoryBytes ?? 0,
                estimatedCheckpointBytes: event.checkpointMemory.estimatedBytes,
                nextMutationEstimatedBytes:
                  event.checkpointMemory.nextMutationEstimatedBytes,
                uniqueNurbsBytes: event.checkpointMemory.uniqueNurbsBytes,
                retiredSlots: event.checkpointMemory.retiredSlots
              }
            : {}),
          ...(event.measurementCache
            ? {
                retainedMeasurementBytes: event.measurementCache.retainedBytes
              }
            : {})
        };
        if (import.meta.env.VITE_E2E === '1')
          console.debug('[geometry cache]', JSON.stringify(event));
      },
      ...(import.meta.env.VITE_E2E === '1'
        ? {
            measurementCacheDiagnostics: true
          }
        : {})
    });
  });
  // The budget losing the race leaves `attempt` pending; keep its eventual
  // rejection from surfacing as an unhandled one.
  attempt.catch(() => undefined);
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    budgetTimer = setTimeout(
      () => reject(new Error('The exact Remus kernel took too long to load.')),
      KERNEL_LOAD_BUDGET_MS
    );
  });
  exactKernelPromise = Promise.race([attempt, budget]).then(
    (adapter) => {
      clearTimeout(budgetTimer);
      exactKernelStatus = 'ready';
      readiness.end('kernel');
      noteKernelFetches(kernelLoadStartedMs);
      return adapter;
    },
    (error: unknown) => {
      clearTimeout(budgetTimer);
      // A load failure is usually transient — the WASM chunk fetch lost a
      // network race. Clearing the memoized promise lets the next rebuild
      // or export attempt a fresh load instead of leaving this worker
      // permanently kernel-less until the page reloads. The failed status
      // and error stick around for messaging until a retry begins. The
      // budget above feeds this same path, so a stalled fetch also retries.
      exactKernelStatus = 'failed';
      exactKernelError = error;
      exactKernelPromise = null;
      return null;
    }
  );
  return exactKernelPromise;
}

/** The kernel load's own fetches, for the first readiness (`kernel*`). */
function noteKernelFetches(sinceMs: number): void {
  if (readiness.done || typeof performance.getEntriesByType !== 'function')
    return;
  try {
    const { scripts, wasm } = kernelFetchSpans(
      performance.getEntriesByType('resource') as PerformanceResourceTiming[],
      sinceMs
    );
    const origin = performance.timeOrigin;
    if (scripts)
      readiness.record(
        'kernelScripts',
        origin + scripts.start,
        origin + scripts.end
      );
    if (wasm)
      readiness.record('kernelWasm', origin + wasm.start, origin + wasm.end);
  } catch {
    // Timing only.
  }
}

/** Results the adapter says waited on a font face or source still to come. */
const transientResults = new WeakSet<object>();
const rebuildCache = new ExactRebuildCache<ProjectDocument['derived']>({
  maxEntries: 8,
  maxBytes: 32 * 1024 * 1024,
  maxInFlight: 4,
  clone: cloneDerivedSharingBodyGeometry,
  sizeOf: derivedSizeOfSharingBodyGeometry(),
  // A draft display is published once and refined, never served again;
  // likewise a provisional result whose analysis is still to come.
  cacheable: (derived) =>
    !transientResults.has(derived) &&
    !hasDraftDisplay(derived) &&
    !hasPendingAnalysis(derived)
});
const broadcastGate = new LatestBroadcastGate();
const projectionSender = new ProjectionSender();
const topologyTransport = new TopologyTransport();

/**
 * Persisted kernel sessions: a reopened project restores its history kernel
 * instead of replaying it (see `kernelSessionPersistence.ts`). Off in dev
 * servers, which have no content-addressed worker bundle.
 */
const kernelSessions = new KernelSessionPersistence({
  identity: () =>
    import.meta.env.DEV || !sessionModule
      ? null
      : kernelSessionIdentity({
          workerPath:
            import.meta.env.OZ_BUILD_COMMIT === 'unknown'
              ? undefined
              : self.location?.pathname,
          remusVersion: KERNEL_BUILD.packageVersion,
          remusCommit: KERNEL_BUILD.sourceCommit,
          kernelBuildId: sessionModule.kernelSnapshotBuildId()
        }),
  load: loadKernelSession,
  save: saveKernelSession,
  noteRestoreFailure: noteKernelSessionRestoreFailure,
  touch: touchKernelSession,
  isSession: (value): value is PersistedHistorySession =>
    sessionModule?.isPersistedHistorySession(value) ?? false,
  estimateBytes: (session) =>
    sessionModule?.estimateStructuredBytes(session) ?? Number.POSITIVE_INFINITY,
  maxBytes: MAX_KERNEL_SESSION_BYTES,
  workSerial: () => workRequestSerial,
  readBarrier: () => messageBarrier.wait(),
  yieldControl: () => geometryYield(),
  now: () => performance.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (timer) =>
    clearTimeout(timer as ReturnType<typeof setTimeout> | undefined),
  ...(import.meta.env.VITE_E2E === '1'
    ? {
        report: (event) =>
          console.debug('[kernel session]', JSON.stringify(event))
      }
    : {})
});
let lastExactSyncKey: string | null = null;
let lastExactSyncEpoch: number | null = null;

/**
 * Whether the live project may persist its kernel session: the newest
 * broadcast's `persistSession`, updated in place by `session-policy`.
 * Fail-closed: null (nothing live, or not told) persists nothing, and only
 * the project it names is offered a session or captured.
 */
let liveSessionPolicy: { projectId: ProjectId; persist: boolean } | null = null;
function persistsLiveSession(projectId: ProjectId): boolean {
  return (
    liveSessionPolicy?.projectId === projectId && liveSessionPolicy.persist
  );
}
/**
 * The live, complete result a capture would take (never a draft display or
 * a transient result), whatever the policy: a `session-policy` that turns
 * persistence on schedules it without another rebuild.
 */
interface CapturableSession {
  exact: ExactKernel;
  document: ProjectDocument;
  contentKey: string;
  lineageDemand: readonly BodyId[] | undefined;
}
let liveCapturable: CapturableSession | null = null;
// A plain check may become the committed model. Only its matching adoption
// can schedule capture, under the live policy. The adapter checks its
// current history against the document again when idle capture runs.
let checkedCapturable: {
  requestId: string;
  target: CapturableSession;
} | null = null;
function noteLiveCapturable(next: typeof liveCapturable): void {
  liveCapturable = next;
  if (!next) return;
  if (persistsLiveSession(next.document.projectId))
    kernelSessions.schedule(next.exact, next.document, next.contentKey);
  // A warm-up stores nothing: it rebuilds this worker's own history kernel
  // (a restored session's checkpoints, or an arena worn by a long session)
  // and frees the old one, so every live project's result may schedule it.
  kernelSessions.scheduleWarmup(next.exact, next.document, next.lineageDemand);
}

/**
 * Every request that carries work; `cancel` and `prepare-kernel` are handled
 * before the queue.
 */
type GeometryWorkerWorkRequest = Exclude<
  GeometryWorkerRequest,
  | { type: 'cancel' }
  | { type: 'prepare-kernel' }
  | { type: 'live-content' }
  | { type: 'analysis-demand' }
  | { type: 'session-policy' }
>;

/**
 * The newest live broadcast, and whether its last completed rebuild waited
 * on this device's moment — a font face past its preload budget, a source
 * download that failed. That result was never cached; the broadcast re-runs
 * on bounded timers, once a face lands or the connection returns, so the
 * missing body appears without another edit. A recovery during the rebuild
 * is latched and re-runs it as soon as it completes; each live rebuild clears
 * both flags.
 */
let latestBroadcast: GeometryWorkerWorkRequest | null = null;
let broadcastAwaitsEnvironment = false;
let environmentRecovered = false;
const ENVIRONMENT_RETRY_DELAYS_MS = [1_000, 5_000, 15_000];
let environmentRetry = 0;
let environmentRetryTimer: ReturnType<typeof setTimeout> | undefined;

function clearEnvironmentRetry(): void {
  clearTimeout(environmentRetryTimer);
  environmentRetryTimer = undefined;
}

/**
 * #3000: what the awaiting broadcast's last build said it waited on, said
 * as the stall's reason once nothing will run it again.
 */
let awaitingReason = '';
/**
 * The broadcast job (its gate token) whose watch for late font faces has
 * not settled: a face it lands re-runs an awaiting broadcast, so the
 * broadcast is not stalled until it has.
 */
let liveFontWatch: number | null = null;
/** Whether a stall of the awaiting broadcast was said and not taken back. */
let liveStallSaid = false;

/** #3000: a transient build's stall, once its retries ran out online. */
const TRANSIENT_STALL_REASON =
  'The model was built without a font or an imported file it needs, which could not be loaded. Reload the page to try again.';

/** #3000: a failed broadcast's stall. */
function liveFailureStallReason(message: string): string {
  return `The model could not be rebuilt: ${sentence(message)} Edit the model or reload the page to try again.`;
}

function sentence(message: string): string {
  const trimmed = message.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** #3000: says the live model stalled (see `LiveStalledMessage`). */
function postLiveStalled(
  document: ProjectDocument,
  reason: string,
  contentKey?: string
): void {
  self.postMessage({
    type: 'live-stalled',
    projectId: document.projectId,
    version: document.version,
    liveSequence:
      (latestBroadcast?.type === 'sync' && latestBroadcast.liveSequence) || 0,
    ...(contentKey !== undefined ? { contentKey } : {}),
    reason
  } satisfies GeometryWorkerResult);
}

/** #3000: the awaiting broadcast's stall no longer holds; said once. */
function takeBackLiveStall(): void {
  if (!liveStallSaid || latestBroadcast?.type !== 'sync') return;
  liveStallSaid = false;
  postLiveStalled(latestBroadcast.document, '');
}

/**
 * #3000: the awaiting broadcast is stalled once no timed retry is left, no
 * font face it watches can still land, no idle analysis run of it (which
 * reads its sources again) is still to come, and the browser is online
 * (offline, the connection's return re-runs it). A new broadcast clears the
 * wait.
 */
function stallIfNothingRetries(): void {
  const request = latestBroadcast;
  if (
    request?.type !== 'sync' ||
    !broadcastAwaitsEnvironment ||
    environmentRetryTimer !== undefined ||
    liveFontWatch !== null ||
    nextAnalysisCompletion() !== null ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  )
    return;
  liveStallSaid = true;
  postLiveStalled(request.document, awaitingReason);
}

function scheduleEnvironmentRetry(): void {
  const request = latestBroadcast;
  const delay = ENVIRONMENT_RETRY_DELAYS_MS[environmentRetry];
  if (!request || delay === undefined) return;
  environmentRetryTimer = setTimeout(() => {
    environmentRetryTimer = undefined;
    if (latestBroadcast === request && broadcastAwaitsEnvironment) {
      environmentRetry += 1;
      rerunLatestBroadcast();
    }
  }, delay);
}

function rerunLatestBroadcast(): void {
  clearEnvironmentRetry();
  takeBackLiveStall();
  broadcastAwaitsEnvironment = false;
  if (latestBroadcast)
    queue.enqueue({
      request: latestBroadcast,
      queuedAtMs: performance.now(),
      broadcastToken: broadcastGate.issue(true)
    });
}

function environmentRecovery(): void {
  environmentRecovered = true;
  if (broadcastAwaitsEnvironment) rerunLatestBroadcast();
  // #2554: a source a kept build waited on may come now: asked again. A
  // read still out says it when it fails (`watchedSourceBytes`).
  networkReturns += 1;
  if (awaitedSources.size > 0) sourcesArrived();
}
self.ononline = environmentRecovery;
// #3000: offline, the connection's return re-runs an awaiting broadcast, so
// a stall said of it no longer holds.
self.onoffline = () => {
  if (broadcastAwaitsEnvironment) takeBackLiveStall();
};

interface GeometryWorkerJob {
  refinementGeneration?: number;
  request: GeometryWorkerWorkRequest;
  requestId?: string;
  background?: boolean;
  broadcastToken: number | null;
  queuedAtMs: number;
}

/**
 * Requests cancelled while still queued. Entries are consumed when the
 * skipped job surfaces, or cleared when a cancel raced a job that was
 * already running by the time it arrived.
 */
const cancelledRequests = new Set<string>();

/**
 * The rebuild-cache key a request's exact result is stored under. The queue
 * serializes builds and the cache drops pending results, so a live rebuild
 * can reuse a checked result but cannot pass an estimate to a checked build. Two
 * requests with the same key receive the same derived state: the demand part
 * is the adapter's own boolean-probe decisions once the kernel module has
 * loaded (and the stricter raw demand before), so a demand that cannot
 * enrich lineage does not change it.
 */
function rebuildResultKey(
  request: GeometryWorkerWorkRequest,
  contentKey: string
): string {
  const sync = request.type === 'sync' ? request : undefined;
  return `${contentKey}${sync?.analysis ? `:analysis:${JSON.stringify(sync.analysis)}` : ''}${
    // Preserve the eager/lazy distinction when boolean probes can enrich
    // lineage. A model with no boolean has identical results in both modes.
    lineageDemandCacheKey(
      request.document,
      sync?.lineageDemand,
      booleanProbeNeeded
    )
  }${sync?.proposeCarry ? ':carry-proposal' : ''}`;
}

/**
 * W01 S3: the live broadcast resolves once display geometry is final and
 * publishes its imported bodies' analysis as pending; the idle analysis
 * completion runs it. Every checked request (an edit's validation, a copy,
 * an export's build) stays exact.
 */
function defersAnalysis(request: GeometryWorkerWorkRequest): boolean {
  return request.type === 'sync' && !request.requestId && !request.analysis;
}

/**
 * The live broadcast rebuild in progress, by the result key it will fill.
 * Set once its key is known (after the kernel module loaded) and cleared when
 * the job ends.
 */
let runningBroadcast: {
  token: number;
  projectId: string;
  version: number;
  key: string;
  /** Its `persistSession`: a joining request must ask the same. */
  persistSession: boolean;
} | null = null;

/**
 * Whether a newer broadcast asks for exactly the result the running live
 * rebuild will publish: same project version, same result key, no projection
 * recovery. Picking a face on the saved projection while a reopened project
 * is still replaying its history adds lineage demand for that body; when the
 * boolean probe decisions already cover it, superseding the build would
 * stop it at the next feature boundary and replay again from the last
 * history checkpoint, for an identical result. The newer request joins
 * the running build instead, which keeps its broadcast token and publishes
 * under the same project version the newer request names.
 */
function joinsRunningBroadcast(request: GeometryWorkerWorkRequest): boolean {
  const running = runningBroadcast;
  if (
    !running ||
    request.type !== 'sync' ||
    request.requestId ||
    request.forceFull ||
    !broadcastGate.isCurrent(running.token)
  )
    return false;
  const { document } = request;
  return (
    document.projectId === running.projectId &&
    document.version === running.version &&
    (request.persistSession === true) === running.persistSession &&
    !isGeometryEmpty(document) &&
    rebuildResultKey(request, geometryContentKey(document)) === running.key
  );
}

function isGeometryEmpty(document: ProjectDocument): boolean {
  return document.featureOrder.length === 0 && document.bodyOrder.length === 0;
}

function emptyDerived(document: ProjectDocument): ProjectDocument['derived'] {
  return {
    bodyRepresentations: {},
    exportableBodyIds: [],
    warnings: [],
    updatedAt: document.derived.updatedAt
  };
}

function stateFor(
  phase: GeometryWorkerPhase,
  request: GeometryWorkerWorkRequest,
  options: Pick<GeometryWorkerState, 'stale' | 'error'>
): GeometryWorkerState {
  return {
    type: 'state',
    phase,
    projectId: request.document.projectId,
    version: request.document.version,
    ...(request.requestId ? { requestId: request.requestId } : {}),
    stale: options.stale,
    ...(options.error ? { error: options.error } : {})
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Geometry operation failed.';
}

/** Matches the adapter's standard export tessellation, in millimetres. */
const DEFAULT_EXPORT_DEFLECTION = 0.08;

async function execute(job: GeometryWorkerJob): Promise<void> {
  if (!broadcastGate.isCurrent(job.broadcastToken)) return;
  if (job.requestId && cancelledRequests.delete(job.requestId)) {
    return; // Cancelled while queued; the caller already dropped its promise.
  }
  const request = job.request;
  if (request.type === 'refine-committed-display') {
    if (await refineCommittedDisplay(request)) armDisplayRefinement();
    return;
  }
  if (request.type === 'complete-analysis') {
    if (await completePendingAnalysis(request)) armDisplayRefinement();
    // #3000: the last idle run of an awaiting broadcast may leave nothing
    // that re-runs it.
    stallIfNothingRetries();
    return;
  }
  if (request.type === 'refine-edit-preview') {
    if (request.generation !== refinementGeneration) return;
    const exact =
      exactKernelStatus === 'ready' ? await exactKernelPromise : null;
    const finish = request.profile
      ? (await import('@openzcad/kernel-adapter/exact')).profileDirectEdits()
      : undefined;
    const started = request.profile ? performance.now() : 0;
    // This is mesh-cache warming only: no canonical journal or publication.
    try {
      if (await exact?.refineEditPreview?.(request.document))
        refinedPreviewKey = previewRefinementKey(request.document);
    } catch {
      /* A speculative miss must never become a modelling refusal. */
    } finally {
      if (finish) {
        performance.measure('oz:edit.refine', {
          start: started,
          end: performance.now()
        });
        self.postMessage({
          type: 'direct-edit-profile',
          operation: 'refine-edit-preview',
          requestId: request.requestId,
          profile: finish()
        } satisfies GeometryWorkerResult);
      }
    }
    return;
  }
  if (request.type === 'release-edit-preview') {
    refinedPreviewKey = undefined;
    const exact =
      exactKernelStatus === 'ready' ? await exactKernelPromise : null;
    exact?.releaseEditPreview?.();
    // The gesture that held refinement back has ended.
    armDisplayRefinement();
    return;
  }
  const document = request.document;
  const workerStartedMs = performance.now();
  const queueMs = workerStartedMs - job.queuedAtMs;
  rebuildMetrics = {};
  rebuildReplayReason = undefined;
  let resultCacheHit = true;
  let transient = false;
  let forceFull = request.type === 'sync' && request.forceFull === true;
  const profiling = 'profile' in request && request.profile === true;
  let postMs = 0;
  let postCalls = 0;
  const post = (message: GeometryWorkerResult, transfer?: Transferable[]) => {
    if (!broadcastGate.isCurrent(job.broadcastToken)) {
      return;
    }
    const started = profiling ? performance.now() : 0;
    if (transfer && transfer.length > 0) {
      self.postMessage(message, { transfer });
    } else {
      self.postMessage(message);
    }
    if (profiling) {
      postMs += performance.now() - started;
      postCalls++;
    }
  };
  const finishProfile = profiling
    ? (await import('@openzcad/kernel-adapter/exact')).profileDirectEdits()
    : undefined;
  try {
    post(stateFor('starting', request, { stale: true }));

    if (request.type === 'preview-geometry') {
      if (exactKernelStatus !== 'ready')
        post(stateFor('loading-remus', request, { stale: true }));
      const exact = await loadExactKernel();
      if (!exact) {
        throw exactKernelError instanceof Error
          ? exactKernelError
          : new Error('The exact Remus kernel failed to load.');
      }
      await preloadDocumentFonts(document);
      // A face that outlived the budget may land after this preview was
      // built without it. Said to every holder of a preview, whatever
      // request is current by then.
      void documentFontsArrived(document).then(
        (arrived) => {
          if (arrived) self.postMessage({ type: 'fonts-arrived' });
        },
        () => undefined
      );
      post(stateFor('rebuilding', request, { stale: true }));
      const kernelStartedMs = performance.now();
      const yieldTask = geometryYield();
      let yields = 0;
      let yieldMs = 0;
      const geometry = await exact.previewGeometry(document, {
        deferTopology: request.deferTopology,
        ...(request.proposeCarry ? { proposeCarry: true } : {}),
        cancellation: {
          isCancelled: () => cancelledRequests.has(request.requestId)
        },
        yieldControl: () => {
          const pending = yieldTask();
          if (!pending) return;
          const started = performance.now();
          yields += 1;
          return pending.then(() => {
            yieldMs += performance.now() - started;
          });
        }
      });
      if (cancelledRequests.has(request.requestId)) return;
      // Geometry-only work has no completed result-cache entry or live mass
      // epoch. A release runs a full sync against its actual candidate.
      lastExactSyncKey = null;
      lastExactSyncEpoch = null;
      const kernelMs = performance.now() - kernelStartedMs;
      const transfer = new Set(derivedMeshTransferables(geometry));
      const prepared = request.prepareBodyId
        ? await prepareDisplay(geometry, request.prepareBodyId, transfer, () =>
            cancelledRequests.has(request.requestId)
          )
        : undefined;
      if (cancelledRequests.has(request.requestId)) return;
      post(
        {
          type: 'preview-geometry',
          ok: true,
          requestId: request.requestId,
          geometry,
          ...(prepared ? { prepared } : {}),
          timings: {
            queueMs,
            kernelMs,
            yields,
            yieldMs
          }
        },
        [...transfer]
      );
      post(stateFor('ready', request, { stale: false }));
      if (
        request.deferTopology &&
        exact.refineEditPreview &&
        refinedPreviewKey !== previewRefinementKey(document) &&
        job.refinementGeneration === refinementGeneration
      ) {
        const generation = job.refinementGeneration;
        clearTimeout(refinementTimer);
        refinementTimer = setTimeout(() => {
          refinementTimer = undefined;
          if (generation !== refinementGeneration) return;
          const requestId = `refine:${request.requestId}`;
          queue.enqueue({
            request: {
              type: 'refine-edit-preview',
              document,
              requestId,
              generation,
              profile: request.profile
            },
            requestId,
            queuedAtMs: performance.now(),
            broadcastToken: null
          });
        }, 150);
      }
      return;
    }

    if (request.type === 'exact-export-plan') {
      if (exactKernelStatus !== 'ready')
        post(stateFor('loading-remus', request, { stale: true }));
      const exact = await loadExactKernel();
      if (!exact) {
        throw exactKernelError instanceof Error
          ? exactKernelError
          : new Error('The exact Remus kernel failed to load.');
      }
      post(stateFor('rebuilding', request, { stale: true }));
      await preloadDocumentFonts(document);
      const plan = await exact.planExactExport(
        document,
        request.target,
        EXACT_EXPORT_PLAN_OPTIONS
      );
      post({
        type: 'exact-export-plan',
        ok: true,
        requestId: request.requestId,
        plan
      });
      post(stateFor('ready', request, { stale: false }));
      return;
    }

    if (request.type === 'export-bodies') {
      if (exactKernelStatus !== 'ready')
        post(stateFor('loading-remus', request, { stale: true }));
      const exact = await loadExactKernel();
      if (!exact) {
        throw exactKernelError instanceof Error
          ? exactKernelError
          : new Error('The exact Remus kernel failed to load.');
      }
      post(stateFor('rebuilding', request, { stale: true }));
      await preloadDocumentFonts(document);
      const bodies = await exact.documentExportBodies(document);
      post({
        type: 'export-bodies',
        ok: true,
        requestId: request.requestId,
        bodies
      });
      post(stateFor('ready', request, { stale: false }));
      return;
    }

    if (request.type === 'draw-row') {
      if (exactKernelStatus !== 'ready')
        post(stateFor('loading-remus', request, { stale: true }));
      const exact = await loadExactKernel();
      if (!exact) {
        throw exactKernelError instanceof Error
          ? exactKernelError
          : new Error('The exact Remus kernel failed to load.');
      }
      post(stateFor('rebuilding', request, { stale: true }));
      await preloadDocumentFonts(document);
      // A face that outlived the budget may land after this row was built
      // without it: said, as a preview's is, so Draw builds it again.
      void documentFontsArrived(document).then(
        (arrived) => {
          if (arrived) self.postMessage({ type: 'fonts-arrived' });
        },
        () => undefined
      );
      const result = await exact.drawConfigurationRow(
        document,
        request.rowId,
        request.request,
        {
          cancellation: {
            isCancelled: () => cancelledRequests.has(request.requestId)
          },
          // #2552: turns for the worker's messages, as a preview build
          // takes, so a cancel (a row's background check giving way to the
          // user's own work) can stop the row's solve and build part way.
          yieldControl: geometryYield()
        }
      );
      if (cancelledRequests.has(request.requestId)) return;
      // Geometry-only work, as a preview's: no live mass epoch survives it.
      lastExactSyncKey = null;
      lastExactSyncEpoch = null;
      const transfer = new Set<ArrayBuffer>();
      if (result.kind !== 'failed') {
        for (const buffer of derivedMeshTransferables(result.geometry))
          transfer.add(buffer);
        const meshes = [
          ...Object.values(result.tessellations),
          ...Object.values(result.sections).flatMap((section) =>
            'bodies' in section ? Object.values(section.bodies) : []
          )
        ];
        for (const body of meshes) {
          transfer.add(body.vertices.buffer as ArrayBuffer);
          transfer.add(body.indices.buffer as ArrayBuffer);
          for (const edge of body.edges)
            transfer.add(edge.buffer as ArrayBuffer);
        }
      }
      post(
        {
          type: 'draw-row',
          ok: true,
          requestId: request.requestId,
          result
        },
        [...transfer]
      );
      post(stateFor('ready', request, { stale: false }));
      return;
    }

    if (request.type === 'mass-properties') {
      let result: MassPropertiesRead;
      if (
        !document.bodyOrder.includes(request.bodyId) ||
        isGeometryEmpty(document)
      ) {
        result = {
          status: 'unavailable',
          code: 'unsupported',
          reason: 'Mass properties are unavailable for this body.',
          epoch: null
        };
      } else {
        const key = geometryContentKey(document);
        if (exactKernelStatus !== 'ready')
          post(stateFor('loading-remus', request, { stale: true }));
        const exact = await loadExactKernel();
        if (!exact) {
          throw exactKernelError instanceof Error
            ? exactKernelError
            : new Error('The exact Remus kernel failed to load.');
        }
        // Preparing can replay the whole history; announce it so the host's
        // watchdog budgets a rebuild here, not a fifteen-second start.
        post(stateFor('rebuilding', request, { stale: true }));
        const prepare = async () => {
          await preloadDocumentFonts(document);
          const nextEpoch =
            await exact.prepareMassPropertiesForDocument(document);
          lastExactSyncKey = key;
          lastExactSyncEpoch = nextEpoch;
          return nextEpoch;
        };
        let epoch = exact.currentMassPropertiesEpoch();
        if (
          key !== lastExactSyncKey ||
          epoch === null ||
          epoch !== lastExactSyncEpoch
        ) {
          epoch = await prepare();
        }
        result = exact.readCurrentMassProperties({
          projectId: document.projectId,
          version: document.version,
          bodyId: request.bodyId,
          epoch
        });
        if (result.status === 'unavailable' && result.code === 'stale') {
          epoch = await prepare();
          result = exact.readCurrentMassProperties({
            projectId: document.projectId,
            version: document.version,
            bodyId: request.bodyId,
            epoch
          });
        }
      }
      post({
        type: 'mass-properties',
        ok: true,
        requestId: request.requestId,
        result
      });
      post(stateFor('ready', request, { stale: false }));
      return;
    }

    // The text fast path resolves faces synchronously, so every face this
    // document names has to be parsed before the rebuild reads it. A miss is
    // reported as a profile diagnostic rather than thrown, so this never
    // blocks the rest of the model on one unavailable font.
    if (!job.requestId) {
      broadcastAwaitsEnvironment = environmentRecovered = false;
    }
    await preloadDocumentFonts(document);
    // Watched from here, not from the result: a face that outlived the
    // budget may land while the rebuild is still running.
    if (!job.requestId) {
      const token = job.broadcastToken;
      liveFontWatch = token;
      void documentFontsArrived(document)
        .catch(() => false)
        .then((arrived) => {
          if (liveFontWatch === token) liveFontWatch = null;
          if (!broadcastGate.isCurrent(token)) return;
          if (arrived) environmentRecovery();
          // #3000: the last thing that could re-run the broadcast.
          else stallIfNothingRetries();
        });
    }

    if (
      request.type === 'export' ||
      request.type === 'mesh-quality' ||
      request.type === 'drawing-tessellation' ||
      request.type === 'section' ||
      request.type === 'section-boundary' ||
      request.type === 'solve-sketch' ||
      request.type === 'sketch-entity-freedom' ||
      request.type === 'assembly-interference' ||
      request.type === 'assembly-interference-sweep' ||
      request.type === 'surface-analysis' ||
      request.type === 'sketch-2d-op' ||
      request.type === 'recognize-imported-face' ||
      request.type === 'read-imported-feature' ||
      request.type === 'sheet-metal-fold' ||
      request.type === 'sheet-metal-flat-pattern'
    ) {
      // 'failed' means the next load call retries, so it is a loading state
      // here too, not a terminal one.
      if (exactKernelStatus !== 'ready') {
        post(stateFor('loading-remus', request, { stale: true }));
      }
      const exact = await loadExactKernel();
      if (!exact) {
        throw exactKernelError instanceof Error
          ? exactKernelError
          : new Error('The exact Remus kernel failed to load.');
      }
      post(stateFor('rebuilding', request, { stale: true }));
      if (request.type === 'sketch-2d-op') {
        const result = await exact.sketchPlanarOperation(request.operation);
        post({
          type: 'sketch-2d-op',
          ok: true,
          requestId: request.requestId,
          result
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'sheet-metal-fold') {
        const preview = await exact.sheetMetalFoldPreview(
          document,
          request.featureId,
          request.fraction
        );
        post({
          type: 'sheet-metal-fold',
          ok: true,
          requestId: request.requestId,
          preview
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'sheet-metal-flat-pattern') {
        const pattern = await exact.sheetMetalFlatPattern(
          document,
          request.featureId,
          EXACT_EXPORT_PLAN_OPTIONS
        );
        post({
          type: 'sheet-metal-flat-pattern',
          ok: true,
          requestId: request.requestId,
          pattern
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (
        request.type === 'recognize-imported-face' ||
        request.type === 'read-imported-feature'
      ) {
        // The face reference is resolved worker-side against the rebuilt
        // document: the main thread's pick carries rebuild-local identity
        // (hash + topology id) that only matches the live derived topology.
        // Own entries only (inline, to keep this chunk within its budget):
        // a body id such as "__proto__" must not resolve an inherited member.
        const representations = document.derived.bodyRepresentations;
        const faceReference =
          request.topologyId !== undefined &&
          typeof request.bodyId === 'string' &&
          Object.hasOwn(representations, request.bodyId)
            ? representations[request.bodyId]?.topology?.faces.find(
                (face) => face.topologyId === request.topologyId
              )?.reference
            : undefined;
        if (request.type === 'read-imported-feature') {
          const reading = await exact.readImportedFeature({
            document,
            bodyId: request.bodyId,
            faceHash: request.faceHash,
            ...(faceReference?.kind === 'face' ? { faceReference } : {})
          });
          post({
            type: 'read-imported-feature',
            ok: true,
            requestId: request.requestId,
            bodyId: request.bodyId,
            faceHash: request.faceHash,
            reading
          });
          post(stateFor('ready', request, { stale: false }));
          return;
        }
        const summary = await exact.recognizeImportedFace({
          document,
          bodyId: request.bodyId,
          faceHash: request.faceHash,
          ...(faceReference?.kind === 'face' ? { faceReference } : {})
        });
        post({
          type: 'recognize-imported-face',
          ok: true,
          requestId: request.requestId,
          bodyId: request.bodyId,
          faceHash: request.faceHash,
          summary
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'solve-sketch') {
        const outcome = request.anchor
          ? await exact.solveSketch(document, request.sketchId, {
              anchor: request.anchor
            })
          : await exact.solveSketch(document, request.sketchId);
        post({
          type: 'solve-sketch',
          ok: true,
          requestId: request.requestId,
          outcome
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'sketch-entity-freedom') {
        const freedom = await measureSketchEntityFreedom(
          (solving, anchor) =>
            exact.solveSketch(
              solving,
              request.sketchId,
              anchor ? { anchor } : undefined
            ),
          document,
          request.sketchId,
          request.objectIds
        );
        post({
          type: 'sketch-entity-freedom',
          ok: true,
          requestId: request.requestId,
          freedom
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'assembly-interference') {
        const report = await exact.assemblyInterference(
          document,
          request.operands
        );
        post({
          type: 'assembly-interference',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'assembly-interference-sweep') {
        const report = await exact.assemblyInterferenceSweep(
          document,
          request.components,
          request.positions,
          request.sweep
        );
        post({
          type: 'assembly-interference-sweep',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'surface-analysis') {
        const report = await exact.surfaceAnalysis(
          document,
          request.bodyIds,
          request.analysis
        );
        post({
          type: 'surface-analysis',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'section') {
        // A newer release withdraws this one (`cancel`): it stops between
        // solids rather than holding the worker for the whole model.
        const report = await exact.sectionOutline(
          document,
          request.plane,
          request.bodyIds,
          {
            cancellation: {
              isCancelled: () => cancelledRequests.has(request.requestId)
            },
            yieldControl: geometryYield(),
            ...(request.deferBoundaryCheck ? { deferBoundaryCheck: true } : {})
          }
        );
        post({
          type: 'section',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'section-boundary') {
        // Yields between probes, so a newer cut or an edit withdraws it
        // (`cancel`) without waiting for every curved edge to be checked.
        const report = await exact.checkSectionBoundary(
          document,
          request.token,
          {
            cancellation: {
              isCancelled: () => cancelledRequests.has(request.requestId)
            },
            yieldControl: geometryYield()
          }
        );
        post({
          type: 'section-boundary',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'drawing-tessellation') {
        const bodies = request.section
          ? await exact.drawingSection(
              document,
              request.bodyIds,
              request.section
            )
          : await exact.drawingTessellation(document, request.bodyIds);
        const transfer: ArrayBuffer[] = [];
        for (const body of Object.values(bodies)) {
          transfer.push(
            body.vertices.buffer as ArrayBuffer,
            body.indices.buffer as ArrayBuffer
          );
          for (const edge of body.edges)
            transfer.push(edge.buffer as ArrayBuffer);
        }
        post(
          {
            type: 'drawing-tessellation',
            ok: true,
            requestId: request.requestId,
            bodies
          },
          transfer
        );
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.type === 'mesh-quality') {
        // #2860: another row is built as its mesh file builds it
        // (`exportConfigurationRow`), and refused with the same reason.
        const checked =
          request.rowId !== undefined
            ? await exact
                .exportConfigurationRow(document, request.rowId)
                .catch(exportRefused)
            : document;
        // #2498: the bodies the mesh file writes, read as the export reads
        // them: a row's, less what its build holds back (refused, as its
        // file is, when that is all of it); the active row's, through its
        // builds' failures (#2825).
        const report = await exact.meshQuality(
          checked,
          request.allShownBodies
            ? (await rowMeshBodies(exact, checked).catch(exportRefused)).bodyIds
            : request.bodyIds,
          request.deflection,
          {
            ...(request.allShownBodies
              ? {}
              : { failures: exportFailureReader }),
            ...(request.units ? { units: request.units } : {}),
            ...(request.angularTolerance !== undefined
              ? { angularTolerance: request.angularTolerance }
              : {}),
            ...(request.activeRowFor
              ? { activeRowFor: request.activeRowFor }
              : {}),
            ...(request.formats
              ? {
                  formats: request.formats.map((format) =>
                    format === 'stl' ? ('stl-ascii' as const) : format
                  )
                }
              : {}),
            ...(request.perBody ? { perBody: true } : {})
          }
        );
        post({
          type: 'mesh-quality',
          ok: true,
          requestId: request.requestId,
          report
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.format === 'dxf' && request.cncLayout) {
        // F06, #2254, #2255: the layout is scoped as STEP and IGES are, by
        // the kernel's plan of the same target: another row applied here, a
        // part pinned to another row refused by name, failed bodies left out.
        const layout = await exact.exportCncLayout(
          document,
          {
            rowId: request.rowId ?? null,
            ...(request.allShownBodies || request.bodyIds.length === 0
              ? {}
              : { bodyIds: request.bodyIds })
          },
          {
            ...EXACT_EXPORT_PLAN_OPTIONS,
            ...(request.units ? { units: request.units } : {}),
            ...(request.cncLayout.gapMm !== undefined
              ? { gapMm: request.cncLayout.gapMm }
              : {})
          }
        );
        post({
          type: 'export',
          ok: true,
          requestId: request.requestId,
          format: 'dxf',
          text: layout.text,
          // One warning per part left out, named as the status reads it.
          warnings: [...layout.warnings],
          // #2833: the outline curves written as straight segments.
          sampledCurves: layout.sampledCurves,
          ...(layout.failures ? { scope: layout.failures } : {})
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.format === 'dxf') {
        if (!request.face && !request.section && !request.sketchId) {
          throw new Error(
            'DXF export needs a face selection, a section plane, or a sketch.'
          );
        }
        const units = request.units ? { units: request.units } : {};
        const written = request.sketchId
          ? {
              text: await exact.exportSketchDxf(
                document,
                request.sketchId,
                units
              )
            }
          : request.section
            ? await exact.exportSectionDxf(
                document,
                request.section,
                // Same bodies as the section on screen. An empty selection
                // means the caller has nothing to narrow it by, so the
                // adapter's own document visibility stands.
                request.bodyIds.length > 0 ? request.bodyIds : undefined,
                units
              )
            : await exact.exportFaceDxf(document, request.face!, units);
        post({
          type: 'export',
          ok: true,
          requestId: request.requestId,
          format: 'dxf',
          text: written.text,
          warnings: [],
          // #2349, #2833: which curves became straight segments.
          ...('sampledCurves' in written
            ? { sampledCurves: written.sampledCurves }
            : {})
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.format === 'svg') {
        if (!request.sketchId) {
          throw new Error('SVG export needs a sketch.');
        }
        const text = await exact.exportSketchSvg(document, request.sketchId, {
          ...(request.transparent === false ? { transparent: false } : {})
        });
        post({
          type: 'export',
          ok: true,
          requestId: request.requestId,
          format: 'svg',
          text,
          warnings: []
        });
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      if (request.format === 'step' || request.format === 'iges') {
        // #2097, #2102, F06: STEP and IGES write the kernel's plan of the
        // target, the one 'exact-export-plan' gives the controls, and
        // refuse with its reason.
        const target: ExactExportTarget = {
          rowId: request.rowId ?? null,
          ...(request.allShownBodies ? {} : { bodyIds: request.bodyIds }),
          ...(request.activeRowFor
            ? { activeRowFor: request.activeRowFor }
            : {})
        };
        const written = await exact.exportExact(
          request.format,
          document,
          target,
          {
            ...EXACT_EXPORT_PLAN_OPTIONS,
            ...(request.units ? { units: request.units } : {}),
            ...(request.fileName ? { fileName: request.fileName } : {}),
            ...(request.format === 'step' && request.stepProtocol
              ? { protocol: request.stepProtocol }
              : {}),
            // #2258: a STEP says which model PMI an AP242 file left out.
            ...(request.format === 'step' &&
            request.bodySelection &&
            !request.allShownBodies &&
            target.rowId === null
              ? { bodySelection: true }
              : {})
          }
        );
        const { plan, report } = written;
        const result: GeometryExportResult = {
          type: 'export',
          ok: true,
          requestId: request.requestId,
          format: request.format,
          text: report.text,
          warnings: written.format === 'step' ? written.report.warnings : [],
          // #2102: the bodies the file holds, as the kernel wrote them.
          bodyCount: report.bodyCount,
          ...(written.format === 'step'
            ? {
                bodyColors: written.report.bodyColors,
                bodyRows: written.report.bodyRows
              }
            : {}),
          ...(plan.meshReferences.length > 0
            ? { omittedMeshReferences: plan.meshReferences }
            : {}),
          ...(plan.note ? { meshReferenceNote: plan.note } : {}),
          ...(plan.failures ? { scope: plan.failures } : {}),
          ...(report.shellWarnings.length > 0
            ? { shellWarnings: report.shellWarnings }
            : {}),
          ...(plan.substitutions?.length
            ? { substitutions: plan.substitutions }
            : {})
        };
        post(result);
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      // F06 (#2464): another row's mesh file is that row as the one row
      // build makes it (`exportConfigurationRow`), as STEP and IGES of the
      // row are: a row that fails is refused with the same reason, never
      // written from what its build left.
      const meshDocument =
        request.rowId !== undefined
          ? await exact.exportConfigurationRow(document, request.rowId)
          : document;
      // F06, #2254, #2255: a configuration row's mesh file holds what its
      // own build does not hold back (`rowMeshBodies`), and its scope is
      // returned with the file.
      const row = request.allShownBodies
        ? await rowMeshBodies(exact, meshDocument)
        : null;
      const rowScope = row?.scope ?? null;
      const exportBodyIds = row ? row.bodyIds : request.bodyIds;
      const rowResult = rowScope
        ? {
            bodyCount: rowScope.written,
            scope: {
              heldOut: rowScope.heldOut,
              stale: rowScope.stale,
              note: rowScope.note
            }
          }
        : {};
      // #2463: the parts the user chose to write using the active
      // configuration, and the ones the kernel did.
      let substitutions: readonly RowSubstitution[] = [];
      const override = request.activeRowFor
        ? {
            activeRowFor: request.activeRowFor,
            onSubstituted: (parts: readonly RowSubstitution[]) => {
              substitutions = parts;
            }
          }
        : {};
      // #2825: the active row's mesh file reads its builds' failures as
      // STEP and IGES of it do, each pinned row's included, and says what
      // it holds and what they keep out of it.
      let activeScope: MeshExportScope | null = null;
      const reading = row
        ? {}
        : {
            failures: exportFailureReader,
            onScope: (scope: MeshExportScope) => {
              activeScope = scope;
            }
          };
      const scopeResult = () => {
        const read = activeScope;
        return read
          ? { bodyCount: read.bodyCount, scope: read.failures }
          : rowResult;
      };
      if (request.format !== 'stl') {
        const data = await exact.exportMesh(meshDocument, exportBodyIds, {
          ...override,
          ...reading,
          format: request.format,
          deflection: request.deflection ?? DEFAULT_EXPORT_DEFLECTION,
          ...(request.objMaterials
            ? { objMaterials: request.objMaterials }
            : {}),
          ...(request.units ? { units: request.units } : {}),
          ...(request.angularTolerance !== undefined
            ? { angularTolerance: request.angularTolerance }
            : {})
        });
        post(
          {
            type: 'export',
            ok: true,
            requestId: request.requestId,
            format: request.format,
            data,
            warnings: [],
            ...scopeResult(),
            ...(substitutions.length > 0 ? { substitutions } : {})
          },
          [data.buffer]
        );
        post(stateFor('ready', request, { stale: false }));
        return;
      }
      const text = await exact.exportStl(
        meshDocument,
        exportBodyIds,
        request.deflection,
        {
          ...override,
          ...reading,
          ...(request.units ? { units: request.units } : {}),
          ...(request.angularTolerance !== undefined
            ? { angularTolerance: request.angularTolerance }
            : {})
        }
      );
      const result: GeometryExportResult = {
        type: 'export',
        ok: true,
        requestId: request.requestId,
        format: request.format,
        text,
        warnings: [],
        ...scopeResult()
      };
      post(result);
      post(stateFor('ready', request, { stale: false }));
      return;
    }

    const contentKey = isGeometryEmpty(document)
      ? null
      : geometryContentKey(document);
    // Resolve the decision function before the first result-cache key too.
    // The module is already resident for every subsequent drag/idle echo.
    let exactForSync: ExactKernel | null = null;
    if (contentKey !== null) {
      if (exactKernelStatus !== 'ready')
        post(stateFor('loading-remus', request, { stale: true }));
      exactForSync = await loadExactKernel();
    }
    const resultKey =
      contentKey === null ? null : rebuildResultKey(request, contentKey);
    if (
      resultKey !== null &&
      request.type === 'sync' &&
      job.broadcastToken !== null
    )
      runningBroadcast = {
        token: job.broadcastToken,
        projectId: document.projectId,
        version: document.version,
        key: resultKey,
        persistSession: request.persistSession === true
      };
    const cachedDerived =
      resultKey === null
        ? emptyDerived(document)
        : await rebuildCache.get(resultKey, async () => {
            resultCacheHit = false;
            // 'failed' retries on the next load call, so it counts as a
            // loading state here too.
            if (exactKernelStatus !== 'ready') {
              post(stateFor('loading-remus', request, { stale: true }));
            }
            const exact = exactForSync;
            if (!exact) {
              throw exactKernelError instanceof Error
                ? exactKernelError
                : new Error('The exact Remus kernel failed to load.');
            }
            if (!broadcastGate.isCurrent(job.broadcastToken)) {
              throw new Error('Superseded geometry broadcast.');
            }
            // A reopened project's stored session, when this worker's
            // history kernel does not hold the project yet.
            const offersSession =
              request.type === 'sync' &&
              !request.requestId &&
              persistsLiveSession(document.projectId) &&
              !request.analysis &&
              !request.proposeCarry;
            if (offersSession) readiness.begin('session');
            const persistedSession = offersSession
              ? await kernelSessions.offer(exact, document, contentKey!)
              : undefined;
            if (offersSession) readiness.end('session');
            // Shown body by body only when the app asked; its packets are
            // tagged so the app can still hold them (`restore`).
            const progressiveRestore =
              persistedSession !== undefined &&
              request.type === 'sync' &&
              request.progressiveRestore === true;
            lastSessionRestore = undefined;
            post(stateFor('rebuilding', request, { stale: true }));
            // A superseded rebuild stops at the next feature boundary (a
            // running WASM call still completes); the adapter rejects typed
            // and commits nothing, and the gate below drops anything stale.
            const cancellation: BuildCancellationSignal = {
              isCancelled: () =>
                (job.requestId
                  ? cancelledRequests.has(job.requestId)
                  : false) || !broadcastGate.isCurrent(job.broadcastToken)
            };
            if (!request.requestId) {
              readiness.begin('build');
              readiness.begin('geometry');
            }
            const result = await exact.syncDocument(
              document,
              geometryProgress((progress) => {
                if (!broadcastGate.isCurrent(job.broadcastToken)) return;
                post({
                  ...stateFor('rebuilding', request, { stale: true }),
                  progress
                });
              }),
              request.requestId
                ? undefined
                : (projection) => {
                    if (!broadcastGate.isCurrent(job.broadcastToken)) return;
                    post({
                      type: 'projection',
                      projectId: document.projectId,
                      version: document.version,
                      derived: projection
                    });
                  },
              request.type === 'sync' ? request.analysis : undefined,
              {
                cancellation,
                onPatternMesh: ({ positions, indices, faceOffsets }) => {
                  // Dense replacements already prepare shading off-thread.
                  if (
                    indices.length / 3 <= BODY_PREPARATION_TRIANGLES &&
                    !cancellation.isCancelled()
                  )
                    post({
                      type: 'prepare-pattern-display',
                      projectId: document.projectId,
                      version: document.version,
                      requestId: request.requestId,
                      vertices: positions,
                      indices,
                      offsets: faceOffsets
                    });
                },
                ...(!request.requestId
                  ? {
                      onGeometryReady: (geometry: GeometryReadyState) => {
                        if (!broadcastGate.isCurrent(job.broadcastToken))
                          return;
                        readiness.end('geometry');
                        const encodingStartedMs = performance.now();
                        const packet = projectionSender.encode(
                          document.projectId,
                          geometry,
                          forceFull
                        );
                        forceFull = false;
                        packet.metrics = {
                          queueMs,
                          resultCacheHit: 0,
                          encodingMs: performance.now() - encodingStartedMs,
                          workerMs: performance.now() - workerStartedMs
                        };
                        post(
                          {
                            type: 'projection-delta',
                            projectId: document.projectId,
                            version: document.version,
                            ...(progressiveRestore ? { restore: true } : {}),
                            packet
                          },
                          projectionTransferables(packet)
                        );
                      }
                    }
                  : {}),
                yieldControl: geometryYield(),
                ...(request.type === 'sync' && request.lineageDemand
                  ? { lineageDemand: request.lineageDemand }
                  : {}),
                ...(request.type === 'sync' && request.proposeCarry
                  ? { proposeCarry: true }
                  : {}),
                ...(persistedSession ? { persistedSession } : {}),
                ...(progressiveRestore ? { progressiveRestore: true } : {}),
                ...(defersAnalysis(request) ? { deferAnalysis: true } : {})
              }
            );
            if (!request.requestId) readiness.end('build');
            if (persistedSession)
              kernelSessions.noteOutcome(
                document.projectId,
                contentKey!,
                lastSessionRestore
              );
            if (exact.hasTransientFailures(result)) {
              transientResults.add(result);
              transient = true;
            }
            // A carry proposal built a kernel state a plain build of the
            // same content would not (a carried selection), so mass
            // properties must not read it as that content's: they prepare
            // again from a plain build, as after a preview.
            if (request.type === 'sync' && request.proposeCarry) {
              lastExactSyncKey = null;
              lastExactSyncEpoch = null;
            } else {
              lastExactSyncKey = contentKey;
              lastExactSyncEpoch = exact.currentMassPropertiesEpoch();
            }
            return result;
          });
    const derived =
      contentKey === null
        ? cachedDerived
        : rebindSketchGeometryForContent(document, cachedDerived, contentKey);
    if (!broadcastGate.isCurrent(job.broadcastToken)) {
      return;
    }
    // How a one-off check's rebuild went, for the release trace and the
    // direct-edit log; a result served from the cache rebuilt nothing.
    const rebuild: ValidationRebuild | undefined =
      request.requestId &&
      rebuildMetrics.restoredFeatures !== undefined &&
      rebuildMetrics.replayedFeatures !== undefined
        ? {
            detail: {
              restored: rebuildMetrics.restoredFeatures,
              replayed: rebuildMetrics.replayedFeatures,
              total: document.featureOrder.length
            },
            ...(rebuildReplayReason ? { message: rebuildReplayReason } : {})
          }
        : undefined;
    const result: GeometrySyncResult = {
      type: 'sync',
      ok: true,
      projectId: document.projectId,
      version: document.version,
      ...(request.requestId ? { requestId: request.requestId } : {}),
      ...(transient ? { transient: true } : {}),
      ...(rebuild ? { rebuild } : {}),
      derived
    };
    if (request.requestId) {
      // The body buffers are shared with the result cache and the adapter's
      // retained measurements: transfer a copy, made here rather than on the
      // receiving main thread.
      const meshCopy = copyDerivedMeshBuffers(result.derived);
      const transfer = new Set(derivedMeshTransferables(meshCopy));
      const requestId = request.requestId;
      const retired = () =>
        cancelledRequests.has(requestId) ||
        !broadcastGate.isCurrent(job.broadcastToken);
      const prepared =
        request.type === 'sync' && request.prepareBodyId
          ? await prepareDisplay(
              meshCopy,
              request.prepareBodyId,
              transfer,
              retired
            )
          : undefined;
      if (retired()) return;
      const owned = {
        ...result,
        ...(prepared ? { prepared } : {}),
        ...(request.type === 'sync' &&
        (request.topologyEncoding === 'json-v1' ||
          request.topologyEncoding === 'json-v2' ||
          request.topologyEncoding === 'utf8-v1')
          ? topologyTransport.pack(meshCopy, request.topologyEncoding)
          : { derived: meshCopy })
      };
      post(owned, [...transfer]);
    } else {
      const encodingStartedMs = performance.now();
      const packet = projectionSender.encode(
        document.projectId,
        derived,
        forceFull
      );
      packet.metrics = {
        ...rebuildMetrics,
        queueMs,
        resultCacheHit: resultCacheHit ? 1 : 0,
        encodingMs: performance.now() - encodingStartedMs,
        workerMs: performance.now() - workerStartedMs
      };
      post(
        {
          type: 'projection-delta',
          projectId: document.projectId,
          version: document.version,
          ...(transient ? { transient: true } : {}),
          packet
        },
        projectionTransferables(packet)
      );
      if (transient && environmentRecovered) rerunLatestBroadcast();
      else {
        broadcastAwaitsEnvironment = transient;
        awaitingReason = TRANSIENT_STALL_REASON;
        if (transient) scheduleEnvironmentRetry();
      }
    }
    // The first complete live result hands over where its time went; a
    // superseded job's post is dropped, so it must not take the spans.
    const firstReadiness =
      !request.requestId &&
      !transient &&
      !readiness.done &&
      broadcastGate.isCurrent(job.broadcastToken)
        ? readiness.take()
        : undefined;
    post({
      ...stateFor('ready', request, { stale: transient }),
      ...(firstReadiness ? { readiness: firstReadiness } : {})
    });
    if (request.type === 'sync')
      noteDisplayRefinement(request, derived, job.broadcastToken);
    if (request.type === 'sync' && !request.requestId)
      notePendingAnalysis(request, derived, job.broadcastToken);
    else if (request.type === 'sync') holdAnalysisCompletion(document);
    // #3000: after the idle analysis it leaves is noted, which may yet
    // read what it waited on.
    if (!request.requestId) stallIfNothingRetries();
    // The live model at rest: persist its kernel session once idle, and
    // warm a restored kernel with this document, if the live policy allows
    // (`persistsLiveSession`; it may also allow it later). A draft waits for its
    // refinement, which schedules both; it, and a transient result, drop the
    // warm-up target so an older revision is never replayed in its place.
    if (request.type === 'sync') {
      if (
        !transient &&
        contentKey !== null &&
        exactForSync &&
        !hasDraftDisplay(cachedDerived) &&
        // A provisional result is captured once its analysis completed.
        !hasPendingAnalysis(cachedDerived)
      ) {
        const target = {
          exact: exactForSync,
          document,
          contentKey,
          lineageDemand: request.lineageDemand
        };
        if (!request.requestId) noteLiveCapturable(target);
        else if (!request.proposeCarry && !request.analysis)
          checkedCapturable = { requestId: request.requestId, target };
      } else if (!request.requestId) {
        liveCapturable = null;
        kernelSessions.dropWarmup();
      }
    }
  } catch (error) {
    if (!broadcastGate.isCurrent(job.broadcastToken)) {
      return;
    }
    // Cancelled while running: the caller already dropped its promise and
    // the job that superseded it reports its own state, so a typed
    // cancellation is not a failure to surface.
    if (
      job.requestId &&
      cancelledRequests.has(job.requestId) &&
      (error as { category?: unknown } | null)?.category === 'cancelled'
    ) {
      return;
    }
    const message = errorMessage(error);
    // A refusal keeps its code across the boundary; see `workerRefusal.ts`.
    const refusal = workerRefusalOf(error);
    if (request.type === 'preview-geometry') {
      post({
        type: 'preview-geometry',
        ok: false,
        requestId: request.requestId,
        error: message,
        ...(refusal ? { refusal } : {})
      });
    } else if (request.type === 'export') {
      const result: GeometryExportResult = {
        type: 'export',
        ok: false,
        requestId: request.requestId,
        format: request.format,
        error: message
      };
      const substitutable = substitutableOf(error);
      if (substitutable.length > 0) result.substitutable = substitutable;
      post(result);
    } else if (request.type === 'mass-properties') {
      post({
        type: 'mass-properties',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'exact-export-plan') {
      post({
        type: 'exact-export-plan',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'export-bodies') {
      post({
        type: 'export-bodies',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'draw-row') {
      post({
        type: 'draw-row',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'sheet-metal-fold') {
      post({
        type: 'sheet-metal-fold',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'mesh-quality') {
      post({
        type: 'mesh-quality',
        ok: false,
        requestId: request.requestId,
        error: message,
        ...((error as { exportRefusal?: unknown } | null)?.exportRefusal ===
        true
          ? { exportRefusal: true as const }
          : {})
      });
    } else if (request.type === 'drawing-tessellation') {
      post({
        type: 'drawing-tessellation',
        ok: false,
        requestId: request.requestId,
        error: message,
        ...((error as { missed?: unknown } | null)?.missed === true
          ? { missed: true as const }
          : {})
      });
    } else if (request.type === 'section') {
      post({
        type: 'section',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'section-boundary') {
      post({
        type: 'section-boundary',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'solve-sketch') {
      post({
        type: 'solve-sketch',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'sketch-entity-freedom') {
      post({
        type: 'sketch-entity-freedom',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'assembly-interference') {
      post({
        type: 'assembly-interference',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'assembly-interference-sweep') {
      post({
        type: 'assembly-interference-sweep',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'surface-analysis') {
      post({
        type: 'surface-analysis',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'sketch-2d-op') {
      post({
        type: 'sketch-2d-op',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'recognize-imported-face') {
      post({
        type: 'recognize-imported-face',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'read-imported-feature') {
      post({
        type: 'read-imported-feature',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else if (request.type === 'sheet-metal-flat-pattern') {
      post({
        type: 'sheet-metal-flat-pattern',
        ok: false,
        requestId: request.requestId,
        error: message
      });
    } else {
      const result: GeometrySyncResult = {
        type: 'sync',
        ok: false,
        projectId: document.projectId,
        version: document.version,
        ...(request.requestId ? { requestId: request.requestId } : {}),
        error: message,
        ...(refusal ? { refusal } : {})
      };
      post(result);
    }
    post(stateFor('failed', request, { stale: true, error: message }));
    // A translator chunk can fail before a rebuild returns any transient
    // projection. Keep that live document recoverable without treating a
    // source parse or ordinary modeling refusal as an environmental miss.
    if (
      !job.requestId &&
      (error as { category?: unknown } | null)?.category === 'environment-load'
    ) {
      if (environmentRecovered) rerunLatestBroadcast();
      else {
        broadcastAwaitsEnvironment = true;
        awaitingReason = liveFailureStallReason(message);
        scheduleEnvironmentRetry();
        stallIfNothingRetries();
      }
    } else if (!job.requestId && request.type === 'sync') {
      // #3000: nothing re-runs any other failed broadcast (a kernel chunk
      // a deploy removed, a refusal): only an edit or a reload.
      postLiveStalled(request.document, liveFailureStallReason(message));
    }
  } finally {
    if (runningBroadcast?.token === job.broadcastToken) runningBroadcast = null;
    if (finishProfile) {
      const profile = finishProfile();
      profile.stages.workerPost = { calls: postCalls, ms: postMs };
      profile.stages.workerQueue = { calls: 1, ms: queueMs };
      post({
        type: 'direct-edit-profile',
        operation: request.type,
        ...(job.requestId ? { requestId: job.requestId } : {}),
        profile
      });
    }
    // A cancel that raced a job already running leaves its entry behind;
    // sweep it so the set cannot grow across a long session.
    if (job.requestId) {
      cancelledRequests.delete(job.requestId);
    }
    // A drag's frames say a gesture is under way: no idle work behind them.
    // #3000: except the idle analysis an awaiting broadcast's stall waits
    // on, armed past the gesture's hold, so the stall is said or the model
    // recovers once the drag goes quiet, even if it never says it ended.
    if (
      request.type !== 'preview-geometry' ||
      (broadcastAwaitsEnvironment && nextAnalysisCompletion() !== null)
    )
      armDisplayRefinement();
  }
}

function hasDraftDisplay(derived: ProjectDocument['derived']): boolean {
  return Object.values(derived.bodyRepresentations).some(
    (body) => body.displayQuality === 'draft'
  );
}

function hasPendingAnalysis(derived: ProjectDocument['derived']): boolean {
  return Object.values(derived.bodyRepresentations).some(
    (body) => body.analysis === 'pending'
  );
}

/**
 * A result that drew a released edit's body with its draft display mesh
 * (see `exact-display-refinement.ts`), still waiting for its full-quality
 * display.
 */
interface PendingDisplayRefinement {
  sync: Extract<GeometryWorkerRequest, { type: 'sync' }>;
  broadcastToken: number | null;
  projectId: ProjectId;
  contentKey: string;
  /**
   * Whether the main thread shows it: a broadcast's result always, a checked
   * release's once the main thread adopts it (`live-content`). Only a live
   * draft is refined; re-syncing anything else would rewind the history
   * kernel away from what is on screen.
   */
  live: boolean;
  /** A broadcast or the exact checked request that was committed. */
  captureWhenRefined: boolean;
  /** Not before then: a different checked result awaits its adoption. */
  heldUntilMs: number;
  /** Refinements that failed other than by cancellation; one retry. */
  failures: number;
}

/**
 * Drafts waiting for refinement, newest first: at most the live one and a
 * newer release not adopted yet. Whatever the main thread reports live
 * (`live-content`, a broadcast) keeps only the draft of that content; a
 * broadcast's own result, never a draft, settles them all.
 *
 * Refinement is idle work. It is queued only once the worker has been idle
 * for {@link DISPLAY_REFINEMENT_IDLE_MS} and no drag is under way, never as
 * a broadcast (the live state stays ready), and any new request cancels it
 * at the next build boundary; it then waits for the next idle moment. The
 * release it refines was accepted already, so nothing the user does next
 * waits behind it.
 */
let pendingDisplayRefinements: PendingDisplayRefinement[] = [];
const DISPLAY_REFINEMENT_IDLE_MS = 100;
/**
 * How long a completed checked sync of other content holds a live draft's
 * refinement back: the main thread adopts a release within a frame or two,
 * and that adoption retires the draft. Anything else (a copy, an analysis)
 * is never adopted, and the draft is refined once the hold lapses.
 */
const DISPLAY_REFINEMENT_ADOPTION_HOLD_MS = 1_000;
/**
 * How long after its last frame a drag still holds refinement back. A
 * released or cancelled cylinder drag says it ended; a cancelled face drag
 * does not, so the hold lapses on its own.
 */
const DISPLAY_REFINEMENT_GESTURE_HOLD_MS = 1_000;
let displayRefinementTimer: ReturnType<typeof setTimeout> | undefined;
/** When the drag under way last sent a frame; null once it has ended. */
let previewGestureFrameAtMs: number | null = null;
/** Counts work requests, so idle work can tell it has been overtaken. */
let workRequestSerial = 0;

function noteDisplayRefinement(
  sync: Extract<GeometryWorkerRequest, { type: 'sync' }>,
  derived: ProjectDocument['derived'],
  broadcastToken: number | null
): void {
  const projectId = sync.document.projectId;
  if (hasDraftDisplay(derived)) {
    const contentKey = geometryContentKey(sync.document);
    pendingDisplayRefinements = [
      {
        sync,
        broadcastToken,
        projectId,
        contentKey,
        live: !sync.requestId,
        captureWhenRefined: !sync.requestId,
        heldUntilMs: 0,
        failures: 0
      },
      ...pendingDisplayRefinements.filter(
        (entry) =>
          entry.live &&
          !(entry.projectId === projectId && entry.contentKey === contentKey)
      )
    ].slice(0, 2);
  } else if (!sync.requestId) {
    // A broadcast's build is never a draft: the adapter refined the measured
    // body, or the document moved on.
    pendingDisplayRefinements = [];
  } else if (pendingDisplayRefinements.length > 0) {
    // A checked result of other content may be adopted next, which would
    // retire every draft here; refining one now would rewind the history
    // kernel away from it.
    const contentKey = geometryContentKey(sync.document);
    const heldUntilMs = performance.now() + DISPLAY_REFINEMENT_ADOPTION_HOLD_MS;
    for (const entry of pendingDisplayRefinements)
      if (entry.projectId !== projectId || entry.contentKey !== contentKey)
        entry.heldUntilMs = heldUntilMs;
  }
}

/** The main thread shows this content now (null: nothing). */
function noteLiveContent(
  live: { projectId: ProjectId; contentKey: string; requestId?: string } | null
): void {
  pendingDisplayRefinements = pendingDisplayRefinements.filter((entry) => {
    const current =
      live !== null &&
      entry.projectId === live.projectId &&
      entry.contentKey === live.contentKey;
    if (current) {
      entry.live = true;
      entry.captureWhenRefined =
        !entry.sync.requestId || entry.sync.requestId === live.requestId;
      entry.heldUntilMs = 0;
    }
    return current;
  });
}

function nextDisplayRefinement(): PendingDisplayRefinement | undefined {
  return pendingDisplayRefinements.find((entry) => entry.live);
}

function armDisplayRefinement(): void {
  const pending = nextDisplayRefinement();
  const analysis = pending ? null : nextAnalysisCompletion();
  if ((!pending && !analysis) || displayRefinementTimer !== undefined) return;
  const now = performance.now();
  const delay = Math.max(
    DISPLAY_REFINEMENT_IDLE_MS,
    (pending?.heldUntilMs ?? analysis?.heldUntilMs ?? 0) - now,
    previewGestureFrameAtMs === null
      ? 0
      : previewGestureFrameAtMs + DISPLAY_REFINEMENT_GESTURE_HOLD_MS - now
  );
  const serial = workRequestSerial;
  displayRefinementTimer = setTimeout(() => {
    displayRefinementTimer = undefined;
    // Overtaken: the job that just arrived re-arms when it finishes.
    if (serial !== workRequestSerial) return;
    const next = nextDisplayRefinement();
    // A draft display is refined first: its refinement is a complete sync,
    // which completes any pending analysis on the way.
    if (!next) {
      const analysis = nextAnalysisCompletion();
      if (!analysis) return;
      const at = performance.now();
      if (
        analysis.heldUntilMs > at ||
        (previewGestureFrameAtMs !== null &&
          previewGestureFrameAtMs + DISPLAY_REFINEMENT_GESTURE_HOLD_MS > at)
      ) {
        armDisplayRefinement();
        return;
      }
      enqueueAnalysisCompletion();
      return;
    }
    if (!broadcastGate.isCurrent(next.broadcastToken)) {
      pendingDisplayRefinements = pendingDisplayRefinements.filter(
        (entry) => entry !== next
      );
      armDisplayRefinement();
      return;
    }
    const at = performance.now();
    if (
      next.heldUntilMs > at ||
      (previewGestureFrameAtMs !== null &&
        previewGestureFrameAtMs + DISPLAY_REFINEMENT_GESTURE_HOLD_MS > at)
    ) {
      armDisplayRefinement();
      return;
    }
    previewGestureFrameAtMs = null;
    const requestId = `refine-display:${crypto.randomUUID()}`;
    queue.enqueue({
      request: {
        type: 'refine-committed-display',
        document: next.sync.document,
        requestId,
        sync: next.sync
      },
      requestId,
      queuedAtMs: performance.now(),
      broadcastToken: null
    });
  }, delay);
}

/**
 * Runs one refinement. Resolves whether to arm the next idle moment: not
 * after a cancellation nothing new caused (the draft was retired), since
 * that would only spin.
 */
async function refineCommittedDisplay(
  request: Extract<GeometryWorkerRequest, { type: 'refine-committed-display' }>
): Promise<boolean> {
  const pending = pendingDisplayRefinements.find(
    (entry) => entry.sync === request.sync
  );
  if (!pending?.live) return true;
  const exact = exactKernelStatus === 'ready' ? await exactKernelPromise : null;
  if (!exact) return false;
  const { sync } = request;
  const document = sync.document;
  const contentKey = pending.contentKey;
  const serial = workRequestSerial;
  const retired = () => !pendingDisplayRefinements.includes(pending);
  try {
    const refined = await rebuildCache.get(
      rebuildResultKey(sync, contentKey),
      async () => {
        const result = await exact.syncDocument(
          document,
          undefined,
          undefined,
          sync.analysis,
          {
            cancellation: {
              isCancelled: () =>
                serial !== workRequestSerial ||
                retired() ||
                !broadcastGate.isCurrent(pending.broadcastToken)
            },
            yieldControl: geometryYield(),
            displayRefinement: true,
            ...(sync.lineageDemand
              ? { lineageDemand: sync.lineageDemand }
              : {}),
            ...(sync.proposeCarry ? { proposeCarry: true } : {})
          }
        );
        if (exact.hasTransientFailures(result)) transientResults.add(result);
        // The same bookkeeping as the sync it refines.
        if (sync.proposeCarry) {
          lastExactSyncKey = null;
          lastExactSyncEpoch = null;
        } else {
          lastExactSyncKey = contentKey;
          lastExactSyncEpoch = exact.currentMassPropertiesEpoch();
        }
        return result;
      }
    );
    if (retired()) return true;
    const remove = () => {
      pendingDisplayRefinements = pendingDisplayRefinements.filter(
        (entry) => entry !== pending
      );
    };
    if (
      hasDraftDisplay(refined) ||
      !broadcastGate.isCurrent(pending.broadcastToken)
    ) {
      remove();
      return true;
    }
    // Body buffers are shared with the result cache and the adapter's
    // retained measurements (see `cloneDerivedSharingBodyGeometry`):
    // transfer a copy, never them.
    const derived = structuredClone(
      rebindSketchGeometryForContent(document, refined, contentKey)
    );
    const transfer = new Set(derivedMeshTransferables(derived));
    const prepared = sync.prepareBodyId
      ? await prepareDisplay(
          derived,
          sync.prepareBodyId,
          transfer,
          () => retired() || !broadcastGate.isCurrent(pending.broadcastToken)
        )
      : undefined;
    if (retired()) return true;
    remove();
    if (!broadcastGate.isCurrent(pending.broadcastToken)) return true;
    self.postMessage(
      {
        type: 'display-refined',
        ...(prepared ? { prepared } : {}),
        projectId: document.projectId,
        version: document.version,
        contentKey,
        derived
      } satisfies GeometryWorkerResult,
      { transfer: [...transfer] }
    );
    if (
      pending.captureWhenRefined &&
      !sync.analysis &&
      !sync.proposeCarry &&
      !transientResults.has(refined)
    )
      noteLiveCapturable({
        exact,
        document,
        contentKey,
        lineageDemand: sync.lineageDemand
      });
    return true;
  } catch (error) {
    if ((error as { category?: unknown } | null)?.category === 'cancelled')
      // Overtaken: retried at the next idle moment.
      return serial !== workRequestSerial;
    // A refinement is never a modelling refusal. A failed one is retried
    // once, which after a dropped history cache is a full rebuild, so a
    // draft never stays on screen for want of a second attempt.
    pending.failures += 1;
    if (pending.failures > 1) {
      pendingDisplayRefinements = pendingDisplayRefinements.filter(
        (entry) => entry !== pending
      );
      // #3000: the draft on screen is never refined now; said, so what
      // waits for the full-quality model (Draw) stops waiting.
      if (pending.live && broadcastGate.isCurrent(pending.broadcastToken))
        postLiveStalled(
          document,
          `The model’s full-quality display could not be built: ${sentence(errorMessage(error))} Edit the model or reload the page to try again.`,
          contentKey
        );
    }
    return true;
  }
}

/**
 * W01 S3: the live broadcast published imported bodies before their
 * analysis (exact volume, imported-feature recognition, the opening and
 * planar distance proofs); this runs it as idle work, like a draft's
 * refinement. Each run is a sync of the same live document with
 * {@link ANALYSIS_COMPLETION_BUDGET_MS} of analysis, demanded bodies first;
 * its result is published as the next live projection (only the analysed
 * bodies' metadata and topology change, never their meshes), and the next
 * idle moment continues until nothing is pending. Any new request cancels a
 * run between analysis jobs; the adapter keeps every finished job, so the
 * next run, or the request itself if it needs the analysis, resumes there.
 * A new broadcast, a closed project or another project retires it.
 */
interface PendingAnalysisCompletion {
  sync: Extract<GeometryWorkerRequest, { type: 'sync' }>;
  liveVersion: number;
  broadcastToken: number | null;
  contentKey: string;
  /** Bodies something on screen asked for, analysed first. */
  demanded: BodyId[];
  /**
   * Not before then: a checked result of other content may be adopted
   * next, and a run now would rewind the history kernel away from it.
   */
  heldUntilMs: number;
  /** Non-cancellation failures since the current round of attempts began. */
  failures: number;
  /** Rounds parked so far; a demand reopens at most `MAX_ANALYSIS_ROUNDS`. */
  parkedRounds: number;
}
let pendingAnalysisCompletion: PendingAnalysisCompletion | null = null;
/** Analysis per idle run before its progress is published. */
const ANALYSIS_COMPLETION_BUDGET_MS = 1_500;
const MAX_IDLE_ANALYSIS_FAILURES = 2;
/**
 * Rounds of attempts one content's analysis gets in all. An Inspector
 * demands again after every presentation edit (each is a new version of
 * the same content), and a demand reopens a parked round: without a cap a
 * persistently failing analysis reran twice per drawing or rename edit.
 * New content starts again.
 */
const MAX_ANALYSIS_ROUNDS = 3;
/** Counts demands, so a run without the newest demand stops for it. */
let analysisDemandSerial = 0;

function notePendingAnalysis(
  sync: Extract<GeometryWorkerRequest, { type: 'sync' }>,
  derived: ProjectDocument['derived'],
  broadcastToken: number | null
): void {
  if (!hasPendingAnalysis(derived)) {
    pendingAnalysisCompletion = null;
    return;
  }
  const previous = pendingAnalysisCompletion;
  pendingAnalysisCompletion = {
    sync,
    liveVersion: sync.document.version,
    broadcastToken,
    contentKey: geometryContentKey(sync.document),
    // A demand for this document that reached the worker first still holds.
    demanded:
      previous?.sync.document.projectId === sync.document.projectId
        ? previous.demanded.filter(
            (bodyId) => derived.bodyRepresentations[bodyId] !== undefined
          )
        : [],
    heldUntilMs: 0,
    failures: 0,
    parkedRounds: 0
  };
}

/**
 * A checked sync completed: other content may be adopted next (or be
 * adopted already, `live-content`), so the analysis of this content waits
 * as a draft's refinement does. The same content just had its analysis
 * completed by that sync, which is what the next run then publishes.
 */
function holdAnalysisCompletion(document: ProjectDocument): void {
  const pending = pendingAnalysisCompletion;
  if (
    pending &&
    (pending.sync.document.projectId !== document.projectId ||
      pending.contentKey !== geometryContentKey(document))
  )
    pending.heldUntilMs =
      performance.now() + DISPLAY_REFINEMENT_ADOPTION_HOLD_MS;
}

function analysisForLiveBroadcast(): PendingAnalysisCompletion | null {
  const pending = pendingAnalysisCompletion;
  if (pending && !broadcastGate.isCurrent(pending.broadcastToken)) {
    pendingAnalysisCompletion = null;
    return null;
  }
  return pending;
}

function nextAnalysisCompletion(): PendingAnalysisCompletion | null {
  const pending = analysisForLiveBroadcast();
  return pending && pending.failures < MAX_IDLE_ANALYSIS_FAILURES
    ? pending
    : null;
}

function enqueueAnalysisCompletion(): void {
  const pending = nextAnalysisCompletion();
  if (!pending) return;
  const requestId = `complete-analysis:${crypto.randomUUID()}`;
  queue.enqueue({
    request: {
      type: 'complete-analysis',
      serial: workRequestSerial,
      document: pending.sync.document,
      requestId,
      sync: pending.sync
    },
    requestId,
    queuedAtMs: performance.now(),
    broadcastToken: null,
    background: true
  });
}

function noteAnalysisDemand(
  demand: Extract<GeometryWorkerRequest, { type: 'analysis-demand' }>
): void {
  const pending = analysisForLiveBroadcast();
  if (
    !pending ||
    pending.sync.document.projectId !== demand.projectId ||
    pending.liveVersion !== demand.version
  )
    return;
  const parked = pending.failures >= MAX_IDLE_ANALYSIS_FAILURES;
  // Its last round is spent: this content's analysis is not run again.
  if (parked && pending.parkedRounds >= MAX_ANALYSIS_ROUNDS) return;
  const retry = parked;
  const prioritized = retry
    ? demand.bodyIds
    : demand.bodyIds.filter((bodyId) => !pending.demanded.includes(bodyId));
  if (prioritized.length === 0) return;
  pending.demanded = [...new Set([...prioritized, ...pending.demanded])];
  if (retry) {
    pending.failures = 0;
    // #3000: the idle run reopened may read what the broadcast waited on.
    takeBackLiveStall();
  }
  // A run under way stops at its next analysis job and the next one starts
  // with these bodies.
  analysisDemandSerial += 1;
  armDisplayRefinement();
}

/**
 * Runs one budget of pending analysis. Resolves whether to arm the next
 * idle moment.
 */
async function completePendingAnalysis(
  request: Extract<GeometryWorkerRequest, { type: 'complete-analysis' }>
): Promise<boolean> {
  const pending = nextAnalysisCompletion();
  if (
    !pending ||
    pending.sync !== request.sync ||
    request.serial !== workRequestSerial
  )
    return true;
  const exact = exactKernelStatus === 'ready' ? await exactKernelPromise : null;
  if (!exact) return false;
  const { sync } = request;
  const input = { ...sync.document, version: pending.liveVersion };
  const serial = workRequestSerial;
  const demandSerial = analysisDemandSerial;
  const retired = () =>
    pendingAnalysisCompletion !== pending ||
    !broadcastGate.isCurrent(pending.broadcastToken);
  try {
    const result = await exact.syncDocument(
      input,
      undefined,
      undefined,
      undefined,
      {
        cancellation: {
          isCancelled: () =>
            serial !== workRequestSerial ||
            demandSerial !== analysisDemandSerial ||
            retired()
        },
        yieldControl: geometryYield(),
        deferAnalysis: true,
        analyzeFirst: pending.demanded,
        analysisBudgetMs: ANALYSIS_COMPLETION_BUDGET_MS,
        ...(sync.lineageDemand ? { lineageDemand: sync.lineageDemand } : {})
      }
    );
    if (retired()) return true;
    const document =
      input.version === pending.liveVersion
        ? input
        : { ...input, version: pending.liveVersion };
    const transient = exact.hasTransientFailures(result);
    if (transient) transientResults.add(result);
    // #3000: the idle run read what the broadcast's own build waited on:
    // the broadcast runs again (its analysis with it), so the live model
    // reads complete (a ready state, not only a projection) rather than
    // waiting on a retry that may never come.
    if (!transient && broadcastAwaitsEnvironment) {
      rerunLatestBroadcast();
      return true;
    }
    lastExactSyncKey = pending.contentKey;
    lastExactSyncEpoch = exact.currentMassPropertiesEpoch();
    const stillPending = hasPendingAnalysis(result);
    const remainingDemands = pending.demanded.filter(
      (bodyId) => result.bodyRepresentations[bodyId]?.analysis === 'pending'
    );
    // Large streams cannot send a delta without retaining another mesh base.
    // Publish their final result, and immediately surface any demanded body.
    if (
      stillPending &&
      projectionSender.requiresFullFrame &&
      remainingDemands.length === pending.demanded.length
    )
      return true;
    const derived = rebindSketchGeometryForContent(
      document,
      result,
      pending.contentKey
    );
    // The live projection's next publication: the receiver keeps every
    // unchanged mesh it already holds.
    const encodingStartedMs = performance.now();
    const packet = projectionSender.encode(document.projectId, derived);
    packet.metrics = {
      queueMs: 0,
      resultCacheHit: 0,
      encodingMs: performance.now() - encodingStartedMs,
      workerMs: 0
    };
    self.postMessage(
      {
        type: 'projection-delta',
        projectId: document.projectId,
        version: document.version,
        analysisCompletion: true,
        ...(transient ? { transient: true } : {}),
        packet
      } satisfies GeometryWorkerResult,
      { transfer: projectionTransferables(packet) }
    );
    if (stillPending) {
      pending.demanded = remainingDemands;
      return true;
    }
    pendingAnalysisCompletion = null;
    // Complete now: the live model may be captured and warmed, as after
    // any complete broadcast.
    if (!transient && !sync.proposeCarry)
      noteLiveCapturable({
        exact,
        document,
        contentKey: pending.contentKey,
        lineageDemand: sync.lineageDemand
      });
    return true;
  } catch (error) {
    if ((error as { category?: unknown } | null)?.category === 'cancelled')
      // Overtaken or re-ordered: resumed at the next idle moment.
      return (
        serial !== workRequestSerial || demandSerial !== analysisDemandSerial
      );
    // A failure here is outside edit validation. Allow one automatic retry,
    // then park this broadcast's analysis until another explicit demand.
    pending.failures += 1;
    if (pending.failures < MAX_IDLE_ANALYSIS_FAILURES) return true;
    pending.parkedRounds += 1;
    return false;
  }
}

const messageBarrier = new MessageBarrier((message) =>
  self.postMessage(message)
);
const queue = new GeometryWorkerQueue<GeometryWorkerJob>(execute, () =>
  messageBarrier.wait()
);
let refinementGeneration = 0;
let refinementTimer: ReturnType<typeof setTimeout> | undefined;
let refinedPreviewKey: string | undefined;
function previewRefinementKey(document: ProjectDocument): string {
  // Candidate feature IDs can be regenerated on every pointer frame. The
  // source history identifies the gesture; warming unchanged faces once is
  // enough, and repeated synchronous warm-ups would stall the next pointer.
  return `${document.projectId}:${document.featureOrder.slice(0, -1).join(',')}`;
}

self.onmessage = (
  event: MessageEvent<GeometryWorkerRequest | MessageBarrierMessage>
) => {
  // Not input: the main thread's echo of a read barrier (#2974).
  if (event.data.type === 'message-barrier') {
    messageBarrier.settle(event.data.id);
    return;
  }
  readiness.end('waiting');
  // Not input: preparing the kernel must not cancel a queued warm-up.
  if (event.data.type === 'prepare-kernel') {
    void loadExactKernel();
    return;
  }
  // With no new geometry to build, let idle work follow the live revision.
  if (event.data.type === 'live-content') {
    const live = event.data;
    noteLiveContent(live);
    // A checked result adopted without a broadcast: the broadcast's own
    // result is no longer what is live.
    if (
      liveCapturable?.contentKey !== live.contentKey ||
      liveCapturable.document.projectId !== live.projectId
    )
      liveCapturable = null;
    else if (
      live.version !== undefined &&
      liveCapturable.document.version !== live.version
    )
      noteLiveCapturable({
        ...liveCapturable,
        document: { ...liveCapturable.document, version: live.version }
      });
    // Nor is the analysis of other content still worth running.
    const pending = pendingAnalysisCompletion;
    if (pending) {
      if (
        pending.sync.document.projectId !== live.projectId ||
        pending.contentKey !== live.contentKey
      )
        pendingAnalysisCompletion = null;
      else if (live.version !== undefined) pending.liveVersion = live.version;
    }
    if (live.requestId !== undefined) {
      const checked = checkedCapturable;
      checkedCapturable = null;
      if (
        checked &&
        checked.requestId === live.requestId &&
        checked.target.document.projectId === live.projectId &&
        checked.target.contentKey === live.contentKey
      )
        noteLiveCapturable(checked.target);
    }
    armDisplayRefinement();
    return;
  }
  // Nor a demand for analysis already scheduled as idle work.
  if (event.data.type === 'analysis-demand') {
    noteAnalysisDemand(event.data);
    return;
  }
  // Nor is a change of the persistence policy alone: it rebuilds nothing.
  if (event.data.type === 'session-policy') {
    const { projectId, persistSession } = event.data;
    if (
      liveSessionPolicy?.projectId === projectId &&
      liveSessionPolicy.persist === persistSession
    )
      return;
    if (!persistSession || liveSessionPolicy?.projectId !== projectId)
      kernelSessions.forget();
    liveSessionPolicy = { projectId, persist: persistSession };
    // Capture only when persisting; the warm-up `forget` dropped returns.
    if (liveCapturable && liveCapturable.document.projectId === projectId)
      noteLiveCapturable(liveCapturable);
    return;
  }
  // Any newer input cancels a queued warm-up. A synchronous WASM tessellation
  // already running completes; never accumulate obsolete warm-up frames.
  clearTimeout(refinementTimer);
  refinementTimer = undefined;
  refinementGeneration++;
  // Unpack before anything reads the document: every consumer past this point
  // — the rebuild, the cache key, the history digest — expects plain arrays.
  const request = unpackWorkerRequest(event.data);
  checkedCapturable = null;
  // Idle work yields to anything that asks for the worker.
  workRequestSerial += 1;
  clearTimeout(displayRefinementTimer);
  displayRefinementTimer = undefined;
  if (request.type === 'cancel') {
    if (request.requestId !== undefined) {
      // A cancel that arrives after its job finished has nothing to stop:
      // kept, it would stay in the set for the rest of the session.
      if (queue.holds(request.requestId))
        cancelledRequests.add(request.requestId);
    } else {
      clearEnvironmentRetry();
      latestBroadcast = null;
      broadcastAwaitsEnvironment = environmentRecovered = false;
      broadcastGate.issue(true);
      // Nothing is live: no draft is left to refine, no analysis to run.
      noteLiveContent(null);
      pendingAnalysisCompletion = null;
      // Normal close can finish a pending snapshot of the live result.
      // A deletion still wins in the store's retirement transaction.
      const closing = request.saveSessionFor;
      if (
        closing &&
        persistsLiveSession(closing) &&
        liveCapturable?.document.projectId === closing
      )
        kernelSessions.close(closing, liveCapturable.contentKey);
      else kernelSessions.forget();
      liveSessionPolicy = null;
      liveCapturable = null;
    }
    // Idle again unless a drag is under way, which holds refinement back
    // until it ends or goes quiet.
    armDisplayRefinement();
    return;
  }
  if (request.type === 'preview-geometry')
    previewGestureFrameAtMs = performance.now();
  else if (request.type === 'sync' || request.type === 'release-edit-preview')
    previewGestureFrameAtMs = null;
  const isBroadcast = request.type === 'sync' && !request.requestId;
  // A live document that is not the user's own local project (a shared
  // link's model, a collaborator's): nothing scheduled for an earlier one
  // may write, and nothing of this one is captured.
  if (isBroadcast) {
    if (request.persistSession !== true) kernelSessions.forget();
    // Another project's capture or warm-up still waiting for idle is
    // dropped: it would otherwise run, and write, after the switch.
    else kernelSessions.retain(request.document.projectId);
    // Its own result is what a later `session-policy` would capture.
    liveCapturable = null;
    liveSessionPolicy = {
      projectId: request.document.projectId,
      persist: request.persistSession === true
    };
  }
  // A broadcast is what the main thread shows next: only a draft of that
  // content is still worth refining.
  if (isBroadcast && pendingDisplayRefinements.length > 0)
    noteLiveContent({
      projectId: request.document.projectId,
      contentKey: geometryContentKey(request.document)
    });
  if (isBroadcast && joinsRunningBroadcast(request)) {
    // The running build answers this request; its retry bookkeeping stays
    // with it, and a retry re-runs the newest (equivalent) request.
    latestBroadcast = request;
    // Session-local diagnostic beside the host's `[geometry rebuild]` lines;
    // identifiers only, no document contents.
    console.debug(
      '[geometry broadcast]',
      JSON.stringify({
        projectId: request.document.projectId,
        version: request.document.version,
        joinedRunningRebuild: true
      })
    );
    return;
  }
  if (isBroadcast) {
    clearEnvironmentRetry();
    environmentRetry = 0;
    liveStallSaid = false;
    broadcastAwaitsEnvironment = environmentRecovered = false;
    latestBroadcast = request;
  }
  queue.enqueue({
    request,
    refinementGeneration,
    queuedAtMs: performance.now(),
    ...(request.requestId ? { requestId: request.requestId } : {}),
    // Behind everything else, and only once the messages already sent
    // have been read (`GeometryWorkerQueue`).
    ...((request.type === 'solve-sketch' ||
      request.type === 'preview-geometry' ||
      request.type === 'draw-row') &&
    request.background === true
      ? { background: true }
      : {}),
    broadcastToken: broadcastGate.issue(isBroadcast)
  });
};

export {};
