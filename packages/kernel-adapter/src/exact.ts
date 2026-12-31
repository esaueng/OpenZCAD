import {
  beginPatternMeshBuild,
  type PatternMeshSink,
  pendingMesh,
  takePatternMesh,
  resetPatternMesh,
  releasePatternMesh
} from './point-pattern-mesh';
import { clearPatternCutPrefix } from './exact-pattern-cut-prefix';
import { PatternOverlapWorkers } from './pattern-overlap-workers';
import { clearCheckedHoleCuts } from './exact-point-hole-cuts';
import {
  AxialExtentTracker,
  MIN_AXIAL_HISTORY_FEATURES,
  axialRootKey,
  axialCertificateBytes,
  resizeAxialPrefix,
  type AxialExtentCertificate
} from './exact-axial-extent';
import { CooperativeWork } from './cooperative-work';
import {
  cloneIdleLineageView,
  currentIdleLineageView,
  idleLineageViewBytes,
  supportsIdleLineageView,
  type IdleLineageView
} from './exact-idle-lineage-view';
import type {
  AssemblyComponent,
  EditAnalysisRequest,
  FeatureWarning,
  SketchProjectionState
} from '@openzcad/shared';
import {
  assertStepImportBodyBudget,
  buildRecordIsClean,
  modelPmiName,
  solveAssembly,
  splitOtherBodyIds,
  STEP_STRUCTURE_IMPORT_ID_KEY,
  STEP_STRUCTURE_REFUSAL_KEY,
  transformStampBodyIds,
  transformToMatrix4
} from '@openzcad/shared';
import { projectShapeMesh } from './exact-display-projection';
import {
  beginDirectEditProfile,
  profileDirectEditStage
} from './direct-edit-profile';
export type { DirectEditProfile } from './direct-edit-profile';

/** Capture actual WASM calls and adapter stages for a worker performance probe. */
export function profileDirectEdits() {
  return beginDirectEditProfile(RemusKernel.prototype);
}
import { projectReferenceMesh } from './mesh-reference';
import {
  drawingTessellationOfShape,
  MAX_DRAWING_TESSELLATION_BYTES,
  type DrawingBodyTessellation
} from './exact-drawing-tessellation';
export type { DrawingBodyTessellation } from './exact-drawing-tessellation';
import {
  drawingSectionOfShape,
  DrawingSectionMissError,
  type DrawingSectionBody,
  type DrawingSectionPlane
} from './exact-drawing-section';
export type {
  DrawingSectionBody,
  DrawingSectionPlane
} from './exact-drawing-section';
import { recognizePlanarEmboss } from './planar-emboss';
import {
  rebuildReporter,
  type RebuildProgress,
  type RebuildProgressListener
} from './rebuild-progress';
export type {
  RebuildProgress,
  RebuildProgressListener
} from './rebuild-progress';
import {
  RemusKernel,
  loadRemusTranslators,
  type RemusIo
} from './remus-runtime';
import type {
  SketchPlanarOperation,
  SketchPlanarResult
} from './sketch-2d-ops';
export type {
  Sketch2dPoint,
  SketchChamferGeometry,
  SketchCorner,
  SketchFilletGeometry,
  SketchOffsetCurve,
  SketchOffsetJoin,
  SketchPlanarOperation,
  SketchPlanarResult
} from './sketch-2d-ops';
import {
  assemblyComponentBodies,
  type WrittenBodyRow,
  passThroughChosenBodyColor,
  sharedAssemblySourceNames,
  staleAssemblyComponents,
  assemblyExportRowEntries,
  assemblyExportRowIds,
  assemblyRowDraw,
  assemblyRowDrawnParts,
  assemblyComponentBodyCandidates,
  bodyDependents,
  buildConfigurationRowWith,
  featureConsumedBodyIds,
  documentForConfiguration,
  documentForConfigurationExport,
  updateSketchObjects,
  type SketchObjectUpdateInput,
  type AssemblyRowDraw,
  type AssemblyRowDrawnPart,
  type AssemblyRowFailure,
  type ConfigurationRowBuild,
  type FailedConfigurationRow,
  findSketch,
  isLiveAssemblyBody,
  modelContentHash,
  getParameterScope,
  resolveParamValue,
  getParameterHiddenBodyIds,
  listFeaturesInOrder,
  listNodesByKind,
  listObjectFolders,
  objectFolderOfBody,
  rigidImportedSource
} from '@openzcad/document-core';
import { writeDxf, type DxfEntity } from '@openzcad/io-dxf';
import {
  writeAsciiStl,
  writeBinaryStl,
  type StlExportMesh
} from '@openzcad/io-stl';
import { faceDxfEntities, sampledCurveCount } from './exact-dxf';
import type {
  CncLayoutExport,
  CncLayoutPart,
  CncLayoutRefusal
} from './exact-cnc-layout';
export type {
  CncLayoutExport,
  CncLayoutPlacement,
  CncLayoutRefusal,
  CncLayoutRefusalReason
} from './exact-cnc-layout';
import {
  exactBodyClash,
  nearPairwiseBodyClash,
  pairwiseBodyClash,
  rowMajorMatrix,
  type PairwiseClashOperand
} from './exact-body-clash';
import type {
  AssemblyCheckedConfiguration,
  AssemblyInterferenceOperand,
  AssemblyInterferenceReport,
  BodyClashUnknown,
  AssemblySweepComponent,
  AssemblySweepPosition,
  AssemblySweepWorkerReport,
  SurfaceAnalysisBody,
  SurfaceAnalysisReport,
  SurfaceAnalysisRequest,
  SurfaceAnalysisUnsupported
} from '@openzcad/shared';
import {
  foldSheetMetalAt,
  sheetMetalFlatPattern,
  type SheetMetalFlatPattern,
  type SheetMetalFoldPreview
} from './exact-sheet-metal';

export type {
  SheetMetalFlatPattern,
  SheetMetalFlatPatternBend,
  SheetMetalFoldPreview,
  SheetMetalRefusalCode
} from './exact-sheet-metal';
import { sketchDxfEntities, SketchDxfExportError } from './exact-sketch-dxf';
import { assertSketchProjectionsValid } from './exact-sketch-projection-failures';
export { SketchDxfExportError } from './exact-sketch-dxf';
import { writeSketchSvg } from './exact-sketch-svg';
export type {
  SketchDxfInput,
  SketchDxfInputObject,
  SketchDxfOutcome,
  SketchDxfRefusal,
  SketchDxfRefusalReason,
  SketchDxfSuccess
} from './exact-sketch-dxf';
// The exact section is loaded when a section is first asked for, outside
// the adapter's own chunk (`loadSectionModule`): only its types are here.
import type {
  ExactSectionPlane,
  SectionBoundaryFidelity,
  SectionBoundaryProbes,
  SectionBoundaryReport,
  SectionOutlineRefusal,
  SectionOutlineRegion,
  SectionOutlineReport,
  SectionWitnessMeshCache
} from './exact-section';

import type * as ExactSectionModule from './exact-section';
import type * as ExportLoopCheckModule from './export-loop-check';

type SectionModule = typeof ExactSectionModule;
let sectionModule: Promise<SectionModule> | null = null;
/** The exact section's code, loaded once on first use. */
function loadSectionModule(): Promise<SectionModule> {
  sectionModule ??= import('./exact-section').catch((error: unknown) => {
    // A failed load is retried by the next section, not cached.
    sectionModule = null;
    throw error;
  });
  return sectionModule;
}

/**
 * AS09 (#2898): the writer's open-loop check (`exportOpenLoopRefusal`), in
 * its own chunk with the loop solver. Loaded before an export build of an
 * assembly with joints (`withOwnedExportBuild`), so that the synchronous
 * writers can ask it; null until then.
 */
let exportLoopCheck:
  (typeof ExportLoopCheckModule)['exportOpenLoopRefusal'] | null = null;
async function loadExportLoopCheck(): Promise<void> {
  exportLoopCheck ??= (await import('./export-loop-check'))
    .exportOpenLoopRefusal;
}
export type {
  ExactSectionLoop,
  ExactSectionPlane,
  ExactSectionRefusalReason,
  SectionBoundaryFidelity,
  SectionBoundaryReport,
  SectionOutlineRefusal,
  SectionOutlineRegion,
  SectionOutlineReport
} from './exact-section';

/** A DXF drawing, and what in it is not the kernel's exact curve. */
export interface DxfExport {
  readonly text: string;
  /**
   * Curves written as straight segments: ellipses and splines, which DXF R12
   * has no entity for. Non-zero even for exact geometry (an exact section,
   * a planar face), so the export must say so (#2349, #2833).
   */
  readonly sampledCurves: number;
}

/** How `sectionOutline` runs; every field is optional. */
export interface SectionOutlineOptions {
  /**
   * Stops the section at the next safe point — a source read or a feature
   * boundary of its build, or between solids: it rejects typed as a
   * cancelled build (`isBuildCancelled`), and reports nothing.
   */
  cancellation?: BuildCancellationSignal;
  /**
   * Called between features of the build and between solids, so a caller
   * can read its messages — a newer section that supersedes this one —
   * while a large model is built and cut.
   */
  yieldControl?: () => Promise<void> | void;
  /**
   * Report the outline before checking its boundary: regions whose solid
   * has curved faces come back `approximate` with `boundaryPending`, and
   * the report's `boundaryCheck` token settles them with
   * `checkSectionBoundary`. Never reports an unchecked boundary as exact.
   */
  deferBoundaryCheck?: boolean;
}
import {
  BODY_OPACITY_METADATA_KEY,
  MAX_MESH_SOLID_CONVERSION_TRIANGLES,
  millimetresPerUnit,
  DEFAULT_BODY_COLOR,
  importedSourceReferenceOf,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  isReadOnlyRecognizedImportedFeature,
  nowIso,
  type ArtifactId,
  type BodyId,
  type BodyNode,
  type FeatureId,
  type FeatureNode,
  type BodyMassProperties,
  type BodyRepresentation,
  type GeometryBodyRepresentation,
  type GeometryReadyState,
  type BodyTopology,
  type DerivedBodyRepresentation,
  type DerivedState,
  type ExactDerivedState,
  isExactDerivedState,
  type FaceDistanceMoveMode,
  type FaceGeometry,
  type FaceRecognitionSummary,
  type ImportedFeatureReading,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type ImportedSourceReference,
  type OpposingPlanarFacePair,
  type ProjectDocument,
  type SketchId,
  type UnitSystem,
  type Vector3
} from '@openzcad/shared';
import type {
  DxfFaceSelector,
  ExactBuildResult,
  ExactShape,
  ImportedStepDiagnostics,
  MeasuredShape,
  MeasurementWitness,
  PreparedShapeMeasurement
} from './exact-types';
export type { DxfFaceSelector } from './exact-types';
import {
  DeferredBodyAnalysis,
  MeasurementStageSink,
  type MeasuredBodyKey
} from './exact-deferred-analysis';
import {
  diagnoseImportedSolid,
  importedSolidBoundary
} from './exact-lineage-builders';
import { releasePreparedFaceMove } from './exact-prepared-face-move';
import {
  hasPreparedGroupEdit,
  releasePreparedGroupEdit
} from './exact-prepared-group-edit';
import {
  blendRegionKeyOfHashes,
  boreAxisMeasurement,
  measureOwnedFaceGeometry,
  publishableFaceGeometry,
  withFaceGeometryMemo
} from './exact-measure';
import { referenceRecaptureHooks } from './reference-recapture-slot';
import {
  PreviewFaceGeometryCache,
  faceContentDigestsOf
} from './preview-face-geometry-cache';
import {
  hasRefusingFeatureWarning,
  crossedFaceLoopsAdvisory,
  displayMeshGapsAdvisory,
  raiseFeatureWarning
} from './exact-feature-warnings';
import { adapterRefusalRecord } from './adapter-refusal';
import { crossingFaceLoops } from './face-loop-crossing';
import {
  collectRecognizedImportedFeatures,
  importedProofDisplayDimensions,
  recognizeImportedFeatureOnSolid,
  type ImportedRecognitionFaceIdentity
} from './imported-feature-query';
import { recognitionRefusalMessage } from './imported-feature-recognition';
import { recognizeOpening } from './opening-recognition';
import {
  collapseShape,
  takeUnionDisplayMeshForMeasurement,
  UnionVerdictsWithMeshBudget
} from './exact-boolean-helpers';
import {
  bodyName,
  bodyOpacityFromMetadata,
  decodeText,
  projectRemusLineageDiagnostic
} from './exact-shape-utils';
import {
  EXACT_IMPORT_BUDGETS,
  importedStepCacheKey,
  readStepForInspection,
  stepImportEmptyReason,
  type HeldStepTranslations,
  type StepReaderKind,
  type StepStructure,
  type StepTranslation,
  type StepTranslationKey,
  type StepTranslationStore
} from './kernel-step-import';
import {
  buildDocumentHistoryCooperatively,
  withSketchObjectOverrides,
  type StrictUnionVerdict,
  type StrictUnionVerdicts
} from './exact-build-loop';
import { EdgeSelectionMemory } from './exact-edge-selection-transport';
import {
  suppressedFeatureMessage,
  suppressedPassThroughBody
} from './exact-suppression';
import { ImportedStepCache } from './exact-imported-step-cache';
import { ImportedMeshCache } from './exact-imported-mesh-cache';
import {
  isBuildCancelled,
  raceBuildCancellation,
  throwIfBuildCancelled,
  type BuildCancellationSignal
} from './exact-cancellation';
export type { BuildCancellationSignal } from './exact-cancellation';
import {
  countFaceHandles,
  resolveDirectEditFace
} from './exact-direct-edit-ops';
import {
  unavailableFeatureReading,
  readImportedFeature
} from './exact-imported-feature';
import {
  MEASUREMENT_DEFLECTION,
  edgeWitnessOf,
  faceWitnessOf,
  registerSolidWitnesses
} from './exact-witnesses';
import {
  nativeVertexEvidence,
  nativeVertexPoint
} from './remus-native-vertices';
import {
  SyncReadMemo,
  TopologyWitnessStore,
  edgeToFaceMapOf,
  surfaceTypeOf,
  withSyncReadMemo
} from './exact-sync-memo';
import {
  brepAdjacentFaceHashes,
  brepEdgeCurve,
  brepEdgeDisplayRole,
  brepSmoothEdges,
  brepVertexIds
} from './exact-brep';
export { brepEdgeCurve, edgeCircleMisfit } from './exact-brep';
export { importMeshFile, type ImportedMeshTriangles } from './mesh-file-import';
import {
  sanitizeBinaryPly,
  sanitizeBinaryStl,
  sanitizeThreeMf,
  sanitizeThreeMfModel
} from './mesh-export-sanitize';
import { zipSync } from 'fflate';
import { mergeGlbBodies, orientGlbForGltf } from './glb-scene';
import { mergeObjBodies } from './obj-labels';
import { labelThreeMfObjects } from './three-mf-labels';
import {
  declareStepLengthUnit,
  declareThreeMfUnit,
  explicitAngularTolerance,
  exportLengthScale,
  type ExportUnitOptions,
  type MeshExportTolerances
} from './export-units';
import { writeRestatingStamps } from './export-scale';
import {
  finishStepExport,
  stepPmiPartsOf,
  stepTimestamp,
  stepWriterOptions,
  type StepBodiesExport,
  type StepExportAssembly,
  type StepExportMetadata,
  type StepExportOptions
} from './step-export-metadata';
import { repeatStepExport } from './repeat-step-export';
import {
  inspectExactShellExport,
  type ExactShellFormat
} from './misfiled-cavity-export';
import {
  planStepPmi,
  type StepPmiEntry,
  type StepPmiOmission
} from './step-pmi';
export {
  type StepBodiesExport,
  type StepBodySkipReason,
  type StepExportOptions
} from './step-export-metadata';
import {
  EXACT_EXPORT_EMPTY_MESSAGE,
  exactExportRowRefusal,
  meshReferenceOmissionMessage,
  meshReferenceOnlyMessage,
  type ExactExportFailures,
  type ExactExportPlan,
  type ExactExportTarget
} from './exact-export-plan';
export * from './exact-export-plan';
import {
  PinnedRowRefusalError,
  substitutableOf,
  type ActiveRowOverride,
  type RowSubstitution
} from './row-substitution';
export * from './row-substitution';

/**
 * #2463: how files record a substitution, loaded only by an export the
 * user chose one for: every other export reads none of it.
 */
function substitutionRecords(
  override: readonly ActiveRowOverride[] | undefined
) {
  return override?.length
    ? import('./row-substitution-records')
    : Promise.resolve(null);
}
export {
  DEFAULT_MESH_ANGULAR_TOLERANCE,
  type ExportUnitOptions,
  type MeshExportTolerances
} from './export-units';
import {
  bodyMeshOverlap,
  readMeshQuality,
  type BodyMeshOverlap,
  type BodyMeshQuality,
  type MeshExportFormat,
  type MeshQualityReport
} from './exact-shape-utils';
export {
  readMeshQuality,
  type BodyMeshOverlap,
  type BodyMeshQuality,
  type MeshExportFormat,
  type MeshQualityReport
};
import { dot, length, subtract, uniformScaleMatrix } from './exact-math';
import { previewDisplayTessellation } from './display-tessellation';
import {
  publishedSolidBounds,
  refineDraftDisplay,
  solidDisplayTessellation
} from './exact-display-refinement';
import {
  exactIntegralVolume,
  meshSignedVolume,
  reconcileVolume
} from './solid-volume';
import {
  displayOnlyBlendSalt,
  displayOnlyBlendsSupported,
  withDisplayOnlyBlends
} from './display-only-blends';
import {
  MAX_HISTORY_CHECKPOINTS,
  MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES,
  MAX_HISTORY_REPLAY_WORK,
  cloneBuildState,
  historyArenaWear,
  featureAwaitsEnvironment,
  historyCheckpointIndices,
  historyFeatureDigest,
  historyScopeDigest,
  measuredShapeBytes,
  measurementWitness,
  measurementProvenanceKey,
  sameMeasurementProvenance,
  activeHistoryEnd,
  tailCheckpointIndices,
  withTerminalResultCheckpoint,
  type HistoryArenaRetentionLimits,
  type HistoryCheckpointEntry,
  type MeasuredBodyCacheEntry,
  type PreviewDisplay,
  type PreviewDisplayCacheEntry,
  type CheckpointMemoryStats,
  type HistoryReplayReason,
  type RebuildCacheEvent
} from './exact-history-cache';
import { textObjectsAwaitingFonts } from './feature-profile-dependencies';
// Types only: the module itself loads on demand (a restore or a capture).
import type * as RestoreMatching from './exact-session-restore';
import {
  kernelSnapshotSupport,
  projectionSignature,
  restoreKernelSnapshot,
  reuseStateDigest,
  snapshotKernel,
  PERSISTED_HISTORY_SESSION_FORMAT,
  type PersistedBodyMeasurement,
  type PersistedHistorySession
} from './exact-session-snapshot';
export {
  estimateStructuredBytes,
  isPersistedHistorySession,
  kernelSnapshotBuildId,
  type PersistedHistorySession
} from './exact-session-snapshot';
import {
  ownedMeshPositions,
  ownedMeshIndices,
  ownedMeshFaceOffsets
} from './owned-mesh-output';
import {
  documentDisplayMesh,
  documentMassAndVolume,
  documentMassProperties,
  millimetreVolume
} from './millimetre-measurement';
import { PrimitiveBuildCache } from './exact-primitive-cache';

/**
 * W01 S3: a body of a complete sync published before its analysis ran. Its
 * topology is the picking topology alone: a deferred analysis that was
 * interrupted part way has already added some of its results to the
 * retained topology, and a pending body publishes none of them.
 */
function pendingAnalysisBody(
  geometry: GeometryBodyRepresentation,
  topology: BodyTopology,
  volumeEstimate: number
): DerivedBodyRepresentation {
  const {
    recognizedPlanarEmboss: _emboss,
    recognizedImportedFeatures: _features,
    opposingPlanarFacePairs: _pairs,
    recognizedOpening: _opening,
    ...picking
  } = topology;
  return {
    ...geometry,
    topology: structuredClone(picking),
    analysis: 'pending',
    volumeEstimate
  };
}

/** A session's reuse tables with their digest, or nothing to store. */
function reuseTables(
  cache: PrimitiveBuildCache
): Pick<PersistedHistorySession, 'reuse' | 'reuseDigest'> {
  const reuse = cache.exportState();
  const reuseDigest = reuseStateDigest(reuse);
  return reuseDigest === null ? {} : { reuse, reuseDigest };
}

/**
 * Everything a body's analysis jobs read besides its exact shape (see
 * `prepareShapeMeasurement`): a stored measurement taken with other inputs
 * is not this sync's measurement.
 */
function measurementInputKey(
  inputs: {
    solidKey: string;
    analysisKey: string | undefined;
    strict: boolean;
    recognizeImportedFeatures: boolean;
    measureOpening: boolean;
    millimetre: number;
  },
  /** The measurement's `volumeScreens`: what its volume was screened with. */
  volumeScreens: readonly (number | null)[]
): string {
  return JSON.stringify([
    inputs.solidKey,
    inputs.analysisKey ?? null,
    inputs.strict,
    inputs.recognizeImportedFeatures,
    inputs.measureOpening,
    inputs.millimetre,
    volumeScreens
  ]);
}

/**
 * Display mesh a restored session shows body by body. Past it the worker's
 * projection stream stops keeping a delta base (`ProjectionSender`, 32 MiB),
 * so every further update would send the whole model again: the restore
 * then shows the rest at the end of the display pass, or with the complete
 * projection when no analysis remains.
 */
export const RESTORE_PUBLICATION_MESH_BYTES = 32 * 1024 * 1024;
import {
  booleanEvolutionProbeNeeded,
  isBooleanEvolutionProbeEligible
} from './exact-boolean-evolution';
export type { HistoryReplayReason, RebuildCacheEvent };
export {
  booleanEvolutionProbeNeeded,
  booleanLineageDemandKey,
  normalizeBooleanLineageDemand,
  type BooleanLineageDemand
} from './exact-boolean-evolution';
import {
  inspectDisplayMeshClosure,
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from './boolean-result-validation';
import {
  topologyHashOfWitness,
  topologyWitnessesEqual
} from './topology-lineage';
// Public solver types; the runtime mapping is shared with history projection solves.
import type { SketchSolveAnchor, SketchSolveOutcome } from './gcs-sketch';

export type {
  SketchDofSummary,
  SketchSolveAnchor,
  SketchSolveOutcome,
  SolvedSketchObject
} from './gcs-sketch';
import {
  classifyImportedSolid,
  importedSolidRejection,
  importedStepDroppedSolidWarning,
  importedStepNoSolidError,
  importedStepRejectedSolidSummary,
  importedStepValidationWarning
} from './imported-step-validation';
import {
  faceDistancePairScore,
  pairNormalVector,
  proveChangedFaceDistance,
  queryOpposingPlanarFacePairs,
  type RemusOpposingPlanarFacePair
} from './exact-face-distance';

const STL_EXPORT_DEFLECTION = 0.08;
// Background discovery runs real trial edits before the first render. Keep
// it bounded to small solids; complex imports retain measured geometry and
// hole recognition, but do not advertise unproven planar-distance edits.
const MAX_PLANAR_FACE_PAIR_QUERY_FACES = 64;
const MAX_FOREGROUND_ANALYSIS_FACES = 2048;
const MAX_FOREGROUND_PAIR_ATTEMPTS = 6;
// Optional moments can take minutes on freeform imported faces. Refuse large
// shapes on demand rather than substituting approximate data.
const MAX_MASS_PROPERTY_QUERY_FACES = 64;
const MAX_PROVEN_FACE_DISTANCE_PAIRS = 30;

function reflectPoint(
  point: Vector3,
  normal: Vector3,
  offset: number
): Vector3 {
  const distance = dot(normal, point) - offset;
  return {
    x: point.x - 2 * distance * normal.x,
    y: point.y - 2 * distance * normal.y,
    z: point.z - 2 * distance * normal.z
  };
}

function reflectDirection(direction: Vector3, normal: Vector3): Vector3 {
  const projection = dot(normal, direction);
  return {
    x: direction.x - 2 * projection * normal.x,
    y: direction.y - 2 * projection * normal.y,
    z: direction.z - 2 * projection * normal.z
  };
}

function mirroredFaceGeometry(
  source: FaceGeometry,
  candidate: FaceGeometry,
  normal: Vector3,
  offset: number,
  linearTolerance: number
): boolean {
  if (source.surfaceType !== candidate.surfaceType) {
    return false;
  }
  const areaTolerance = Math.max(1e-9, source.area * 1e-5);
  if (Math.abs(source.area - candidate.area) > areaTolerance) {
    return false;
  }
  if (
    length(
      subtract(reflectPoint(source.center, normal, offset), candidate.center)
    ) > linearTolerance
  ) {
    return false;
  }
  if (source.normal && candidate.normal) {
    if (
      dot(reflectDirection(source.normal, normal), candidate.normal) <
      1 - 1e-6
    ) {
      return false;
    }
  } else if (source.normal || candidate.normal) {
    return false;
  }
  if (source.axis && candidate.axis) {
    if (
      Math.abs(dot(reflectDirection(source.axis, normal), candidate.axis)) <
      1 - 1e-6
    ) {
      return false;
    }
  } else if (source.axis || candidate.axis) {
    return false;
  }
  return true;
}

function pairBisectsSolidSymmetry(
  faces: ReadonlyMap<number, FaceTopology>,
  pair: RemusOpposingPlanarFacePair,
  bounds: Float64Array | number[]
): boolean {
  const faceA = faces.get(pair.faceA);
  const faceB = faces.get(pair.faceB);
  if (!faceA?.geometry || !faceB?.geometry || faces.size === 0) {
    return false;
  }
  const normal = pairNormalVector(pair);
  const normalLength = length(normal);
  if (!Number.isFinite(normalLength) || normalLength <= Number.EPSILON) {
    return false;
  }
  const unit = {
    x: normal.x / normalLength,
    y: normal.y / normalLength,
    z: normal.z / normalLength
  };
  const offset =
    (dot(unit, faceA.geometry.center) + dot(unit, faceB.geometry.center)) / 2;
  const bboxCenter = {
    x: (bounds[0]! + bounds[3]!) / 2,
    y: (bounds[1]! + bounds[4]!) / 2,
    z: (bounds[2]! + bounds[5]!) / 2
  };
  const diagonal = Math.hypot(
    bounds[3]! - bounds[0]!,
    bounds[4]! - bounds[1]!,
    bounds[5]! - bounds[2]!
  );
  const linearTolerance = Math.max(1e-7, diagonal * 1e-6);
  if (Math.abs(dot(unit, bboxCenter) - offset) > linearTolerance) {
    return false;
  }

  const list = [...faces.values()];
  const unmatched = new Set(list.map((_, index) => index));
  for (const source of list) {
    if (!source.geometry) {
      return false;
    }
    const match = [...unmatched].find((index) => {
      const candidate = list[index]?.geometry;
      return (
        candidate !== undefined &&
        mirroredFaceGeometry(
          source.geometry!,
          candidate,
          unit,
          offset,
          linearTolerance
        )
      );
    });
    if (match === undefined) {
      return false;
    }
    unmatched.delete(match);
  }
  return unmatched.size === 0;
}

function oneSidedFaceDistanceModes(
  faces: ReadonlyMap<number, FaceTopology>,
  pair: RemusOpposingPlanarFacePair,
  bounds: Float64Array | number[]
): [FaceDistanceMoveMode, FaceDistanceMoveMode] {
  const areaTolerance = Math.max(
    1e-9,
    Math.max(pair.faceAreaA, pair.faceAreaB) * 1e-6
  );
  let preferred: FaceDistanceMoveMode;
  if (Math.abs(pair.faceAreaA - pair.faceAreaB) > areaTolerance) {
    preferred =
      pair.faceAreaA < pair.faceAreaB ? 'one-sided-first' : 'one-sided-second';
  } else {
    const center = {
      x: (bounds[0]! + bounds[3]!) / 2,
      y: (bounds[1]! + bounds[4]!) / 2,
      z: (bounds[2]! + bounds[5]!) / 2
    };
    const faceA = faces.get(pair.faceA);
    const faceB = faces.get(pair.faceB);
    const distanceA = faceA?.geometry
      ? length(subtract(faceA.geometry.center, center))
      : 0;
    const distanceB = faceB?.geometry
      ? length(subtract(faceB.geometry.center, center))
      : 0;
    preferred =
      Math.abs(distanceA - distanceB) > 1e-9
        ? distanceA > distanceB
          ? 'one-sided-first'
          : 'one-sided-second'
        : (faceA?.hash ?? Number.MAX_SAFE_INTEGER) <=
            (faceB?.hash ?? Number.MAX_SAFE_INTEGER)
          ? 'one-sided-first'
          : 'one-sided-second';
  }
  return preferred === 'one-sided-first'
    ? [preferred, 'one-sided-second']
    : [preferred, 'one-sided-first'];
}

function planarPairKey(
  faces: ReadonlyMap<number, FaceTopology>,
  pair: RemusOpposingPlanarFacePair
): string {
  const faceA = faces.get(pair.faceA)?.geometry;
  const faceB = faces.get(pair.faceB)?.geometry;
  if (
    faceA?.surfaceType !== 'plane' ||
    faceB?.surfaceType !== 'plane' ||
    faceA.planeOffset === undefined ||
    faceB.planeOffset === undefined
  ) {
    throw new Error('Planar face-pair proof resolved non-planar endpoints.');
  }
  const normal = pair.normal.map((value) => value.toPrecision(12)).join(',');
  return `${normal}:${faceA.planeOffset.toPrecision(12)}:${faceB.planeOffset.toPrecision(12)}`;
}

function provenOpposingPlanarFacePairs(
  kernel: RemusKernel,
  solid: number,
  faces: ReadonlyMap<number, FaceTopology>,
  bounds: Float64Array | number[],
  claimedFaceHashes: ReadonlySet<number>,
  selectedHashes?: readonly number[]
): OpposingPlanarFacePair[] {
  if (
    faces.size >
    (selectedHashes
      ? MAX_FOREGROUND_ANALYSIS_FACES
      : MAX_PLANAR_FACE_PAIR_QUERY_FACES)
  ) {
    return [];
  }
  const ranked = queryOpposingPlanarFacePairs(kernel, solid)
    .filter(
      (pair) =>
        !selectedHashes ||
        selectedHashes.every(
          (hash) =>
            faces.get(pair.faceA)?.hash === hash ||
            faces.get(pair.faceB)?.hash === hash
        )
    )
    .sort(
      (left, right) =>
        faceDistancePairScore(right) - faceDistancePairScore(left) ||
        right.distance - left.distance ||
        left.faceA - right.faceA ||
        left.faceB - right.faceB
    );
  const seenPlanes = new Set<string>();
  const published: OpposingPlanarFacePair[] = [];
  let attempted = 0;
  for (const pair of ranked) {
    const faceA = faces.get(pair.faceA);
    const faceB = faces.get(pair.faceB);
    if (
      !faceA?.reference ||
      !faceB?.reference ||
      claimedFaceHashes.has(faceA.hash) ||
      claimedFaceHashes.has(faceB.hash)
    ) {
      continue;
    }
    const key = planarPairKey(faces, pair);
    if (seenPlanes.has(key)) {
      continue;
    }
    seenPlanes.add(key);
    if (selectedHashes && attempted++ >= MAX_FOREGROUND_PAIR_ATTEMPTS) break;
    const modes: FaceDistanceMoveMode[] = pairBisectsSolidSymmetry(
      faces,
      pair,
      bounds
    )
      ? ['symmetric']
      : oneSidedFaceDistanceModes(faces, pair, bounds);
    let proof: { mode: FaceDistanceMoveMode; distance: number } | null = null;
    for (const mode of modes) {
      const distance = proveChangedFaceDistance(kernel, solid, pair, mode);
      if (distance !== null) {
        proof = { mode, distance };
        break;
      }
    }
    if (!proof) {
      continue;
    }
    published.push({
      faceAHash: faceA.hash,
      faceAReference: faceA.reference,
      faceBHash: faceB.hash,
      faceBReference: faceB.reference,
      distance: pair.distance,
      overlapArea: pair.overlapArea,
      faceAreaA: pair.faceAreaA,
      faceAreaB: pair.faceAreaB,
      normal: pairNormalVector(pair),
      faceABordersBlend: pair.faceABordersBlend,
      faceBBordersBlend: pair.faceBBordersBlend,
      moveMode: proof.mode,
      provenChangedDistance: proof.distance
    });
    if (published.length >= MAX_PROVEN_FACE_DISTANCE_PAIRS) {
      break;
    }
  }
  return published;
}

/**
 * Per-sync options of `syncDocument`. `cancellation` is a cooperative cancel
 * for a superseded rebuild: checked after the pre-build awaits and at each
 * feature boundary; a fired signal rejects with the typed `cancelled`
 * refusal and commits nothing. `lineageDemand` is the transient set of
 * bodies whose producing booleans must run the evolution probe; it keys the
 * history digest and never reaches the document.
 */
export type SyncDocumentOptions = {
  cancellation?: BuildCancellationSignal;
  lineageDemand?: readonly BodyId[] | ReadonlySet<BodyId>;
  onGeometryReady?: (geometry: GeometryReadyState) => void;
  onPatternMesh?: PatternMeshSink;
  /** Deliver incoming worker messages between indivisible kernel operations. */
  yieldControl?: () => Promise<void> | void;
  /**
   * An edit's validation: a hash-only fillet/chamfer selection the edit
   * stranded may be carried, and the carry is reported in
   * `edgeHashRepairs` for the caller to store with the edit. Without it a
   * build depends on the document alone.
   */
  proposeCarry?: boolean;
  /**
   * The idle refinement of a draft display (see
   * `exact-display-refinement.ts`): a drag that is still under way
   * keeps what its frames recorded, so its release is drafted as if
   * this sync had never run.
   */
  displayRefinement?: boolean;
  /**
   * A reopened project's persisted session: restored instead of
   * replaying when it matches this document exactly, and published only
   * once its projection matches the one it was captured with. Any
   * mismatch or refusal replays as without it.
   */
  persistedSession?: PersistedHistorySession;
  /**
   * Show a restored session body by body as each is found to be the
   * captured body (`onGeometryReady`, analysis pending), withdrawing
   * them if it is refused. Only for a project whose viewer keeps a
   * remembered camera: one that frames its opening view would frame,
   * and remember, part of the model. Unset publishes nothing before
   * the complete projection, as a restore did before it was shown
   * progressively.
   */
  progressiveRestore?: boolean;
  /**
   * W01 S3, the live broadcast only: publish an imported body before its
   * analysis (exact volume, imported-feature recognition, the opening and
   * planar distance proofs) as a {@link PendingAnalysisBodyRepresentation}
   * with its display mesh's volume as an estimate, and resolve once display
   * geometry is final. The analysis is kept with the body's handles and runs
   * when a later sync without this flag reaches the body (the worker's idle
   * refinement, or any checked rebuild), producing exactly what the eager
   * path produces. Ignored for a restored session, an explicit edit
   * analysis and every body that is not a live import.
   */
  deferAnalysis?: boolean;
  /**
   * With `deferAnalysis`: bodies whose analysis runs in this sync after all,
   * first and whatever the budget (an Inspector that asked for one).
   */
  analyzeFirst?: readonly BodyId[];
  /**
   * With `deferAnalysis`: after `analyzeFirst`, further deferred bodies are
   * analysed in body order while this many milliseconds have not passed
   * since the first of them started; 0 or absent analyses none. A body that
   * starts runs to completion (cancellation still stops it between jobs and
   * the next sync resumes it).
   */
  analysisBudgetMs?: number;
};

export interface ExactKernelAdapter {
  readonly kind: 'remus';
  /**
   * Disposable exact drag geometry with the normal validation gates. Defers
   * completion-stage volume and recognition; syncDocument produces commits.
   */
  previewGeometry(
    document: ProjectDocument,
    options?: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
      deferTopology?: boolean;
      fullDisplayQuality?: boolean;
      /** As for `syncDocument`: an edit's preview may propose a carry. */
      proposeCarry?: boolean;
    }
  ): Promise<GeometryReadyState>;
  /** Warm only the disposable full-quality mesh; never commit a feature. */
  refineEditPreview?(document: ProjectDocument): Promise<boolean>;
  /**
   * The complete exact rebuild of `document`. Every body is exact unless the
   * caller passes `deferAnalysis` (see {@link SyncDocumentOptions}).
   */
  syncDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    options?: SyncDocumentOptions & { deferAnalysis?: false }
  ): Promise<ExactDerivedState>;
  syncDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    options?: SyncDocumentOptions
  ): Promise<DerivedState>;
  /** Whether the history kernel holds this project's state. */
  hasHistoryFor?(projectId: ProjectDocument['projectId']): boolean;
  /**
   * The history kernel's state as a persisted session, when it is exactly
   * the complete build of `document` the last sync published; otherwise null.
   */
  captureHistorySession?(
    document: ProjectDocument,
    /** Yield to foreground input before taking the kernel. False abandons capture. */
    beforeSnapshot?: () => Promise<boolean>
  ): Promise<PersistedHistorySession | null>;
  /**
   * Whether the history kernel awaits {@link warmHistory}: a restored
   * session's sparse checkpoint table, or an arena worn by retired slots.
   */
  needsHistoryWarmup?(projectId: ProjectDocument['projectId']): boolean;
  /**
   * Idle: rebuilds a restored session's checkpoint table, or a worn arena,
   * in a second kernel and swaps it in once complete; cancellation keeps the
   * current kernel.
   */
  warmHistory?(
    document: ProjectDocument,
    options?: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
      lineageDemand?: readonly BodyId[] | ReadonlySet<BodyId>;
    }
  ): Promise<boolean>;
  /**
   * Whether a sync result carries a failure of this device's moment — a
   * font face or import source that had not arrived — rather than of the
   * document. Such a result must not be cached by content.
   */
  hasTransientFailures(result: object): boolean;
  /** Epoch of the most recent live sync, or null after its handles were retired. */
  currentMassPropertiesEpoch(): number | null;
  /** Reads one live body's optional properties without replaying document history. */
  readCurrentMassProperties(input: {
    projectId: ProjectDocument['projectId'];
    version: number;
    bodyId: BodyId;
    epoch: number;
  }): MassPropertiesRead;
  /** Restores exact history for an older derived-cache hit without measuring meshes. */
  prepareMassPropertiesForDocument(document: ProjectDocument): Promise<number>;
  /**
   * F06 (#2463): everything Draw reads of configuration row `rowId` of
   * `document`, from ONE build of it, by the one row build an export and an
   * interference check run (`withRowBuild`: applied, its driven sketches
   * solved, built and classified by the same steps, on the clean retry
   * too): its status; and, when it builds, the display bodies its views'
   * dimensions and hole tables measure, the drawing tessellation of each
   * body its plain views project, each section view's cut, each drawn
   * body's mass properties, and whether it waited on a font or a source.
   * Nothing Draw draws of a row is built apart from the rest. A row whose
   * build fails a sketch it drives fails here as it fails an export, with
   * nothing else. A cancelled build and a kernel built without a row solve
   * throw; a solver that failed this moment is a failure marked
   * `transient`, which says nothing of the row.
   */
  drawConfigurationRow(
    document: ProjectDocument,
    rowId: string,
    request: DrawRowRequest,
    /** #2552: `yieldControl` lets `cancellation` stop it part way. */
    options?: RowBuildInterrupt
  ): Promise<DrawRowResult>;
  /**
   * STEP (AP214) of the given bodies, in millimetres unless `options.units`
   * names another unit — then the geometry is scaled to it and the file's
   * length unit says so. The product is the document, each solid carries its
   * body's name and display colour, and the header names `options.fileName`
   * (the document name otherwise) and `options.timestamp` (now otherwise).
   */
  exportStep(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: StepExportOptions
  ): Promise<string>;
  /**
   * The same file as {@link exportStep}, with what it leaves out said:
   * each model PMI entry an AP242 file omits (#2258), as
   * "<entry> — <reason>".
   */
  exportStepReport(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: StepExportOptions
  ): Promise<StepExportReport>;
  /**
   * I06: the bodies' solids as exact IGES 5.3 manifold solid B-rep objects
   * (type 186), in `options.units` (millimetres when unset), which the
   * file's global section states. Names and colours are not written.
   */
  exportIges(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: ExportUnitOptions & { fileName?: string }
  ): Promise<string>;
  /**
   * The same file as {@link exportIges}, with what is said of its shells:
   * one sentence per body written with an outer shell in separate parts.
   */
  exportIgesReport(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: ExportUnitOptions & { fileName?: string }
  ): Promise<IgesExportReport>;
  /**
   * I06: an IGES file's 186 solids restated as ISO 10303-21 text in
   * millimetres, the exact source the STEP import path then reads. Refuses
   * surface models and entities outside the qualified IGES subset by name.
   */
  igesAsStep(data: ArrayBuffer, maxBytes?: number): Promise<Uint8Array>;
  /**
   * The same STEP as {@link exportStep}, of every body the document shows
   * that has an exact solid, with how many solids each body wrote — in file
   * order, so a reader can tell which declared solids came from which body.
   * Bodies with nothing to write (a mesh reference, a failed step, a body a
   * parameter hides or a boolean consumed) are left out and listed, rather
   * than refusing the whole file. With `options.failures` the model is
   * read as STEP of it is planned: what a failure keeps out is left out
   * and named (`StepBodiesExport.failureNote`).
   */
  exportStepBodies(
    document: ProjectDocument,
    options?: StepExportOptions & ExactExportPlanOptions
  ): Promise<StepBodiesExport>;
  /**
   * F06: the bodies the document itself shows once built (as
   * {@link exportStepBodies} chooses them, mesh references included), for
   * exporting a configuration that was never displayed.
   */
  documentExportBodyIds(document: ProjectDocument): Promise<BodyId[]>;
  /**
   * F06: the same bodies, each with its name and whether it is a mesh
   * reference (exported as its original facets, STL only), so an export
   * dialog for a configuration that is not shown can describe it exactly.
   */
  documentExportBodies(document: ProjectDocument): Promise<ExportBodySummary[]>;
  /**
   * F06: those bodies together with what the document's own build says of
   * them (which steps failed, which projections broke, which bodies stand),
   * so an export of a configuration that is not shown can hold back and
   * name what a failure leaves out, as an export of the model on screen
   * does from its derived state.
   */
  documentExportBuild(document: ProjectDocument): Promise<ExportBuildReport>;
  /**
   * F06 (#2464): configuration row `rowId` of `source` as its own file
   * writes it, applied, solved and built by the one row build, or the
   * refusal STEP and IGES of that row give. `source` for the active row.
   */
  exportConfigurationRow(
    source: ProjectDocument,
    rowId: string
  ): Promise<ProjectDocument>;
  /**
   * #2097, #2102, F06: what STEP and IGES of `target` write, without
   * writing them: the bodies, the mesh references left out by name, or why
   * there is no file. {@link exportExact} writes this same plan, read in
   * the same build, so a control that reads it agrees with the file.
   */
  planExactExport(
    document: ProjectDocument,
    target: ExactExportTarget,
    options?: ExactExportPlanOptions
  ): Promise<ExactExportPlan>;
  /**
   * STEP or IGES of `target` as {@link planExactExport} plans it, with the
   * plan; a plan's refusal is thrown as the export's error.
   */
  exportExact(
    format: 'step' | 'iges',
    document: ProjectDocument,
    target: ExactExportTarget,
    options?: StepExportOptions & ExactExportPlanOptions
  ): Promise<ExactExportResult>;
  /**
   * DXF R12 outline of one PLANAR face, in millimetres (or `options.units`)
   * — the laser-cutting export. Fails closed on non-planar faces and stale
   * face references. `sampledCurves` counts the edges written as straight
   * segments (an ellipse, a spline), as for a section (#2833).
   */
  exportFaceDxf(
    document: ProjectDocument,
    face: DxfFaceSelector,
    options?: ExportUnitOptions
  ): Promise<DxfExport>;
  /**
   * L09: the CNC-cut layout of `bodyIds` (every shown body when empty) as
   * DXF R12 in millimetres (or `options.units`): each solid laid flat on
   * its largest planar face, its upward planar faces projected exactly,
   * one `Z<height>` layer per face height, parts arranged in rows and
   * labelled on `LABELS`. Solids that cannot be laid flat are returned as
   * refusals; with none left the export refuses by name.
   */
  exportCncLayoutDxf(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: ExportUnitOptions & { gapMm?: number }
  ): Promise<CncLayoutExport>;
  /**
   * L09, F06: that layout of `target`, scoped as STEP and IGES of it are
   * (`planExactExport`): another row is applied here, a part Assemble draws
   * from its own row refuses the layout by name, and with a failure reader
   * (`options.failures`) the bodies a failed feature keeps out are left
   * out and reported with the layout.
   */
  exportCncLayout(
    document: ProjectDocument,
    target: ExactExportTarget,
    options?: ExportUnitOptions & { gapMm?: number } & ExactExportPlanOptions
  ): Promise<PlannedCncLayoutExport>;
  /**
   * M16: the flat pattern of a sheet-metal feature — the flat sheet's
   * outline loops and its bend centre lines in the blank's sketch
   * coordinates (document units), with the features that changed the folded
   * body since. Rebuilt from the document; refuses as the feature does,
   * and (#2458) when `options.failures` says the sheet folds from
   * last-valid sketch geometry (`ExactExportFailureReader.sheetSource`).
   */
  sheetMetalFlatPattern(
    document: ProjectDocument,
    featureId: FeatureId,
    options?: ExactExportPlanOptions
  ): Promise<SheetMetalFlatPattern>;
  /**
   * M16: a view-only mesh of a sheet-metal feature folded to `fraction` of
   * every bend's angle (0 is the flat sheet, 1 the stored part). Nothing is
   * stored and the build's bodies are untouched; later features are not
   * applied to it.
   */
  sheetMetalFoldPreview(
    document: ProjectDocument,
    featureId: FeatureId,
    fraction: number
  ): Promise<SheetMetalFoldPreview>;
  exportStl(
    document: ProjectDocument,
    bodyIds: BodyId[],
    deflection?: number,
    options?: MeshExportTolerances &
      MeshRowOverrideOptions &
      MeshExportFailureOptions
  ): Promise<string>;
  /**
   * Tessellated mesh export at a caller-chosen deflection (millimetres,
   * applied after unit scaling — the same space every slicer works in) and
   * optional angular tolerance (radians). `units` scales the written numbers
   * (STL, OBJ, PLY) and the 3MF unit attribute; GLB is always metres.
   */
  exportMesh(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: {
      format: MeshExportFormat;
      deflection: number;
      /**
       * I04, OBJ only: write the body colours as a material library too, and
       * return a ZIP holding `<stem>.obj` and `<stem>.mtl`.
       */
      objMaterials?: { stem: string };
    } & MeshExportTolerances &
      MeshRowOverrideOptions &
      MeshExportFailureOptions
  ): Promise<Uint8Array<ArrayBuffer>>;
  /**
   * Pre-export check of the mesh the export would write: welded-mesh
   * watertightness, triangle count and the measured deviation from the
   * exact faces, per body, at the given deflection (mm) and angular
   * tolerance. `units` is the space the writer tessellates in — the export
   * unit, or millimetres for GLB — so the mesh measured is the one saved;
   * deviations are still reported in millimetres. #2858: its corners are
   * measured as each of `formats` stores them (float32, six decimals or
   * every digit; float32 without formats). #2498: the
   * bodies and solids are the mesh writers' own, each part posed where the
   * assembly solved it, and `failures` reads the builds as they do.
   * #2860: of the export's whole request (`MeshQualityOptions`); what the
   * export refuses is thrown with `exportRefusal` set.
   */
  meshQuality(
    document: ProjectDocument,
    bodyIds: BodyId[],
    deflection: number,
    tolerances?: MeshQualityOptions
  ): Promise<MeshQualityReport>;
  /**
   * D01 drawing projection input: each body meshed at its nominal display
   * deflection and put in canonical order (see
   * `exact-drawing-tessellation.ts`), so the same exact model always draws
   * the same lines whether it was edited in this session or rebuilt cold.
   * Refuses by name a body that is unknown, consumed or parameter-hidden,
   * and a request whose tessellation would exceed
   * `MAX_DRAWING_TESSELLATION_BYTES` across all its bodies.
   */
  drawingTessellation(
    document: ProjectDocument,
    bodyIds: BodyId[]
  ): Promise<Record<BodyId, DrawingBodyTessellation>>;
  /**
   * D03 section view input: each body cut exactly by the half-space behind
   * `plane` (see `exact-drawing-section.ts`), then meshed like
   * `drawingTessellation`, with its cut faces and edge topology. A body wholly
   * in front of the plane comes back empty. Refuses, like
   * `drawingTessellation`, a body that is unknown, consumed or hidden, and a
   * plane that cuts none of the bodies.
   */
  drawingSection(
    document: ProjectDocument,
    bodyIds: BodyId[],
    plane: DrawingSectionPlane
  ): Promise<Record<BodyId, DrawingSectionBody>>;
  /**
   * AS04: exact pairwise interference between assembly components, each
   * component's body posed by its matrix (the M09 clash query of
   * `exact-body-clash.ts`, run on every unordered pair). Read-only: the posed
   * copies are released and the model is untouched. A component whose body
   * has no exact geometry (unknown, consumed or parameter-hidden) is listed
   * in `missing` and joins no pair.
   *
   * A part whose own Configuration names another row than the active one is
   * checked as that row builds it, which is what Assemble draws
   * (`assemblyRowDrawnParts`); the report's `configurations` names it. Where
   * that row cannot be built, every pair with the part is unknown.
   */
  assemblyInterference(
    document: ProjectDocument,
    operands: AssemblyInterferenceOperand[]
  ): Promise<AssemblyInterferenceReport>;
  /**
   * AS04 interference through motion: the same clash query at each position
   * of a sweep, on one build. Each position poses the components it names by
   * their matrices and checks only its own pairs. A component with no exact
   * geometry is listed in `missing`, and a pair naming one is left out.
   * Parts in another configuration row are read as `assemblyInterference`
   * reads them.
   *
   * A sweep is several requests (the even positions, then each refinement
   * round). `sweep` names the one they belong to: the rows its parts name
   * are built for the first request and reused by the rest. Without it,
   * each request builds them again. The name only groups requests. A built
   * row is reused when the model's content is the same as when it was
   * built, never because the name is: a request with an edited model builds
   * again. A request of another sweep drops what the last one held before
   * building, and what is held stays within a byte budget.
   */
  assemblyInterferenceSweep(
    document: ProjectDocument,
    components: AssemblySweepComponent[],
    positions: AssemblySweepPosition[],
    sweep?: string
  ): Promise<AssemblySweepWorkerReport>;
  /**
   * M09 analysis overlays: the exact kernel's per-face analysis of each
   * named body (`exact-surface-analysis.ts`), sampled for the viewport to
   * colour. Read-only, on the same build the clash query uses. A body with
   * no exact geometry (unknown, consumed or parameter-hidden) is listed in
   * `missing`; a face or body the kernel refuses is listed in `unsupported`
   * and never given a value.
   */
  surfaceAnalysis(
    document: ProjectDocument,
    bodyIds: BodyId[],
    request: SurfaceAnalysisRequest
  ): Promise<SurfaceAnalysisReport>;
  /**
   * Solves one sketch's persisted constraints with the kernel's GCS and
   * returns the solved geometry plus classification, DOF, and per-constraint
   * residuals. Read-only: writing solved positions back into the document is
   * the caller's command to make. An `anchor` holds that geometry in place
   * for this solve only; its DOF figures then count the held points as fixed.
   */
  solveSketch(
    document: ProjectDocument,
    sketchId: SketchId,
    options?: { anchor?: SketchSolveAnchor }
  ): Promise<SketchSolveOutcome>;
  /**
   * The kernel-computed cross-section at one plane — section CURVES, not
   * the viewport's display caps. Refusals are reported per body rather
   * than thrown: a plane that cuts one body and misses another is an
   * ordinary section, not a failure.
   *
   * Each region says whether its `boundary` is `exact` or `approximate`:
   * the kernel cuts curved faces into straight chords, and a region holding
   * any is a polygon with a polygon's area, not the true section.
   *
   * `bodyIds` names exactly what to section. Omitting it falls back to the
   * document's own visibility, which is NOT what a viewport is showing —
   * hiding or isolating a body is device-local view state the adapter
   * cannot see. A caller that has that state must pass its own list.
   */
  sectionOutline(
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds?: BodyId[],
    options?: SectionOutlineOptions
  ): Promise<SectionOutlineReport>;
  /**
   * Settles the boundary check a `deferBoundaryCheck` section left pending,
   * on `document`'s build: each region's verdict in the report's order, as
   * the immediate check would have given it. `null` when the token is not
   * the latest deferred section's, or the build no longer holds the solids
   * it was cut from — the boundary then stays unverified, never exact.
   *
   * `cancellation` stops it at the next safe point — a source read or a
   * feature boundary of its build, or between two probes — rejecting typed
   * as a cancelled build; `yieldControl` is awaited at each of those, so a
   * caller can read the message that withdraws it.
   */
  checkSectionBoundary(
    document: ProjectDocument,
    token: string,
    options?: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
    }
  ): Promise<SectionBoundaryReport>;
  /**
   * The same section written as a DXF R12 drawing in millimetres (or
   * `options.units`, which the header then declares). Edges are written as
   * the kernel holds them, so a region `sectionOutline` reports as
   * `approximate` is written as straight segments, not arcs.
   * Fails closed: a body the plane cuts but the kernel cannot section
   * refuses the whole export rather than quietly dropping a region.
   *
   * `bodyIds` carries the same meaning as on `sectionOutline`, and callers
   * that draw a section on screen should pass the same list to both — a
   * drawing of a different set of bodies from the one on screen is a
   * drawing of something the user never saw.
   *
   * `sampledCurves` counts the curves written as straight segments (an
   * ellipse, a spline), which an exact boundary can still hold (#2349).
   */
  exportSectionDxf(
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds?: BodyId[],
    options?: ExportUnitOptions
  ): Promise<DxfExport>;
  /**
   * One saved sketch's own 2D geometry as a DXF R12 drawing in millimetres
   * (or `options.units`) —
   * the manufacturing export. Exact local-plane LINE/CIRCLE/ARC output, with
   * rectangles and polygons lowered to their authored edge lines, construction
   * geometry excluded, and every other case refused by name rather than
   * silently dropped. See `docs/plans/sketch-dxf-export-plan.md`.
   */
  exportSketchDxf(
    document: ProjectDocument,
    sketchId: SketchId,
    options?: ExportUnitOptions
  ): Promise<string>;
  /**
   * The same sketch geometry as `exportSketchDxf`, as an SVG drawing in the
   * DOCUMENT's units: one user unit per document unit, a viewBox over the
   * exact curve extent, and a physical width/height so it opens at 1:1. Lines,
   * arcs and circles stay exact SVG elements; the refusals are the DXF ones.
   */
  exportSketchSvg(
    document: ProjectDocument,
    sketchId: SketchId,
    options?: { transparent?: boolean }
  ): Promise<string>;
  /**
   * One planar sketch edit on the kernel's 2D operations: a corner fillet, a
   * corner chamfer, or a closed-loop offset. Purely geometric — the caller
   * owns which entities the answer replaces and what constrains them.
   */
  sketchPlanarOperation(
    operation: SketchPlanarOperation
  ): Promise<SketchPlanarResult>;
  inspectStep(
    data: string | ArrayBuffer,
    options?: { structure?: boolean }
  ): Promise<{
    solid: boolean;
    valid: boolean;
    volume: number;
    /** Accepted indices in the original kernel import order, before rejection filtering. */
    solidIndices: number[];
    /**
     * Why the probe answered as it did, when there is something to say. K0.6:
     * the probe never raises, so a parse error or a rejected open shell has to
     * come back through the value.
     */
    reason?: string;
    /** I02: the product structure, when the indices number its solids. */
    structure?: StepStructure;
    /** I02: why the structure reader refused, when the flat one stood in. */
    structureRefusal?: string;
  }>;
  /**
   * On-demand per-face recognition of one imported STEP face (Phase D of the
   * imported STEP edit plan). Rebuilds the document's exact geometry on the
   * long-lived history kernel — a prefix restore, not a throwaway rebuild —
   * then runs the existing `recognizeImportedFeature` module against the
   * resolved face and returns a typed result.
   *
   * Display-only: the sole edit committed through recognition remains the
   * existing through-hole diameter resize. The returned dimensions are in
   * document units; refusals carry the module's typed reason. Read-only over
   * the kernel: resolved handles are never mutated, and a miss resolves as
   * `seed-face-missing` rather than throwing.
   */
  recognizeImportedFace(input: {
    document: ProjectDocument;
    bodyId: BodyId;
    /** ADR-011 face hash plus optional v5 lineage reference. */
    faceHash: number;
    faceReference?: FaceTopologyReferenceV5;
  }): Promise<FaceRecognitionSummary>;
  /**
   * The feature Remus's feature model reads at one face of an imported
   * body: kind, dimensions in document units with their editability,
   * deletability and quality. Read-only; a stale pick or a refused reading
   * answers `unavailable` with its reason.
   */
  readImportedFeature(input: {
    document: ProjectDocument;
    bodyId: BodyId;
    faceHash: number;
    faceReference?: FaceTopologyReferenceV5;
  }): Promise<ImportedFeatureReading>;
  dispose(): void;
  /** End disposable drag work on the serialized worker owner. */
  releaseEditPreview?(): void;
}

export type MassPropertiesRead =
  | {
      status: 'ready';
      properties: BodyMassProperties;
      epoch: number;
    }
  | {
      status: 'unavailable';
      code: 'stale' | 'unsupported' | 'integration-failed';
      reason: string;
      epoch: number | null;
    };

/** What Draw asks of a configuration row (`drawConfigurationRow`). */
export interface DrawRowRequest {
  /**
   * The bodies the row's views draw: each one's display body, drawing
   * tessellation and mass properties are read.
   */
  bodyIds: BodyId[];
  /** Each section view's cut, by its plane's key (`sectionPlaneKey`). */
  sections: { key: string; plane: DrawingSectionPlane; bodyIds: BodyId[] }[];
  /**
   * #2552: keep every body the build has in `DrawRowResult.geometry`, not
   * only the ones asked for. Assemble and View draw the whole row from it
   * (and the row's health reads its status), with no drawing tessellation
   * or mass of their own.
   */
  everyBody?: boolean;
}

/**
 * #2552: how a configuration row's build can be stopped part way: the
 * cancellation it checks, and a turn for the worker's messages between
 * steps, so a cancellation can arrive while it runs.
 */
export interface RowBuildInterrupt {
  cancellation?: BuildCancellationSignal;
  yieldControl?: () => Promise<void> | void;
}

/** What `ExactKernelAdapter.drawConfigurationRow` makes of a row. */
export type DrawRowResult =
  | {
      kind: 'built' | 'stand-in';
      /** The row applied, with its driven sketches solved. */
      row: ProjectDocument;
      /** A stand-in that waited on a font or a source. */
      waiting: boolean;
      /**
       * The display geometry of the build, holding only the bodies asked
       * for (as many as the build has): what dimensions measure. Every
       * body it has with `DrawRowRequest.everyBody`.
       */
      geometry: GeometryReadyState;
      /** Each asked body's drawing tessellation, as `drawingTessellation`. */
      tessellations: Record<BodyId, DrawingBodyTessellation>;
      /** Why the tessellations could not be made (too large, say). */
      tessellationError?: string;
      /**
       * Each section's cut bodies, or why it cannot be cut: `missed` when
       * the plane crosses none of them (#2900), not when the cut failed.
       * #2554: `missing` names, with why, each body asked of the cut that
       * the build has no geometry for (hidden or not built in the row):
       * left out of the cut, and refusing only the views that draw it.
       */
      sections: Record<
        string,
        | {
            bodies: Record<BodyId, DrawingSectionBody>;
            missing?: Record<BodyId, string>;
          }
        | { refusal: string; missed?: true; missing?: Record<BodyId, string> }
      >;
      /** Each asked body's mass properties and exact volume. */
      mass: Record<BodyId, DocumentMassRead>;
    }
  | {
      kind: 'failed';
      stage: 'apply' | 'solve' | 'build';
      reason: string;
      /** The sketch the failure names, if any. */
      sketchId?: string;
      /** That sketch's status, as the sketch panel says it. */
      status?: string;
      /** The solver failed this moment: nothing is known of the row. */
      transient: boolean;
    };

/** One body's mass in `DrawRowResult.mass`. */
export type DocumentMassRead =
  | { status: 'ready'; properties: BodyMassProperties; volume: number }
  | { status: 'unavailable'; reason: string };

/**
 * Ceiling on retained exact import arena bytes, including the active document.
 * Oversized imports still build exactly but do not enter this optional cache.
 */
export const MAX_IMPORTED_STEP_CACHE_BYTES = 64 * 1024 * 1024;
/** Budget for converted imported-mesh payloads; see `ImportedMeshCache`. */
export const MAX_IMPORTED_MESH_CACHE_BYTES = 64 * 1024 * 1024;

export interface ExactKernelAdapterOptions {
  /**
   * Produces the raw source bytes for a reference-form import. Absent means
   * only legacy embedded imports can rebuild — a reference then fails with an
   * explicit error instead of silently dropping the body. A rejection is a
   * miss this device may recover from (retried by the next sync, never
   * checkpointed) unless the error carries `permanent: true`. `signal`
   * aborts when the build that asked is superseded.
   */
  resolveSourceBytes?: (
    ref: ImportedSourceReference,
    context: {
      artifactId: ArtifactId;
      sourceName: string;
      signal?: AbortSignal;
    }
  ) => Promise<Uint8Array>;
  /**
   * Overrides {@link MAX_IMPORTED_STEP_CACHE_BYTES}. Zero disables import
   * caching; nothing in the app sets it.
   */
  importedStepCacheBytes?: number;
  /**
   * Overrides {@link RESTORE_PUBLICATION_MESH_BYTES}; nothing in the app
   * sets it.
   */
  restorePublicationMeshBytes?: number;
  /**
   * The device-local store of STEP translations (W01). Before a rebuild
   * reads a reference-form import's source, the prefetch asks it for that
   * source's translation; a hit skips both the source read and the
   * translator, and a translation the rebuild had to run is saved to it.
   * Absent, or any miss, translates exactly as before. A rebuild asks it
   * only for a source {@link sourceAvailable} confirms.
   */
  stepTranslations?: StepTranslationStore;
  /**
   * Whether {@link resolveSourceBytes} would serve this source right now,
   * answered without reading it. A rebuild adopts a stored translation only
   * for a source this confirms, so a translation never makes a body
   * buildable that reading its source could not (W01). Absent, a rebuild
   * never reads the translation store. Never rejects; false on any doubt.
   */
  sourceAvailable?: (
    ref: ImportedSourceReference,
    context: {
      artifactId: ArtifactId;
      sourceName: string;
      signal?: AbortSignal;
    }
  ) => Promise<boolean>;
  /**
   * Overrides {@link MAX_IMPORTED_MESH_CACHE_BYTES}. Zero disables mesh
   * conversion caching; nothing in the app sets it.
   */
  importedMeshCacheBytes?: number;
  /**
   * Overrides {@link MAX_HISTORY_CHECKPOINTS}, the maximum number of retained
   * feature prefixes (not a byte budget). Zero disables history caching.
   */
  historyCheckpointLimit?: number;
  /** Admission budget for accounted checkpoint topology bytes, not total RSS. */
  historyCheckpointEstimatedBytes?: number;
  /**
   * Overrides the retired-slot thresholds of {@link historyArenaWear}. Tests
   * wear an arena out in a few edits; nothing in the app sets it.
   */
  historyArenaRetention?: HistoryArenaRetentionLimits;
  /**
   * Overrides {@link MAX_MEASURED_SHAPE_CACHE_BYTES}. Tests pin the byte
   * budget without building a document large enough to exceed the real one;
   * nothing in the app sets it.
   */
  measuredShapeCacheBytes?: number;
  /**
   * Observes each sync's cache outcome. Tests assert restores actually
   * happen — correctness alone cannot distinguish a hit from a rebuild.
   */
  onRebuildCacheEvent?: (event: RebuildCacheEvent) => void;
  /** Session-local H02 benchmark counters; disabled for ordinary workers. */
  measurementCacheDiagnostics?: boolean;
  /**
   * Publish an unchanged body's retained measurement as is instead of a
   * fresh copy: its mesh buffers, `bbox` and `topology` are then the same
   * objects in every sync that reuses it, and in a sync's geometry-ready
   * publication and its final state. Such a caller must treat body meshes
   * and topology as immutable and copy them before transferring or editing
   * them. Diffing callers then see unchanged bodies by identity instead of
   * comparing every buffer, and each sync skips one copy per body. Off by
   * default: results are otherwise caller-owned, as documented on
   * `storeMeasuredShape`.
   */
  shareRetainedMeasurements?: boolean;
  /**
   * F06 (#2464): stores in `row` (a configuration row applied to `source`)
   * the solved geometry of each sketch the change of parameter values
   * drives, solving with `solve` (this adapter's `solveSketch`), and throws,
   * naming the sketch, when one does not settle: an Error whose message is
   * the reason and whose `sketchId` is the sketch. Every build of another
   * row runs it (`buildConfigurationRowWith`): an export's pinned rows and
   * its named row, and an interference check's pinned rows, as Assemble's
   * viewport builds them. The solver is the adapter's; storing an outcome
   * is the document layer's (`solvedConfigurationRow` in the app), which
   * this package does not depend on.
   *
   * Required of any adapter that builds another row: without it every such
   * build refuses (`ConfigurationRowSolveMissingError`), so no row is ever
   * built from the sketch geometry stored for the active row.
   */
  solveConfigurationRowSketches?: (
    source: ProjectDocument,
    row: ProjectDocument,
    solve: (
      document: ProjectDocument,
      sketchId: SketchId
    ) => Promise<SketchSolveOutcome>
  ) => Promise<ConfigurationRowSketchSolve>;
}

/**
 * F06 (#2464): what `ExactKernelAdapterOptions.solveConfigurationRowSketches`
 * makes of a row.
 */
export interface ConfigurationRowSketchSolve {
  /** The row with every driven sketch's solved geometry stored. */
  document: ProjectDocument;
  /**
   * Every sketch the row may drive: those solved, and those the rebuild
   * solves (a linked projection's). A build of the row in which one of
   * them, or a feature reading one, fails is a failed row.
   */
  drivenSketchIds: readonly SketchId[];
  /**
   * The writes that stored the solve, in order: the row applied to the
   * same model and given these (`updateSketchObjects`) is `document`.
   */
  updates: readonly SketchObjectUpdateInput[];
}

/**
 * F06 (#2464): an adapter built without
 * `ExactKernelAdapterOptions.solveConfigurationRowSketches` was asked to
 * build another configuration row. It refuses the whole operation: the row
 * would otherwise be built from the active row's sketch geometry.
 */
export class ConfigurationRowSolveMissingError extends Error {
  constructor() {
    super(
      'This exact kernel cannot solve the sketches of another configuration row (it was created without solveConfigurationRowSketches), so it builds no other row.'
    );
    this.name = 'ConfigurationRowSolveMissingError';
  }
}

/**
 * F06 (#2464): the sketch solver itself failed (it threw, twice) while a
 * row's sketches were solved: a failure of this moment, not of the row.
 * An export refuses rather than write the active row's geometry, an
 * interference check reads the row as unknown and provisional, and
 * nothing holds it as the row's outcome.
 */
export class ConfigurationRowSolveTransientError extends Error {
  constructor(rowName: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `The sketches of configuration “${rowName}” could not be solved just now (${reason}). Try again.`
    );
    this.name = 'ConfigurationRowSolveTransientError';
  }
}

/**
 * F06 (#2464): a sketch a row drives (`ConfigurationRowSketchSolve`), or a
 * feature that reads one, failed in the row's build: a failed row, named
 * by the sketch's reason. A linked sheet the rebuild cannot solve against
 * the row's moved edge is one.
 */
class ConfigurationRowSketchFailure extends Error {
  constructor(
    message: string,
    readonly sketchId: SketchId,
    /** Why the sketch could not follow, as its status says it. */
    readonly status?: string
  ) {
    super(message);
  }
}

/**
 * F06 (#2464): the sketch a row's failed solve names (an error carrying
 * `sketchId`: `ConfigurationRowSketchFailure`, or the row solve's own
 * error), or null.
 */
function rowFailureSketchId(error: unknown): SketchId | null {
  if (!(error instanceof Error)) return null;
  const sketchId = (error as Error & { sketchId?: unknown }).sketchId;
  return typeof sketchId === 'string' ? (sketchId as SketchId) : null;
}

/**
 * F06 (#2464): a failure that says nothing of any row: a cancelled build,
 * or a kernel built without a row solve, which refuses every other row.
 * `buildConfigurationRowWith` rethrows these rather than fail the row. A
 * solver that failed this moment (`ConfigurationRowSolveTransientError`)
 * fails the row, and each reader says it is of the moment.
 */
function isRowBuildInterruption(error: unknown): boolean {
  return (
    isBuildCancelled(error) ||
    error instanceof ConfigurationRowSolveMissingError
  );
}

/** F06 (#2463): a failed row solve's status, as the sketch panel says it. */
function rowFailureStatus(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const status = (error as Error & { status?: unknown }).status;
  return typeof status === 'string' ? status : null;
}

/** F06 (#2464): the row failed only because the solver failed this moment. */
function isTransientRowFailure(row: FailedExportRow): boolean {
  return row.failure.error instanceof ConfigurationRowSolveTransientError;
}

/**
 * F06 (#2464): the bodies row `rowId` of `document` hides by its own cells,
 * or null when the row cannot even be applied, so nothing is known of it.
 */
function failedRowHiddenBodies(
  document: ProjectDocument,
  rowId: string
): ReadonlySet<BodyId> | null {
  try {
    return getParameterHiddenBodyIds(documentForConfiguration(document, rowId));
  } catch {
    return null;
  }
}

/**
 * F06 (#2464): every body a part pinned to a failed row may stand for: the
 * body the model's own build shows for it (`assemblyComponentBodies`, as
 * Assemble resolves it) and every body its material reaches
 * (`pinnedPartDependents`). A failed row says nothing of which body it would
 * show, so none is guessed.
 */
function failedPinCandidates(
  document: ProjectDocument,
  component: AssemblyComponent,
  activeBody: BodyId | null
): Set<BodyId> {
  const out = pinnedPartDependents(document, component);
  if (activeBody) out.add(activeBody);
  return out;
}

/**
 * F06 (#2464): `component`'s body and every body whose material or geometry
 * depends on it, by the walk an edit is validated with (`bodyDependents`).
 */
function pinnedPartDependents(
  document: ProjectDocument,
  component: AssemblyComponent
): Set<BodyId> {
  return bodyDependents(document, component.bodyId).bodies;
}

/**
 * F06 (#2464): every body a component among `componentIds` may be drawn
 * as, by Assemble's own resolver (`assemblyComponentBodyCandidates`): its
 * body while that stands, and otherwise every body the resolver searches.
 * A part pinned to the failed row `rowId` is read in that row's document,
 * which no build holds, so what stands there is what no feature of it
 * consumes; any other part is read in the model. An interference check
 * poses nothing else.
 */
function checkedComponentCandidates(
  document: ProjectDocument,
  rowId: string,
  componentIds: ReadonlySet<string>
): Set<BodyId> {
  let row: ProjectDocument | null;
  try {
    row = documentForConfiguration(document, rowId);
  } catch {
    row = null;
  }
  const standsIn = (source: ProjectDocument) => {
    const order = new Set(source.bodyOrder);
    const consumed = new Set<BodyId>();
    for (const feature of listNodesByKind(source, 'feature'))
      for (const bodyId of featureConsumedBodyIds(feature))
        consumed.add(bodyId);
    return (bodyId: BodyId) => order.has(bodyId) && !consumed.has(bodyId);
  };
  const inModel = standsIn(document);
  const inRow = row ? standsIn(row) : null;
  const out = new Set<BodyId>();
  for (const component of document.assembly?.components ?? []) {
    if (!componentIds.has(component.id)) continue;
    const pinned = component.configurationId === rowId;
    const source = pinned && row ? row : document;
    const stands = pinned && inRow ? inRow : inModel;
    for (const bodyId of assemblyComponentBodyCandidates(
      source,
      component.bodyId,
      stands
    ))
      out.add(bodyId);
  }
  return out;
}

/**
 * F06 (#2464): whether a part pinned to a failed row, standing for
 * `bodies`, is hidden: every one of them hidden both in the model and in
 * the row's own cells (`rowHidden`; unknown, and so not hidden, when the
 * row cannot even be applied).
 */
function failedPinHidden(
  document: ProjectDocument,
  bodies: ReadonlySet<BodyId>,
  rowHidden: ReadonlySet<BodyId> | null
): boolean {
  if (!rowHidden) return false;
  const hiddenInModel = getParameterHiddenBodyIds(document);
  return [...bodies].every(
    (bodyId) => hiddenInModel.has(bodyId) && rowHidden.has(bodyId)
  );
}

/**
 * F06 (#2464): the rows an export of `bodyIds` builds: those of the parts
 * Assemble draws in it (`assemblyExportRowIds`), and those of the parts
 * whose material any body in it may carry (`pinnedPartDependents`: a union's
 * second operand, either half of a split), so a row that fails is known to
 * the export before it writes a body holding the part.
 *
 * AS09 (#3045): with `solves` (the adapter has a row solve), an export
 * placing a part of an assembly with joints builds every pinned row, in
 * scope or not, as a whole-model export does: its solve leaves out the
 * parts Assemble's leaves out (`exportOpenLoopRefusal`), read from the
 * builds themselves, never from the document's stored geometry, which can
 * lag behind a switch of configuration.
 */
function exportRowIdsFor(
  document: ProjectDocument,
  bodyIds: readonly BodyId[] | undefined,
  solves: boolean
): string[] {
  const set = document.assembly;
  const table = document.configurations;
  const scope = new Set(bodyIds);
  const every =
    !bodyIds ||
    (solves &&
      !!set?.joints.length &&
      [
        ...assemblyComponentBodies(document, (id) => scope.has(id)).values()
      ].some(Boolean));
  const rowIds = new Set(
    assemblyExportRowIds(document, every ? undefined : bodyIds)
  );
  if (every || !set || !table) return [...rowIds];
  for (const component of set.components) {
    const rowId = component.configurationId;
    if (
      rowId === undefined ||
      rowId === table.activeRowId ||
      rowIds.has(rowId) ||
      !table.rows.some((row) => row.id === rowId)
    )
      continue;
    if (
      [...pinnedPartDependents(document, component)].some((id) => scope.has(id))
    )
      rowIds.add(rowId);
  }
  return [...rowIds];
}

/** F06 (#2464): a part in an export's or a check's scope pinned to a failed row. */
interface FailedPinPart {
  component: AssemblyComponent;
  rowId: string;
  /** The bodies the part may stand for (`failedPinCandidates`). */
  bodies: Set<BodyId>;
}

/**
 * F06 (#2464): the parts pinned to a row that failed
 * (`AssemblyExportRows.failed`) that an export of `scope` (every part,
 * without it) holds. A failed row is never asked which body it would have
 * shown: each part stands for every body it may (`failedPinCandidates`).
 * It is in the export when any of them is in `scope`, and left alone as
 * hidden only when every one of them is hidden both in the model and in
 * the row's own cells, as on main. Every other such part refuses the
 * export (`failedPinError`).
 */
function failedPinParts(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows,
  scope: readonly BodyId[] | undefined
): FailedPinPart[] {
  const set = document.assembly;
  if (!set || rows.failed.size === 0) return [];
  const shown = assemblyComponentBodies(document, exportBuiltBody(build));
  const scoped = scope ? new Set(scope) : null;
  const out: FailedPinPart[] = [];
  for (const component of set.components) {
    const rowId = component.configurationId;
    const row = rowId === undefined ? undefined : rows.failed.get(rowId);
    if (!rowId || !row) continue;
    const bodies = failedPinCandidates(
      document,
      component,
      shown.get(component.id) ?? null
    );
    if (scoped && ![...bodies].some((bodyId) => scoped.has(bodyId))) continue;
    if (failedPinHidden(document, bodies, row.hidden)) continue;
    out.push({ component, rowId, bodies });
  }
  return out;
}

/**
 * F06 (#2464): why an export of `scope` cannot be written while a part in
 * it is pinned to a row that failed (`failedPinParts`), or null. Every such
 * part refuses: the refusal names each part, its row and the row's reason.
 * When every such row failed only because the solver failed this moment,
 * that error is the refusal as it is, so the app says to try again.
 */
function failedPinError(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows,
  scope: readonly BodyId[] | undefined,
  /**
   * #2463: the parts the user chose to export using the active
   * configuration: each one here that would refuse is substituted instead
   * (`substituted`), unless its row failed only for this moment.
   */
  override: RowOverrideSet = NO_ROW_OVERRIDE
): { error: Error | null; substituted: SubstitutedPart[] } {
  const substituted: SubstitutedPart[] = [];
  const parts = failedPinParts(document, build, rows, scope).filter(
    ({ component, rowId, bodies }) => {
      const row = rows.failed.get(rowId)!;
      if (isTransientRowFailure(row) || override.get(component.id) !== rowId)
        return true;
      substituted.push({
        part: rowSubstitution(document, component, rowId, row.failure),
        bodies
      });
      return false;
    }
  );
  if (parts.length === 0) return { error: null, substituted };
  const transient = parts.map(({ rowId }) => rows.failed.get(rowId)!);
  if (transient.every(isTransientRowFailure))
    return {
      error: transient[0]!.failure.error as ConfigurationRowSolveTransientError,
      substituted
    };
  return {
    error: new PinnedRowRefusalError(
      failedPinRefusal(
        'Export refused',
        document,
        parts.map(({ component, rowId }) => ({
          name: component.name,
          rowId,
          reason: rows.failed.get(rowId)!.failure.reason
        }))
      ),
      parts.flatMap(({ component, rowId }) => {
        const row = rows.failed.get(rowId)!;
        return isTransientRowFailure(row)
          ? []
          : [rowSubstitution(document, component, rowId, row.failure)];
      }),
      { cause: rows.failed.get(parts[0]!.rowId)!.failure.error }
    ),
    substituted
  };
}

/**
 * #2463: a part an export writes using the active configuration, with every
 * body it may stand for (its own and its dependents, `failedPinCandidates`):
 * the file records it only when one of them is written.
 */
interface SubstitutedPart {
  part: RowSubstitution;
  bodies: ReadonlySet<BodyId>;
}

/** #2463: the substituted parts a file of `written` holds, to record. */
function writtenSubstitutions(
  substituted: readonly SubstitutedPart[],
  written: readonly BodyId[]
): RowSubstitution[] {
  const held = new Set(written);
  return substituted
    .filter(({ bodies }) => [...bodies].some((bodyId) => held.has(bodyId)))
    .map(({ part }) => part);
}

/**
 * #2463: the parts an export was told to write using the active
 * configuration (`ExactExportTarget.activeRowFor`), each by the row it
 * names: a part pinned elsewhere now is not substituted.
 */
type RowOverrideSet = ReadonlyMap<string, string>;

const NO_ROW_OVERRIDE: RowOverrideSet = new Map();

function rowOverrideSet(
  override: readonly ActiveRowOverride[] | undefined
): RowOverrideSet {
  return override && override.length > 0
    ? new Map(override.map(({ componentId, rowId }) => [componentId, rowId]))
    : NO_ROW_OVERRIDE;
}

/**
 * #2463: `component`, pinned to `rowId`, as an export substitutes it: a
 * stand-in with no more than `failure`'s words, or a failed row with its
 * stage and the sketch and solve status a failed solve names, so the app
 * says it as the configuration table does (`describeRowHealth`).
 */
function rowSubstitution(
  document: ProjectDocument,
  component: Pick<AssemblyComponent, 'id' | 'name'>,
  rowId: string,
  failure: FailedConfigurationRow | string
): RowSubstitution {
  const rows = document.configurations?.rows ?? [];
  const activeRowId = document.configurations?.activeRowId;
  const named = (typeof failure === 'string' ? null : failure.error) as {
    sketchId?: unknown;
    status?: unknown;
  } | null;
  return {
    componentId: component.id,
    componentName: component.name,
    rowId,
    rowName: rows.find((row) => row.id === rowId)?.name ?? rowId,
    activeRowName:
      rows.find((row) => row.id === activeRowId)?.name ?? 'the model',
    activeRowId: activeRowId ?? null,
    ...(typeof failure === 'string'
      ? { kind: 'stand-in' as const, reason: failure }
      : {
          kind: 'failed' as const,
          reason: failure.reason,
          failure: {
            stage: failure.stage,
            ...(typeof named?.sketchId === 'string'
              ? { sketchId: named.sketchId }
              : {}),
            ...(typeof named?.status === 'string'
              ? { status: named.status }
              : {})
          }
        })
  };
}

/**
 * #2463: a mesh export may be told which parts to write using the active
 * configuration (`activeRowFor`), and says which it did (`onSubstituted`).
 */
export interface MeshRowOverrideOptions {
  activeRowFor?: readonly ActiveRowOverride[];
  onSubstituted?(substitutions: readonly RowSubstitution[]): void;
}

/**
 * #2825: a mesh file of the active row reads its builds' failures as STEP
 * and IGES of it do (`exactExportSelectionIn`): the model's, and those of
 * the row each part in scope is pinned to, built here whether or not the
 * app has built it. What a failure holds back is left out and said, and a
 * file a failure leaves nothing of is refused with that reason.
 */
export interface MeshExportFailureOptions {
  /** The reader STEP and IGES take (`ExactExportPlanOptions.failures`). */
  failures?: ExactExportFailureReader;
  /**
   * Hears, before the file is written, how many bodies it holds and what
   * the failures keep out of it or mark in it. Only with `failures`.
   */
  onScope?(scope: MeshExportScope): void;
}

/**
 * #2860: the mesh check of the export's own request: its failure reader,
 * the parts the user chose to write using the active configuration
 * (`activeRowFor`), the formats its files are written in and whether it
 * writes one file per body (`perBody`), so the check measures what the
 * export writes and refuses what it refuses.
 */
export type MeshQualityOptions = MeshExportTolerances &
  Pick<MeshExportFailureOptions, 'failures'> &
  Pick<MeshRowOverrideOptions, 'activeRowFor'> & {
    formats?: readonly MeshExportFormat[];
    perBody?: boolean;
  };

/** #2825: what a mesh file of the active row holds and owes a note for. */
export interface MeshExportScope {
  bodyCount: number;
  failures: ExactExportFailures;
}

/** Why a stand-in row refuses an export, in the refusal's words. */
const STAND_IN_ROW_REASON =
  'a feature failed to rebuild in it. Fix or suppress the failed feature in that configuration to export it';

/**
 * #2463: what an export of `scope` makes of the parts pinned to rows that
 * cannot be built (`AssemblyExportRows`): the draw it writes from, the parts
 * the user chose to write using the active configuration, and the stand-in
 * parts still refusing it, which the user may choose to substitute.
 *
 * A part pinned to a failed row refuses the export (`failedPinError`),
 * offering every non-transient such part and every stand-in part in scope.
 * A substituted part is left out of the draw: the file takes it as the
 * model has it, in the active configuration, like a part that follows it.
 */
function pinnedRowGate(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows,
  scope: readonly BodyId[] | undefined,
  override: RowOverrideSet,
  failures?: ExactExportFailureReader
): {
  draw: AssemblyRowDraw;
  substituted: SubstitutedPart[];
  standInSubstitutable: RowSubstitution[];
} {
  const pinned = failedPinError(document, build, rows, scope, override);
  let draw = assemblyExportDraw(document, build, rows, failures);
  const substituted = [...pinned.substituted];
  const standIns: RowSubstitution[] = [];
  const seen = new Set<string>();
  for (const [, part] of assemblyExportRowEntries(draw, scope)) {
    const row = rows.built.get(part.rowId);
    if (
      !row?.standIn ||
      row.waiting ||
      seen.has(part.componentId) ||
      part.liveBodyId === null ||
      part.rowBodyId === null ||
      row.meshes.has(part.rowBodyId) ||
      !row.solids.has(part.rowBodyId)
    )
      continue;
    seen.add(part.componentId);
    const said = rowSubstitution(
      document,
      { id: part.componentId, name: part.componentName },
      part.rowId,
      STAND_IN_ROW_REASON
    );
    if (override.get(part.componentId) === part.rowId) {
      const component = document.assembly?.components.find(
        (entry) => entry.id === part.componentId
      );
      substituted.push({
        part: said,
        bodies: component
          ? failedPinCandidates(document, component, part.liveBodyId)
          : new Set([part.liveBodyId])
      });
    } else standIns.push(said);
  }
  if (pinned.error instanceof PinnedRowRefusalError)
    throw new PinnedRowRefusalError(
      pinned.error.message,
      [...pinned.error.substitutable, ...standIns],
      { cause: pinned.error.cause }
    );
  if (pinned.error) throw pinned.error;
  const left = new Set(
    substituted
      .filter(({ part }) => part.kind === 'stand-in')
      .map(({ part }) => part.componentId)
  );
  if (left.size > 0)
    draw = assemblyExportDraw(document, build, rows, failures, left);
  return { draw, substituted, standInSubstitutable: standIns };
}

/** `text` as a sentence: a full stop at its end. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * F06 (#2464): `lead` (“Export refused”, “Interference check refused”),
 * then, row by row, the parts in scope pinned to it and why the row cannot
 * be built.
 */
function failedPinRefusal(
  lead: string,
  document: ProjectDocument,
  parts: readonly { name: string; rowId: string; reason: string }[]
): string {
  const byRow = new Map<string, { names: string[]; reason: string }>();
  for (const { name, rowId, reason } of parts) {
    const row = byRow.get(rowId) ?? { names: [], reason };
    if (!row.names.includes(name)) row.names.push(name);
    byRow.set(rowId, row);
  }
  const said = [...byRow].map(([rowId, { names, reason }]) => {
    const rowName =
      document.configurations?.rows.find((entry) => entry.id === rowId)?.name ??
      rowId;
    const subject =
      names.length === 1
        ? `${names[0]} is`
        : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are`;
    return sentence(
      `${subject} shown in configuration “${rowName}”, which cannot be built: ${reason}`
    );
  });
  return `${lead}: ${said.join(' ')}`;
}

/**
 * F06 (#2464): why `build` of a row is a failed row, or null: a sketch of
 * `drivenSketchIds` whose solve against the row's own edges failed
 * (`sketchProjectionFailures`), said with the sketch's reason. Any other
 * failed feature, one reading a driven sketch included, is the build's
 * own record: a failure reader names what it leaves out (#2445).
 */
function drivenSketchFailure(
  document: ProjectDocument,
  build: Pick<ExactBuildResult, 'sketchProjectionFailures'>,
  drivenSketchIds: readonly SketchId[]
): ConfigurationRowSketchFailure | null {
  for (const sketchId of drivenSketchIds) {
    const failed = build.sketchProjectionFailures?.get(sketchId);
    if (failed === undefined) continue;
    const sketch = findSketch(document, sketchId);
    return new ConfigurationRowSketchFailure(
      `${sketch?.name ?? 'A sketch'} cannot be solved: ${failed}`,
      sketchId,
      failed
    );
  }
  return null;
}

/**
 * F06 (#2464): a transient refusal of row `rowId` when its build's sketch
 * solver threw (`ExactBuildResult.sketchSolverFaults`), or null.
 */
function rowSolverFault(
  document: ProjectDocument,
  rowId: string,
  build: Pick<ExactBuildResult, 'sketchSolverFaults'>
): ConfigurationRowSolveTransientError | null {
  const fault = build.sketchSolverFaults?.values().next().value;
  if (fault === undefined) return null;
  const rowName =
    document.configurations?.rows.find((entry) => entry.id === rowId)?.name ??
    rowId;
  return new ConfigurationRowSolveTransientError(rowName, new Error(fault));
}

/** F06 (#2464): the row solves one adapter holds (`solveConfigurationRow`). */
const ROW_SKETCH_SOLVE_LIMIT = 64;

/** One held row solve: the writes that made it, or why it did not settle. */
type HeldRowSketchSolve =
  | {
      drivenSketchIds: readonly SketchId[];
      updates: readonly SketchObjectUpdateInput[];
    }
  | { failure: string; sketchId?: SketchId; status?: string };

/** Bodies whose exact geometry descends from an imported STEP feature. */
function importedExactBodyIds(document: ProjectDocument): Set<BodyId> {
  const imported = new Set<BodyId>();
  for (const feature of listFeaturesInOrder(document)) {
    if (isFeatureSuppressed(feature)) {
      // A suppressed feature that passes its input through hands on the
      // input's imported geometry under its own result id.
      const source = suppressedPassThroughBody(feature);
      if (source !== null && imported.has(source) && feature.bodyId) {
        imported.add(feature.bodyId);
      }
      continue;
    }
    const data = feature.data;
    if (data.featureKind === 'imported-step' && feature.bodyId) {
      imported.add(feature.bodyId);
      continue;
    }
    const targetIsImported =
      'targetBodyId' in data &&
      data.targetBodyId !== undefined &&
      imported.has(data.targetBodyId);
    const booleanUsesImported =
      data.featureKind === 'boolean' &&
      data.targetBodyIds.some((bodyId) => imported.has(bodyId));
    if ((targetIsImported || booleanUsesImported) && feature.bodyId) {
      imported.add(feature.bodyId);
    }
    if (targetIsImported) {
      for (const bodyId of splitOtherBodyIds(data)) imported.add(bodyId);
    }
    if (targetIsImported)
      for (const bodyId of transformStampBodyIds(data)) imported.add(bodyId);
  }
  return imported;
}

/**
 * Published instead of measuring the opening of an imported body that is no
 * longer the import under fixed moves or rotations.
 */
const OPENING_NEEDS_RIGID_IMPORT =
  'Only an imported STEP body with at most fixed moves or rotations after import can be grown. This body has other history since import (a shape edit, scaling, parameter-driven placement or a boolean), so its opening is not measured.';

/**
 * Budget for retained per-body measurements. The cache holds at most one
 * entry per live body, so this only bites on huge documents; eviction drops
 * the oldest entries, which then simply re-measure on their next sync.
 */
const MAX_MEASURED_SHAPE_CACHE_BYTES = 128 * 1024 * 1024;

/** A cache proof failed; retry once in an empty kernel, never publish the hit. */
/** Exported for tests: a retained history that a build cannot trust. */
export class HistoryCacheIntegrityError extends Error {}

function isCheckpointHandle(handle: number): boolean {
  return Number.isSafeInteger(handle) && handle >= 0 && handle <= 0xffff_ffff;
}

/**
 * What a build read besides the document's content (`modelContentHash`):
 * which import sources it went without, which text faces had not loaded,
 * and what its features came to. The same document builds otherwise when a
 * source arrives or goes, or a face loads, so a result of one build is a
 * result of another only when both are the same.
 */
interface BuildEnvironment {
  /** What the build started from: known before it runs a feature. */
  inputs: string;
  /** The inputs and what the build made of them. */
  build: string;
}

/**
 * The inputs of a build about to run: the import sources the prefetch could
 * not obtain, for any reason, and the text objects still waiting on a face.
 */
function buildEnvironmentInputs(
  missingSources: ReadonlySet<string>,
  fontlessText: readonly string[]
): string {
  return JSON.stringify([[...missingSources].sort(), fontlessText]);
}

/**
 * What `build` came to, from the inputs it started with: each failed or
 * refused feature (a restored checkpoint's record included), the consumed
 * bodies and each body's solid count. A build a solver fault decided is
 * this moment's alone and matches no other.
 */
function buildEnvironmentOf(
  inputs: string,
  build: ExactBuildResult,
  fault: string | null
): BuildEnvironment {
  if (fault !== null) return { inputs: fault, build: fault };
  const failed = build.featureWarnings
    .filter(
      (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
    )
    .map((warning) => `${warning.featureId}:${warning.kind}`)
    .sort();
  const bodies = [...build.shapes]
    .map(([bodyId, shape]) => `${bodyId}:${shape.solids.length}`)
    .sort();
  return {
    inputs,
    build: JSON.stringify([inputs, failed, [...build.consumed].sort(), bodies])
  };
}

/** Each region's settled boundary, or null while any is still to check. */
function settledBoundaries(
  regions: ReadonlyArray<{
    boundary: SectionBoundaryProbes | SectionBoundaryFidelity;
  }>
): SectionBoundaryFidelity[] | null {
  const settled: SectionBoundaryFidelity[] = [];
  for (const { boundary } of regions) {
    if (typeof boundary !== 'string') return null;
    settled.push(boundary);
  }
  return settled;
}

function checkpointMemoryStats(
  kernel: RemusKernel
): CheckpointMemoryStats | undefined {
  const diagnostic = kernel as RemusKernel & {
    checkpointMemoryStats?: () => string;
  };
  return diagnostic.checkpointMemoryStats
    ? (JSON.parse(diagnostic.checkpointMemoryStats()) as CheckpointMemoryStats)
    : undefined;
}

/**
 * Keeps a build that may propose carrying a hash-only selection apart from
 * a plain build in the history cache: only a hash-only fillet or chamfer can
 * resolve differently between the two, and salting its digest invalidates
 * every checkpoint from it on.
 *
 * The salt is only needed once the two builds actually diverge, which they
 * do only where a stored hash fails to resolve (a carry proposes, a plain
 * build refuses). A checkpoint whose whole prefix resolved every hash-only
 * pick as stored is stored under its plain digests and marked
 * `carryNeutral`, so either kind of build may restore it; see
 * `buildWithHistoryCache`.
 */
function carryProposalSalt(
  feature: { data: { featureKind: string; edgeReferences?: unknown } },
  proposeCarry: boolean
): string {
  return proposeCarry &&
    (feature.data.featureKind === 'fillet' ||
      feature.data.featureKind === 'chamfer') &&
    feature.data.edgeReferences === undefined
    ? '|carry-proposal'
    : '';
}

/**
 * Each export solid's body name and display colour, in writer order: every
 * solid of a body carries that body's label. A body written from its part's
 * own row (F06) takes the colour resolved in that row, as Assemble draws it.
 */
function exportSolidLabels(
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId; solids: number[] }[],
  rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
): { name: string; color: string }[] {
  const names = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body.name])
  );
  const colors = exportChosenColors(document, bodies, rowSolids);
  return bodies.flatMap(({ bodyId, solids }, index) => {
    const label = {
      name: names.get(bodyId) ?? '',
      color: colors[index] ?? DEFAULT_BODY_COLOR
    };
    return solids.map(() => label);
  });
}

/**
 * Each written body's chosen colour (`passThroughChosenBodyColor`), or null
 * for the default: resolved in the document, or for a body written from its
 * part's own row, in that row (`RowWrittenBody.chosenColor`).
 */
function exportChosenColors(
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId }[],
  rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
): (string | null)[] {
  const resolve = chosenColorResolver(document);
  return bodies.map(({ bodyId }) => {
    const row = rowSolids.get(bodyId);
    return row ? row.chosenColor : resolve(bodyId);
  });
}

/**
 * F02: the row each written body comes from, or null for the active one.
 * The row and not its material: a row's build is kept across a material
 * change, which rebuilds nothing, so the caller reads its own document.
 */
function exportBodyRows(
  bodies: readonly { bodyId: BodyId }[],
  rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
): (WrittenBodyRow | null)[] {
  return bodies.map(({ bodyId }) => rowSolids.get(bodyId)?.row ?? null);
}

/** `passThroughChosenBodyColor` by body id, over one document's nodes. */
function chosenColorResolver(
  document: ProjectDocument
): (bodyId: BodyId) => string | null {
  const bodyNodes = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body])
  );
  const features = new Map(
    listNodesByKind(document, 'feature').map((feature) => [
      feature.featureId,
      feature
    ])
  );
  return (bodyId) => {
    const body = bodyNodes.get(bodyId);
    return body
      ? passThroughChosenBodyColor(
          body,
          (featureId) => features.get(featureId),
          (id) => bodyNodes.get(id)
        )
      : null;
  };
}

/**
 * The colour a body is drawn and exported in: its own chosen colour, or for
 * the result of a step that replaces its input (a fillet, a cut; running or
 * suppressed, #2206) its input's (`passThroughChosenBodyColor`), or the
 * neutral default. The viewport and
 * every STEP writer read this one rule, so an export is coloured as shown.
 */
function shownBodyColor(
  body: BodyNode,
  features: ReadonlyMap<FeatureId, FeatureNode>,
  bodies: ReadonlyMap<BodyId, BodyNode>
): string {
  return (
    passThroughChosenBodyColor(
      body,
      (featureId) => features.get(featureId),
      (bodyId) => bodies.get(bodyId)
    ) ?? DEFAULT_BODY_COLOR
  );
}

/**
 * AS04: where the assembly places each written body that one of its parts
 * shows: the part's solved pose (the stored joint values; never an exploded
 * offset), column-major, its translation in the file's length unit.
 */
function exportAssemblyPlacements(
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId }[],
  scale: number,
  /**
   * Whether the model shows a body (built, not consumed, not hidden by a
   * parameter): what a part resolves against, as Assemble resolves it,
   * whichever bodies this export happens to write.
   */
  isLive: (bodyId: BodyId) => boolean,
  /**
   * F06 (#2464): bodies written from a part's own row, each placed by the
   * part Assemble drew it for in that row (`rowWrittenParts`), never by
   * whichever part the model resolves to that body.
   */
  rowSolids: RowSolids = NO_ROW_SOLIDS
): Map<BodyId, number[]> {
  const placements = new Map<BodyId, number[]>();
  const set = document.assembly;
  if (!set || set.components.length === 0) return placements;
  const written = new Set(bodies.map(({ bodyId }) => bodyId));
  const shown = assemblyComponentBodies(document, isLive);
  for (const [bodyId, names] of sharedAssemblySourceNames(set, shown))
    if (written.has(bodyId))
      throw new Error(
        `This export cannot write shared-source assembly instances: ${names.join(', ')}.`
      );
  const stale = staleAssemblyComponents(shown);
  // A pinned row can supply geometry that the active model does not build.
  for (const { componentId } of rowSolids.values()) stale.delete(componentId);
  // AS09 (#2898, #3045): with joints, the check settles which pinned parts
  // the solve keeps (`exportOpenLoopRefusal`), and a loop open in that
  // solve would be written open: the export is refused, whole, whenever it
  // writes a part, whatever Assemble shows.
  if (
    set.joints.length > 0 &&
    [...shown.values(), ...rowSolids.keys()].some(
      (bodyId) => !!bodyId && written.has(bodyId)
    )
  ) {
    if (!exportLoopCheck)
      throw new Error('The assembly loop check is not loaded.');
    const refusal = exportLoopCheck(document, written, shown, rowSolids, stale);
    if (refusal) throw new Error(refusal);
  }
  const solution = solveAssembly(set, undefined, undefined, stale);
  const place = (bodyId: BodyId, componentId: string) => {
    const pose = solution.poses.get(componentId);
    if (!pose) return;
    const matrix = transformToMatrix4(pose);
    for (const index of [12, 13, 14]) matrix[index] = matrix[index]! * scale;
    placements.set(bodyId, matrix);
  };
  // Preserve the established display order if distinct source lineages
  // resolve to the same body.
  for (const component of set.components) {
    const bodyId = shown.get(component.id);
    if (!bodyId || !written.has(bodyId) || rowSolids.has(bodyId)) continue;
    place(bodyId, component.id);
  }
  for (const [bodyId, { componentId }] of rowSolids)
    if (written.has(bodyId)) place(bodyId, componentId);
  return placements;
}

/**
 * Whether the model shows a body, as Assemble resolves its parts: from the
 * exact build when there is one (built, with solids or a mesh reference's
 * facets, not consumed, not hidden by a parameter), else from the
 * document's own representations.
 */
function exportLiveBody(
  document: ProjectDocument,
  build?: ExactBuildResult
): (bodyId: BodyId) => boolean {
  if (!build) return (bodyId) => isLiveAssemblyBody(document, bodyId);
  const hidden = getParameterHiddenBodyIds(document);
  const built = exportBuiltBody(build);
  return (bodyId) => built(bodyId) && !hidden.has(bodyId);
}

/**
 * Whether an exact build holds a body: built, with solids or a mesh
 * reference's facets, and not consumed. Hidden bodies count; they are built.
 */
function exportBuiltBody(build: ExactBuildResult): (bodyId: BodyId) => boolean {
  return (bodyId) => {
    const shape = build.shapes.get(bodyId);
    return (
      !!shape &&
      (shape.solids.length > 0 || !!shape.referenceMesh) &&
      !build.consumed.has(bodyId)
    );
  };
}

/** Whether a column-major 4×4 is exactly the identity. */
function isIdentityMatrix(matrix: readonly number[]): boolean {
  return matrix.every((value, index) => value === (index % 5 === 0 ? 1 : 0));
}

/**
 * AS04: each written body's assembly placement (`exportAssemblyPlacements`)
 * where it moves the body at all, for a writer with no product structure
 * to carry it. IGES and the mesh formats bake it into the geometry, so the
 * file holds every part where the assembly solved it, as the STEP
 * occurrences place it.
 */
function bakedExportPlacements(
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId }[],
  scale: number,
  build: ExactBuildResult,
  rowSolids: RowSolids = NO_ROW_SOLIDS
): Map<BodyId, number[]> {
  const placements = exportAssemblyPlacements(
    document,
    bodies,
    scale,
    exportLiveBody(document, build),
    rowSolids
  );
  for (const [bodyId, matrix] of placements)
    if (isIdentityMatrix(matrix)) placements.delete(bodyId);
  return placements;
}

/** Points (x, y, z triples) carried by a column-major 4×4. */
function transformedPoints(
  points: ArrayLike<number>,
  matrix: readonly number[]
): Float64Array {
  const out = new Float64Array(points.length);
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i]!;
    const y = points[i + 1]!;
    const z = points[i + 2]!;
    for (let r = 0; r < 3; r += 1)
      out[i + r] =
        matrix[r]! * x +
        matrix[4 + r]! * y +
        matrix[8 + r]! * z +
        matrix[12 + r]!;
  }
  return out;
}

/** F06: a row an export's part names that built (or stood in). */
interface BuiltExportRow {
  /** The row's document, its driven sketches solved. */
  document: ProjectDocument;
  /** The bodies its exact build holds. */
  built: ReadonlySet<BodyId>;
  /** The built bodies that are mesh references (#2102). */
  meshes: ReadonlySet<BodyId>;
  /**
   * F06 (#2464): the exact solids, serialized, of each body of the row a
   * part pinned to it shows, by the row's body id: what an export writes
   * for the part.
   */
  solids: ReadonlyMap<BodyId, Uint8Array>;
  /** The build is a stand-in (`ConfigurationRowBuild`), not the row's own. */
  standIn: boolean;
  /** A stand-in that waited on a font or a source, and may yet build. */
  waiting: boolean;
  /** What the row's build says of itself, for a failure reader. */
  report?: ExportBuildReport;
}

/** F06 (#2464): a row an export's part names that failed: no geometry. */
interface FailedExportRow {
  failure: FailedConfigurationRow;
  /**
   * The bodies the row hides by its own cells, or null when it cannot
   * even be applied, for `failedPinParts`'s visibility rule.
   */
  hidden: ReadonlySet<BodyId> | null;
}

/**
 * F06: the configuration rows an export's parts name, each built on its own
 * (`assemblyExportRows`). Only `built` rows hold geometry; any part in
 * scope pinned to a `failed` one refuses the export (`failedPinError`).
 */
interface AssemblyExportRows {
  built: ReadonlyMap<string, BuiltExportRow>;
  failed: ReadonlyMap<string, FailedExportRow>;
}

/**
 * F06 (#2464): the parts an export holds that Assemble draws from their
 * own row (`assemblyExportRowEntries`), and how the file takes each:
 *
 * - An exact body of a row that built is written from that row's solids
 *   (`BuiltExportRow.solids`), under the model's live body the part stands
 *   for, at the part's place: the row as solved, never the active row.
 * - A mesh reference of a row is named (`meshes`) when `meshesNamed`, as
 *   STEP and IGES leave out every mesh reference; otherwise it refuses.
 * - A part whose row only stood in refuses, naming the part and why, and so
 *   does one the model holds no live body for, which the file would have
 *   to write under a body the active configuration does not build.
 */
/**
 * F06 (#2464): a body an export writes from its part's own row: that row's
 * serialized solids, and the part Assemble drew them for there.
 */
interface RowWrittenBody {
  solids: Uint8Array;
  componentId: string;
  /** The row, and the body it draws the part as there. */
  row: WrittenBodyRow;
  /**
   * #2206: the body's chosen colour as its row resolves it (that row's
   * suppressions included), or null for the default.
   */
  chosenColor: string | null;
}

/**
 * Bodies written from their part's row, by the model's live body id, and
 * (AS09, #3045) what the placing solve needs of the pinned rows: their
 * draw (`AssemblyRowDraw`, its `leftOut` parts) and the rows built, so
 * that it leaves out the parts Assemble's solve leaves out
 * (`exportOpenLoopRefusal`).
 * Carried on the map so that every writer it reaches has them; a copy
 * without them keeps those parts, as when their rows are not built.
 */
type RowSolids = ReadonlyMap<BodyId, RowWrittenBody> & {
  pinned?: { draw: AssemblyRowDraw; rows: AssemblyExportRows };
};

interface RowWrittenParts {
  /** By the model's live body id each is written under. */
  solids: Map<BodyId, RowWrittenBody> & RowSolids;
  /** Each id a written part answers to, to the live id it is written as. */
  writtenAs: Map<BodyId, BodyId>;
  /** Mesh-reference parts drawn from a row, by every id they answer to. */
  meshes: Map<BodyId, AssemblyRowDrawnPart>;
  refusal: string | null;
  /** #2463: the refusal is of parts whose row only stood in. */
  standIn: boolean;
}

function rowWrittenParts(
  document: ProjectDocument,
  rows: AssemblyExportRows,
  draw: AssemblyRowDraw,
  scope: readonly BodyId[] | undefined,
  meshesNamed: boolean
): RowWrittenParts {
  const solids = Object.assign(new Map<BodyId, RowWrittenBody>(), {
    pinned: { draw, rows }
  });
  const writtenAs = new Map<BodyId, BodyId>();
  const meshes = new Map<BodyId, AssemblyRowDrawnPart>();
  const unwritable: AssemblyRowDrawnPart[] = [];
  const unfinished: AssemblyRowDrawnPart[] = [];
  const colorIn = new Map<string, (bodyId: BodyId) => string | null>();
  for (const [bodyId, part] of assemblyExportRowEntries(draw, scope)) {
    const row = rows.built.get(part.rowId);
    const ids = [bodyId, part.componentBodyId, part.liveBodyId].filter(
      (id): id is BodyId => id !== null
    );
    if (part.rowBodyId !== null && row?.meshes.has(part.rowBodyId)) {
      if (!meshesNamed) unwritable.push(part);
      else for (const id of ids) meshes.set(id, part);
      continue;
    }
    const bytes =
      part.rowBodyId === null ? undefined : row?.solids.get(part.rowBodyId);
    if (!row || part.liveBodyId === null || !bytes) {
      unwritable.push(part);
      continue;
    }
    if (row.standIn) {
      unfinished.push(part);
      continue;
    }
    let resolve = colorIn.get(part.rowId);
    if (!resolve) {
      resolve = chosenColorResolver(row.document);
      colorIn.set(part.rowId, resolve);
    }
    solids.set(part.liveBodyId, {
      solids: bytes,
      componentId: part.componentId,
      row: { rowId: part.rowId, bodyId: part.rowBodyId! },
      chosenColor: resolve(part.rowBodyId!)
    });
    for (const id of ids) writtenAs.set(id, part.liveBodyId);
  }
  // #2808: a part whose live body another part stands for and draws
  // otherwise has no body of its own to be written under. Nor can one
  // whose row shows nothing for it be left out: the writers place and
  // count the live body by every part that stands for it, and its row's
  // failure, if any, is not the body's.
  // One that shows nothing matters only where that body is written: in
  // scope and not hidden by the model, which the writers skip.
  const scoped = scope ? new Set(scope) : null;
  const modelHidden = getParameterHiddenBodyIds(document);
  const shared = [...draw.shared.values()].filter((part) =>
    part.rowBodyId === null
      ? part.liveBodyId !== null &&
        !modelHidden.has(part.liveBodyId) &&
        (!scoped || scoped.has(part.liveBodyId))
      : !scoped ||
        scoped.has(part.componentBodyId) ||
        (part.liveBodyId !== null && scoped.has(part.liveBodyId))
  );
  const refusal =
    shared.length > 0
      ? assemblySharedRowRefusal(document, shared)
      : unfinished.length > 0
        ? failedPinRefusal(
            'Export refused',
            document,
            unfinished.map((part) => ({
              name: part.componentName,
              rowId: part.rowId,
              reason: rows.built.get(part.rowId)!.waiting
                ? 'it is still waiting on a font or an imported file. Try again in a moment'
                : STAND_IN_ROW_REASON
            }))
          )
        : unwritable.length > 0
          ? assemblyExportRowRefusal(document, unwritable)
          : null;
  return {
    solids,
    writtenAs,
    meshes,
    refusal,
    standIn: unfinished.length > 0
  };
}

/** The bodies an export writes, and the row solids some of them take. */
interface ExportBodies {
  bodyIds: BodyId[];
  /** By the model body id each is written under (`rowWrittenParts`). */
  rowSolids: RowSolids;
  /** #2463: the parts written using the active configuration. */
  substitutions: readonly RowSubstitution[];
}

const NO_ROW_SOLIDS: ReadonlyMap<BodyId, RowWrittenBody> = new Map();

/**
 * F06: the bodies an export of `bodyIds` writes, as Assemble shows the
 * model, or a refusal. `assemblyRowDrawnParts` is what Assemble draws from,
 * read here over exact builds of the model and of each row a part names:
 *
 * - A body Assemble draws from another row than the active one is written
 *   from that row's build, as the row solved it (`rowWrittenParts`), or
 *   refused, naming the part, where it cannot be.
 * - A body Assemble draws nothing for, because its part shows a row that
 *   suppresses or hides it, is left out, as it is on screen.
 * - A part in scope pinned to a row that failed refuses the export
 *   (`failedPinError`).
 *
 * Without `rows` no part in the export names another row, and `bodyIds`
 * are returned as they are.
 */
function assemblyExportBodyIds(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows | null,
  bodyIds: readonly BodyId[],
  /** A whole-model export: every part Assemble draws is in it. */
  wholeModel = false,
  /** #2463: the parts to write using the active configuration. */
  override: RowOverrideSet = NO_ROW_OVERRIDE
): ExportBodies {
  if (!rows)
    return {
      bodyIds: [...bodyIds],
      rowSolids: NO_ROW_SOLIDS,
      substitutions: []
    };
  const { draw, substituted, standInSubstitutable } = pinnedRowGate(
    document,
    build,
    rows,
    wholeModel ? undefined : bodyIds,
    override
  );
  const written = rowWrittenParts(
    document,
    rows,
    draw,
    wholeModel ? undefined : bodyIds,
    false
  );
  if (written.refusal !== null)
    throw written.standIn
      ? new PinnedRowRefusalError(written.refusal, standInSubstitutable)
      : new Error(written.refusal);
  const out: BodyId[] = [];
  for (const bodyId of wholeModel
    ? [...bodyIds, ...written.solids.keys()]
    : bodyIds) {
    if (draw.removed.has(bodyId)) continue;
    const as = written.writtenAs.get(bodyId) ?? bodyId;
    if (!out.includes(as)) out.push(as);
  }
  // #2463: recorded only for parts whose geometry the file holds as the
  // active row builds it: a body the writers skip (hidden or consumed,
  // `exportBodySolidsFor`) holds none, and nor does one written from its
  // own part's row, whatever that row's sources are.
  const hidden = getParameterHiddenBodyIds(document);
  return {
    bodyIds: out,
    rowSolids: written.solids,
    substitutions: writtenSubstitutions(
      substituted,
      out.filter(
        (bodyId) =>
          !written.solids.has(bodyId) &&
          !hidden.has(bodyId) &&
          !build.consumed.has(bodyId)
      )
    )
  };
}

/**
 * F06: what Assemble draws from each part's own row, read over exact
 * builds of the model and of each row (`assemblyExportRows`). Only built
 * rows are read: a part pinned to a failed row has refused the export
 * already (`failedPinError`) unless it is out of scope or hidden, and is
 * then pending here, as on main.
 */
/**
 * #2825: the bodies a mesh file of the active row writes
 * (`assemblyExportBodyIds`), less the ones its builds' failures hold back,
 * read as STEP and IGES read them (`exactExportSelectionIn` with
 * `failures`): a stand-in for a failed step, a body a failed feature built
 * nothing for, and a part its own pinned row failed to build. With the
 * scope the file owes a note for, and refused with that note when nothing
 * is left. Without a reader, `assemblyExportBodyIds` as it is.
 */
function meshExportBodies(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows | null,
  requested: readonly BodyId[],
  override: RowOverrideSet,
  failures: ExactExportFailureReader | undefined
): ExportBodies & { scope?: MeshExportScope } {
  const bodies = assemblyExportBodyIds(
    document,
    build,
    rows,
    requested,
    false,
    override
  );
  if (!failures) return bodies;
  const selection = exactExportSelectionIn(
    document,
    build,
    rows,
    requested,
    failures,
    override,
    true
  );
  if (selection.refusal !== null || !selection.failures) return bodies;
  const heldOut = selection.heldOutIds ?? new Set<BodyId>();
  const bodyIds = bodies.bodyIds.filter((bodyId) => !heldOut.has(bodyId));
  // What the writers write: a part's row solid, or a built body the
  // model shows (`exportBodySolidsFor` and `referenceExportMeshes` skip a
  // hidden or consumed one).
  const hidden = getParameterHiddenBodyIds(document);
  const written = bodyIds.filter(
    (bodyId) =>
      bodies.rowSolids.has(bodyId) ||
      (build.shapes.has(bodyId) &&
        !hidden.has(bodyId) &&
        !build.consumed.has(bodyId))
  );
  if (written.length === 0 && selection.heldOutNote !== null)
    throw new Error(selection.heldOutNote);
  return {
    ...bodies,
    bodyIds,
    // What the file records of the parts it writes using the active
    // configuration, read after the failures: never one held back.
    substitutions: selection.substitutions ?? [],
    scope: { bodyCount: written.length, failures: selection.failures }
  };
}

function assemblyExportDraw(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows,
  /**
   * #2254: says which feature's failure in a part's own row left the part
   * unbuilt (`AssemblyRowDraw.failed`), from that row's build report.
   */
  failures?: ExactExportFailureReader,
  /**
   * #2463: parts the export writes using the active configuration: drawn
   * as the model has them, like a part that follows it.
   */
  substituted?: ReadonlySet<string>
): AssemblyRowDraw {
  const live = exportBuiltBody(build);
  const rowOf = new Map(
    [...rows.built.values()].map((row) => [row.document, row])
  );
  return assemblyRowDraw(
    assemblyRowDrawnParts(
      document,
      (rowId) => rows.built.get(rowId)?.document,
      (built, bodyId) =>
        built === document
          ? live(bodyId)
          : (rowOf.get(built)?.built.has(bodyId) ?? false),
      failures
        ? (built, component) => {
            const row = rowOf.get(built);
            return row?.report
              ? failures.rowFailure(built, row.report, component)
              : null;
          }
        : undefined
    ).filter((part) => !part.pending && !substituted?.has(part.componentId))
  );
}

/**
 * Why an export cannot write `parts`, which Assemble draws from another
 * row than the active one: an export builds the document once, in its
 * active row, so the file would hold a different part (or none) unsaid.
 */
function assemblyExportRowRefusal(
  document: ProjectDocument,
  parts: readonly AssemblyRowDrawnPart[]
): string {
  const table = document.configurations!;
  const active =
    table.rows.find((row) => row.id === table.activeRowId)?.name ??
    'the active one';
  const shown = parts.map(
    (entry) => `${entry.componentName} in ${entry.rowName}`
  );
  const list =
    shown.length === 1
      ? shown[0]!
      : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)!}`;
  const names = [...new Set(parts.map((entry) => entry.rowName))];
  const own = shown.length === 1 ? 'its' : 'their';
  const fix =
    names.length === 1
      ? `Set ${own} Configuration to follow the model, or make ${names[0]!} the active configuration, then export again.`
      : `Set ${own} Configuration to follow the model, then export again.`;
  return `Export refused: Assemble shows ${list}, but an export writes every part in the active configuration, ${active}. ${fix}`;
}

/**
 * #2808: why an export cannot write `parts`, each drawn from its own row
 * while another part stands for the same body of the model and is drawn
 * otherwise (`AssemblyRowDraw.shared`), or showing nothing for it: a file
 * writes that body once, placed and counted by every part standing for it,
 * so it would hold one part's geometry, or place, for both.
 */
function assemblySharedRowRefusal(
  document: ProjectDocument,
  parts: readonly AssemblyRowDrawnPart[]
): string {
  const names = new Map(
    (document.assembly?.components ?? []).map((c) => [c.id, c.name])
  );
  const list = (items: readonly string[]) =>
    items.length === 1
      ? items[0]!
      : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
  const shown = parts.map((part) => {
    const others = list(
      (part.sharesLiveBodyWith ?? []).map((id) => names.get(id) ?? id)
    );
    const drawn = part.rowBodyId === null ? 'nothing for ' : '';
    const failed = part.rowFailure
      ? ` (where ${part.rowFailure.featureName} failed to build it)`
      : '';
    return `${drawn}${part.componentName} in ${part.rowName}${failed}, while ${others} ${
      (part.sharesLiveBodyWith?.length ?? 0) === 1 ? 'stands' : 'stand'
    } for the same body`;
  });
  const own = parts.length === 1 ? 'its' : 'their';
  return `Export refused: Assemble shows ${list(shown)}, but an export writes that body once. Set ${own} Configuration to follow the model, then export again.`;
}

/**
 * What an export of a scope takes from the builds it is written from,
 * before a writer makes it a file (`exactExportSelectionIn`).
 */
interface ExactExportSelection {
  /** The exact bodies a file holds, in scope order. */
  bodyIds: BodyId[];
  /** The mesh references in scope, in scope order. */
  meshes: { bodyId: BodyId; name: string }[];
  /** Why no writer has a file to write, or null. */
  refusal: string | null;
  /** #2463: with `refusal`, the parts the user may choose to substitute. */
  substitutable?: readonly RowSubstitution[];
  /** #2463: the parts written using the active configuration. */
  substitutions?: readonly RowSubstitution[];
  /** A scoped body the build holds nothing for, and no failure explains. */
  unbuilt: BodyId | null;
  /** What the build's failures keep out or mark, with a reader. */
  failures?: ExactExportFailures;
  /** The bodies a failure keeps out, said alone: why nothing is left. */
  heldOutNote: string | null;
  /**
   * #2825: the scoped bodies a failure keeps out (`withheld` and `omitted`
   * of the read), for a writer that takes its bodies from elsewhere.
   */
  heldOutIds?: ReadonlySet<BodyId>;
  /**
   * Model bodies a part's own row draws nothing for (`AssemblyRowDraw`
   * `removed`): not in the file, whatever the model's own build shows.
   */
  rowRemoved?: ReadonlySet<BodyId>;
  /**
   * The failures again for a writer that holds fewer bodies than
   * `bodyIds` (the cut layout, which lays out the flat ones): a body it
   * leaves out is not said to be exported from stale geometry.
   */
  failuresOf?(written: readonly BodyId[]): ExactExportFailures;
  /**
   * F06 (#2464): the bodies of `bodyIds` a part draws from its own row,
   * written from that row's solids (`rowWrittenParts`).
   */
  rowSolids?: RowSolids;
}

/**
 * #2097, #2102, F06: the one place that decides what STEP, IGES and the
 * cut layout of a document write, read over the exact builds the file is
 * written from. Each scoped body is read where the file would take it
 * from:
 *
 * - A part Assemble draws from its own row is that row's body. A mesh
 *   reference there is left out and named; an exact body there refuses
 *   the file, naming the part (`assemblyExportRowRefusal`). A part in
 *   scope whose row could not be applied, solved or built refuses the
 *   file, naming the part, the row and why (`failedPinError`).
 * - A body its part's row does not show, a body a parameter hides, a
 *   consumed body and a suppressed one are not in the file.
 * - A mesh reference has no exact solid: left out and named.
 * - #2254, #2255, with a reader of the build's failures (`failures`): a
 *   body standing in for a step that failed to rebuild is left out, and
 *   it, a body a failed feature built nothing for, and a part its own row
 *   failed to build are counted and named; a written body built from
 *   last-valid sketch geometry is counted and named too.
 */
function exactExportSelectionIn(
  document: ProjectDocument,
  build: ExactBuildResult,
  rows: AssemblyExportRows | null,
  scope: readonly BodyId[] | undefined,
  failures: ExactExportFailureReader | undefined,
  /** #2463: the parts to write using the active configuration. */
  override: RowOverrideSet = NO_ROW_OVERRIDE,
  /**
   * #2825: the file writes the model's mesh references too (a mesh file),
   * so a failure's stand-in among them is read and held back with the
   * exact bodies, and `meshes` lists only the ones written.
   */
  meshesWritten = false
): ExactExportSelection {
  const refuse = (
    refusal: string,
    substitutable?: readonly RowSubstitution[]
  ): ExactExportSelection => ({
    bodyIds: [],
    meshes: [],
    refusal,
    ...(substitutable?.length ? { substitutable } : {}),
    unbuilt: null,
    heldOutNote: null
  });
  const gate = rows
    ? pinnedRowGate(document, build, rows, scope, override, failures)
    : null;
  const draw = gate?.draw ?? null;
  // #2463: recorded only for the parts whose active-row geometry the file
  // ends up holding: never through a body written from its own row.
  const substitutionsIn = (written: readonly BodyId[]) => {
    const said = gate
      ? writtenSubstitutions(
          gate.substituted,
          written.filter((bodyId) => !rowSolids.has(bodyId))
        )
      : [];
    return said.length > 0 ? { substitutions: said } : {};
  };
  const requested = scope
    ? [...new Set(scope)]
    : [
        ...new Set([
          ...documentShownBodies(document, build).map((body) => body.bodyId),
          // A whole-model export: a part drawn from its row is in it too,
          // and so is one its row failed to build, to be named, and one
          // that shares its live body with another part (#2808).
          ...(draw
            ? [
                ...draw.fromRow.keys(),
                ...draw.failed.keys(),
                ...[...draw.shared.values()].flatMap((part) =>
                  part.rowBodyId === null ? [] : [part.componentBodyId]
                )
              ]
            : [])
        ])
      ];
  const bodyNodes = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body])
  );
  const featureNodes = new Map(
    listNodesByKind(document, 'feature').map((feature) => [
      feature.featureId,
      feature
    ])
  );
  const nameOf = (bodyId: BodyId, part?: AssemblyRowDrawnPart) =>
    bodyNodes.get(bodyId)?.name ?? part?.componentName ?? bodyId;
  // Each scoped body a part draws from its row: an exact one written from
  // the row's build, a mesh reference named, by every id it answers to.
  const written =
    draw && rows
      ? rowWrittenParts(document, rows, draw, requested, true)
      : null;
  if (written?.refusal)
    return refuse(
      written.refusal,
      written.standIn ? gate?.standInSubstitutable : undefined
    );
  const fromRow = written?.meshes ?? new Map<BodyId, AssemblyRowDrawnPart>();
  const writtenAs = written?.writtenAs ?? new Map<BodyId, BodyId>();
  const rowSolids = written?.solids ?? NO_ROW_SOLIDS;
  const hidden = getParameterHiddenBodyIds(document);
  const suppressed = (bodyId: BodyId) => {
    const body = bodyNodes.get(bodyId);
    const feature = body ? featureNodes.get(body.featureId) : undefined;
    return Boolean(feature && isFeatureSuppressed(feature));
  };
  const exact: BodyId[] = [];
  const meshes: ExactExportSelection['meshes'] = [];
  const named = new Set<AssemblyRowDrawnPart>();
  // Scoped bodies the build holds nothing for, and parts their own row
  // failed to build: a reader says which a failed feature explains.
  const unbuilt: BodyId[] = [];
  const rowFailed: AssemblyRowDrawnPart[] = [];
  const failedComponents = new Set<string>();
  const addRowFailed = (part: AssemblyRowDrawnPart) => {
    if (failedComponents.has(part.componentId)) return;
    failedComponents.add(part.componentId);
    rowFailed.push(part);
  };
  for (const bodyId of requested) {
    if (draw?.removed.has(bodyId)) {
      const part = draw.failed.get(bodyId);
      if (part) addRowFailed(part);
      continue;
    }
    const as = writtenAs.get(bodyId);
    if (as !== undefined) {
      if (!exact.includes(as)) exact.push(as);
      continue;
    }
    const part = fromRow.get(bodyId);
    if (part) {
      if (!named.has(part)) {
        named.add(part);
        meshes.push({ bodyId, name: nameOf(bodyId, part) });
      }
      continue;
    }
    if (hidden.has(bodyId) || build.consumed.has(bodyId)) continue;
    const shape = build.shapes.get(bodyId);
    if (!shape) {
      if (!suppressed(bodyId)) unbuilt.push(bodyId);
      continue;
    }
    if (shape.referenceMesh) meshes.push({ bodyId, name: nameOf(bodyId) });
    else if (shape.solids.length > 0) exact.push(bodyId);
  }
  if (!failures)
    return {
      bodyIds: exact,
      meshes,
      refusal: null,
      unbuilt: unbuilt[0] ?? null,
      heldOutNote: null,
      rowSolids,
      ...substitutionsIn(exact),
      ...(draw ? { rowRemoved: draw.removed } : {})
    };
  // A whole-model export owes a note for every body the document records
  // that nothing built, whether or not a list named it.
  const candidates = scope
    ? unbuilt
    : [
        ...new Set([
          ...unbuilt,
          ...[...bodyNodes.keys()].filter(
            (bodyId) =>
              !build.shapes.has(bodyId) &&
              !hidden.has(bodyId) &&
              !draw?.removed.has(bodyId) &&
              !fromRow.has(bodyId) &&
              !writtenAs.has(bodyId) &&
              !suppressed(bodyId)
          )
        ])
      ];
  const report = exportBuildReport(document, build);
  const read = (written: readonly BodyId[]) =>
    failures.read({
      document,
      build: report,
      written,
      unbuilt: candidates,
      rowFailed
    });
  // A body written from its row's build is read there, not against the
  // model's failures (`rowWrittenParts`).
  const own = (bodyIds: readonly BodyId[]) =>
    bodyIds.filter((bodyId) => !rowSolids.has(bodyId));
  // #2825: in scope order, the model's own mesh references with the exact
  // bodies when the file writes them; a part's row mesh is read there.
  const position = new Map(requested.map((bodyId, index) => [bodyId, index]));
  const modelMeshes = meshesWritten
    ? meshes.map((mesh) => mesh.bodyId).filter((bodyId) => !fromRow.has(bodyId))
    : [];
  const first = read(
    own(
      modelMeshes.length > 0
        ? [...exact, ...modelMeshes].sort(
            (a, b) =>
              (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity)
          )
        : exact
    )
  );
  const withheld = new Set(first.withheld);
  const omitted = new Set(first.omitted);
  const kept = exact.filter((bodyId) => !withheld.has(bodyId));
  const keptMeshes = meshesWritten
    ? meshes.filter((mesh) => !withheld.has(mesh.bodyId))
    : meshes;
  const said = ({
    heldOut,
    stale,
    note
  }: ExactExportFailureRead): ExactExportFailures => ({
    heldOut,
    stale,
    note
  });
  return {
    bodyIds: kept,
    meshes: keptMeshes,
    refusal: null,
    unbuilt: unbuilt.find((bodyId) => !omitted.has(bodyId)) ?? null,
    rowSolids,
    // #2825: recorded only for parts the file still holds once the
    // failures are read: a part whose stand-in is held back is not in it.
    ...substitutionsIn(
      meshesWritten ? [...kept, ...keptMeshes.map((mesh) => mesh.bodyId)] : kept
    ),
    ...(draw ? { rowRemoved: draw.removed } : {}),
    failures: said(first),
    heldOutNote: first.heldOutNote,
    heldOutIds: new Set([...first.withheld, ...first.omitted]),
    failuresOf: (laid) => {
      const held = new Set(laid);
      return said(
        read([
          ...first.withheld,
          ...own(kept).filter((bodyId) => held.has(bodyId))
        ])
      );
    }
  };
}

/**
 * #2097, #2102, F06: what STEP and IGES of a selection write
 * (`exactExportSelectionIn`), as the plan the controls read. With no exact
 * solid left the plan refuses: for mesh references it names the mesh
 * export, for bodies a failure holds back it names them and the failure
 * (after the mesh references, when the scope holds both: the mesh export
 * is not why a failed body is missing), and for nothing at all it asks for
 * a body.
 */
function exactExportPlanOf(
  selection: ExactExportSelection,
  rowName: string | null
): ExactExportPlan {
  const refuse = (refusal: string): ExactExportPlan => ({
    bodyIds: [],
    meshReferences: [],
    note: null,
    refusal,
    rowName
  });
  if (selection.refusal !== null)
    return selection.substitutable
      ? { ...refuse(selection.refusal), substitutable: selection.substitutable }
      : refuse(selection.refusal);
  if (selection.unbuilt !== null)
    return refuse(`Body ${selection.unbuilt} has no exact geometry.`);
  const meshReferences = selection.meshes.map((mesh) => mesh.name);
  if (selection.bodyIds.length === 0)
    return meshReferences.length > 0
      ? {
          ...refuse(
            [meshReferenceOnlyMessage(meshReferences), selection.heldOutNote]
              .filter((part) => part !== null)
              .join(' ')
          ),
          // #2460: the refusal keeps the references it names, so the
          // controls can count them in the STEP scope label.
          meshReferences
        }
      : refuse(selection.heldOutNote ?? EXACT_EXPORT_EMPTY_MESSAGE);
  return {
    bodyIds: selection.bodyIds,
    meshReferences,
    note: meshReferenceOmissionMessage(meshReferences),
    refusal: null,
    rowName,
    ...(selection.failures ? { failures: selection.failures } : {}),
    ...(selection.substitutions
      ? { substitutions: selection.substitutions }
      : {})
  };
}

/**
 * F06: the bodies `document` itself shows once built, in body order (not
 * hidden, consumed or suppressed, with solids or a mesh reference's
 * facets), each named and marked when it is a mesh reference.
 */
function documentShownBodies(
  document: ProjectDocument,
  build: ExactBuildResult
): ExportBodySummary[] {
  const { written, skipped } = shownExportBodies(document, build);
  const meshes = new Set(
    skipped
      .filter((entry) => entry.reason === 'mesh-reference')
      .map((entry) => entry.bodyId)
  );
  const names = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body.name])
  );
  return document.bodyOrder
    .filter((bodyId) => written.includes(bodyId) || meshes.has(bodyId))
    .map((bodyId) => ({
      bodyId,
      name: names.get(bodyId) ?? bodyId,
      ...(meshes.has(bodyId) ? { meshReference: true as const } : {})
    }));
}

/**
 * AS04/F06 (#2388): what an interference check reads for a part Assemble
 * draws from another configuration row than the model's active one
 * (`assemblyCheckRowParts`). `solids` are that row's exact solids for the
 * part, serialized so they outlive the row's build; null when the row shows
 * no body for it (suppressed, consumed or hidden there). `built` is false
 * when the row could not be applied or built, which leaves the part's
 * geometry unknown.
 */
interface AssemblyCheckRowPart {
  rowId: string;
  rowName: string;
  componentName: string;
  built: boolean;
  solids: Uint8Array | null;
  /**
   * The row's build was not clean (`ExportBuildState.clean`), so what it
   * shows may be a stand-in: a failed feature's pass-through, or no body at
   * all. A check that reads it is provisional, and the row is never held
   * for a later request.
   */
  provisional: boolean;
  /** The row's build waited on a font or source (`ExportBuildState`). */
  waiting: boolean;
  /**
   * AS09 (#2914): the row shows no body for the part, so Assemble draws
   * nothing for it: it built and shows none, or it failed and hides the
   * part as the model does (`failedPinHidden`). False where it shows one,
   * even one with no exact solids (a mesh reference), and where it could
   * not say.
   */
  leftOut?: true;
  /**
   * F06 (#2464): why the row failed as the model stands (it could not be
   * applied, solved or built); absent for a row that built, and for one
   * the solver failed in this moment. A check with such a part refuses
   * (`failedCheckRowError`).
   */
  failure?: string;
}

/**
 * F06 (#2464): why an interference check cannot run while a part it poses
 * is pinned to a row that failed as the model stands, naming each part,
 * its row and the reason; null when none is.
 */
function failedCheckRowError(
  document: ProjectDocument,
  rows: ReadonlyMap<string, AssemblyCheckRowPart>
): Error | null {
  const parts = [...rows.values()].flatMap((part) =>
    part.failure === undefined
      ? []
      : [{ name: part.componentName, rowId: part.rowId, reason: part.failure }]
  );
  return parts.length === 0
    ? null
    : new Error(
        failedPinRefusal('Interference check refused', document, parts)
      );
}

/** What an export build tells its operation beyond the build itself. */
interface ExportBuildState {
  /**
   * The build is the document's own geometry, start to end: its complete
   * feature record, with what a restored checkpoint carried, shows no
   * failed or refused feature (`buildRecordIsClean`), and no feature it
   * built waited on a text face or an import source this device may still
   * provide (`featureAwaitsEnvironment`). Anything else may hold a
   * stand-in, and nothing read from it may be kept, reused or reported as
   * the document's.
   */
  clean: boolean;
  /**
   * A feature this build ran waited on a text face or an import source
   * still to come. Such a build is never clean; this says the same
   * document can build clean once it arrives, with nothing changed.
   */
  waiting: boolean;
}

/**
 * How an export build runs for a request that can be withdrawn: the
 * request's own cancellation, checked at each source read and feature
 * boundary as a sync checks it, and a turn for the caller between features.
 */
interface ExportBuildRun {
  cancellation?: BuildCancellationSignal;
  yieldControl?: () => Promise<void> | void;
}

/**
 * AS04: what a report says of the builds it read, the model's
 * (`state`) and each pinned row's: `provisional` when any was not clean,
 * and `unbuilt` when none of them waited on a font or source, so only a
 * failed or refused feature stands behind it.
 */
function checkedBuildsState(
  state: ExportBuildState,
  rows: ReadonlyMap<string, AssemblyCheckRowPart>
): { provisional?: true; unbuilt?: true } {
  let provisional = !state.clean;
  let waiting = state.waiting;
  for (const part of rows.values()) {
    if (part.provisional) provisional = true;
    if (part.waiting) waiting = true;
  }
  return {
    ...(provisional ? { provisional: true as const } : {}),
    ...(provisional && !waiting ? { unbuilt: true as const } : {})
  };
}

/** A part that names another configuration row than the active one. */
type AssemblyRowNamedPart = ReturnType<typeof assemblyRowDrawnParts>[number];

/**
 * AS04: the serialized row solids one sweep may hold between its requests
 * (64 MiB). The solids of an assembly's pinned rows are a few megabytes at
 * most in ordinary models; past this a row is built again per request
 * instead of being held.
 */
const SWEEP_ROW_BYTE_LIMIT = 64 * 1024 * 1024;

/**
 * AS04: the parts among `componentIds` that name another configuration row
 * than the active one, by row, in the order the rows are first named; empty
 * when none does. No row is built to tell: `assemblyRowDrawnParts` with no
 * row to read is every part that names one.
 */
function assemblyCheckNamedRows(
  document: ProjectDocument,
  componentIds: ReadonlySet<string>
): Map<string, AssemblyRowNamedPart[]> {
  const rows = new Map<string, AssemblyRowNamedPart[]>();
  for (const part of assemblyRowDrawnParts(
    document,
    () => undefined,
    () => true
  )) {
    if (!componentIds.has(part.componentId)) continue;
    const parts = rows.get(part.rowId) ?? [];
    parts.push(part);
    rows.set(part.rowId, parts);
  }
  return rows;
}

/**
 * AS04: the exact solids an interference check poses for each component, in
 * the kernel and build of the model's active row. A part `rows` names takes
 * its row's solids (restored into this kernel and listed in `scratch` for
 * release); every other part the active build's own. A part with nothing to
 * check is `missing`; one whose row could not be built is `unknown`, with
 * the verdict its pairs get.
 */
function assemblyCheckSolids(
  kernel: RemusKernel,
  build: ExactBuildResult,
  document: ProjectDocument,
  components: readonly { componentId: string; bodyId: string }[],
  rows: ReadonlyMap<string, AssemblyCheckRowPart>,
  scratch: number[]
): {
  solids: Map<string, readonly number[]>;
  unknown: Map<string, BodyClashUnknown>;
  missing: string[];
  configurations: Record<string, AssemblyCheckedConfiguration>;
} {
  const hidden = getParameterHiddenBodyIds(document);
  const solids = new Map<string, readonly number[]>();
  const unknown = new Map<string, BodyClashUnknown>();
  const missing: string[] = [];
  const configurations: Record<string, AssemblyCheckedConfiguration> = {};
  for (const component of components) {
    const row = rows.get(component.componentId);
    if (row) {
      configurations[component.componentId] = {
        rowId: row.rowId,
        rowName: row.rowName
      };
      if (!row.built)
        unknown.set(component.componentId, {
          kind: 'unknown',
          reason: 'configuration_unavailable',
          message: `the ${row.rowName} configuration of ${row.componentName} could not be built`
        });
      else if (row.solids === null) missing.push(component.componentId);
      else {
        const restored = [...kernel.deserializeSolids(row.solids)];
        scratch.push(...restored);
        if (restored.length > 0) solids.set(component.componentId, restored);
        else missing.push(component.componentId);
      }
      continue;
    }
    const bodyId = component.bodyId as BodyId;
    const shape = build.shapes.get(bodyId);
    if (
      !shape ||
      shape.solids.length === 0 ||
      hidden.has(bodyId) ||
      build.consumed.has(bodyId)
    )
      missing.push(component.componentId);
    else solids.set(component.componentId, shape.solids);
  }
  return { solids, unknown, missing, configurations };
}

/**
 * I02: the Objects folders holding the written bodies, as the STEP product
 * tree; null when no written body sits in a folder and no assembly part
 * shows one. AS04: a body an assembly part shows is placed at that part's
 * solved pose, its geometry staying in its own frame.
 */
function exportAssembly(
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId; solids: number[] }[],
  scale = 1,
  build?: ExactBuildResult,
  rowSolids: RowSolids = NO_ROW_SOLIDS
): StepExportAssembly | null {
  const placements = exportAssemblyPlacements(
    document,
    bodies,
    scale,
    exportLiveBody(document, build),
    rowSolids
  );
  const all = new Map(
    listObjectFolders(document).map((folder) => [folder.id, folder])
  );
  const index = new Map<string, number>();
  const folders: { name: string; parent: number | null }[] = [];
  const add = (id: string): number => {
    const known = index.get(id);
    if (known !== undefined) return known;
    const folder = all.get(id)!;
    const parent = folder.parentId === null ? null : add(folder.parentId);
    folders.push({ name: folder.name, parent });
    index.set(id, folders.length - 1);
    return folders.length - 1;
  };
  const names = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body.name])
  );
  const placed = bodies.map(({ bodyId, solids }) => {
    const folderId = objectFolderOfBody(document, bodyId);
    const placement = placements.get(bodyId);
    return {
      name: names.get(bodyId) ?? '',
      solidCount: solids.length,
      folder: folderId !== null && all.has(folderId) ? add(folderId) : null,
      ...(placement ? { placement } : {})
    };
  });
  return folders.length > 0 || placements.size > 0
    ? { folders, bodies: placed }
    : null;
}

/** A STEP file and the model PMI it leaves out (#2258). */
export interface StepExportReport {
  text: string;
  /**
   * One "<entry> — <reason>" per omitted PMI entry, then one "face type not
   * verified: <characteristic> on a freeform face" per form tolerance
   * written on a face whose surface class is not analytic; empty when none.
   */
  warnings: string[];
  /**
   * One sentence per written body with a shell in separate parts that share
   * no edge (an outer shell in two lumps or with a stray facet from a mesh
   * file, or separate cavities listed as one inner shell), naming the body;
   * empty when none. A body whose outer shell holds a sealed cavity is
   * refused instead (`misfiled-cavity-export.ts`).
   */
  shellWarnings: string[];
  /**
   * #2102: how many bodies the file holds: those asked for that the export
   * kept (a part whose pinned row hides one drops it), counted once each.
   */
  bodyCount: number;
  /**
   * #2206: the chosen colour of each of those bodies (null for the
   * default), in the order they are first written, as the file colours
   * them: a part pinned to a row in that row.
   */
  bodyColors: (string | null)[];
  /** F02: the row each of those bodies is written from; null: the active. */
  bodyRows: (WrittenBodyRow | null)[];
}

/** An IGES file and what is said of the shells it holds. */
export interface IgesExportReport {
  text: string;
  /** As {@link StepExportReport.shellWarnings}. */
  shellWarnings: string[];
  /** As {@link StepExportReport.bodyCount}. */
  bodyCount: number;
}

/**
 * #2097, #2102: how a planned STEP or IGES export reads its builds. F06
 * (#2464): another row's sketches are solved by the adapter itself
 * (`ExactKernelAdapterOptions.solveConfigurationRowSketches`).
 */
export interface ExactExportPlanOptions {
  /**
   * #2254, #2255: reads what the failures of the build a file is written
   * from keep out of it or mark in it. The plan leaves out and counts what
   * it says (`ExactExportPlan.failures`), and the exporter writes that
   * plan. Without it a failed step's stand-in is written like any body.
   */
  failures?: ExactExportFailureReader;
}

/**
 * #2254, #2255: how a plan reads a build's failed steps and broken sketch
 * projections. The attribution (which body a failure stands in for, which
 * it left unbuilt, which a broken projection feeds) is the caller's: it is
 * the one the model on screen is read by, so a file and the screen agree.
 */
export interface ExactExportFailureReader {
  /**
   * The feature whose failure in `row`'s own build left `component`
   * without a body there, or null when the row leaves the part out on
   * purpose.
   */
  rowFailure(
    row: ProjectDocument,
    build: ExportBuildReport,
    component: AssemblyComponent
  ): AssemblyRowFailure | null;
  /** What `build`'s failures mean for a file of `written`. */
  read(input: {
    /** The document the file is built from: a named row, applied. */
    document: ProjectDocument;
    build: ExportBuildReport;
    /** The bodies the file would hold, in order, failures aside. */
    written: readonly BodyId[];
    /** Bodies in scope the build holds nothing for. */
    unbuilt: readonly BodyId[];
    /** Assembly parts in scope their own row failed to build. */
    rowFailed: readonly AssemblyRowDrawnPart[];
  }): ExactExportFailureRead;
  /**
   * #2458: why the flat pattern of sheet-metal `featureId` in `build` is
   * not exported, or null when it may be: a sheet folded from the last
   * valid geometry of a broken linked projection still builds, without a
   * failure, but its pattern would cut an outline the model no longer has.
   */
  sheetSource(input: {
    document: ProjectDocument;
    build: ExportBuildReport;
    featureId: FeatureId;
  }): string | null;
}

/** What {@link ExactExportFailureReader.read} says of one build. */
export interface ExactExportFailureRead extends ExactExportFailures {
  /** `written` bodies standing in for a failed step: left out. */
  withheld: BodyId[];
  /** `unbuilt` bodies a failed feature built nothing for: named. */
  omitted: BodyId[];
  /** The bodies a failure keeps out, said alone, or null for none. */
  heldOutNote: string | null;
}

/** A cut layout written as its scope was planned (`exportCncLayout`). */
export interface PlannedCncLayoutExport extends CncLayoutExport {
  /** The exported row's name, for another row than the active one. */
  rowName: string | null;
  /**
   * What the build's failures keep out of the layout or mark in it, read
   * over the bodies it holds; absent without a reader.
   */
  failures?: ExactExportFailures;
}

/** A planned STEP or IGES file (`exportExact`) and the plan it wrote. */
export type ExactExportResult =
  | { format: 'step'; plan: ExactExportPlan; report: StepExportReport }
  | { format: 'iges'; plan: ExactExportPlan; report: IgesExportReport };

/** {@link StepExportReport.bodyCount} of the bodies an export writes. */
function writtenBodyCount(bodies: readonly { bodyId: BodyId }[]): number {
  return new Set(bodies.map((body) => body.bodyId)).size;
}

/**
 * D07: the model's PMI as the STEP writer will place it: each entry's face
 * resolved on its body's built solid (lineage, then hash; fail-closed) and
 * located by its index in that solid's faces, which is the order the writer
 * walks its shell. An entry on a body the export leaves out by choice (a
 * selected body's file, a hidden body) is not eligible. One whose body is
 * gone from the model or did not build, unless the user chose the bodies
 * (`bodySelection`), or whose body has more than one solid, or whose face no
 * longer resolves (the workspace shows each broken), is left out and
 * reported. A frame's tolerance is restated in the export's unit.
 */
function stepPmiEntries(
  kernel: RemusKernel,
  build: ExactBuildResult,
  document: ProjectDocument,
  /** Every body the file writes, in the order it writes their solids. */
  bodies: readonly { bodyId: BodyId; solids: number[] }[],
  /**
   * F06 (#2464): bodies written from their part's own row. The model's PMI
   * names this build's faces, so none is placed on them: each is said as
   * left out, its body still counted where the file writes it.
   */
  rowSolids: ReadonlyMap<BodyId, RowWrittenBody>,
  units: UnitSystem,
  bodySelection: boolean
): { entries: StepPmiEntry[]; omitted: StepPmiOmission[] } {
  const annotations = document.pmi?.annotations ?? [];
  const omitted: StepPmiOmission[] = [];
  if (annotations.length === 0) return { entries: [], omitted };
  const firstSolid = new Map<BodyId, number>();
  let count = 0;
  for (const { bodyId, solids } of bodies) {
    if (solids.length === 1) firstSolid.set(bodyId, count);
    count += solids.length;
  }
  const scale = exportLengthScale(document.units, units);
  const entries: StepPmiEntry[] = [];
  const written = new Set(bodies.map((body) => body.bodyId));
  for (const annotation of annotations) {
    const bodyId = annotation.face.bodyId;
    const name = modelPmiName(annotation);
    if (!written.has(bodyId)) {
      // A dangling body is never one the export left out on purpose
      // (#2258): say so on a whole-model file.
      if (bodySelection) continue;
      if (!document.bodyOrder.includes(bodyId))
        omitted.push({ name, reason: 'its body is no longer on the model' });
      else if (!build.shapes.get(bodyId)?.solids.length)
        omitted.push({ name, reason: 'its body has no solid to write' });
      continue;
    }
    if (rowSolids.has(bodyId)) {
      omitted.push({
        name,
        reason:
          'its part is written as another configuration builds it, and the model’s annotations name the active configuration’s faces'
      });
      continue;
    }
    const solidIndex = firstSolid.get(bodyId);
    const shape = build.shapes.get(bodyId);
    if (solidIndex === undefined || !shape || shape.solids.length !== 1) {
      omitted.push({
        name,
        reason: 'its body writes more than one solid'
      });
      continue;
    }
    const solid = shape.solids[0]!;
    let handle: number;
    try {
      handle = resolveDirectEditFace(kernel, shape, solid, {
        faceHash: annotation.face.hash,
        ...(annotation.face.reference
          ? { faceReference: annotation.face.reference }
          : {})
      }).face;
    } catch {
      omitted.push({
        name,
        reason: 'its face no longer resolves on the model'
      });
      continue;
    }
    const faceIndex = [...kernel.getSolidFaces(solid)].indexOf(handle);
    if (faceIndex < 0) {
      omitted.push({
        name,
        reason: 'its face no longer resolves on the model'
      });
      continue;
    }
    const face = {
      solid: solidIndex,
      face: faceIndex,
      surface: String(kernel.getSurfaceType(handle))
    };
    if (annotation.kind === 'datum-feature')
      entries.push({ kind: 'datum', letter: annotation.letter, face, name });
    else
      entries.push({
        kind: 'frame',
        name,
        characteristic: annotation.characteristic,
        amount: Number((annotation.amount * scale).toPrecision(12)),
        diameterZone: annotation.diameterZone === true,
        ...(annotation.material ? { material: annotation.material } : {}),
        datums: (annotation.datums ?? []).map((datum) => ({ ...datum })),
        face
      });
  }
  return { entries, omitted };
}

/**
 * Refuse an exact file that would hold a sealed cavity filed in a body's
 * outer shell (`misfiled-cavity-export.ts`), naming each such body as
 * the document does, and return the warnings for the other bodies with a
 * shell in separate parts. Run on the solids as they are about to be
 * written.
 */
function inspectExportShells(
  kernel: RemusKernel,
  format: ExactShellFormat,
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId; solids: number[] }[]
): string[] {
  const names = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body.name])
  );
  return inspectExactShellExport(
    kernel,
    format,
    bodies.map(({ bodyId, solids }) => ({
      name: names.get(bodyId) ?? '',
      solids
    }))
  );
}

/**
 * One STEP of the given bodies' solids, each named after its body and styled
 * in its display colour.
 */
function writeStepBodies(
  kernel: RemusKernel,
  io: RemusIo,
  document: ProjectDocument,
  bodies: readonly { bodyId: BodyId; solids: number[] }[],
  options: StepExportOptions,
  /** The build the bodies came from, where the model's PMI faces resolve. */
  build?: ExactBuildResult,
  /**
   * F06 (#2464): bodies written from their own row's build. The model's PMI
   * names this build's faces, so none is placed on them: their PMI is said
   * as left out.
   */
  rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
): StepExportReport {
  const shellWarnings = inspectExportShells(kernel, 'STEP', document, bodies);
  const resolved =
    build && options.protocol === 'ap242'
      ? stepPmiEntries(
          kernel,
          build,
          document,
          bodies,
          rowSolids,
          options.units ?? 'mm',
          options.bodySelection === true
        )
      : { entries: [], omitted: [] };
  const metadata: StepExportMetadata = {
    productName: document.name,
    fileName: options.fileName ?? `${document.name}.step`,
    timestamp: options.timestamp ?? stepTimestamp(new Date()),
    solids: exportSolidLabels(document, bodies, rowSolids),
    ...(options.protocol ? { protocol: options.protocol } : {}),
    // #2463: each part written using the active configuration, named in
    // the header's file description.
    ...(options.description?.length ? { description: options.description } : {})
  };
  const assembly = exportAssembly(
    document,
    bodies,
    exportLengthScale(document.units, options.units ?? 'mm'),
    build,
    rowSolids
  );
  if (assembly) metadata.assembly = assembly;
  // #2258: what the file can carry, against the product scope it is
  // written with, and everything else said rather than silently dropped.
  const { partOf, names } = stepPmiPartsOf(metadata);
  const planned = planStepPmi(
    resolved.entries,
    partOf,
    names,
    new Set(
      (document.pmi?.annotations ?? []).flatMap((entry) =>
        entry.kind === 'datum-feature' ? [entry.letter] : []
      )
    )
  );
  if (planned.entries.length > 0) metadata.pmi = planned.entries;
  const warnings = [
    ...[...resolved.omitted, ...planned.omitted].map(
      (omission) => `${omission.name} — ${omission.reason}`
    ),
    // #2321: a form tolerance written on a freeform face, whose surface
    // nothing checked, is said rather than passed off as verified.
    ...planned.unverified
  ];
  // Never fuse: a boolean union changes the geometry (overlaps merge,
  // coincident faces weld). Every root of the arena document becomes its
  // own MANIFOLD_SOLID_BREP inside one shape representation, so the
  // bodies stay distinct through a round trip.
  const units = options.units ?? 'mm';
  const solids = kernel.serializeSolids(
    new Uint32Array(bodies.flatMap((body) => body.solids))
  );
  const text = repeatStepExport(
    kernel,
    document.projectId,
    // #2307: the scale decides how a refused arena is restated.
    `${document.units}>${units}`,
    solids,
    metadata,
    () =>
      writeRestatingStamps(
        solids,
        exportLengthScale(document.units, units),
        (arena, stampsInFileUnits) =>
          finishStepExport(
            declareStepLengthUnit(
              decodeText(
                io.exportStepWithOptions(arena, stepWriterOptions(metadata))
              ),
              units,
              { stampsInFileUnits }
            ),
            metadata
          )
      )
  );
  const distinct = [...new Set(bodies.map((body) => body.bodyId))].map(
    (bodyId) => ({ bodyId })
  );
  return {
    text,
    warnings,
    shellWarnings,
    bodyCount: distinct.length,
    bodyColors: exportChosenColors(document, distinct, rowSolids),
    bodyRows: exportBodyRows(distinct, rowSolids)
  };
}

export type {
  StepReaderKind,
  StepStructure,
  StepStructureNode,
  StepStructureSolid,
  StepTranslation,
  StepTranslationKey,
  StepTranslationStore
} from './kernel-step-import';
export { STEP_TRANSLATION_FORMAT } from './kernel-step-import';

export class RemusKernelAdapter implements ExactKernelAdapter {
  private patternMeshSink?: PatternMeshSink;
  private readonly patternWorkers = new PatternOverlapWorkers();
  readonly kind = 'remus' as const;
  constructor(private readonly options: ExactKernelAdapterOptions = {}) {
    this.importedSteps = new ImportedStepCache(
      options.importedStepCacheBytes ?? MAX_IMPORTED_STEP_CACHE_BYTES,
      new ImportedMeshCache(
        options.importedMeshCacheBytes ?? MAX_IMPORTED_MESH_CACHE_BYTES
      ),
      options.stepTranslations,
      (ref, context) => this.recoverSkippedSource(ref, context)
    );
  }

  /**
   * The source of an import whose stored translation the prefetch held and
   * which then refused to adopt (W01): read now, so the build that held it
   * translates the source rather than failing the body. A miss this device
   * may recover from joins this build's unresolved sources, so the build
   * reports it as waiting and checkpoints nothing from it on.
   */
  private async recoverSkippedSource(
    ref: ImportedSourceReference,
    context: {
      artifactId: ArtifactId;
      sourceName: string;
      cancellation?: BuildCancellationSignal;
    }
  ): Promise<Uint8Array | undefined> {
    const resolveSourceBytes = this.options.resolveSourceBytes;
    if (!resolveSourceBytes) return undefined;
    const unresolved = this.unresolvedSources;
    try {
      return await raceBuildCancellation(
        (signal) =>
          resolveSourceBytes(ref, {
            artifactId: context.artifactId,
            sourceName: context.sourceName,
            signal
          }),
        context.cancellation
      );
    } catch (error) {
      // A cancelled build stops at the loop's next cancellation check.
      if (
        !isBuildCancelled(error) &&
        !(error as { permanent?: unknown } | null)?.permanent
      )
        unresolved.add(ref.checksumSha256);
      return undefined;
    }
  }

  /**
   * The mesh payloads the last document referenced, by checksum. References
   * are fetched before every rebuild, whether or not a checkpoint then
   * restores past the mesh; without these a referenced mesh was re-read from
   * the blob store on every edit. Content-addressed bytes never change, so a
   * hit is exact, and keeping only the current document's working set bounds
   * it by what that document's rebuild holds anyway.
   */
  private meshPayloads = new Map<string, Uint8Array>();

  /**
   * Imported STEP results, keyed by the source checksum that fully determines
   * them. An import's geometry depends on nothing else in the document, so a
   * hit is exact by construction — the checksum names the bytes.
   *
   * Entries hold the translator's original exact arena bytes, which restore
   * without re-derivation or tolerance normalisation. Admitted entries skip
   * both STEP parsing and source reads on later rebuilds; refused entries
   * recover their source bytes normally.
   */
  private readonly importedSteps: ImportedStepCache;
  /**
   * Hash-only fillet/chamfer selections this adapter has resolved, so an
   * upstream resize can carry them (`exact-edge-selection-transport.ts`).
   * Adapter-scoped: a new adapter, like a reload, starts empty.
   */
  private readonly edgeSelections = new EdgeSelectionMemory();

  /**
   * Checksums the preceding prefetch failed to resolve for a reason this
   * device may recover from. Read by the build of the same history job.
   */
  private unresolvedSources = new Set<string>();
  /**
   * Every checksum the preceding prefetch did not obtain, a permanent miss
   * included: part of what its build read (`BuildEnvironment`).
   */
  private missingSources = new Set<string>();
  /**
   * What the last build that completed read besides its document; null
   * while a build is under way or after one failed.
   */
  private lastBuildEnvironment: BuildEnvironment | null = null;
  /** Numbers the builds a solver fault decided, so no two match. */
  private buildFaultSerial = 0;
  private readonly transientResults = new WeakSet<object>();

  hasTransientFailures(result: object): boolean {
    return this.transientResults.has(result);
  }

  /**
   * The adapter-owned history kernel and its retained prefix table, shared by
   * sync, export, mesh-quality and imported-face recognition. Operations that
   * allocate scratch restore the last retained prefix before returning.
   * Checkpoint handles are opaque. Each entry retains the handle returned by
   * its kernel and digests for every feature since the preceding checkpoint,
   * so a changed feature between sparse checkpoints cannot leave a later
   * snapshot valid. Restore truncates the kernel stack and table in lockstep.
   */
  private historyKernel: RemusKernel | null = null;
  private historyCheckpoints: HistoryCheckpointEntry[] = [];
  private readonly historyCheckpointOwners = new Map<
    number,
    HistoryCheckpointEntry
  >();
  private historyScopeKey: string | null = null;
  private historyProjectId: ProjectDocument['projectId'] | null = null;
  private historyReplayWork = 0;
  /**
   * How worn the history kernel's arena was at its last checkpoint
   * admission ({@link historyArenaWear}); read from the stats that admission
   * already takes, so tracking it costs no kernel call.
   */
  private historyArenaWear: ReturnType<typeof historyArenaWear> = 'fresh';
  private readonly primitiveBuildCache = new PrimitiveBuildCache({
    // Embedded text, or a parsed source this device still holds: exactly
    // when the import builder would succeed without fetching anything.
    importRebuildable: (feature) => {
      const data = feature.data;
      if (data.featureKind !== 'imported-step') return false;
      if (data.stepText !== undefined) return true;
      const ref = data.stepSourceRef;
      return (
        !!ref &&
        this.importedSteps.lookup(
          importedStepCacheKey(ref.checksumSha256, data)
        ) !== undefined
      );
    }
  });

  /**
   * A persisted session (`exact-session-snapshot.ts`) offered to the build
   * of the sync that carries it; the build consumes it either way.
   */
  private offeredSession: PersistedHistorySession | null = null;
  /** The offered session may be shown body by body (`progressiveRestore`). */
  private offeredProgressively = false;
  /** The outcome of the last offered session, for the next cache event. */
  private sessionRestoreOutcome: 'restored' | 'rejected' | null = null;

  /** Refuses the seeded session this sync restored; the caller throws it. */
  private rejectSessionRestore(message: string): HistoryCacheIntegrityError {
    this.sessionRestoreOutcome = 'rejected';
    return new HistoryCacheIntegrityError(message);
  }
  /**
   * A restore of the offered session failed: whatever the cause (damage,
   * memory, the kernel, its code failing to load), the history replays and
   * the record is not trusted as stored again (`rejected`). A superseded
   * job says nothing at all.
   */
  private noteFailedRestore(error: unknown): void {
    if (!isBuildCancelled(error)) this.sessionRestoreOutcome = 'rejected';
  }
  /**
   * The history kernel came from a persisted session: it holds one
   * checkpoint, at the last feature, so an edit of an earlier feature would
   * replay the whole history. {@link warmHistory} rebuilds the ordinary
   * checkpoint table in the background.
   */
  private sparseRestoredHistory = false;
  /**
   * A persisted session seeded the history kernel and its projection has
   * not been matched yet. Nothing may build on or publish from it until it
   * is: a cancelled or failed sync drops it, and so does any later build
   * that finds it still unmatched.
   */
  private unvalidatedSeed = false;
  /**
   * What the last complete build left in the history kernel, recorded by
   * `buildWithHistoryCache` when nothing about it depended on this device's
   * moment or on an edit's proposal; `syncDocument` promotes it to
   * {@link liveSession} with the projection it published.
   */
  private lastBuildRecord: {
    kernel: RemusKernel;
    projectId: string;
    scopeKey: string;
    digests: string[];
    lineageProbeKey: string;
    carryNeutral: boolean;
    demand: ReadonlySet<BodyId> | undefined;
    build: ExactBuildResult;
  } | null = null;
  /**
   * The history kernel's current state, as a complete sync left it, and the
   * projection that sync published: what {@link captureHistorySession} may
   * snapshot. Every other history job, and any restore, clears it first.
   */
  private liveSession:
    | (NonNullable<RemusKernelAdapter['lastBuildRecord']> & {
        derived: DerivedState;
        /**
         * The analysis inputs (`measurementInputKey`) of each body the
         * projection measured: a captured session stores those bodies'
         * measurements under them.
         */
        measurementInputKeys?: ReadonlyMap<BodyId, string>;
      })
    | null = null;
  /** `measurementInputKeys` of the last complete measured sync. */
  private lastMeasurementInputKeys: ReadonlyMap<BodyId, string> | null = null;

  /** Task yields must not let another caller restore the owned live arena. */
  private historyJobs: Promise<void> = Promise.resolve();
  private historyGeneration = 0;
  private historyCancellation: BuildCancellationSignal | undefined;

  private runHistoryJob<T>(
    work: () => Promise<T>,
    keepLiveSession = false
  ): Promise<T> {
    const generation = this.historyGeneration;
    const job = this.historyJobs.then(async () => {
      // Any job may move the history kernel away from the state the last
      // complete sync published; only a capture reads it as it is.
      if (!keepLiveSession) this.liveSession = null;
      const lifetime = {
        isCancelled: () => generation !== this.historyGeneration
      };
      throwIfBuildCancelled(lifetime);
      this.historyCancellation = lifetime;
      try {
        const result = await work();
        throwIfBuildCancelled(lifetime);
        return result;
      } finally {
        this.historyCancellation = undefined;
        if (lifetime.isCancelled()) this.clearRetainedState();
      }
    });
    // Rejection releases ownership too; retain neither results nor errors.
    this.historyJobs = job.then(
      () => undefined,
      () => undefined
    );
    return job;
  }

  private historySignal(
    signal?: BuildCancellationSignal
  ): BuildCancellationSignal | undefined {
    const lifetime = this.historyCancellation;
    if (!signal) return lifetime;
    return {
      isCancelled: () =>
        Boolean(lifetime?.isCancelled() || signal.isCancelled())
    };
  }

  private massPropertiesEpoch = 0;
  private currentMassSnapshot: {
    projectId: ProjectDocument['projectId'];
    version: number;
    epoch: number;
    /** One millimetre in the document's units, for the millimetre copy. */
    millimetre: number;
    bodies: Map<
      BodyId,
      { solid: number; properties?: BodyMassProperties | null }
    >;
  } | null = null;

  /** A restore or replay retires the exact handles the previous sync published. */
  private clearCurrentMassSnapshot(): void {
    this.massPropertiesEpoch += 1;
    this.currentMassSnapshot = null;
  }

  currentMassPropertiesEpoch(): number | null {
    return this.currentMassSnapshot?.epoch ?? null;
  }

  readCurrentMassProperties(input: {
    projectId: ProjectDocument['projectId'];
    version: number;
    bodyId: BodyId;
    epoch: number;
  }): MassPropertiesRead {
    const snapshot = this.currentMassSnapshot;
    if (
      !snapshot ||
      snapshot.epoch !== input.epoch ||
      snapshot.projectId !== input.projectId ||
      snapshot.version !== input.version ||
      !this.historyKernel
    ) {
      return {
        status: 'unavailable',
        code: 'stale',
        reason:
          'The body geometry changed before its mass properties could be read.',
        epoch: snapshot?.epoch ?? null
      };
    }
    const body = snapshot.bodies.get(input.bodyId);
    if (!body) {
      return {
        status: 'unavailable',
        code: 'unsupported',
        reason: 'Mass properties are unavailable for this body.',
        epoch: snapshot.epoch
      };
    }
    if (body.properties === undefined) {
      body.properties = documentMassProperties(
        this.historyKernel,
        body.solid,
        snapshot.millimetre
      );
    }
    return body.properties
      ? { status: 'ready', properties: body.properties, epoch: snapshot.epoch }
      : {
          status: 'unavailable',
          code: 'integration-failed',
          reason: 'The exact kernel could not integrate this body.',
          epoch: snapshot.epoch
        };
  }

  async prepareMassPropertiesForDocument(
    document: ProjectDocument
  ): Promise<number> {
    return this.runHistoryJob(() =>
      this.prepareMassPropertiesInHistory(document)
    );
  }

  /** F06 (#2463): one body's mass properties in `build`, as Draw weighs it. */
  private bodyMass(
    kernel: RemusKernel,
    build: ExactBuildResult,
    hidden: ReadonlySet<BodyId>,
    bodyId: BodyId,
    millimetre: number
  ): DocumentMassRead {
    const shape = build.shapes.get(bodyId);
    if (
      !shape ||
      shape.referenceMesh ||
      build.consumed.has(bodyId) ||
      hidden.has(bodyId) ||
      shape.solids.length !== 1 ||
      countFaceHandles(kernel, shape.solids) > MAX_MASS_PROPERTY_QUERY_FACES
    )
      return {
        status: 'unavailable',
        reason: 'Mass properties are unavailable for this body.'
      };
    const measured = documentMassAndVolume(
      kernel,
      shape.solids[0]!,
      millimetre
    );
    return measured
      ? { status: 'ready', ...measured }
      : {
          status: 'unavailable',
          reason: 'The exact kernel could not integrate this body.'
        };
  }

  /**
   * F06 (#2463): what Draw reads of `request`'s bodies and sections in
   * `build`, read inside that build.
   */
  private drawRowPieces(
    kernel: RemusKernel,
    build: ExactBuildResult,
    row: ProjectDocument,
    request: DrawRowRequest
  ): Pick<
    Exclude<DrawRowResult, { kind: 'failed' }>,
    'tessellations' | 'tessellationError' | 'sections' | 'mass'
  > {
    const hidden = getParameterHiddenBodyIds(row);
    const drawable = (bodyId: BodyId) => {
      const shape = build.shapes.get(bodyId);
      return shape && !hidden.has(bodyId) && !build.consumed.has(bodyId)
        ? shape
        : null;
    };
    const tessellations: Record<BodyId, DrawingBodyTessellation> = {};
    let tessellationError: string | undefined;
    // #2463: one allowance for the whole reply, its bodies and every cut
    // alike, as `drawingTessellation` has one for its request. #2554: a
    // body or a cut is charged only once it is kept: one refused gives
    // back what it took, for the cuts after it.
    const budget = { remainingBytes: MAX_DRAWING_TESSELLATION_BYTES };
    let kept = budget.remainingBytes;
    try {
      for (const bodyId of request.bodyIds) {
        const shape = drawable(bodyId);
        kept = budget.remainingBytes;
        if (shape)
          tessellations[bodyId] = drawingTessellationOfShape(
            kernel,
            shape,
            budget
          );
      }
    } catch (error) {
      budget.remainingBytes = kept;
      tessellationError =
        error instanceof Error ? error.message : String(error);
    }
    const sections: Exclude<DrawRowResult, { kind: 'failed' }>['sections'] = {};
    for (const section of request.sections) {
      const before = budget.remainingBytes;
      // #2554: a body the build has no geometry for is left out of the cut,
      // named, and refuses only the views that draw it, never the others
      // cut by the same plane.
      const missing: Record<BodyId, string> = {};
      try {
        const bodies: Record<BodyId, DrawingSectionBody> = {};
        let cut = false;
        for (const bodyId of section.bodyIds) {
          const shape = drawable(bodyId);
          if (!shape) {
            missing[bodyId] = `Body ${bodyId} has no exact geometry to draw.`;
            continue;
          }
          const body = drawingSectionOfShape(
            kernel,
            shape,
            section.plane,
            budget
          );
          if (body?.cut) cut = true;
          bodies[bodyId] = body
            ? {
                vertices: body.vertices,
                indices: body.indices,
                faces: body.faces,
                edges: body.edges,
                ...(body.edgeCurves ? { edgeCurves: body.edgeCurves } : {}),
                cutFaces: body.cutFaces,
                edgeTopology: body.edgeTopology,
                ...(body.approximate ? { approximate: body.approximate } : {}),
                ...(body.crossed ? { crossed: true as const } : {})
              }
            : {
                vertices: new Float32Array(),
                indices: new Uint32Array(),
                faces: [],
                edges: [],
                cutFaces: [],
                edgeTopology: []
              };
        }
        const absent = Object.values(missing);
        // Nothing the build has to cut: refused as the first body lacking.
        if (Object.keys(bodies).length === 0 && absent.length > 0)
          throw new Error(absent[0]);
        if (!cut) throw new DrawingSectionMissError();
        sections[section.key] = {
          bodies,
          ...(absent.length > 0 ? { missing } : {})
        };
      } catch (error) {
        budget.remainingBytes = before;
        sections[section.key] = {
          refusal:
            error instanceof Error
              ? error.message
              : 'The section could not be cut.',
          // #2900: a miss, told apart from a failure.
          ...(error instanceof DrawingSectionMissError
            ? { missed: true as const }
            : {}),
          ...(Object.keys(missing).length > 0 ? { missing } : {})
        };
      }
    }
    const mass: Record<BodyId, DocumentMassRead> = {};
    for (const bodyId of request.bodyIds)
      mass[bodyId] = this.bodyMass(
        kernel,
        build,
        hidden,
        bodyId,
        1 / millimetresPerUnit(row.units)
      );
    return {
      tessellations,
      ...(tessellationError !== undefined ? { tessellationError } : {}),
      sections,
      mass
    };
  }

  async drawConfigurationRow(
    document: ProjectDocument,
    rowId: string,
    request: DrawRowRequest,
    /**
     * #2552: `yieldControl` gives the worker a turn during the row's solve
     * and build, so `cancellation` can stop it part way (a row's background
     * check giving way to the user's own work), as a preview build is.
     */
    options?: RowBuildInterrupt
  ): Promise<DrawRowResult> {
    type Pieces = ReturnType<RemusKernelAdapter['drawRowPieces']>;
    let drawn: { geometry: GeometryReadyState; pieces: Pieces } | null = null;
    // The row's ONE build is Draw's display build: classified inside it as
    // an export's is (`withRowBuild`), and everything Draw reads of the row
    // is read from it, inside the same job.
    const result = await this.withRowBuild(
      document,
      rowId,
      () => null,
      undefined,
      (row, classify) =>
        this.runHistoryJob(async () => {
          type Classified = { value: ReturnType<typeof classify> };
          // Set afresh on each build the sync makes: the clean retry after
          // a broken history cache classifies its own build.
          let seen: {
            kernel: RemusKernel;
            build: ExactBuildResult;
            classified: Classified | null;
            refused: { error: unknown } | null;
          } | null = null;
          const ready = await this.syncMeasuredDocument(
            row,
            undefined,
            undefined,
            undefined,
            true,
            undefined,
            options?.cancellation,
            undefined,
            options?.yieldControl,
            true,
            false,
            false,
            false,
            (kernel, build, transient) => {
              seen = { kernel, build, classified: null, refused: null };
              try {
                seen.classified = {
                  value: classify(kernel, build, {
                    clean:
                      !transient && buildRecordIsClean(build.featureWarnings),
                    waiting: transient
                  })
                };
              } catch (error) {
                seen.refused = { error };
              }
            },
            // As STEP export builds it: no display-only blend.
            true
          );
          const last = seen as {
            kernel: RemusKernel;
            build: ExactBuildResult;
            classified: Classified | null;
            refused: { error: unknown } | null;
          } | null;
          if (last?.refused) throw last.refused.error;
          if (!last?.classified || !('analysis' in ready))
            throw new Error('The configuration row was not built.');
          let pieces: Pieces;
          try {
            pieces = this.drawRowPieces(last.kernel, last.build, row, request);
          } finally {
            // The cuts' copies are this operation's own: retired, and the
            // history left as an export's build leaves it.
            this.retireOperationScratch(last.kernel);
          }
          const asked = new Set<string>([
            ...request.bodyIds,
            ...request.sections.flatMap((section) => section.bodyIds)
          ]);
          const bodyRepresentations: GeometryReadyState['bodyRepresentations'] =
            {};
          for (const [bodyId, body] of Object.entries(
            ready.bodyRepresentations
          ))
            if (request.everyBody === true || asked.has(bodyId))
              bodyRepresentations[body.bodyId] = body;
          drawn = {
            geometry: { ...ready, bodyRepresentations },
            pieces
          };
          return last.classified.value;
        }),
      options
    );
    if (result.kind !== 'failed') {
      const { geometry, pieces } = drawn!;
      return {
        kind: result.kind,
        row: result.row,
        waiting: result.kind === 'stand-in' && result.waiting,
        geometry,
        ...pieces
      };
    }
    const sketchId = rowFailureSketchId(result.error);
    const status = rowFailureStatus(result.error);
    return {
      kind: 'failed',
      stage: result.stage,
      reason: result.reason,
      ...(sketchId ? { sketchId } : {}),
      ...(status ? { status } : {}),
      transient: result.error instanceof ConfigurationRowSolveTransientError
    };
  }

  private async prepareMassPropertiesInHistory(
    document: ProjectDocument
  ): Promise<number> {
    const { sources, pinned } = await this.prefetchImportSources(document);
    if (documentNeedsTranslators(document)) {
      await loadRemusTranslators();
    }
    try {
      const { kernel, build } = await this.buildWithHistoryCache(
        document,
        sources,
        pinned
      );
      const bodies = new Map<
        BodyId,
        { solid: number; properties?: BodyMassProperties | null }
      >();
      const hiddenBodies = getParameterHiddenBodyIds(document);
      for (const bodyId of document.bodyOrder) {
        if (build.consumed.has(bodyId) || hiddenBodies.has(bodyId)) continue;
        const shape = build.shapes.get(bodyId);
        if (
          shape?.solids.length === 1 &&
          countFaceHandles(kernel, shape.solids) <=
            MAX_MASS_PROPERTY_QUERY_FACES
        ) {
          bodies.set(bodyId, { solid: shape.solids[0]! });
        }
      }
      this.currentMassSnapshot = {
        projectId: document.projectId,
        version: document.version,
        epoch: this.massPropertiesEpoch,
        millimetre: 1 / millimetresPerUnit(document.units),
        bodies
      };
      return this.massPropertiesEpoch;
    } catch (error) {
      this.invalidateHistoryCache();
      throw error;
    }
  }

  /**
   * Per-body measure-pass cache; see {@link MeasuredBodyCacheEntry} for the
   * handle-identity soundness argument. Lives and dies with the history
   * kernel: the handles it is keyed by only mean anything inside that
   * kernel's arena, so the two caches share exactly one lifetime and one
   * failure mode.
   */
  private readonly measuredShapeCache = new Map<
    BodyId,
    MeasuredBodyCacheEntry
  >();
  private measuredShapeCacheBytes = 0;
  /**
   * W01 S3: bodies the live broadcast published before their analysis ran,
   * with that analysis still to run (see `SyncDocumentOptions.deferAnalysis`).
   * The same lifetime, key and witness check as {@link measuredShapeCache};
   * a body moves from here to that cache once its analysis completes.
   */
  private readonly deferredAnalyses = new Map<BodyId, DeferredBodyAnalysis>();
  /**
   * Drag previews' own display projections, for bodies whose last complete
   * measurement no longer matches: a body a drag rebuilt with new handles is
   * otherwise meshed again on every tick. Same lifetime, key and witness check
   * as {@link measuredShapeCache}, under its own byte budget of the same size.
   */
  private readonly previewDisplayCache = new Map<
    BodyId,
    PreviewDisplayCacheEntry
  >();
  private previewDisplayCacheBytes = 0;
  /**
   * The last preview showed a face drag's coarse frame, so the at-rest
   * refinement has a full-quality mesh to warm. A complete sync, a refined
   * preview and a released drag clear it.
   */
  private coarseFaceMoveFrame = false;
  /**
   * The edit whose last preview frame was meshed at the drag tessellation:
   * the source history before it and the body it moves. The complete sync
   * that follows it for the same edit — its release — draws that body with
   * a draft display mesh (see `exact-display-refinement.ts`). Every gating
   * check still runs on the commit; only the display-gap advisory, which
   * describes the full-quality mesh, waits for the refinement. Any complete sync consumes it; a full-quality preview frame,
   * a released preview and a dropped history cache clear it.
   */
  private draftDisplaySource: {
    projectId: ProjectDocument['projectId'];
    source: string;
    bodyId: BodyId;
  } | null = null;
  /**
   * Per body, the linear display deflection each of its solids was last
   * meshed at (see `heldDisplayTessellation`). A display policy, not a
   * geometry cache: it survives history-cache invalidation (a sync whose
   * history cannot be reused still edits the same bodies). Entries for
   * bodies a build no longer produces are pruned with the measured-shape
   * cache, the map is cleared when the project changes, and on dispose.
   */
  private readonly heldDisplayDeflections = new Map<
    BodyId,
    readonly number[]
  >();
  /** The project the held display deflections belong to. */
  private heldDisplayProjectId: ProjectDocument['projectId'] | null = null;
  /** Unchanged faces' measurements, shared by successive drag previews. */
  private readonly previewFaceGeometry = new PreviewFaceGeometryCache();
  /**
   * ADR-011 witnesses per solid handle in the history kernel, so the next
   * edit of a body starts from the witnesses its measurement recorded. Same
   * lifetime and handle-identity argument as {@link measuredShapeCache};
   * every record is revalidated against the solid's live face and edge lists
   * before use (see `exact-sync-memo.ts`).
   */
  private readonly topologyWitnessStore = new TopologyWitnessStore();
  /**
   * The exact section's witness tessellations, per solid handle in the
   * history kernel and chord tolerance: a slider released again on an
   * unchanged model does not mesh its solids again. Same lifetime and
   * handle-identity argument as {@link measuredShapeCache}, and each hit is
   * checked against the solid's live face handles.
   */
  private sectionWitnessMeshes: SectionWitnessMeshCache | null = null;
  /**
   * The latest `deferBoundaryCheck` section's pending boundary probes, by
   * the solid each region was cut from. One slot: a newer deferred section
   * replaces it, so a check that arrives late finds nothing to settle.
   * A build that recycles the kernel measures the probes first
   * (`settleSectionBoundaryBeforeRecycle`); the slot outlives its kernel
   * only once every region is settled.
   */
  private pendingSectionBoundary: {
    token: string;
    kernel: RemusKernel;
    /** The model it was cut from. */
    document: ProjectDocument;
    /** What the build it was cut from read besides the model. */
    environment: BuildEnvironment;
    regions: Array<{
      bodyId: BodyId;
      solid: number;
      /** The solid's face handles when it was cut, as a recount witness. */
      faces: string;
      /** What is left to check, or the verdict settled when it was cut. */
      boundary: SectionBoundaryProbes | SectionBoundaryFidelity;
    }>;
  } | null = null;
  private sectionBoundarySerial = 0;

  private get maxHistoryCheckpoints(): number {
    return this.options.historyCheckpointLimit ?? MAX_HISTORY_CHECKPOINTS;
  }

  /** Retained JS lineage metadata; kernel topology telemetry excludes it. */
  private get historyLineageMetadataBytes(): number {
    return this.historyCheckpoints.reduce(
      (bytes, entry) => bytes + (entry.lineageMetadataBytes ?? 0),
      0
    );
  }

  private get maxMeasuredShapeCacheBytes(): number {
    return (
      this.options.measuredShapeCacheBytes ?? MAX_MEASURED_SHAPE_CACHE_BYTES
    );
  }

  /**
   * Re-reads the history kernel's arena wear. Checkpoint admission keeps it
   * current while features replay; a restore that replays nothing (an undo
   * of a large terminal feature, an export's own copies, temporary
   * measurement checkpoints) retires slots without admitting a checkpoint,
   * so those paths call this instead.
   */
  private refreshArenaWear(kernel: RemusKernel | null = this.historyKernel) {
    if (!kernel || kernel !== this.historyKernel) return;
    const memory = checkpointMemoryStats(kernel);
    if (memory)
      this.historyArenaWear = historyArenaWear(
        memory,
        this.options.historyArenaRetention
      );
  }

  private invalidateHistoryCache(): void {
    this.sparseRestoredHistory = false;
    this.unvalidatedSeed = false;
    this.liveSession = null;
    this.lastBuildRecord = null;
    this.draftDisplaySource = null;
    if (this.historyKernel) releasePreparedGroupEdit(this.historyKernel);
    this.clearCurrentMassSnapshot();
    this.historyCheckpoints = [];
    this.historyCheckpointOwners.clear();
    this.historyScopeKey = null;
    this.historyProjectId = null;
    this.historyReplayWork = 0;
    this.historyArenaWear = 'fresh';
    this.primitiveBuildCache.clear();
    this.measuredShapeCache.clear();
    this.measuredShapeCacheBytes = 0;
    this.deferredAnalyses.clear();
    this.previewDisplayCache.clear();
    this.previewDisplayCacheBytes = 0;
    this.topologyWitnessStore.clear();
    this.sectionWitnessMeshes?.clear();
    // Probes are points of this kernel's solids; settled verdicts are not.
    if (
      this.pendingSectionBoundary &&
      !settledBoundaries(this.pendingSectionBoundary.regions)
    )
      this.pendingSectionBoundary = null;
    if (this.historyKernel) {
      releasePatternMesh(this.historyKernel);
      this.historyKernel.free();
      this.historyKernel = null;
    }
  }

  /**
   * What a drag preview can publish for a body without meshing it: its last
   * complete measurement, else the display a previous preview projected,
   * when the body is the same entity it was then. That means the same solid
   * handles (handles are never reused, see {@link MeasuredBodyCacheEntry}),
   * lineage and import diagnostics, and a recounted handle/validation
   * witness that matches. Any disagreement returns null and the preview
   * meshes the body as before. The result shares the cached buffers: the
   * preview's final `structuredClone` detaches everything it publishes, so
   * callers never alias the cache.
   */
  private reusedPreviewDisplay(
    kernel: RemusKernel,
    bodyId: BodyId,
    shape: ExactShape,
    strict: boolean,
    imported: ImportedStepDiagnostics | undefined,
    /** A drag frame, which may show a cached drag-quality mesh. */
    allowCoarse: boolean
  ): PreviewDisplay | null {
    const solidKey = shape.solids.join(',');
    const provenanceKey = measurementProvenanceKey(shape, imported, 'snapshot');
    const keyed = (entry: {
      strict: boolean;
      solidKey: string;
      provenanceKey: string;
    }) =>
      entry.strict === strict &&
      entry.solidKey === solidKey &&
      sameMeasurementProvenance(entry.provenanceKey, provenanceKey);
    // A body whose analysis is still deferred has final display geometry:
    // a preview draws it like a complete measurement.
    const deferred = this.deferredAnalyses.get(bodyId);
    const complete =
      this.measuredShapeCache.get(bodyId) ??
      (deferred?.kernel === kernel
        ? {
            ...deferred.key,
            measured: deferred.geometry
          }
        : undefined);
    const completeKeyed =
      complete !== undefined &&
      complete.analysisKey === undefined &&
      keyed(complete);
    const cached = this.previewDisplayCache.get(bodyId);
    const previewed =
      cached && (allowCoarse || cached.coarse !== true) ? cached : undefined;
    if (!completeKeyed && !(previewed && keyed(previewed))) return null;
    let witness: string;
    try {
      witness = JSON.stringify(measurementWitness(kernel, shape, strict));
    } catch {
      return null;
    }
    if (completeKeyed && witness === JSON.stringify(complete.witness)) {
      const measured = complete.measured;
      return {
        vertices: measured.vertices,
        indices: measured.indices,
        bbox: measured.bbox,
        faceCount: measured.faceCount,
        faces: measured.topology.faces.map((face) => ({
          topologyId: face.topologyId,
          hash: face.hash,
          triangleStart: face.triangleStart,
          triangleCount: face.triangleCount,
          geometry:
            face.geometry?.surfaceType === 'bspline' ? undefined : face.geometry
        }))
      };
    }
    if (
      previewed &&
      keyed(previewed) &&
      witness === JSON.stringify(previewed.witness)
    ) {
      return previewed.display;
    }
    return null;
  }

  /**
   * Keeps a preview's display projection of a body for later previews. The
   * witness is the one a matching body recounts: the gate above admitted the
   * body only with zero relaxed (and, when strict, strict) errors, so a body
   * whose live verdict differs simply misses.
   */
  private storePreviewDisplay(
    kernel: RemusKernel,
    bodyId: BodyId,
    shape: ExactShape,
    strict: boolean,
    imported: ImportedStepDiagnostics | undefined,
    display: PreviewDisplay,
    coarse: boolean
  ): void {
    this.evictPreviewDisplay(bodyId);
    const handles = (values: Uint32Array) =>
      Array.from(values).sort((a, b) => a - b);
    let witness: MeasurementWitness;
    try {
      witness = {
        solids: shape.solids.map((solid) => ({
          solid,
          faces: handles(kernel.getSolidFaces(solid)),
          edges: handles(kernel.getSolidEdges(solid)),
          vertices: handles(kernel.getSolidVertices(solid)),
          relaxedErrors: 0,
          strictErrors: strict ? 0 : null
        }))
      };
    } catch {
      return;
    }
    const solidKey = shape.solids.join(',');
    const provenanceKey = measurementProvenanceKey(shape, imported, 'snapshot');
    const bytes =
      display.vertices.byteLength +
      display.indices.byteLength +
      new TextEncoder().encode(
        JSON.stringify(display.faces) +
          JSON.stringify(witness) +
          provenanceKey +
          solidKey
      ).byteLength;
    if (bytes > this.maxMeasuredShapeCacheBytes) return;
    this.previewDisplayCache.set(bodyId, {
      provenanceKey,
      witness,
      solidKey,
      strict,
      bytes,
      display,
      ...(coarse ? { coarse: true } : {})
    });
    this.previewDisplayCacheBytes += bytes;
    for (const [key, existing] of this.previewDisplayCache) {
      if (this.previewDisplayCacheBytes <= this.maxMeasuredShapeCacheBytes) {
        break;
      }
      if (key === bodyId) continue;
      this.previewDisplayCache.delete(key);
      this.previewDisplayCacheBytes -= existing.bytes;
    }
  }

  private evictPreviewDisplay(bodyId: BodyId): void {
    const entry = this.previewDisplayCache.get(bodyId);
    if (entry) {
      this.previewDisplayCache.delete(bodyId);
      this.previewDisplayCacheBytes -= entry.bytes;
    }
  }

  /**
   * The analysis `bodyId` was published without, when the body is still the
   * entity it was then: the same kernel, cache key and a recounted witness
   * that matches, exactly as a {@link measuredShapeCache} hit is proved. A
   * different key drops the entry (the body is measured again); a matching
   * key with a different witness abandons the arena, as a cache hit would.
   */
  private deferredAnalysisFor(
    kernel: RemusKernel,
    bodyId: BodyId,
    shape: ExactShape,
    key: Omit<MeasuredBodyKey, 'witness' | 'faceHandleCount'>
  ): DeferredBodyAnalysis | null {
    const entry = this.deferredAnalyses.get(bodyId);
    if (!entry) return null;
    if (
      entry.kernel !== kernel ||
      entry.key.analysisKey !== key.analysisKey ||
      entry.key.solidKey !== key.solidKey ||
      entry.key.strict !== key.strict ||
      entry.key.recognizedImportedFeatures !== key.recognizedImportedFeatures ||
      entry.key.measuredOpening !== key.measuredOpening ||
      !sameMeasurementProvenance(entry.key.provenanceKey, key.provenanceKey)
    ) {
      this.deferredAnalyses.delete(bodyId);
      return null;
    }
    try {
      const witness = measurementWitness(kernel, shape, key.strict);
      if (
        witness.solids.reduce(
          (count, solid) => count + solid.faces.length,
          0
        ) !== entry.key.faceHandleCount ||
        JSON.stringify(witness) !== JSON.stringify(entry.key.witness)
      )
        throw new HistoryCacheIntegrityError('Measurement witness disagrees.');
    } catch {
      throw new HistoryCacheIntegrityError(
        'Measurement handle or validation probe failed.'
      );
    }
    return entry;
  }

  private evictMeasuredShape(bodyId: BodyId): void {
    const entry = this.measuredShapeCache.get(bodyId);
    if (entry) {
      this.measuredShapeCache.delete(bodyId);
      this.measuredShapeCacheBytes -= entry.bytes;
    }
  }

  private storeMeasuredShape(
    bodyId: BodyId,
    entry: MeasuredBodyCacheEntry
  ): void {
    this.evictMeasuredShape(bodyId);
    // A complete measurement supersedes any preview display of the body.
    this.evictPreviewDisplay(bodyId);
    if (
      entry.bytes > this.maxMeasuredShapeCacheBytes ||
      !entry.measured.valid ||
      (entry.strict &&
        (!entry.measured.strictValid ||
          entry.measured.meshClosure === null ||
          !isClosedConsistentlyOrientedMesh(entry.measured.meshClosure)))
    ) {
      return;
    }
    // Derived states are caller-owned and may be mutated or transferred.
    // Retention must never alias their mesh buffers or topology/provenance.
    this.measuredShapeCache.set(bodyId, {
      ...entry,
      measured: structuredClone(entry.measured)
    });
    this.measuredShapeCacheBytes += entry.bytes;
    for (const [key, existing] of this.measuredShapeCache) {
      if (this.measuredShapeCacheBytes <= this.maxMeasuredShapeCacheBytes) {
        break;
      }
      if (key === bodyId) {
        continue;
      }
      this.measuredShapeCache.delete(key);
      this.measuredShapeCacheBytes -= existing.bytes;
    }
  }

  /**
   * Restores the longest cached prefix whose digests still match and replays
   * only the remaining features; falls back to a from-scratch build when the
   * scope or project changed, no prefix matches, caching is disabled, or a
   * kernel restore fails. Audited mixed suffixes retain matching primitive
   * handles while dependent builders replay against this run's operands.
   */
  private async buildWithHistoryCache(
    document: ProjectDocument,
    importSources: ReadonlyMap<string, Uint8Array>,
    pinnedImports: ReadonlySet<string>,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    lineageDemand?: readonly BodyId[] | ReadonlySet<BodyId>,
    cancellation?: BuildCancellationSignal,
    yieldControl?: () => Promise<void> | void,
    deferTerminalFaceLineage = false,
    displayOnlyBlends = false,
    /**
     * An edit's preview or validation, which may propose carrying a
     * hash-only edge selection. Its hash-only modifiers' digests are salted,
     * so no checkpoint a carry built is ever restored by a plain build and
     * no plain refusal is restored by a carry build.
     */
    proposeCarry = false
  ): Promise<{
    kernel: RemusKernel;
    build: ExactBuildResult;
    replayed: number;
    restored: number;
    reusedPrimitives: number;
    reusedImports: number;
    reusedPreparedFeatures: number;
    reusedAxialFeatures: number;
    /** Strict verdicts the union gate established, keyed by kernel handle. */
    strictVerdicts: StrictUnionVerdicts;
    /** The replay's kernel reads, for the measurement pass of this sync. */
    readMemo: SyncReadMemo;
    recycleReason?: RebuildCacheEvent['recycleReason'];
    cacheResetReason?: 'checkpoint-ownership' | 'checkpoint-restore';
    /** Why nothing was restored; see {@link HistoryReplayReason}. */
    replayReason?: HistoryReplayReason;
    /** A feature this sync rebuilt waited on a font or source; see below. */
    transient: boolean;
    /**
     * The persisted session this build restored instead of replaying; the
     * sync must match its projection before publishing anything.
     */
    seededSession?: PersistedHistorySession;
  }> {
    cancellation = this.historySignal(cancellation);
    throwIfBuildCancelled(cancellation);
    this.clearCurrentMassSnapshot();
    const offered = this.offeredSession;
    this.offeredSession = null;
    this.lastBuildRecord = null;
    this.lastBuildEnvironment = null;
    if (this.unvalidatedSeed) this.invalidateHistoryCache();
    const features = listFeaturesInOrder(document);
    const terminal = features.at(-1);
    const deferredDirectEditFeatureId =
      deferTerminalFaceLineage &&
      terminal?.data.featureKind === 'direct-edit' &&
      [
        'offset-face',
        'offset-faces',
        'resize-blend',
        'resize-cylindrical-face'
      ].includes(terminal.data.operation.kind)
        ? terminal.featureId
        : undefined;
    // A drag preview builds display-only from the edit it drags on. A
    // feature before that edit which the preview has to replay (its source
    // was not checkpointed) is built checked, so its checkpoint is one the
    // release's checked sync restores, together with the edit the preview
    // prepared on it, instead of replaying that prefix and the edit afresh.
    // A checked build is checked to its last step: the step after the last
    // feature (which closes the build) is never display-only either.
    const displayOnlyFrom = !displayOnlyBlends
      ? Number.POSITIVE_INFINITY
      : deferredDirectEditFeatureId
        ? features.length - 1
        : 0;
    const displayOnlyAt = (index: number) => index >= displayOnlyFrom;
    // Only a drag preview keeps a prepared face move; any other sync ends it.
    if (!deferredDirectEditFeatureId && this.historyKernel) {
      releasePreparedFaceMove(this.historyKernel);
    }

    // The first feature whose failure would describe this device's moment
    // rather than the document. Nothing at or after it is checkpointed, so
    // the next sync rebuilds it once the font face or source bytes arrive.
    const hasText = Object.values(document.nodes).some(
      (node) => node.kind === 'sketch-object' && node.data.objectKind === 'text'
    );
    // This build's own misses: a later prefetch starts another set.
    const unresolvedSources = this.unresolvedSources;
    const environmentInputs = buildEnvironmentInputs(
      this.missingSources,
      hasText ? textObjectsAwaitingFonts(document) : []
    );
    const awaitsEnvironment = (feature: (typeof features)[number]) =>
      !isFeatureSuppressed(feature) &&
      featureAwaitsEnvironment(document, feature, unresolvedSources, hasText);
    const transientFrom = features.findIndex(awaitsEnvironment);
    // Whether a feature this build ran did so without its font or source.
    // Judged for each feature as it runs and never taken back: a face that
    // lands while a later feature builds does not rebuild the one that
    // already ran without it.
    let waited = false;
    // F06 (#2464): a linked-projection solve whose solver threw
    // (`sketchSolverFaults`) is this moment's failure too: nothing from that
    // feature on is checkpointed, and the build waited, so it is not read
    // as the document's.
    let solverFault = false;
    const recycled: RebuildCacheEvent['recycleReason'] =
      this.historyKernel === null
        ? undefined
        : this.historyReplayWork >= MAX_HISTORY_REPLAY_WORK
          ? 'replay-budget'
          : this.historyArenaWear === 'exhausted'
            ? 'arena-retention'
            : undefined;
    if (recycled) {
      // A deferred section's check would find none of its solids in the
      // fresh kernel: its probes are measured here, before they go.
      await this.settleSectionBoundaryBeforeRecycle(
        document,
        environmentInputs,
        cancellation,
        yieldControl
      );
      this.invalidateHistoryCache();
    }
    // The schedule ends at the rollback marker (see `activeHistoryEnd`):
    // features paused after it run no kernel work, and a feature added
    // meanwhile is committed there, so its drag frames, its release check
    // and its commit all restore the feature before it.
    const activeEnd = activeHistoryEnd(features);
    const activeTerminal = activeEnd >= 0 ? features[activeEnd] : undefined;
    // An offset's checked source must survive Apply too. Replacing its sparse
    // checkpoint with the result makes the next preview replay unchanged
    // blends display-only, then replay them checked again on release.
    const terminalOffset =
      activeTerminal?.data.featureKind === 'direct-edit' &&
      [
        'offset-face',
        'offset-faces',
        'resize-blend',
        'resize-cylindrical-face'
      ].includes(activeTerminal.data.operation.kind);
    const sourceCheckpointIndices = tailCheckpointIndices(
      historyCheckpointIndices(features.length, this.maxHistoryCheckpoints),
      activeEnd + 1 - (terminalOffset ? 2 : 1),
      this.maxHistoryCheckpoints
    );
    // The tail the byte budget protects: the source, never the result.
    const sourceTail = sourceCheckpointIndices.at(-1);
    // A checked build of the edit also keeps its result, so neither the
    // next drag's first frame nor the follow-up sync replays it. A display
    // build's result is never restored by a checked one, so it is skipped.
    // A drag frame of an edit appended after a paused tail displays only
    // that edit: the edit at the marker is built checked, and kept, or the
    // frame would drop it as a stale tail and the release check replay it.
    const keepsResult =
      activeEnd < features.length - 1
        ? !displayOnlyBlends || deferredDirectEditFeatureId !== undefined
        : !displayOnlyBlends && !deferredDirectEditFeatureId;
    const checkpointIndices =
      terminalOffset && keepsResult
        ? withTerminalResultCheckpoint(
            sourceCheckpointIndices,
            activeEnd,
            this.maxHistoryCheckpoints
          )
        : sourceCheckpointIndices;
    const checkpointIndexSet = new Set(checkpointIndices);
    // A retained checkpoint at this sync's parent — the model a feature was
    // appended to, such as an Extrude candidate Auto measures against each
    // body — stays beside the new tail while the schedule has room.
    // Discarded, every further candidate, and the return to the model
    // itself, replayed from the last sparse checkpoint: a large history's
    // imports, booleans and fillets for every body Auto measured. Scheduled
    // before the restore scan, so a pair it forms with the previous tail is
    // coalesced like a face edit's source and result when one more feature
    // is appended, instead of ending the scan at the older of the two.
    // It is only ever kept, never taken: an earlier edit that replays it
    // must not spend the byte budget on a checkpoint no schedule asked for.
    const parent = activeEnd - 1;
    const keptParent =
      checkpointIndices.length > 0 &&
      parent >= 0 &&
      !checkpointIndexSet.has(parent) &&
      checkpointIndexSet.size < Math.floor(this.maxHistoryCheckpoints) &&
      this.historyCheckpoints.some((entry) => entry.featureIndex === parent)
        ? parent
        : -1;
    if (keptParent >= 0) checkpointIndexSet.add(keptParent);
    const cachingEnabled = checkpointIndices.length > 0;
    const scopeKey = cachingEnabled ? historyScopeDigest(document) : null;
    const scope = cachingEnabled
      ? getParameterScope(document).scope
      : undefined;
    const normalizedDemand =
      lineageDemand === undefined
        ? undefined
        : lineageDemand instanceof Set
          ? lineageDemand
          : new Set(lineageDemand);
    const salted = (bases: readonly string[], carry: boolean) =>
      bases.map(
        (base, index) =>
          base +
          (features[index]!.featureId === deferredDirectEditFeatureId
            ? '|display-output'
            : '') +
          carryProposalSalt(features[index]!, carry) +
          displayOnlyBlendSalt(features[index]!, displayOnlyAt(index))
      );
    const demandBases = cachingEnabled
      ? features.map((feature, index) =>
          historyFeatureDigest(
            document,
            feature,
            index,
            scope,
            normalizedDemand
          )
        )
      : [];
    const digests = salted(demandBases, proposeCarry);
    // What a plain build of this document stores. A carry-proposing build
    // may restore a checkpoint under these only when it is `carryNeutral`
    // (no hash-only pick missed up to it), and stores under them while it
    // has not missed one either: until then both builds ran the same calls.
    const plainDigests = proposeCarry ? salted(demandBases, false) : digests;
    // A display-only build salts its blending features' digests so that a
    // checked build never restores what it stores, but it may restore what a
    // checked build stored: checked geometry is good for display too.
    const unsaltDisplayOnly = (spellings: readonly string[]) =>
      displayOnlyBlends
        ? spellings.map((digest, index) => {
            const salt = displayOnlyBlendSalt(
              features[index]!,
              displayOnlyAt(index)
            );
            return salt ? digest.slice(0, -salt.length) : digest;
          })
        : [...spellings];
    const checkedDigests = unsaltDisplayOnly(digests);
    const plainCheckedDigests = proposeCarry
      ? unsaltDisplayOnly(plainDigests)
      : checkedDigests;
    // A request that may skip a boolean's probe can still restore a
    // checkpoint where the probe ran: it adds lineage to the same geometry.
    // Previews and exports pass no demand, so without this every switch back
    // to the idle sync replayed everything after the first boolean.
    const probedDigests = normalizedDemand
      ? features.map((feature, index) =>
          cachingEnabled && isBooleanEvolutionProbeEligible(feature)
            ? historyFeatureDigest(document, feature, index, scope)
            : undefined
        )
      : [];
    // Only eligible booleans read lineage demand. Other features have the
    // same digest in both modes, even when they consume a boolean's result.
    const hasBooleanProbe =
      cachingEnabled && features.some(isBooleanEvolutionProbeEligible);
    const separateIdleDigests = hasBooleanProbe && normalizedDemand?.size !== 0;
    const idleBases = separateIdleDigests
      ? features.map((feature, index) =>
          isBooleanEvolutionProbeEligible(feature)
            ? historyFeatureDigest(document, feature, index, scope, [])
            : demandBases[index]!
        )
      : demandBases;
    const idleDigests = separateIdleDigests
      ? salted(idleBases, proposeCarry)
      : digests;
    const plainIdleDigests = proposeCarry
      ? salted(idleBases, false)
      : idleDigests;
    // One stored digest against this request's spellings. A carry-neutral
    // entry was stored under plain digests, which a carry build accepts too.
    const digestMatches = (
      digest: string,
      index: number,
      carryNeutral: boolean
    ) =>
      digest === digests[index] ||
      digest === probedDigests[index] ||
      digest === checkedDigests[index] ||
      (carryNeutral &&
        (digest === plainDigests[index] ||
          digest === plainCheckedDigests[index]));
    // Whether a hash-only pick has failed to resolve as stored in this build
    // or the prefix it restores. From then on a carry build's state may
    // differ from a plain build's, so its checkpoints keep the salt.
    let unresolvedEdgeHash = false;
    const probePrefix: [string, boolean][] = [];
    const probeKeys = cachingEnabled
      ? features.map((feature) => {
          if (isBooleanEvolutionProbeEligible(feature))
            probePrefix.push([
              feature.featureId,
              normalizedDemand === undefined ||
                booleanEvolutionProbeNeeded(document, feature, normalizedDemand)
            ]);
          return JSON.stringify(probePrefix);
        })
      : [];

    let kernel = this.historyKernel;
    let startIndex = 0;
    let initial: ExactBuildResult | null = null;
    let initialAxialExtent: AxialExtentCertificate | undefined;
    let initialIdleLineageView: IdleLineageView | undefined;
    let initialLineageIsIdle = false;
    let reusePrimitiveTail = false;
    let reusedPrimitives = 0;
    let reusedImports = 0;
    let reusedPreparedFeatures = 0;
    let reusedAxialFeatures = 0;
    let cacheResetReason:
      'checkpoint-ownership' | 'checkpoint-restore' | undefined;
    // Diagnostics only: why this build restored nothing, if it does not.
    let replayReason: HistoryReplayReason | undefined = recycled
      ? 'recycle'
      : kernel
        ? undefined
        : 'fresh-kernel';
    this.primitiveBuildCache.prune(features);

    // Counts alone cannot prove ownership. Retain the exact association of
    // each opaque handle with its adapter-created entry in this kernel's
    // lifetime; actual restore/discard still verifies kernel membership.
    if (kernel) {
      try {
        if (
          kernel.checkpointCount() !== this.historyCheckpoints.length ||
          this.historyCheckpointOwners.size !==
            this.historyCheckpoints.length ||
          new Set(this.historyCheckpoints.map((entry) => entry.checkpointId))
            .size !== this.historyCheckpoints.length ||
          this.historyCheckpoints.some(
            (entry) =>
              !isCheckpointHandle(entry.checkpointId) ||
              this.historyCheckpointOwners.get(entry.checkpointId) !== entry
          )
        ) {
          throw new HistoryCacheIntegrityError(
            'History checkpoint ownership disagrees.'
          );
        }
      } catch {
        cacheResetReason = 'checkpoint-ownership';
        this.invalidateHistoryCache();
        kernel = null;
      }
    }

    // A reopened project's persisted session (`exact-session-snapshot.ts`),
    // seeded as one checkpoint at the last feature, and only when everything
    // the prefix loop below checks already agrees: that loop then restores
    // it and replays nothing. Anything else, including any refusal of the
    // bytes, leaves the ordinary replay.
    let seeded: PersistedHistorySession | undefined;
    if (
      offered &&
      // A record of an older shape lacks state the build now publishes; the
      // worker refuses one on read, and so does a direct offer.
      (offered.format as number) === PERSISTED_HISTORY_SESSION_FORMAT &&
      cachingEnabled &&
      transientFrom < 0 &&
      (!kernel || this.historyProjectId !== document.projectId) &&
      offered.projectId === document.projectId &&
      offered.scopeKey === scopeKey &&
      offered.digests.length === features.length &&
      offered.lineageProbeKey === probeKeys[features.length - 1] &&
      offered.digests.every((digest, index) =>
        digestMatches(digest, index, offered.carryNeutral)
      )
    ) {
      let restored: RemusKernel | null = null;
      try {
        // Only a restore loads the matching code. A failed load replays
        // without seeding, like any other failure below.
        const restoreMatching = await import('./exact-session-restore');
        // A superseded job stops before hashing meshes or decoding bytes.
        throwIfBuildCancelled(cancellation);
        // The stored shapes are read below and mesh references are shown as
        // stored: refused unless they are well formed and the digest
        // captured with the meshes holds (see `referenceMeshDigest`). The
        // session matched this document, so its refusal is a rejected
        // restore.
        const meshDigest = restoreMatching.buildShapesWellFormed(offered.build)
          ? restoreMatching.referenceMeshesDigest(offered.build)
          : undefined;
        if (
          meshDigest === undefined ||
          (meshDigest !== null && meshDigest !== offered.referenceMeshDigest)
        )
          throw this.rejectSessionRestore(
            'The session shapes are damaged or their meshes disagree with their digest.'
          );
        throwIfBuildCancelled(cancellation);
        restored = restoreKernelSnapshot(offered);
        // A history rolled back in History takes new features at its
        // marker. Its paused tail ran no kernel work, so the restored arena
        // is also the marker's state: a second checkpoint of it, with the
        // build state read back to the marker, lets the first edit after a
        // reopen restore the marker instead of replaying the whole history.
        // Only where this schedule keeps a checkpoint at the marker, so the
        // restore below still reaches the session's own entry.
        const paused = features.slice(activeEnd + 1);
        let markerSnapshot: ExactBuildResult | null = null;
        if (
          activeEnd >= 0 &&
          checkpointIndexSet.has(activeEnd) &&
          restoreMatching.endsWithPausedTail(
            offered.build,
            paused,
            suppressedFeatureMessage
          )
        ) {
          // The marker's state: the build without the tail's entries.
          markerSnapshot = cloneBuildState(offered.build);
          markerSnapshot.warnings.length -= paused.length;
          markerSnapshot.featureWarnings.length -= paused.length;
        }
        const markerId = markerSnapshot ? restored.checkpoint() : undefined;
        const checkpointId = restored.checkpoint();
        if (
          !isCheckpointHandle(checkpointId) ||
          (markerId !== undefined &&
            (!isCheckpointHandle(markerId) || markerId === checkpointId)) ||
          restored.checkpointCount() !== (markerSnapshot ? 2 : 1)
        )
          throw new HistoryCacheIntegrityError(
            'Session checkpoint allocation disagrees.'
          );
        this.invalidateHistoryCache();
        const entryAt = (
          featureIndex: number,
          from: number,
          id: number,
          snapshot: ExactBuildResult,
          lineageProbeKey: string
        ): HistoryCheckpointEntry => ({
          featureIndex,
          digests: offered.digests.slice(from, featureIndex + 1),
          checkpointId: id,
          snapshot,
          ...(offered.carryNeutral ? { carryNeutral: true } : {}),
          lineageProbeKey,
          lineageMetadataBytes: new TextEncoder().encode(lineageProbeKey)
            .byteLength
        });
        const marker =
          markerSnapshot && markerId !== undefined
            ? entryAt(
                activeEnd,
                0,
                markerId,
                markerSnapshot,
                probeKeys[activeEnd]!
              )
            : undefined;
        const entry = entryAt(
          features.length - 1,
          marker ? activeEnd + 1 : 0,
          checkpointId,
          offered.build,
          offered.lineageProbeKey
        );
        this.historyKernel = restored;
        this.historyCheckpoints = marker ? [marker, entry] : [entry];
        if (marker) this.historyCheckpointOwners.set(markerId!, marker);
        this.historyCheckpointOwners.set(checkpointId, entry);
        this.historyScopeKey = scopeKey;
        this.historyProjectId = document.projectId;
        // The restored arena still holds what the captured kernel's replays
        // retired: its budget continues where that kernel's stopped.
        this.historyReplayWork = offered.replayWork;
        // The capturing kernel's reuse tables name handles the snapshot
        // kept; an entry no longer at its position and digest is dropped.
        // Damaged tables (a digest mismatch, anything the import cannot
        // read) are dropped whole: the edit then replays, the restore stands.
        if (
          offered.reuse &&
          offered.reuseDigest === reuseStateDigest(offered.reuse)
        ) {
          try {
            this.primitiveBuildCache.importState(
              offered.reuse,
              features,
              offered.digests
            );
          } catch {
            this.primitiveBuildCache.clear();
          }
        }
        kernel = restored;
        restored = null;
        seeded = offered;
        this.unvalidatedSeed = true;
      } catch (error) {
        restored?.free();
        // Any failure but cancellation (damage the checks above found,
        // running out of memory while the previous project's kernel is
        // still held, the kernel itself) replays without seeding.
        this.noteFailedRestore(error);
      }
    }

    // A changed literal box width can reuse a checked prefix only through
    // its common clear prism. No other changed feature is skipped. Native
    // moves, complete construction maps and the normal measurement pass still
    // establish every result. Any missing proof restores ordinary replay.
    if (
      kernel &&
      cachingEnabled &&
      this.historyProjectId === document.projectId &&
      this.historyScopeKey === scopeKey
    ) {
      const entry = this.historyCheckpoints.at(-1);
      const certificate = entry?.axialExtent;
      const root = features[0];
      const width =
        root?.data.featureKind === 'primitive'
          ? root.data.dimensions.width
          : undefined;
      const oldDigests = this.historyCheckpoints.flatMap(
        (checkpoint) => checkpoint.digests
      );
      if (
        entry &&
        entry.featureIndex + 1 >= MIN_AXIAL_HISTORY_FEATURES &&
        (!deferredDirectEditFeatureId ||
          features.findIndex(
            (feature) => feature.featureId === deferredDirectEditFeatureId
          ) > entry.featureIndex) &&
        certificate &&
        root &&
        typeof width === 'number' &&
        width !== certificate.width &&
        axialRootKey(document, root) === certificate.rootKey &&
        entry.lineageProbeKey === probeKeys[entry.featureIndex] &&
        oldDigests.length === entry.featureIndex + 1 &&
        oldDigests.slice(1).every((digest, offset) => {
          const index = offset + 1;
          return (
            digest === digests[index] ||
            digest === probedDigests[index] ||
            digest === checkedDigests[index]
          );
        })
      ) {
        try {
          kernel.restore(entry.checkpointId);
          throwIfBuildCancelled(cancellation);
          // Failed/cancelled attempts allocate too; conservatively charge
          // every possible source move before entering the native calls.
          this.historyReplayWork += certificate.influenced.length;
          const axialReads = new SyncReadMemo(
            kernel,
            this.topologyWitnessStore
          );
          const sourceKernel = kernel;
          const updated = withSyncReadMemo(axialReads, () =>
            resizeAxialPrefix(
              sourceKernel,
              entry.snapshot,
              certificate,
              width,
              entry.idleLineageView?.state
            )
          );
          throwIfBuildCancelled(cancellation);
          if (!updated) throw new Error('The axial prefix was not qualified.');
          const probeKey = probeKeys[entry.featureIndex]!;
          const probeBytes = new TextEncoder().encode(probeKey).byteLength;
          const certificateBytes = axialCertificateBytes(updated.certificate);
          // The source and all native transports are checked even when a
          // resting display preview requested this update. Its deferred tail
          // is outside this prefix, so retain checked digests for release.
          const viewDigests = idleDigests
            .slice(0, entry.featureIndex + 1)
            .map((digest, index) => {
              const salt = displayOnlyBlendSalt(
                features[index]!,
                displayOnlyAt(index)
              );
              return salt ? digest.slice(0, -salt.length) : digest;
            });
          const viewBytes = updated.idle
            ? idleLineageViewBytes(updated.idle, viewDigests)
            : 0;
          const memory = checkpointMemoryStats(kernel);
          if (memory)
            this.historyArenaWear = historyArenaWear(
              memory,
              this.options.historyArenaRetention
            );
          const budget =
            this.options.historyCheckpointEstimatedBytes ??
            MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES;
          if (
            !memory ||
            memory.nextMutationEstimatedBytes +
              probeBytes +
              certificateBytes +
              viewBytes >
              budget
          )
            throw new Error('The axial prefix exceeds checkpoint retention.');
          kernel.discardCheckpoint(this.historyCheckpoints[0]!.checkpointId);
          this.historyCheckpoints = [];
          this.historyCheckpointOwners.clear();
          const checkpointId = kernel.checkpoint();
          if (
            !isCheckpointHandle(checkpointId) ||
            kernel.checkpointCount() !== 1
          )
            throw new HistoryCacheIntegrityError(
              'Axial checkpoint allocation disagrees.'
            );
          const replacement: HistoryCheckpointEntry = {
            featureIndex: entry.featureIndex,
            checkpointId,
            digests: checkedDigests.slice(0, entry.featureIndex + 1),
            snapshot: updated.snapshot,
            lineageProbeKey: probeKey,
            lineageMetadataBytes: probeBytes + certificateBytes + viewBytes,
            axialExtent: updated.certificate,
            ...(updated.idle
              ? {
                  idleLineageView: {
                    digests: viewDigests,
                    state: updated.idle,
                    estimatedBytes: viewBytes
                  }
                }
              : {})
          };
          this.historyCheckpoints.push(replacement);
          this.historyCheckpointOwners.set(checkpointId, replacement);
          this.primitiveBuildCache.clear();
          reusedAxialFeatures = entry.featureIndex + 1;
        } catch (error) {
          try {
            kernel.restore(entry.checkpointId);
          } catch {
            this.invalidateHistoryCache();
            kernel = null;
          }
          if (isBuildCancelled(error)) throw error;
        }
      }
    }

    if (
      kernel &&
      cachingEnabled &&
      this.historyProjectId === document.projectId &&
      this.historyScopeKey !== null &&
      this.historyScopeKey === scopeKey
    ) {
      let prefix = -1;
      let prefixUsesIdleView = false;
      let unavailableModeView = false;
      // Inspect the whole retained history, including entries beyond an
      // unrelated geometry edit. Missing provenance is an unknown mode.
      const lineageModeChanged = this.historyCheckpoints.some(
        (entry) =>
          entry.lineageProbeKey === undefined ||
          entry.lineageProbeKey !== probeKeys[entry.featureIndex]
      );
      // A previous sync's tail that this one no longer schedules. It is the
      // last retained checkpoint; it is restored and then discarded, so the
      // checkpoints this replay takes stay aligned with the schedule.
      let staleTail = false;
      let supersededSource = -1;
      for (let index = 0; index < this.historyCheckpoints.length; index += 1) {
        const entry = this.historyCheckpoints[index]!;
        const from =
          index === 0
            ? 0
            : this.historyCheckpoints[index - 1]!.featureIndex + 1;
        const carryNeutral = entry.carryNeutral === true;
        if (
          entry.digests.length !== entry.featureIndex - from + 1 ||
          entry.digests.some(
            (digest, offset) =>
              !digestMatches(digest, from + offset, carryNeutral)
          )
        ) {
          break;
        }
        // Older entries in the table may carry eager digests even when a
        // later snapshot was assembled from their idle views. Name the JS
        // snapshot's own full probe signature, not its ancestors' modes.
        const primaryMatches =
          entry.lineageProbeKey !== undefined
            ? entry.lineageProbeKey === probeKeys[entry.featureIndex]
            : this.historyCheckpoints
                .slice(0, index + 1)
                .flatMap((prior) => prior.digests)
                .every(
                  (digest, featureIndex) =>
                    digest === digests[featureIndex] ||
                    (carryNeutral && digest === plainDigests[featureIndex])
                );
        const needsIdleView = !primaryMatches;
        if (needsIdleView) {
          const view = entry.idleLineageView;
          // Geometry-compatible eager snapshots cannot publish their eager
          // metadata to an idle request. Select only a finalized view whose
          // complete effective probe signature matches this request.
          if (
            !view ||
            view.digests.length !== entry.featureIndex + 1 ||
            view.digests.some(
              (digest, index) =>
                digest !== digests[index] &&
                !(carryNeutral && digest === plainDigests[index])
            )
          ) {
            unavailableModeView = true;
            break;
          }
        }
        if (!checkpointIndexSet.has(entry.featureIndex)) {
          const next = this.historyCheckpoints[index + 1];
          const terminalPair =
            index === this.historyCheckpoints.length - 2 &&
            next?.featureIndex === entry.featureIndex + 1 &&
            checkpointIndexSet.has(next.featureIndex);
          if (terminalPair || !next) {
            prefix = index;
            prefixUsesIdleView = needsIdleView;
            staleTail = true;
          }
          if (terminalPair) {
            supersededSource = index;
            continue;
          }
          break;
        }
        staleTail = false;
        prefix = index;
        prefixUsesIdleView = needsIdleView;
      }
      // An unaudited suffix must run in a genuinely fresh arena after a
      // mode change. Retaining eager probe scratch topology can otherwise
      // influence that suffix's serialized construction metadata.
      const forceFreshLineageReplay =
        lineageModeChanged &&
        (unavailableModeView ||
          features
            .slice(
              prefix < 0 ? 0 : this.historyCheckpoints[prefix]!.featureIndex + 1
            )
            .some((feature) => !supportsIdleLineageView(feature, document)));
      if (forceFreshLineageReplay) {
        replayReason = 'lineage-mode';
        prefix = -1;
        prefixUsesIdleView = false;
        staleTail = false;
      }
      const restoredFeatures =
        prefix >= 0 ? this.historyCheckpoints[prefix]!.featureIndex + 1 : 0;
      const coalescePair = supersededSource >= 0 && prefix > supersededSource;
      reusePrimitiveTail =
        !coalescePair &&
        !forceFreshLineageReplay &&
        this.primitiveBuildCache.canReuseTail(
          features,
          digests,
          restoredFeatures
        );
      // Independent features kept in the arena are not a restored prefix,
      // and no prefix is what leaves the branch below to replay everything.
      if (prefix < 0) replayReason ??= 'no-matching-prefix';
      if (prefix >= 0 || reusePrimitiveTail) {
        try {
          const restoredEntry =
            prefix >= 0 ? this.historyCheckpoints[prefix]! : undefined;
          // Checkpoints from here on are dropped; a stale tail drops itself.
          const kept = coalescePair
            ? supersededSource
            : staleTail
              ? prefix
              : prefix + 1;
          if (reusePrimitiveTail) {
            // Preserve independent tail handles. Dropping checkpoints frees
            // snapshots without rolling the current topology back.
            if (this.historyCheckpoints.length > kept) {
              kernel.discardCheckpoint(
                this.historyCheckpoints[kept]!.checkpointId
              );
            }
          } else {
            kernel.restore(restoredEntry!.checkpointId);
            if (coalescePair || staleTail)
              kernel.discardCheckpoint(
                this.historyCheckpoints[kept]!.checkpointId
              );
            this.primitiveBuildCache.restoredThrough(restoredFeatures - 1);
          }
          for (const entry of this.historyCheckpoints.slice(kept)) {
            this.historyCheckpointOwners.delete(entry.checkpointId);
          }
          // Restoring the checked result selected its arena. Discarding the
          // source and result releases both snapshots without changing that
          // arena. Capture it once, with the digest span of both entries.
          const oldSource = coalescePair
            ? this.historyCheckpoints[kept]
            : undefined;
          this.historyCheckpoints = this.historyCheckpoints.slice(0, kept);
          const replacementMemory = oldSource && checkpointMemoryStats(kernel);
          if (
            oldSource &&
            restoredEntry &&
            (!replacementMemory ||
              replacementMemory.nextMutationEstimatedBytes +
                this.historyLineageMetadataBytes +
                (restoredEntry.lineageMetadataBytes ?? 0) <=
                (this.options.historyCheckpointEstimatedBytes ??
                  MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES))
          ) {
            const checkpointId = kernel.checkpoint();
            if (
              !isCheckpointHandle(checkpointId) ||
              this.historyCheckpointOwners.has(checkpointId)
            )
              throw new HistoryCacheIntegrityError(
                'Invalid replacement checkpoint.'
              );
            const replacement = {
              ...restoredEntry,
              checkpointId,
              digests: [...oldSource.digests, ...restoredEntry.digests]
            };
            this.historyCheckpoints.push(replacement);
            this.historyCheckpointOwners.set(checkpointId, replacement);
          }
          if (kernel.checkpointCount() !== this.historyCheckpoints.length) {
            throw new HistoryCacheIntegrityError(
              'History restore did not truncate checkpoints.'
            );
          }
          startIndex = restoredFeatures;
          // Two copies deep: the snapshot must survive this replay's in-place
          // mutation, and the replay must not share containers with it.
          initial = restoredEntry
            ? cloneBuildState(restoredEntry.snapshot)
            : null;
          initialAxialExtent = restoredEntry?.axialExtent;
          // An entry not proven carry-neutral may hold a miss (a plain
          // refusal or a carry); everything built on it inherits that.
          unresolvedEdgeHash =
            restoredEntry !== undefined && restoredEntry.carryNeutral !== true;
          if (restoredEntry && initial) {
            const view = restoredEntry.idleLineageView;
            if (view) {
              initialIdleLineageView = cloneIdleLineageView(
                view.state,
                restoredEntry.snapshot,
                initial
              );
            }
            if (prefixUsesIdleView) {
              if (
                !initialIdleLineageView ||
                initialIdleLineageView.lineages.size !== initial.shapes.size
              )
                throw new HistoryCacheIntegrityError(
                  'Idle lineage view ownership disagrees.'
                );
              for (const [id, shape] of initial.shapes) {
                if (!initialIdleLineageView.lineages.has(id))
                  throw new HistoryCacheIntegrityError(
                    'Idle lineage view body is missing.'
                  );
                const lineage = initialIdleLineageView.lineages.get(id);
                if (lineage) shape.lineage = lineage;
                else delete shape.lineage;
              }
              initialIdleLineageView = currentIdleLineageView(initial);
            }
            initialLineageIsIdle = digests
              .slice(0, restoredFeatures)
              .every((digest, index) => digest === idleDigests[index]);
          }
          // Restore may succeed even when an entity was retired before the
          // checkpoint barrier. Never replay builders from stale JS handles.
          for (const shape of initial?.shapes.values() ?? []) {
            for (const solid of shape.solids) kernel.boundingBox(solid);
          }
        } catch (error) {
          // The seeded session is the only checkpoint: failing to restore or
          // copy it (memory above all) replays like any other failure.
          if (seeded) this.noteFailedRestore(error);
          cacheResetReason = 'checkpoint-restore';
          this.invalidateHistoryCache();
          kernel = null;
          reusePrimitiveTail = false;
          startIndex = 0;
          initial = null;
          initialIdleLineageView = undefined;
          initialLineageIsIdle = false;
          initialAxialExtent = undefined;
          unresolvedEdgeHash = false;
        }
      } else {
        this.invalidateHistoryCache();
        kernel = null;
      }
    } else {
      replayReason ??= cachingEnabled ? 'scope-changed' : 'caching-disabled';
      this.invalidateHistoryCache();
      kernel = null;
    }

    // Restored in full, with nothing replayed on it, or not at all.
    const seededSession =
      seeded && kernel && startIndex === features.length ? seeded : undefined;
    if (!kernel) {
      kernel = new RemusKernel();
      this.historyKernel = kernel;
      this.historyScopeKey = scopeKey;
      this.historyProjectId = document.projectId;
    }
    const activeKernel = kernel;
    const axialExtent = new AxialExtentTracker(
      activeKernel,
      document,
      features,
      startIndex,
      initial,
      initialAxialExtent,
      cachingEnabled && !displayOnlyBlends && !deferredDirectEditFeatureId
    );

    const report = rebuildReporter(onProgress);
    let featureDone:
      ((outcome?: RebuildProgress['outcome']) => void) | undefined;
    let executedFeatures = 0;
    // Suppressed steps record a warning and run no kernel work, so they
    // retire nothing and are not charged to the replay budget. Charged, a
    // rolled-back history's paused tail spent it in a few drags and the
    // recycled kernel replayed the whole history on the next sync.
    let skippedFeatures = 0;
    // The feature the next build step runs: each step builds one.
    let nextBuildIndex = startIndex;
    const onFeatureStart = (index: number) => {
      executedFeatures += 1;
      if (isFeatureSuppressed(features[index]!)) skippedFeatures += 1;
      // Nothing before the first waiting feature waits, and a restored
      // prefix is not run at all, so neither is asked.
      if (
        !waited &&
        transientFrom >= 0 &&
        index >= transientFrom &&
        awaitsEnvironment(features[index]!)
      )
        waited = true;
      featureDone = report(
        'feature',
        features[index]!.name,
        index + 1,
        features.length
      );
    };
    const onFeature = (
      index: number,
      result: ExactBuildResult,
      idleView?: IdleLineageView
    ) => {
      const featureId = features[index]?.featureId;
      featureDone?.(
        result.featureWarnings.some(
          (warning) =>
            warning.featureId === featureId &&
            (warning.kind === 'build-failed' || warning.kind === 'refusal')
        )
          ? 'failed'
          : 'built'
      );
      if (!solverFault && (result.sketchSolverFaults?.size ?? 0) > 0) {
        solverFault = true;
        waited = true;
      }
      // W01: a source this build found it needed only while building (a
      // stored translation that refused, whose source then could not be
      // read) is this moment's failure too, like a solver fault.
      if (
        !solverFault &&
        unresolvedSources.size > 0 &&
        (transientFrom < 0 || index < transientFrom) &&
        awaitsEnvironment(features[index]!)
      ) {
        solverFault = true;
        waited = true;
      }
      nextBuildIndex = index + 1;
      if (index <= checkpointIndices.at(-1)!)
        axialExtent.observe(index, result);
      // Publish only a disposable mesh projection before an expensive pattern.
      // It is never cached as an exact result, nor used by export/validation.
      const nextFeature = features[index + 1];
      if (
        onProjection &&
        result.shapes.size <= 16 &&
        nextFeature?.data.featureKind === 'pattern' &&
        !isFeatureSuppressed(nextFeature)
      ) {
        const bodyRepresentations: DerivedState['bodyRepresentations'] = {};
        const projectionColor = chosenColorResolver(document);
        let remainingBytes = 32 * 1024 * 1024;
        for (const body of listNodesByKind(document, 'body')) {
          const shape = result.shapes.get(body.bodyId);
          if (!shape) continue;
          try {
            const projection = projectShapeMesh(
              activeKernel,
              shape,
              remainingBytes,
              [],
              undefined,
              false,
              false,
              1 / millimetresPerUnit(document.units)
            );
            remainingBytes -=
              projection.mesh.vertices.byteLength +
              projection.mesh.indices.byteLength;
            bodyRepresentations[body.bodyId] = {
              bodyId: body.bodyId,
              name: body.name,
              source: 'boolean',
              // A disposable projection, drawn in the colour the full build
              // will show (an inherited one included), so it does not flash.
              color: projectionColor(body.bodyId) ?? DEFAULT_BODY_COLOR,
              consumed: result.consumed.has(body.bodyId),
              exportableStep: false,
              faceCount: 0,
              volume: 0,
              ...projection
            };
          } catch {
            /* Missing projection pieces make the preview fail closed. */
          }
        }
        try {
          onProjection({
            bodyRepresentations,
            exportableBodyIds: [],
            warnings: [...result.warnings],
            featureWarnings: [...result.featureWarnings],
            updatedAt: nowIso()
          });
        } catch {
          /* Display observers cannot change exact acceptance. */
        }
      }
      if (
        !checkpointIndexSet.has(index) ||
        index === keptParent ||
        (transientFrom >= 0 && index >= transientFrom) ||
        solverFault
      )
        return;
      // Qualified axial reuse resizes from the last checkpoint and expects
      // it to be the edit's source; a result checkpoint after a certified
      // source would turn that reuse off, so such a history keeps only the
      // source, as before.
      if (
        index !== sourceTail &&
        index > (sourceTail ?? -1) &&
        this.historyCheckpoints.at(-1)?.axialExtent !== undefined
      )
        return;
      // A checkpoint is cheap to create but makes the next mutation copy the
      // arena. Admit against that projected cost, including retired slots.
      let memory = checkpointMemoryStats(activeKernel);
      if (memory)
        this.historyArenaWear = historyArenaWear(
          memory,
          this.options.historyArenaRetention
        );
      let retainedLineageBytes = this.historyLineageMetadataBytes;
      const probeKey = probeKeys[index]!;
      const axialCertificate = axialExtent.snapshot();
      const axialBytes = axialCertificate
        ? axialCertificateBytes(axialCertificate)
        : 0;
      const probeKeyBytes = memory
        ? new TextEncoder().encode(probeKey).byteLength + axialBytes
        : 0;
      const byteBudget =
        this.options.historyCheckpointEstimatedBytes ??
        MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES;
      // Prefer the checked tail/source to earlier prefixes when the existing
      // byte ceiling cannot hold both. Discarding checkpoints does not restore
      // topology or retire current handles. The tail records the whole digest
      // span and its own finalized lineage view, so the next sync can restore
      // it through the ordinary provenance/ownership checks.
      if (
        memory &&
        index === sourceTail &&
        this.historyCheckpoints.length > 0 &&
        memory.nextMutationEstimatedBytes +
          retainedLineageBytes +
          probeKeyBytes >
          byteBudget
      ) {
        activeKernel.discardCheckpoint(
          this.historyCheckpoints[0]!.checkpointId
        );
        this.historyCheckpoints = [];
        this.historyCheckpointOwners.clear();
        memory = checkpointMemoryStats(activeKernel);
        retainedLineageBytes = 0;
      }
      if (memory) {
        if (
          memory.nextMutationEstimatedBytes +
            retainedLineageBytes +
            probeKeyBytes >
          byteBudget
        )
          return;
      }
      const done = report(
        'checkpoint',
        features[index]!.name,
        index + 1,
        features.length
      );
      const checkpointId = activeKernel.checkpoint();
      if (
        !isCheckpointHandle(checkpointId) ||
        this.historyCheckpointOwners.has(checkpointId) ||
        activeKernel.checkpointCount() !== this.historyCheckpoints.length + 1
      ) {
        throw new HistoryCacheIntegrityError(
          'History checkpoint allocation disagrees.'
        );
      }
      const previous = this.historyCheckpoints.at(-1);
      // Until a hash-only pick misses, this build ran exactly what a plain
      // build of the document runs: store the plain spelling so either kind
      // of build restores it. After a miss a carry build keeps its salt.
      const carryNeutral = !unresolvedEdgeHash;
      const entry: HistoryCheckpointEntry = {
        featureIndex: index,
        digests: (carryNeutral ? plainDigests : digests).slice(
          (previous?.featureIndex ?? -1) + 1,
          index + 1
        ),
        checkpointId,
        snapshot: cloneBuildState(result),
        ...(carryNeutral ? { carryNeutral: true } : {}),
        ...(axialCertificate ? { axialExtent: axialCertificate } : {}),
        ...(memory
          ? { lineageProbeKey: probeKey, lineageMetadataBytes: probeKeyBytes }
          : {})
      };
      // Different probe signatures also need a finalized proof when an
      // unavailable probe left the metadata identical. Charge the complete
      // view/signature against the existing checkpoint byte ceiling;
      // unavailable telemetry or oversized views keep exact replay.
      if (
        idleView &&
        memory &&
        (idleView.diverged ||
          idleDigests
            .slice(0, index + 1)
            .some((digest, featureIndex) => digest !== digests[featureIndex]))
      ) {
        try {
          const viewDigests = (
            carryNeutral ? plainIdleDigests : idleDigests
          ).slice(0, index + 1);
          const bytes = idleLineageViewBytes(idleView, viewDigests);
          if (
            memory.nextMutationEstimatedBytes +
              retainedLineageBytes +
              probeKeyBytes +
              bytes <=
            byteBudget
          ) {
            entry.idleLineageView = {
              digests: viewDigests,
              state: cloneIdleLineageView(idleView, result, entry.snapshot),
              estimatedBytes: bytes
            };
            entry.lineageMetadataBytes = probeKeyBytes + bytes;
          }
        } catch {
          // Alternate metadata cannot change checkpoint or geometry acceptance.
        }
      }
      this.historyCheckpoints.push(entry);
      this.historyCheckpointOwners.set(checkpointId, entry);
      done();
    };

    let build: ExactBuildResult;
    // Strict verdicts the union gate established on the solids it produced,
    // keyed by kernel handle, for the measurement pass of the same sync.
    // Scoped to one sync: handles are never mutated in place after their
    // feature ran, and the map is dropped before the next sync builds
    // anything.
    const strictVerdicts: StrictUnionVerdicts =
      new UnionVerdictsWithMeshBudget();
    // Another project's bodies are a different set: start their held display
    // deflections fresh before the build (the union gate reads them).
    if (this.heldDisplayProjectId !== document.projectId) {
      releasePatternMesh(activeKernel);
      this.patternWorkers.dispose();
      this.heldDisplayDeflections.clear();
      this.previewFaceGeometry.clear();
      clearCheckedHoleCuts(activeKernel);
      clearPatternCutPrefix(activeKernel);
      this.heldDisplayProjectId = document.projectId;
    }
    beginPatternMeshBuild(activeKernel, this.patternMeshSink);
    // Kernel reads the replay shares with the measurement pass of the same
    // sync: surface classes, edge-to-face maps and topology witnesses.
    const readMemo = new SyncReadMemo(activeKernel, this.topologyWitnessStore);
    const scheduling = new CooperativeWork(
      8,
      yieldControl
        ? async () => {
            await yieldControl();
          }
        : undefined
    );
    try {
      build = await buildDocumentHistoryCooperatively(
        {
          patternWorkers: this.patternWorkers,
          run: (work) =>
            withDisplayOnlyBlends(
              activeKernel,
              displayOnlyAt(nextBuildIndex),
              () => withSyncReadMemo(readMemo, work, axialExtent.tracking)
            ),
          checkpoint: () =>
            yieldControl
              ? Promise.resolve(yieldControl())
              : scheduling.checkpoint()
        },
        activeKernel,
        document,
        importSources,
        pinnedImports,
        initial
          ? {
              startIndex,
              initial,
              idleLineageView: initialIdleLineageView,
              idleLineageIsCurrent: initialLineageIsIdle
            }
          : undefined,
        this.importedSteps,
        onFeature,
        onFeatureStart,
        strictVerdicts,
        cachingEnabled
          ? {
              restore: (index, feature, result) => {
                const reused = this.primitiveBuildCache.restore(
                  feature,
                  digests[index]!,
                  result,
                  reusePrimitiveTail
                );
                if (reused) {
                  if (feature.data.featureKind === 'primitive')
                    reusedPrimitives += 1;
                  else if (feature.data.featureKind === 'imported-step') {
                    // Self-contained like a primitive: counted with them.
                    reusedPrimitives += 1;
                    reusedImports += 1;
                  } else reusedPreparedFeatures += 1;
                }
                return reused;
              },
              store: (index, feature, result) =>
                this.primitiveBuildCache.store(
                  index,
                  feature,
                  digests[index]!,
                  result
                )
            }
          : undefined,
        cancellation,
        normalizedDemand,
        (bodyId) => this.heldDisplayDeflections.get(bodyId)?.[0],
        deferredDirectEditFeatureId,
        hasBooleanProbe &&
          (this.options.historyCheckpointEstimatedBytes ??
            MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES) > 0,
        this.edgeSelections,
        proposeCarry,
        () => {
          unresolvedEdgeHash = true;
        }
      );
    } catch (error) {
      // A cancelled build keeps the retained prefix: the checkpoints pushed
      // before the throw are a consistent longer prefix for the next sync,
      // and the partial result is discarded with the throw. All callers
      // (including export and recognition) must abandon both halves of a
      // partially built cache if checkpointing or replay throws otherwise.
      if (isBuildCancelled(error)) {
        throw error;
      }
      this.invalidateHistoryCache();
      throw error;
    } finally {
      if (!deferTerminalFaceLineage) releasePreparedGroupEdit(activeKernel);
      // Cancelled jobs also allocated geometry. Charge completed replay work
      // before yielding ownership, otherwise an edit storm evades recycling.
      if (
        this.historyKernel === activeKernel &&
        (startIndex > 0 || reusePrimitiveTail)
      ) {
        this.historyReplayWork +=
          executedFeatures -
          skippedFeatures -
          reusedPrimitives -
          reusedPreparedFeatures;
      }
    }
    // What a persisted session of this state needs. Nothing this device's
    // moment decided (a font or source still to come), no drag or display
    // build, no edit's proposal: only a build any later replay reproduces.
    this.lastBuildRecord =
      cachingEnabled &&
      scopeKey !== null &&
      features.length > 0 &&
      transientFrom < 0 &&
      !solverFault &&
      !displayOnlyBlends &&
      !deferredDirectEditFeatureId &&
      !proposeCarry
        ? {
            kernel: activeKernel,
            projectId: document.projectId,
            scopeKey,
            digests: [...plainDigests],
            lineageProbeKey: probeKeys.at(-1)!,
            carryNeutral: !unresolvedEdgeHash,
            demand: normalizedDemand,
            build
          }
        : null;
    this.lastBuildEnvironment = buildEnvironmentOf(
      environmentInputs,
      build,
      solverFault ? `fault:${(this.buildFaultSerial += 1)}` : null
    );
    // The cache event is emitted by syncDocument AFTER the measure pass, so
    // it can carry the measure-reuse counts alongside the replay counts.
    return {
      ...(seededSession ? { seededSession } : {}),
      kernel: activeKernel,
      build,
      replayed:
        features.length -
        startIndex -
        reusedPrimitives -
        reusedPreparedFeatures,
      restored: startIndex,
      reusedPrimitives,
      reusedImports,
      reusedPreparedFeatures,
      reusedAxialFeatures,
      ...(cacheResetReason ? { cacheResetReason } : {}),
      // A reset table names the reset rather than the replay it forced.
      ...(startIndex === 0 && (cacheResetReason ?? replayReason)
        ? { replayReason: cacheResetReason ?? replayReason }
        : {}),
      ...(recycled ? { recycleReason: recycled } : {}),
      strictVerdicts,
      readMemo,
      // Any feature this build ran, not only the first of the document
      // that waits: one restored from a checkpoint built while its source
      // was to hand says nothing for a later one this build replayed. Each
      // was asked as it started (`onFeatureStart`), not here: by now the
      // face a failed feature ran without may have loaded.
      transient: waited
    };
  }

  /**
   * Reference-form import sources, fetched before the synchronous rebuild
   * walks the history. Keyed by checksum; a missing key at rebuild time means
   * the local blob store and every fallback failed, which each import case
   * reports per-feature rather than failing the whole document.
   *
   * A checksum already in {@link importedSteps} is skipped: its bytes
   * would only be parsed into a result the cache already holds, and reading
   * them is the single largest allocation a rebuild makes. That skip is only
   * sound because every checksum walked here is returned as `pinned` and
   * protected from eviction for the whole build — otherwise a later import in the
   * same document could evict the entry whose bytes were never read.
   */
  private async prefetchImportSources(
    document: ProjectDocument,
    cancellation?: BuildCancellationSignal
  ): Promise<{
    sources: Map<string, Uint8Array>;
    pinned: Set<string>;
  }> {
    const sources = new Map<string, Uint8Array>();
    const pinned = new Set<string>();
    const meshPayloads = new Map<string, Uint8Array>();
    this.unresolvedSources = new Set();
    this.missingSources = new Set();
    for (const feature of listFeaturesInOrder(document)) {
      // STEP sources and mesh payloads: both rebuild from bytes held by
      // checksum outside the document. An import that also embeds its data
      // rebuilds from that and reads nothing.
      const ref = importedSourceReferenceOf(feature.data);
      const data = feature.data as {
        artifactId: ArtifactId;
        sourceName: string;
        stepText?: string;
        vertices?: number[];
        stepReader?: 'structure';
      };
      if (
        !ref ||
        data.stepText !== undefined ||
        data.vertices !== undefined ||
        isFeatureSuppressed(feature) ||
        sources.has(ref.checksumSha256)
      ) {
        continue;
      }
      const mesh = feature.data.featureKind === 'imported-mesh';
      const kept = mesh ? this.meshPayloads.get(ref.checksumSha256) : undefined;
      if (kept) {
        sources.set(ref.checksumSha256, kept);
        meshPayloads.set(ref.checksumSha256, kept);
        continue;
      }
      if (!mesh) {
        const key = importedStepCacheKey(ref.checksumSha256, data);
        pinned.add(key);
        if (this.importedSteps.lookup(key)) {
          continue;
        }
        // W01: a translation this device already made of these exact bytes,
        // with this reader and translator build, replaces reading and
        // translating the source. The store vouches for the bytes (digest)
        // and the build (its identity); anything else is a miss.
        const translations = this.options.stepTranslations;
        const translationKey: StepTranslationKey = {
          checksumSha256: ref.checksumSha256,
          logicalBytes: ref.logicalBytes,
          reader: data.stepReader === 'structure' ? 'structure' : 'flat'
        };
        // Every body of a multi-body import names the same source: one
        // load serves them all.
        if (this.importedSteps.heldTranslation(sources, translationKey)) {
          continue;
        }
        // Only for a source the resolver would serve right now (a present
        // local blob, or an account artifact this session may read), so a
        // stored translation never builds a body a miss could not: one
        // whose source is gone or forbidden fails here exactly as before.
        const sourceAvailable = this.options.sourceAvailable;
        if (
          translations &&
          sourceAvailable &&
          this.importedSteps.trustsStoredTranslation(translationKey)
        ) {
          const { artifactId, sourceName } = data;
          let held: StepTranslation | undefined;
          try {
            held = await raceBuildCancellation(
              async (signal) =>
                (await sourceAvailable(ref, {
                  artifactId,
                  sourceName,
                  signal
                }))
                  ? translations.load(translationKey)
                  : undefined,
              cancellation
            );
          } catch (error) {
            if (isBuildCancelled(error)) throw error;
            // A store that fails is a miss, never a failed build.
            held = undefined;
          }
          if (held) {
            this.importedSteps.holdTranslation(sources, translationKey, held);
            continue;
          }
        }
      }
      const resolveSourceBytes = this.options.resolveSourceBytes;
      if (!resolveSourceBytes) {
        this.missingSources.add(ref.checksumSha256);
        continue;
      }
      const { artifactId, sourceName } = data;
      try {
        // Superseded builds release the transfer, while the next rebuild
        // can take it over without downloading the same payload again.
        const bytes = await raceBuildCancellation(
          (signal) =>
            resolveSourceBytes(ref, { artifactId, sourceName, signal }),
          cancellation
        );
        sources.set(ref.checksumSha256, bytes);
        if (mesh) meshPayloads.set(ref.checksumSha256, bytes);
      } catch (error) {
        if (isBuildCancelled(error)) throw error;
        this.missingSources.add(ref.checksumSha256);
        // Each import case reports the miss with the feature's name.
        if (!(error as { permanent?: unknown } | null)?.permanent) {
          this.unresolvedSources.add(ref.checksumSha256);
        }
      }
    }
    this.meshPayloads = meshPayloads;
    return { sources, pinned };
  }

  private prepareShapeMeasurement(
    kernel: RemusKernel,
    shape: ExactShape,
    strictBooleanValidation = false,
    recognizeImportedFeatures = false,
    onStage?: (name: string) => () => void,
    analysisHashes?: readonly number[],
    /** One millimetre in document units, for the recognizer's margins. */
    millimetre = 1,
    /**
     * Strict verdicts the union gate established earlier in this sync, keyed
     * by handle; a hit replaces the strict `validateSolid` call.
     */
    strictVerdicts?: ReadonlyMap<number, StrictUnionVerdict>,
    /**
     * Whether the opening is measured, or published as unsupported without
     * running the recognizer; see the decision in `syncMeasuredDocument`.
     */
    measureOpening = recognizeImportedFeatures,
    /**
     * The linear display deflection each solid of this body was meshed at
     * last time, in solid order; held while the body's size stays close.
     */
    heldDisplayDeflections?: readonly number[],
    provePlanarPairs = true,
    /**
     * Mesh the faces at the drag tessellation (see
     * `exact-display-refinement.ts`). Validation, measurement, edges and
     * volume are unchanged; edges keep the full display deflection.
     */
    draftDisplay = false
  ): PreparedShapeMeasurement {
    if (shape.solids.length === 0) {
      throw new Error('Exact body contains no solids.');
    }
    // Per-solid mesh chunks, concatenated once at the end. Typed throughout:
    // the old number[] accumulation boxed every float and every index on its
    // way to a structured clone across the worker boundary.
    const vertexChunks: Float32Array[] = [];
    const indexChunks: Uint32Array[] = [];
    let vertexFloatCount = 0;
    let indexCount = 0;
    const lineageDiagnostics =
      shape.lineage?.diagnostics.map(projectRemusLineageDiagnostic) ?? [];
    const topology: BodyTopology = {
      faces: [],
      edges: [],
      ...(shape.nativeVertices ? { vertices: [] } : {})
    };
    const witness: MeasuredShape['witness'] = { solids: [] };
    const bbox = {
      min: { x: Infinity, y: Infinity, z: Infinity },
      max: { x: -Infinity, y: -Infinity, z: -Infinity }
    };
    const solidBounds = { min: { ...bbox.min }, max: { ...bbox.max } };
    let volume = 0;
    const analysisJobs: (() => void)[] = [];
    let analysisRemaining = 0;
    let valid = true;
    let strictValid = true;
    // Vertex ids are numbered across the whole body while the handle map below
    // is rebuilt per solid, so two solids that touch exactly — a linear pattern
    // whose spacing equals its extent — never share an id.
    let nextVertexId = 0;
    const displayLinearDeflections: number[] = [];
    const volumeScreens: (number | null)[] = [];

    for (const solid of shape.solids) {
      const bounds = kernel.boundingBox(solid);
      // What the body publishes: the kernel's box, tightened to its display
      // mesh where that proves it loose (see exact-bounds.ts).
      let publishedBounds: readonly number[];
      // Hold the previous deflection while the body's size stays close: a
      // nudged bounding box must not re-mesh every face (the kernel reuses
      // per-face meshes only at the same deflection).
      const displayTessellation = solidDisplayTessellation(
        bounds,
        heldDisplayDeflections?.[displayLinearDeflections.length],
        millimetre
      );
      // The held value stays the full display quality a draft refines to.
      displayLinearDeflections.push(displayTessellation.linearDeflection);
      const meshTessellation = draftDisplay
        ? previewDisplayTessellation(displayTessellation)
        : displayTessellation;
      const faceHandles = Array.from(kernel.getSolidFaces(solid));
      // The rigid import is already measuring every face for the full model.
      // Keep those base measurements for its first exact edit preview.
      const digests = measureOpening
        ? this.previewFaceGeometry.sourceDigests(kernel, faceHandles)
        : null;
      const edgeToFaces = edgeToFaceMapOf(kernel, solid);
      // The edit that produced this solid usually measured its witnesses
      // already; inside the sync memo they are shared rather than measured
      // again, and kept for the next edit of this body.
      registerSolidWitnesses(kernel, solid);
      // Face handle -> ADR-011 hash, for translating the kernel's edge-to-face
      // map when the edge records are built below. Scoped to this solid:
      // `edgeToFaces` is per solid while `topology.faces` accumulates across
      // them, and face handles are only observed to be globally unique, not
      // contracted to be.
      const faceHashByHandle = new Map<number, number>();
      const faceTopologyByHandle = new Map<number, FaceTopology>();
      // Blend-region member handles per face, for the stable-key pass below.
      const blendRegionMembersByHandle = new Map<number, readonly number[]>();
      const recognitionIdentities = new Map<
        number,
        ImportedRecognitionFaceIdentity
      >();
      // Vertex handle -> body-scoped id, for the same reason and with the same
      // scoping: `getSolidVertices` is per solid, and vertex handles are only
      // observed to be globally unique, not contracted to be. Numbered from
      // the kernel's own vertex list rather than from the order edges happen
      // to name them, so the ids do not depend on the edge loop below.
      const vertexIdByHandle = new Map<number, number>();
      const vertexHandles = Array.from(kernel.getSolidVertices(solid));
      for (const vertex of vertexHandles) {
        if (!vertexIdByHandle.has(vertex)) {
          vertexIdByHandle.set(vertex, nextVertexId);
          nextVertexId += 1;
        }
      }
      // Native handles remain private. This projection uses the same existing
      // body/solid numbering the edge incidence records publish.
      if (topology.vertices) {
        const members = new Set(vertexHandles);
        for (const vertex of vertexHandles) {
          const actual = nativeVertexPoint(kernel, vertex);
          if (!actual) {
            // A partial point array must not pretend to cover native topology.
            delete topology.vertices;
            break;
          }
          const evidence = nativeVertexEvidence(
            kernel,
            shape.nativeVertices,
            solid,
            vertex,
            members
          );
          const reference =
            evidence?.status === 'qualified' ? evidence.reference : undefined;
          topology.vertices.push({
            id: vertexIdByHandle.get(vertex)!,
            point: actual.point,
            ...(reference
              ? {
                  reference: {
                    ...reference,
                    witness: { position: [...reference.witness.position] }
                  }
                }
              : {}),
            ...(!reference
              ? {
                  unavailableReason:
                    evidence?.status === 'unavailable'
                      ? evidence.reason
                      : (shape.nativeVertices?.withheldBySolid
                          .get(solid)
                          ?.get(vertex) ?? 'unsupported-source')
                }
              : {})
          });
        }
      }
      const meshDone = onStage?.('Display mesh and face topology');
      // Set only for a solid with a toroidal face; null leaves the kernel's
      // volume as read.
      let displayMeshVolume: number | null = null;
      const mesh =
        takeUnionDisplayMeshForMeasurement(
          strictVerdicts?.get(solid),
          kernel,
          solid,
          meshTessellation.linearDeflection,
          meshTessellation.angularDeflection
        ) ??
        takePatternMesh(kernel, solid, meshTessellation) ??
        documentDisplayMesh(
          kernel,
          solid,
          meshTessellation.linearDeflection,
          meshTessellation.angularDeflection,
          millimetre
        );
      try {
        const faceOffsets = Array.from(ownedMeshFaceOffsets(mesh));
        const vertexOffset = vertexFloatCount / 3;
        const indexOffset = indexCount;
        // wasm-bindgen returns caller-owned arrays, independent of mesh.free().
        // Only nonzero body offsets require another index allocation.
        const positions = ownedMeshPositions(mesh);
        const meshIndices = ownedMeshIndices(mesh);
        const shifted =
          vertexOffset === 0
            ? meshIndices
            : new Uint32Array(meshIndices.length);
        if (vertexOffset !== 0) {
          for (let i = 0; i < meshIndices.length; i += 1)
            shifted[i] = meshIndices[i]! + vertexOffset;
        }
        vertexChunks.push(positions);
        vertexFloatCount += positions.length;
        indexChunks.push(shifted);
        indexCount += shifted.length;
        // Both the tessellation groups and getSolidFaces iterate the same
        // underlying shell, so face handle i owns triangle range i. Guarded
        // because the fingerprint hash below silently depends on it.
        if (faceHandles.length !== faceOffsets.length - 1) {
          throw new Error(
            `Face handle count ${faceHandles.length} does not match tessellation groups ${faceOffsets.length - 1}.`
          );
        }
        const publicationAxisTest = boreAxisMeasurement(kernel, solid);
        for (let index = 0; index < faceOffsets.length - 1; index += 1) {
          const start = faceOffsets[index]!;
          const end = faceOffsets[index + 1]!;
          const handle = faceHandles[index]!;
          const witness = faceWitnessOf(kernel, handle);
          const hash = topologyHashOfWitness('face', witness);
          const reference = shape.lineage?.faceReferences.get(handle);
          const verifiedReference =
            reference &&
            reference.currentHash === hash &&
            topologyWitnessesEqual('face', reference.witness, witness)
              ? reference
              : undefined;
          if (reference && !verifiedReference) {
            lineageDiagnostics.push({
              kind: 'face',
              status: 'unsupported',
              topologyId: reference.lineageName,
              featureId: reference.producingFeatureId,
              message: `Remus face lineage ${reference.lineageName} no longer matches its exact measured witness.`
            });
          }
          faceHashByHandle.set(handle, hash);
          recognitionIdentities.set(handle, {
            hash,
            ...(verifiedReference ? { reference: verifiedReference } : {})
          });
          const digest = digests?.[index];
          const publishedFace: FaceTopology = {
            topologyId: `face:${hash}`,
            hash,
            reference: verifiedReference,
            triangleStart: (indexOffset + start) / 3,
            triangleCount: (end - start) / 3,
            geometry: publishableFaceGeometry(() =>
              measureOwnedFaceGeometry(
                kernel,
                solid,
                handle,
                (region) =>
                  blendRegionMembersByHandle.set(handle, region.faces),
                digest === undefined
                  ? undefined
                  : (geometry) =>
                      this.previewFaceGeometry.rememberSource(
                        digest,
                        witness,
                        geometry
                      ),
                publicationAxisTest
              )
            )
          };
          faceTopologyByHandle.set(handle, publishedFace);
          topology.faces.push(publishedFace);
        }
        publishedBounds = publishedSolidBounds(
          kernel,
          solid,
          bounds,
          { positions, indices: meshIndices, faceOffsets },
          // Read from the kernel, not the published geometry, which a face
          // the kernel would not measure does not have.
          faceHandles.map((handle) => surfaceTypeOf(kernel, handle)),
          meshTessellation,
          !draftDisplay,
          millimetre
        );
        // The kernel's fast volume misreads some toroidal sweeps (see
        // solid-volume.ts); this solid's own display mesh screens for it.
        if (
          faceHandles.some(
            (handle) => surfaceTypeOf(kernel, handle).toLowerCase() === 'torus'
          )
        ) {
          displayMeshVolume = meshSignedVolume(positions, meshIndices);
        }
      } finally {
        mesh.free();
      }
      // Publish each blend region under its stable hash-derived key. Every
      // member is a face of this same solid and was measured by the loop
      // above; a member without a hash withdraws the editable-blend proof
      // rather than publishing an under-proved key (fail closed).
      for (const [handle, members] of blendRegionMembersByHandle) {
        const geometry = faceTopologyByHandle.get(handle)?.geometry;
        if (!geometry) {
          continue;
        }
        const hashes: number[] = [];
        for (const member of members) {
          const hash = faceHashByHandle.get(member);
          if (hash === undefined) {
            hashes.length = 0;
            break;
          }
          hashes.push(hash);
        }
        if (hashes.length !== members.length) {
          delete geometry.editableDimension;
          delete geometry.blendRegionFaceCount;
          continue;
        }
        geometry.blendRegionKey = blendRegionKeyOfHashes(hashes);
      }
      meshDone?.();
      analysisJobs.push(() => {
        const recognitionDone = onStage?.('Imported feature recognition');
        let claimedFaceHashes = new Set<number>();
        if (recognizeImportedFeatures) {
          if (analysisHashes && shape.solids.length === 1) {
            const emboss = recognizePlanarEmboss(kernel, solid);
            if (emboss) topology.recognizedPlanarEmboss = emboss;
          }
          const recognized = collectRecognizedImportedFeatures(
            kernel,
            solid,
            recognitionIdentities
          );
          if (recognized.length > 0) {
            topology.recognizedImportedFeatures ??= [];
            topology.recognizedImportedFeatures.push(...recognized);
            // A face is claimed only by a proof that backs a coordinated
            // direct-edit replay (the hole family today). Pocket, boss and
            // taper proofs — exact or kernel-recognized — publish knowledge
            // with no replay behind them, so they must not cost those faces
            // the planar-distance proof they would otherwise carry. Revisit
            // this filter when a pocket/boss/taper edit command lands.
            claimedFaceHashes = new Set(
              recognized
                .filter(
                  (feature) =>
                    !isReadOnlyRecognizedImportedFeature(feature) &&
                    (feature.kind === 'blind-cylindrical-hole' ||
                      feature.kind === 'counterbore' ||
                      feature.kind === 'countersink')
                )
                .flatMap((feature) => feature.participatingFaceHashes)
            );
          }
          recognitionDone?.();
          // The opening measurement is one bounded pass over the inventory plus
          // one exact slab intersection; a refusal is published with its reason
          // so the assistant can say why the body cannot be grown. Only a live
          // imported body can be offered for growing, so the consumed source
          // references a holder carves its pieces from are not measured: on the
          // hammer that was four recognitions per rebuild, most of its latency.
          if (
            recognizeImportedFeatures &&
            shape.solids.length === 1 &&
            !measureOpening
          ) {
            topology.recognizedOpening = {
              status: 'unsupported',
              reason: OPENING_NEEDS_RIGID_IMPORT
            };
          } else if (recognizeImportedFeatures && shape.solids.length === 1) {
            const openingDone = onStage?.('Opening recognition');
            try {
              topology.recognizedOpening = recognizeOpening(kernel, solid, {
                millimetre
              });
            } catch (error) {
              topology.recognizedOpening = {
                status: 'unsupported',
                reason: `Opening recognition failed: ${(error as Error).message}`
              };
            }
            openingDone?.();
          }
          const pairsDone = onStage?.('Planar distance edit proofs');
          // Replay collapses a body before direct edit, so a proof against only
          // one member of a multi-solid body would authorize different topology.
          const pairs =
            provePlanarPairs && shape.solids.length === 1
              ? provenOpposingPlanarFacePairs(
                  kernel,
                  solid,
                  faceTopologyByHandle,
                  bounds,
                  claimedFaceHashes,
                  analysisHashes
                )
              : [];
          if (pairs.length > 0) {
            topology.opposingPlanarFacePairs ??= [];
            topology.opposingPlanarFacePairs.push(...pairs);
          }
          pairsDone?.();
        } else {
          recognitionDone?.();
        }

        analysisRemaining -= 1;
      });
      analysisRemaining += 1;

      const edgesDone = onStage?.('Edge topology');
      // Use the kernel's adaptive exact-curve sampler with the same chordal and
      // angular limits as the shaded mesh. This keeps circular outlines closed
      // and prevents a smooth edge from visibly drifting away from its surface.
      const edgeHandles = Array.from(kernel.getSolidEdges(solid));
      const smoothEdges = brepSmoothEdges(kernel, solid);
      const edgeLines = kernel.meshEdgesAll(
        solid,
        displayTessellation.linearDeflection,
        displayTessellation.angularDeflection
      );
      try {
        const edgePositions = Array.from(edgeLines.positions);
        const edgeOffsets = [
          ...Array.from(edgeLines.offsets),
          edgePositions.length
        ];
        if (
          edgeHandles.length !== edgeLines.edgeCount ||
          edgeOffsets.length !== edgeHandles.length + 1
        ) {
          throw new Error(
            `Edge tessellation layout mismatch: ${edgeHandles.length} handles, ${edgeLines.edgeCount} sampled edges, ${edgeOffsets.length} offsets.`
          );
        }
        for (let index = 0; index < edgeHandles.length; index += 1) {
          const edge = edgeHandles[index]!;
          const witness = edgeWitnessOf(kernel, edge);
          const hash = topologyHashOfWitness('edge', witness);
          const reference = shape.lineage?.edgeReferences.get(edge);
          const verifiedReference =
            reference &&
            reference.currentHash === hash &&
            topologyWitnessesEqual('edge', reference.witness, witness)
              ? reference
              : undefined;
          if (reference && !verifiedReference) {
            lineageDiagnostics.push({
              kind: 'edge',
              status: 'unsupported',
              topologyId: reference.lineageName,
              featureId: reference.producingFeatureId,
              message: `Remus edge lineage ${reference.lineageName} no longer matches its exact measured witness.`
            });
          }
          const points = edgePositions.slice(
            edgeOffsets[index],
            edgeOffsets[index + 1]
          );
          topology.edges.push({
            topologyId: `edge:${hash}`,
            hash,
            reference: verifiedReference,
            length: kernel.edgeLength(edge),
            displayRole: brepEdgeDisplayRole(
              kernel,
              edge,
              edgeToFaces,
              smoothEdges?.has(edge)
            ),
            isSmooth: smoothEdges?.has(edge),
            adjacentFaceHashes: brepAdjacentFaceHashes(
              edge,
              edgeToFaces,
              faceHashByHandle
            ),
            // Given the sampled polyline so a candidate circle is checked
            // against the edge's own geometry before it is published.
            curve: brepEdgeCurve(kernel, edge, points),
            vertexIds: brepVertexIds(
              edge,
              kernel.getEdgeVertexHandles(edge),
              vertexIdByHandle
            ),
            points
          });
        }
      } finally {
        edgeLines.free();
      }

      edgesDone?.();
      const validationDone = onStage?.('Geometry validation');
      bbox.min.x = Math.min(bbox.min.x, publishedBounds[0]!);
      bbox.min.y = Math.min(bbox.min.y, publishedBounds[1]!);
      bbox.min.z = Math.min(bbox.min.z, publishedBounds[2]!);
      bbox.max.x = Math.max(bbox.max.x, publishedBounds[3]!);
      bbox.max.y = Math.max(bbox.max.y, publishedBounds[4]!);
      bbox.max.z = Math.max(bbox.max.z, publishedBounds[5]!);
      // Published bounds may use display mesh extrema. Enlarge them by the
      // actual chord deflection and Float32 slack before intersecting with
      // the raw box. The intersection still encloses the solid and tightens
      // loose bounds such as a rotated ellipse.
      for (const [index, axis] of (['x', 'y', 'z'] as const).entries()) {
        const min = bounds[index]!;
        const max = bounds[index + 3]!;
        const slack =
          meshTessellation.linearDeflection +
          4 * Math.fround(Math.max(Math.abs(min), Math.abs(max))) * 2 ** -23;
        solidBounds.min[axis] = Math.min(
          solidBounds.min[axis],
          Math.max(min, publishedBounds[index]! - slack)
        );
        solidBounds.max[axis] = Math.max(
          solidBounds.max[axis],
          Math.min(max, publishedBounds[index + 3]! + slack)
        );
      }
      volumeScreens.push(displayMeshVolume);
      analysisJobs.push(() => {
        const done = onStage?.('Volume');
        volume += reconcileVolume(
          millimetreVolume(kernel, solid, millimetre),
          displayMeshVolume,
          () => exactIntegralVolume(kernel, solid)
        );
        done?.();
        analysisRemaining -= 1;
      });
      analysisRemaining += 1;
      const relaxedErrors = kernel.validateSolidRelaxed(solid);
      valid = relaxedErrors === 0 && valid;
      let strictErrors: number | null = null;
      if (strictBooleanValidation) {
        // The union gate validated this very handle moments ago; nothing
        // mutates a handle in place after its feature ran, so its verdict is
        // the verdict. Anything without one is validated here as before.
        const verdict = strictVerdicts?.get(solid);
        strictErrors =
          verdict !== undefined
            ? verdict.strictErrors
            : kernel.validateSolid(solid);
        strictValid = strictErrors === 0 && strictValid;
      }
      // Preserve the completed gates instead of repeating expensive validation
      // just to write the cache. Hits independently recount and revalidate.
      witness.solids.push({
        solid,
        faces: [...faceHandles].sort((a, b) => a - b),
        edges: [...edgeHandles].sort((a, b) => a - b),
        vertices: [...vertexHandles].sort((a, b) => a - b),
        relaxedErrors,
        strictErrors
      });
      validationDone?.();
    }

    if (lineageDiagnostics.length > 0) {
      topology.lineageDiagnostics = lineageDiagnostics;
    }
    const vertices =
      vertexChunks.length === 1
        ? vertexChunks[0]!
        : new Float32Array(vertexFloatCount);
    const indices =
      indexChunks.length === 1 ? indexChunks[0]! : new Uint32Array(indexCount);
    if (vertexChunks.length !== 1) {
      let offset = 0;
      for (const chunk of vertexChunks) {
        vertices.set(chunk, offset);
        offset += chunk.length;
      }
    }
    if (indexChunks.length !== 1) {
      let offset = 0;
      for (const chunk of indexChunks) {
        indices.set(chunk, offset);
        offset += chunk.length;
      }
    }
    const meshClosure = strictBooleanValidation
      ? inspectTriangleMeshClosure(vertices, indices)
      : null;
    const geometry = {
      witness,
      vertices,
      indices,
      topology,
      faceCount: topology.faces.length,
      valid,
      strictValid,
      meshClosure,
      bbox,
      solidBounds,
      displayLinearDeflections,
      volumeScreens,
      ...(draftDisplay ? { draftDisplay: true as const } : {})
    };
    return {
      geometry,
      analysis: analysisJobs,
      complete: () => {
        if (analysisRemaining !== 0)
          throw new Error('Body analysis is pending.');
        return { ...geometry, volume };
      }
    };
  }

  syncDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    options?: SyncDocumentOptions & { deferAnalysis?: false }
  ): Promise<ExactDerivedState>;
  syncDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    options?: SyncDocumentOptions
  ): Promise<DerivedState>;
  async syncDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    options?: SyncDocumentOptions
  ): Promise<DerivedState> {
    return this.runHistoryJob(async () => {
      this.patternMeshSink = options?.onPatternMesh;
      this.offeredSession = options?.persistedSession ?? null;
      this.offeredProgressively = options?.progressiveRestore === true;
      // A restore's outcome belongs to the sync that was offered the
      // session: one a superseded job left behind is never reported by the
      // next sync, which may have been offered another project's session.
      this.sessionRestoreOutcome = null;
      // A complete sync ends a drag's draft and coarse-frame state. An idle
      // refinement that slipped into a paused drag hands it back unless the
      // history kernel itself was dropped (a fresh kernel holds no warm drag
      // meshes, and nothing the drag recorded applies to it).
      const kernel = this.historyKernel;
      const drag = options?.displayRefinement
        ? {
            draftDisplaySource: this.draftDisplaySource,
            coarseFaceMoveFrame: this.coarseFaceMoveFrame
          }
        : null;
      this.lastMeasurementInputKeys = null;
      try {
        const result = await this.syncMeasuredDocument(
          document,
          onProgress,
          onProjection,
          analysis,
          true,
          options?.lineageDemand,
          options?.cancellation,
          options?.onGeometryReady,
          options?.yieldControl,
          false,
          false,
          false,
          options?.proposeCarry === true,
          undefined,
          false,
          options?.deferAnalysis === true
            ? {
                analyzeFirst: options.analyzeFirst ?? [],
                budgetMs: options.analysisBudgetMs ?? 0
              }
            : null
        );
        if ('analysis' in result)
          throw new Error('Document analysis is pending.');
        const exact = isExactDerivedState(result);
        // The overloads promise an exact result to every caller that did
        // not ask for deferral; never let one through that is not.
        if (!exact && options?.deferAnalysis !== true)
          throw new Error('A complete rebuild left body analysis pending.');
        const record = this.lastBuildRecord;
        const measurementInputKeys = this.lastMeasurementInputKeys;
        this.lastMeasurementInputKeys = null;
        // Only an exact projection is a session: a provisional one would be
        // captured with estimates in its signature (W01 S3).
        this.liveSession =
          record &&
          record.kernel === this.historyKernel &&
          exact &&
          !analysis &&
          options?.proposeCarry !== true &&
          !this.transientResults.has(result)
            ? {
                ...record,
                derived: result,
                ...(measurementInputKeys ? { measurementInputKeys } : {})
              }
            : null;
        return result;
      } finally {
        this.patternMeshSink = undefined;
        if (this.historyKernel) resetPatternMesh(this.historyKernel);
        this.offeredSession = null;
        this.offeredProgressively = false;
        this.sessionRestoreOutcome = null;
        if (drag && kernel && this.historyKernel === kernel) {
          this.draftDisplaySource = drag.draftDisplaySource;
          this.coarseFaceMoveFrame = drag.coarseFaceMoveFrame;
        }
      }
    });
  }

  hasHistoryFor(projectId: ProjectDocument['projectId']): boolean {
    return this.historyKernel !== null && this.historyProjectId === projectId;
  }

  /**
   * The history kernel's state as a persisted session, when it is exactly
   * the complete build of `document` that the last sync published and the
   * pinned kernel can snapshot it; otherwise null. Idle work: it reads the
   * kernel and copies the build, and changes nothing.
   */
  async captureHistorySession(
    document: ProjectDocument,
    beforeSnapshot?: () => Promise<boolean>
  ): Promise<PersistedHistorySession | null> {
    // Never hold the history queue across a lazy fetch or a worker turn.
    // If another job got there first, leave its state alone. A failed load
    // is a miss and the next capture can ask again.
    const jobs = this.historyJobs;
    const generation = this.historyGeneration;
    let tables: typeof RestoreMatching;
    try {
      tables = await import('./exact-session-restore');
      if (beforeSnapshot && !(await beforeSnapshot())) return null;
    } catch {
      return null;
    }
    if (jobs !== this.historyJobs || generation !== this.historyGeneration)
      return null;
    return this.runHistoryJob(async () => {
      const live = this.liveSessionFor(document);
      const kernel = this.historyKernel;
      const support = kernelSnapshotSupport();
      // Idle: read the arena as it is now, whatever retired slots since the
      // last checkpoint admission.
      this.refreshArenaWear(kernel);
      // A kernel past half its replay budget is not persisted: a restore
      // would carry that arena into every later session and recycle (a full
      // replay) a few edits after reopening. Its reopen replays into a fresh
      // kernel instead, and that kernel is captured.
      if (
        !live ||
        !kernel ||
        !support ||
        this.historyReplayWork * 2 >= MAX_HISTORY_REPLAY_WORK ||
        this.historyArenaWear !== 'fresh'
      )
        return null;
      try {
        const kernelBytes = snapshotKernel(kernel);
        const build = cloneBuildState(live.build);
        return {
          format: PERSISTED_HISTORY_SESSION_FORMAT,
          kernelBuildId: support.snapshotBuildId(),
          projectId: document.projectId,
          scopeKey: live.scopeKey,
          digests: [...live.digests],
          lineageProbeKey: live.lineageProbeKey,
          carryNeutral: live.carryNeutral,
          build,
          edgeSelections: this.edgeSelections.exportProject(document.projectId),
          kernelBytes,
          kernelDigest: support.snapshotDigest(kernelBytes),
          projectionSignature: projectionSignature(live.derived),
          replayWork: this.historyReplayWork,
          ...reuseTables(this.primitiveBuildCache),
          ...tables.sessionMeasurements(
            live.derived,
            live.measurementInputKeys
          ),
          ...tables.referenceMeshTables(build)
        };
      } catch {
        // A refusal (`snapshot:poisoned`, `transient_state`, a limit) only
        // means this state is not persisted; the next reopen replays.
        return null;
      }
    }, true);
  }

  /**
   * {@link liveSession} when the history kernel still holds exactly the
   * complete build of `document` the last sync published; otherwise null.
   */
  private liveSessionFor(
    document: ProjectDocument
  ): NonNullable<RemusKernelAdapter['liveSession']> | null {
    const live = this.liveSession;
    if (
      !live ||
      live.kernel !== this.historyKernel ||
      live.projectId !== document.projectId
    )
      return null;
    const features = listFeaturesInOrder(document);
    if (
      features.length !== live.digests.length ||
      historyScopeDigest(document) !== live.scopeKey
    )
      return null;
    const scope = getParameterScope(document).scope;
    for (let index = 0; index < features.length; index += 1) {
      const feature = features[index]!;
      if (
        historyFeatureDigest(document, feature, index, scope, live.demand) +
          carryProposalSalt(feature, false) +
          displayOnlyBlendSalt(feature, false) !==
        live.digests[index]
      )
        return null;
    }
    return live;
  }

  needsHistoryWarmup(projectId: ProjectDocument['projectId']): boolean {
    return (
      (this.sparseRestoredHistory || this.historyArenaWear !== 'fresh') &&
      this.historyProjectId === projectId
    );
  }

  /**
   * Idle work after a persisted session was restored: replays `document` in
   * a second kernel with the ordinary checkpoint schedule, and swaps it in
   * only once complete, so a later edit of any feature restores a nearby
   * checkpoint instead of replaying the whole history. The same rebuild
   * compacts a worn arena ({@link historyArenaWear}): the fresh kernel holds
   * no retired slots, and the worn one is freed. Cancellation (any new
   * work) keeps the restored kernel and its checkpoint as they were; only
   * the per-body measurements, which a later sync takes again, are dropped.
   * Resolves whether the checkpoint table was rebuilt.
   */
  warmHistory(
    document: ProjectDocument,
    options?: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
      lineageDemand?: readonly BodyId[] | ReadonlySet<BodyId>;
    }
  ): Promise<boolean> {
    return this.runHistoryJob(async () => {
      if (!this.needsHistoryWarmup(document.projectId)) return false;
      // Only the state the last sync published: a stale document (an older
      // revision than the kernel now holds) would replay superseded work and
      // swap it in over the current kernel.
      const live = this.liveSessionFor(document);
      if (!live) return false;
      this.liveSession = null;
      const restored = {
        kernel: this.historyKernel!,
        checkpoints: this.historyCheckpoints,
        owners: new Map(this.historyCheckpointOwners),
        scopeKey: this.historyScopeKey,
        projectId: this.historyProjectId,
        replayWork: this.historyReplayWork,
        arenaWear: this.historyArenaWear
      };
      // Detached, so the warm build starts in a fresh kernel and nothing it
      // invalidates on the way frees the restored one.
      this.historyKernel = null;
      this.historyCheckpoints = [];
      this.historyCheckpointOwners.clear();
      this.historyScopeKey = null;
      this.historyProjectId = null;
      try {
        const cancellation = this.historySignal(options?.cancellation);
        const { sources, pinned } = await this.prefetchImportSources(
          document,
          cancellation
        );
        if (documentNeedsTranslators(document)) await loadRemusTranslators();
        await this.buildWithHistoryCache(
          document,
          sources,
          pinned,
          undefined,
          undefined,
          options?.lineageDemand,
          cancellation,
          options?.yieldControl
        );
        releasePatternMesh(restored.kernel);
        restored.kernel.free();
        // The same state the live session published, in the new kernel.
        const record = this.lastBuildRecord;
        if (
          live &&
          record &&
          record.digests.length === live.digests.length &&
          record.digests.every(
            (digest, index) => digest === live.digests[index]
          )
        )
          // Not its measurement inputs: they name the restored kernel's
          // solid handles. A capture of this kernel stores no measurements.
          this.liveSession = { ...record, derived: live.derived };
        return true;
      } catch (error) {
        // Whatever the warm build made goes; the restored kernel returns.
        this.invalidateHistoryCache();
        this.historyKernel = restored.kernel;
        this.historyCheckpoints = restored.checkpoints;
        for (const [id, entry] of restored.owners)
          this.historyCheckpointOwners.set(id, entry);
        this.historyScopeKey = restored.scopeKey;
        this.historyProjectId = restored.projectId;
        this.historyReplayWork = restored.replayWork;
        this.historyArenaWear = restored.arenaWear;
        // Still exactly what the last sync published: a retry may warm it,
        // and a capture may persist it.
        this.liveSession = live;
        // Only new work stops a warm-up; anything else would fail again.
        this.sparseRestoredHistory = isBuildCancelled(error);
        return false;
      }
    }, true);
  }

  async previewGeometry(
    document: ProjectDocument,
    options?: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
      /** Publish meshes and display faces; picks await complete topology. */
      deferTopology?: boolean;
      fullDisplayQuality?: boolean;
      proposeCarry?: boolean;
    }
  ): Promise<GeometryReadyState> {
    return this.runHistoryJob(async () => {
      const result = await this.syncMeasuredDocument(
        document,
        undefined,
        undefined,
        undefined,
        true,
        undefined,
        options?.cancellation,
        undefined,
        options?.yieldControl,
        true,
        options?.deferTopology ?? false,
        options?.fullDisplayQuality ?? false,
        options?.proposeCarry === true
      );
      if (!('analysis' in result))
        throw new Error('Expected preview geometry.');
      return result;
    });
  }

  async refineEditPreview(document: ProjectDocument): Promise<boolean> {
    if (
      !this.historyKernel ||
      !(hasPreparedGroupEdit(this.historyKernel) || this.coarseFaceMoveFrame) ||
      // A release of this frame commits a draft display and refines it
      // after acceptance; warming full-quality meshes now would only hold
      // that commit behind a tessellation it no longer needs.
      this.draftDisplaySource
    )
      return false;
    await this.previewGeometry(document, {
      deferTopology: true,
      fullDisplayQuality: true
    });
    return true;
  }

  private async syncMeasuredDocument(
    document: ProjectDocument,
    onProgress?: RebuildProgressListener,
    onProjection?: (derived: DerivedState) => void,
    analysis?: EditAnalysisRequest,
    allowRecovery = true,
    lineageDemand?: readonly BodyId[] | ReadonlySet<BodyId>,
    cancellation?: BuildCancellationSignal,
    onGeometryReady?: (geometry: GeometryReadyState) => void,
    yieldControl?: () => Promise<void> | void,
    geometryOnly = false,
    deferTopology = false,
    fullDisplayQuality = false,
    proposeCarry = false,
    /**
     * F06 (#2463): reads the build this sync made, inside it, before any
     * geometry is measured from it: a configuration row's status is read
     * from the very build its geometry comes from. It must not throw.
     */
    onBuild?: (
      kernel: RemusKernel,
      build: ExactBuildResult,
      transient: boolean
    ) => void,
    /**
     * F06 (#2463): build every blend on the checked path STEP export
     * replays (its crossed-loop and volume checks), never the display-only
     * one a geometry-only preview of the live model may take: a
     * configuration row Draw reads is classified and weighed as an export
     * of it would be.
     */
    checkedBlends = false,
    /** See `SyncDocumentOptions.deferAnalysis`; null analyses every body. */
    deferral: {
      analyzeFirst: readonly BodyId[];
      budgetMs: number;
    } | null = null
  ): Promise<DerivedState | GeometryReadyState> {
    cancellation = this.historySignal(cancellation);
    if (
      analysis &&
      (!document.bodyOrder.some((id) => id === analysis.bodyId) ||
        analysis.faceHashes.length > 2 ||
        analysis.faceHashes.some(
          (hash) => !Number.isSafeInteger(hash) || hash <= 0
        ))
    )
      throw new Error(
        'Select one body and at most two valid faces to analyze.'
      );
    const report = rebuildReporter(onProgress);
    const sourcesDone = report('sources', 'Loading imported sources');
    const { sources, pinned } = await this.prefetchImportSources(
      document,
      cancellation
    );
    // Feature builders run synchronously inside the build loop, so a document
    // with file-backed features needs the translator module resident first.
    if (documentNeedsTranslators(document)) {
      await loadRemusTranslators();
    }
    sourcesDone();
    // A newer edit may have arrived while the awaits above yielded: stop a
    // superseded rebuild before it burns worker time, with the typed cancel.
    throwIfBuildCancelled(cancellation);
    // A restored session's progressive display: if the sync fails after
    // it showed anything, that is withdrawn (see the catch below).
    let restoredGeometry: RestoreMatching.RestorePublication | null = null;
    // The history kernel outlives this call on purpose — its checkpoints are
    // what the next sync restores. On ANY throw the whole cache is dropped:
    // a failed sync must never leave a table the next sync would trust.
    try {
      const historyDone = report('history', 'Building history');
      const {
        kernel,
        build,
        replayed,
        restored,
        reusedPrimitives,
        reusedImports,
        reusedPreparedFeatures,
        reusedAxialFeatures,
        strictVerdicts,
        readMemo,
        recycleReason,
        cacheResetReason,
        replayReason,
        transient,
        seededSession
      } = await this.buildWithHistoryCache(
        document,
        sources,
        pinned,
        onProgress,
        onProjection,
        lineageDemand,
        cancellation,
        yieldControl,
        geometryOnly && deferTopology,
        geometryOnly &&
          !checkedBlends &&
          displayOnlyBlendsSupported(RemusKernel),
        proposeCarry
      );
      historyDone();
      onBuild?.(kernel, build, transient);
      // A face drag's frames are as disposable as a prepared group edit's:
      // they mesh at the drag tessellation, and the worker's at-rest
      // refinement (`refineEditPreview`) meshes the resting frame at full
      // quality, except where the release commits a draft display (below).
      // Every other complete sync meshes at full quality.
      const terminalEdit = listFeaturesInOrder(document).at(-1)?.data;
      const faceMoveFrame =
        geometryOnly &&
        deferTopology &&
        !fullDisplayQuality &&
        terminalEdit?.featureKind === 'direct-edit' &&
        (terminalEdit.operation.kind === 'offset-face' ||
          terminalEdit.operation.kind === 'offset-faces');
      this.coarseFaceMoveFrame = faceMoveFrame;
      const dragMesh =
        faceMoveFrame || (hasPreparedGroupEdit(kernel) && !fullDisplayQuality);
      // A release commits what its last drag frame showed. When that frame
      // was a drag mesh, the commit draws the moved body with the same drag
      // tessellation (the kernel's per-face meshes of it are warm) and a
      // later complete sync refines it; see `exact-display-refinement.ts`.
      // A release checked at the marker has a paused suffix. Ignore only
      // that suffix, including when a preview still follows the marker.
      const orderedFeatures = listFeaturesInOrder(document);
      let last = orderedFeatures.length - 1;
      while (last >= 0 && isFeatureRollbackSuppressed(orderedFeatures[last]!))
        last--;
      const terminalDimension = orderedFeatures[last];
      const draftCandidate = draftDisplayCandidate(document, terminalDimension);
      let draftBodyId: BodyId | undefined;
      if (geometryOnly) {
        this.draftDisplaySource =
          dragMesh && draftCandidate
            ? { projectId: document.projectId, ...draftCandidate }
            : null;
      } else {
        const source = this.draftDisplaySource;
        this.draftDisplaySource = null;
        // A refused or failed release is never accepted: nothing to draw.
        if (
          source &&
          draftCandidate &&
          !analysis &&
          !build.featureWarnings.some(
            (warning) =>
              warning.kind === 'build-failed' || warning.kind === 'refusal'
          ) &&
          source.projectId === document.projectId &&
          source.source === draftCandidate.source &&
          source.bodyId === draftCandidate.bodyId
        )
          draftBodyId = draftCandidate.bodyId;
      }
      const bodies = listNodesByKind(document, 'body');
      const features = new Map(
        listNodesByKind(document, 'feature').map((feature) => [
          feature.featureId,
          feature
        ])
      );
      const bodyNodes = new Map(bodies.map((body) => [body.bodyId, body]));
      const importedBodyIds = importedExactBodyIds(document);
      const bodyRepresentations: Record<BodyId, DerivedBodyRepresentation> = {};
      const geometryRepresentations: Record<
        BodyId,
        GeometryBodyRepresentation
      > = {};
      const finishBodies: (() => Promise<void>)[] = [];
      /** W01 S3: bodies whose analysis this sync may still defer. */
      const deferredBodies: {
        bodyId: BodyId;
        complete: () => Promise<MeasuredShape>;
      }[] = [];
      /** Deferred bodies this sync analysed after all. */
      const analysedNow = new Set<BodyId>();
      /** Bodies published from a retained measurement this sync. */
      const sharedBodies = new Set<BodyId>();
      const scheduling = new CooperativeWork(
        8,
        yieldControl
          ? async () => {
              await yieldControl();
            }
          : undefined
      );
      let geometryValid = true;
      const exportableBodyIds: BodyId[] = [];
      const massBodies = new Map<
        BodyId,
        { solid: number; properties?: BodyMassProperties | null }
      >();
      const hiddenBodies = getParameterHiddenBodyIds(document);
      // Entries for bodies this build no longer produces are dead weight —
      // and their handles may have been retired by a prefix restore.
      for (const bodyId of [...this.measuredShapeCache.keys()]) {
        if (!build.shapes.has(bodyId)) {
          this.evictMeasuredShape(bodyId);
        }
      }
      for (const bodyId of [...this.previewDisplayCache.keys()]) {
        if (!build.shapes.has(bodyId)) {
          this.evictPreviewDisplay(bodyId);
        }
      }
      for (const bodyId of [...this.deferredAnalyses.keys()]) {
        if (!build.shapes.has(bodyId)) this.deferredAnalyses.delete(bodyId);
      }
      // Same for the held display deflections: a body this build no longer
      // produces will never be measured again under that id.
      for (const bodyId of [...this.heldDisplayDeflections.keys()]) {
        if (!build.shapes.has(bodyId)) {
          this.heldDisplayDeflections.delete(bodyId);
        }
      }
      let remeasured = 0;
      let reusedMeasurements = 0;
      const measurementMisses: Record<string, number> = {};
      const measurementInputKeys = new Map<BodyId, string>();
      // A restored session (`exact-session-snapshot.ts`): its captured
      // projection, read per body, and the measurements stored with it.
      // Only a restore loads the matching code; a failed load replays like
      // any other failure of the restore.
      const restoreMatching = seededSession
        ? await import('./exact-session-restore')
        : null;
      const captured =
        seededSession && restoreMatching
          ? new restoreMatching.CapturedProjection(
              seededSession.projectionSignature
            )
          : null;
      const storedMeasurements =
        seededSession && restoreMatching
          ? restoreMatching.readPersistedMeasurements(seededSession)
          : null;
      let servedMeasurements = 0;
      // Display geometry of a restored session, shown body by body as each
      // is measured and found to be the captured body; copies the analysis
      // below cannot change. Only when asked (`progressiveRestore`):
      // otherwise the restore publishes its complete projection alone.
      if (
        restoreMatching &&
        onGeometryReady &&
        !geometryOnly &&
        this.offeredProgressively
      )
        restoredGeometry = new restoreMatching.RestorePublication(
          build,
          geometryRepresentations,
          onGeometryReady,
          this.options.restorePublicationMeshBytes ??
            RESTORE_PUBLICATION_MESH_BYTES
        );
      // Bodies whose analysis still has to run after the display pass.
      let analysisPending = 0;
      const buildRefused = () =>
        build.featureWarnings.some(
          (warning) =>
            warning.kind === 'build-failed' || warning.kind === 'refusal'
        );
      /**
       * A restored body is the captured one, or the session is refused
       * before anything of it is shown; then it is shown when due.
       */
      const admitRestoredBody = (bodyId: BodyId) => {
        if (!captured) return;
        if (!captured.geometryMatches(bodyId, geometryRepresentations[bodyId]))
          throw this.rejectSessionRestore(
            'A restored body disagrees with its captured projection.'
          );
        if (restoredGeometry && geometryValid && !buildRefused())
          restoredGeometry.admit(bodyId);
      };

      const publishedStructureRefusals = new Set<string>();
      for (const bodyId of document.bodyOrder) {
        const pending = yieldControl?.();
        if (pending) await pending;
        throwIfBuildCancelled(cancellation);
        const body = bodies.find((candidate) => candidate.bodyId === bodyId);
        if (!body) continue;
        const feature = features.get(body.featureId);
        // A suppressed or rolled-back body is not in the model: it neither
        // advises nor stands for its import in the diagnostics.
        if (
          feature?.data.featureKind === 'imported-step' &&
          !isFeatureSuppressed(feature)
        ) {
          const reason = feature.metadata?.[STEP_STRUCTURE_REFUSAL_KEY];
          if (typeof reason === 'string') {
            const message = `Feature "${feature.name}": The assembly structure could not be read. Imported flat solids. ${reason}`;
            build.featureWarnings.push({
              featureId: feature.featureId,
              featureName: feature.name,
              message,
              kind: 'advisory'
            });
            const importId = feature.metadata?.[STEP_STRUCTURE_IMPORT_ID_KEY];
            const key = typeof importId === 'string' ? importId : feature.id;
            if (!publishedStructureRefusals.has(key)) {
              publishedStructureRefusals.add(key);
              build.warnings.push(message);
            }
          }
        }
        const shape = build.shapes.get(bodyId);
        if (!shape) continue;
        const measurementDone = report(
          'measurement',
          body.name,
          document.bodyOrder.indexOf(bodyId) + 1,
          document.bodyOrder.length
        );
        const consumed = build.consumed.has(bodyId);
        if (shape.referenceMesh) {
          const display = projectReferenceMesh(shape.referenceMesh);
          const representation: BodyRepresentation = {
            bodyId,
            name: body.name,
            source: feature?.featureKind ?? 'imported-mesh',
            ...display,
            faceCount: 0,
            color: shownBodyColor(body, features, bodyNodes),
            opacity: bodyOpacityFromMetadata(
              body.metadata?.[BODY_OPACITY_METADATA_KEY]
            ),
            exportableStep: false,
            volume: 0,
            meshReference: true,
            consumed,
            topology: { faces: [], edges: [] }
          };
          geometryRepresentations[bodyId] = representation;
          admitRestoredBody(bodyId);
          finishBodies.push(async () => {
            bodyRepresentations[bodyId] = representation;
          });
          measurementDone();
          await scheduling.checkpoint();
          continue;
        }
        // Import diagnostics describe the source, so
        // they are driven by what the import measured rather than by the
        // body's state after later features edited it.
        const imported = build.importedStepDiagnostics.get(bodyId);
        const publishImportDiagnostics = () => {
          if (imported && imported.rejections.length > 0) {
            build.warnings.push(
              importedStepDroppedSolidWarning(
                body.name,
                imported.rejections,
                imported.declaredSolidCount
              )
            );
          }
          if (imported && imported.flagged.length > 0) {
            build.warnings.push(
              importedStepValidationWarning(
                body.name,
                imported.flagged.length,
                imported.declaredSolidCount,
                'Remus'
              )
            );
          }
        };
        // An unqualified fast projection falls through to normal measurement,
        // preserving its warning/refusal attribution and affected-feature scope.
        deferredTopology: if (geometryOnly && deferTopology) {
          // Construction scaffolding is neither picked nor rendered by an
          // active drag. Its complete metadata remains in the committed base.
          const strict =
            !consumed &&
            feature?.data.featureKind === 'boolean' &&
            feature.data.operation === 'union' &&
            !isFeatureSuppressed(feature);
          // Hidden unions still need the normal display-closure gate.
          if (strict && hiddenBodies.has(bodyId)) break deferredTopology;
          if (!consumed && !hiddenBodies.has(bodyId)) {
            const reused = this.reusedPreviewDisplay(
              kernel,
              bodyId,
              shape,
              strict,
              imported,
              dragMesh
            );
            if (reused) {
              publishImportDiagnostics();
              geometryRepresentations[bodyId] = {
                bodyId,
                name: body.name,
                source: feature?.featureKind ?? 'primitive',
                faceCount: reused.faceCount,
                color: shownBodyColor(body, features, bodyNodes),
                opacity: bodyOpacityFromMetadata(
                  body.metadata?.[BODY_OPACITY_METADATA_KEY]
                ),
                exportableStep: body.exportableStep,
                consumed,
                mesh: {
                  kind: 'mesh',
                  vertices: reused.vertices,
                  indices: reused.indices
                },
                bbox: reused.bbox,
                // The same shape as a meshed preview body: display faces
                // only, NURBS geometry and edge topology left pending.
                topology: { faces: reused.faces, edges: [] }
              };
              reusedMeasurements += 1;
              measurementDone();
              continue;
            }
          }
          for (const solid of shape.solids) {
            const verdict = strictVerdicts.get(solid);
            const relaxedErrors = kernel.validateSolidRelaxed(solid);
            const strictErrors = strict
              ? (verdict?.strictErrors ?? kernel.validateSolid(solid))
              : 0;
            if (relaxedErrors !== 0 || strictErrors !== 0)
              break deferredTopology;
          }
          const metadata = {
            bodyId,
            name: body.name,
            source: feature?.featureKind ?? 'primitive',
            faceCount: shape.solids.reduce(
              (count, solid) => count + kernel.getSolidFaces(solid).length,
              0
            ),
            color: shownBodyColor(body, features, bodyNodes),
            opacity: bodyOpacityFromMetadata(
              body.metadata?.[BODY_OPACITY_METADATA_KEY]
            ),
            exportableStep: body.exportableStep,
            consumed
          };
          if (consumed || hiddenBodies.has(bodyId)) {
            publishImportDiagnostics();
            // Validation targets include consumed construction bodies. Preserve
            // their presence and verdict without projecting invisible meshes.
            const bounds = shape.solids.map((solid) =>
              kernel.boundingBox(solid)
            );
            const min = { x: 0, y: 0, z: 0 },
              max = { x: 0, y: 0, z: 0 };
            (['x', 'y', 'z'] as const).forEach((axis, i) => {
              min[axis] = Math.min(...bounds.map((b) => b[i]!));
              max[axis] = Math.max(...bounds.map((b) => b[i + 3]!));
            });
            geometryRepresentations[bodyId] = {
              ...metadata,
              bbox: { min, max },
              mesh: {
                kind: 'mesh',
                vertices: new Float32Array(),
                indices: new Uint32Array()
              }
            };
            measurementDone();
            continue;
          }
          let projection: ReturnType<typeof projectShapeMesh>;
          try {
            projection = withSyncReadMemo(readMemo, () =>
              profileDirectEditStage('projection', () =>
                projectShapeMesh(
                  kernel,
                  shape,
                  32 * 1024 * 1024,
                  this.heldDisplayDeflections.get(bodyId),
                  strict ? strictVerdicts : undefined,
                  true,
                  dragMesh,
                  1 / millimetresPerUnit(document.units)
                )
              )
            );
          } catch {
            // Display admission is an optimization, not a new refusal gate.
            break deferredTopology;
          }
          // A disposable drag mesh must never lower the completed display's
          // held quality, including when the next sync restores this source.
          if (!dragMesh && !hasPreparedGroupEdit(kernel))
            this.heldDisplayDeflections.set(
              bodyId,
              projection.linearDeflections
            );
          if (
            strict &&
            !projection.closureValidated &&
            !profileDirectEditStage('meshClosure', () =>
              isClosedConsistentlyOrientedMesh(
                inspectTriangleMeshClosure(
                  projection.mesh.vertices,
                  projection.mesh.indices
                )
              )
            )
          )
            break deferredTopology;
          publishImportDiagnostics();
          // Display face ranges keep the dragged highlight and analytic
          // dimensions current. Edge topology, recognition and persistent
          // output references remain pending; picks are held in the UI.
          const digests = faceContentDigestsOf(
            kernel,
            Uint32Array.from(projection.faceGroups, (group) => group.handle)
          );
          const previewEdit = listFeaturesInOrder(document).at(-1);
          const groupOperation =
            hasPreparedGroupEdit(kernel) &&
            previewEdit?.data.featureKind === 'direct-edit'
              ? previewEdit.data.operation
              : undefined;
          const dimensionRadius =
            groupOperation?.kind === 'resize-blend'
              ? resolveParamValue(
                  groupOperation.newRadius,
                  getParameterScope(document).scope,
                  'radius'
                )
              : groupOperation?.kind === 'resize-cylindrical-face'
                ? resolveParamValue(
                    groupOperation.radius,
                    getParameterScope(document).scope,
                    'radius'
                  )
                : undefined;
          const dimensionSurface =
            groupOperation?.kind === 'resize-blend'
              ? groupOperation.surfaceClass
              : 'cylinder';
          const faces = withSyncReadMemo(readMemo, () =>
            projection.faceGroups.map((group, index) => {
              let measureGeometry = dimensionRadius === undefined;
              if (
                !measureGeometry &&
                surfaceTypeOf(kernel, group.handle) === dimensionSurface
              ) {
                try {
                  const p = JSON.parse(
                    kernel.getAnalyticSurfaceParams(group.handle)
                  ) as Record<string, unknown>;
                  const radius =
                    dimensionSurface === 'torus'
                      ? (p.minorRadius ?? p.minor_radius)
                      : p.radius;
                  measureGeometry =
                    typeof radius === 'number' &&
                    Math.abs(radius - dimensionRadius!) < 1e-6;
                } catch {
                  measureGeometry = true;
                }
              }
              // NURBS area integration is completion metadata, not a display
              // requirement, so B-spline faces carry no geometry. Picks are
              // held for this snapshot.
              const { witness, geometry } = this.previewFaceGeometry.describe(
                kernel,
                group.handle,
                digests?.[index],
                faceWitnessOf,
                measureGeometry
              );
              const hash = topologyHashOfWitness('face', witness);
              return {
                topologyId: `face:${hash}`,
                hash,
                triangleStart: group.triangleStart,
                triangleCount: group.triangleCount,
                geometry
              };
            })
          );
          // A resize names its band explicitly. Preserve that display role
          // on a unique measured result without running whole-body recognition
          // or publishing a persistent topology reference for a drag frame.
          if (
            !consumed &&
            previewEdit?.data.featureKind === 'direct-edit' &&
            previewEdit.data.targetBodyId === bodyId &&
            previewEdit.data.operation.kind === 'resize-blend'
          ) {
            const operation = previewEdit.data.operation;
            const radius = resolveParamValue(
              operation.newRadius,
              getParameterScope(document).scope,
              'radius'
            );
            const matching = faces.filter(
              (f) =>
                f.geometry?.surfaceType === operation.surfaceClass &&
                Math.abs(
                  ((operation.surfaceClass === 'torus'
                    ? f.geometry.minorRadius
                    : f.geometry.radius) ?? Infinity) - radius
                ) < 1e-6
            );
            if (matching.length === 1 && matching[0]!.geometry) {
              matching[0]!.geometry = {
                ...matching[0]!.geometry,
                featureType: 'blend',
                blendRadius: radius,
                editableDimension: 'blendRadius',
                blendRegionFaceCount: 1,
                blendRegionKey: `blend:${matching[0]!.hash}`
              };
            }
          }
          geometryRepresentations[bodyId] = {
            ...metadata,
            mesh: projection.mesh,
            bbox: projection.bbox,
            topology: { faces, edges: [] }
          };
          this.storePreviewDisplay(
            kernel,
            bodyId,
            shape,
            strict,
            imported,
            {
              vertices: projection.mesh.vertices,
              indices: projection.mesh.indices,
              bbox: projection.bbox,
              faceCount: metadata.faceCount,
              faces
            },
            dragMesh
          );
          measurementDone();
          await scheduling.checkpoint();
          throwIfBuildCancelled(cancellation);
          continue;
        }
        // A suppressed union never ran: a body under its id is the first
        // operand passed through, which is not a union result to vouch for.
        const requiresStrictUnionValidation =
          !consumed &&
          feature !== undefined &&
          !isFeatureSuppressed(feature) &&
          feature.data.featureKind === 'boolean' &&
          feature.data.operation === 'union';
        // A strict union's closure verdict is read from its display mesh, so
        // that body is never drafted: the check keeps its full-quality input.
        const draftThisBody =
          bodyId === draftBodyId &&
          !requiresStrictUnionValidation &&
          !consumed &&
          !shape.referenceMesh;
        const recognizeImportedFeatures =
          !consumed && importedBodyIds.has(bodyId);
        // The opening is measured only where it can be grown. Its one
        // consumer, the growing-holder recipe, compiles only against an
        // import under fixed moves or rotations (`rigidImportedSource`, the
        // same test as here), so after a direct edit, fillet, hole or boolean
        // the measurement could only be refused at compile time. On the
        // 160-face hammer it was 3.0 s of a 15.2 s offset-face rebuild (two
        // strict validations inside the lettering proof, three slab
        // intersections, a full face inventory). The body publishes an
        // unsupported opening with that reason instead, which the assistant
        // explains rather than proposing a recipe that cannot compile.
        //
        // Imported-feature recognition is deliberately NOT skipped or carried
        // across such edits: hole edits, face-distance proofs and the edit
        // catalog bind to it on edited bodies, and an edit changes it — an
        // offset face re-limits the fillet bands along its edges and can make
        // a blend recognizable that was not before — so a carried result
        // would publish stale proofs.
        const measureOpening =
          recognizeImportedFeatures &&
          rigidImportedSource(document, bodyId) !== null;
        // Tessellation dominates a sync once the prefix cache removed the
        // replay cost, so an unchanged body serves its previous measurement.
        // Handle identity is the key (see MeasuredBodyCacheEntry); the
        // live handle/validation recount turns a violated lifetime proof into
        // an empty-kernel rebuild before any cached payload is published.
        const solidKey = shape.solids.join(',');
        const analysisHashes =
          analysis?.bodyId === bodyId ? analysis.faceHashes : undefined;
        // Re-proving unrelated planar moves is capability discovery, not
        // acceptance of a certified radius/diameter edit. Explicit foreground
        // analysis can still request fresh proofs on the resulting body.
        const deferPlanarProofs =
          analysisHashes === undefined &&
          terminalDimension?.data.featureKind === 'direct-edit' &&
          terminalDimension.data.targetBodyId === bodyId &&
          ['resize-blend', 'resize-cylindrical-face'].includes(
            terminalDimension.data.operation.kind
          );
        const analysisKey = analysisHashes
          ? JSON.stringify(analysisHashes)
          : deferPlanarProofs
            ? 'dimension-edit:planar-proofs-on-demand'
            : undefined;
        const cached = this.measuredShapeCache.get(bodyId);
        const measurementInputs = {
          solidKey,
          analysisKey,
          strict: requiresStrictUnionValidation,
          recognizeImportedFeatures,
          measureOpening,
          millimetre: 1 / millimetresPerUnit(document.units)
        };
        const provenanceKey = measurementProvenanceKey(
          shape,
          build.importedStepDiagnostics.get(bodyId),
          'snapshot'
        );
        let measured: Omit<MeasuredShape, 'volume'>;
        let completeMeasurement: () => Promise<MeasuredShape>;
        // W01 S3: published before its analysis ran (see `deferAnalysis`).
        let pendingAnalysis: DeferredBodyAnalysis | null = null;
        const stageReport = (part: string) =>
          report(
            'measurement',
            `${body.name}: ${part}`,
            document.bodyOrder.indexOf(bodyId) + 1,
            document.bodyOrder.length
          );
        let displayMeshClosed = () =>
          isClosedConsistentlyOrientedMesh(
            inspectDisplayMeshClosure(measured.vertices, measured.indices)
          );
        if (
          cached &&
          cached.analysisKey === analysisKey &&
          cached.solidKey === solidKey &&
          cached.strict === requiresStrictUnionValidation &&
          cached.recognizedImportedFeatures === recognizeImportedFeatures &&
          cached.measuredOpening === measureOpening &&
          sameMeasurementProvenance(cached.provenanceKey, provenanceKey)
        ) {
          // A matching key is only a candidate. A stale handle, changed face/
          // edge/vertex set or validation verdict abandons the entire arena.
          try {
            const witness = measurementWitness(
              kernel,
              shape,
              requiresStrictUnionValidation
            );
            if (
              witness.solids.reduce(
                (count, solid) => count + solid.faces.length,
                0
              ) !== cached.faceHandleCount ||
              JSON.stringify(witness) !== JSON.stringify(cached.witness)
            ) {
              throw new HistoryCacheIntegrityError(
                'Measurement witness disagrees.'
              );
            }
          } catch {
            throw new HistoryCacheIntegrityError(
              'Measurement handle or validation probe failed.'
            );
          }
          let complete = this.options.shareRetainedMeasurements
            ? cached.measured
            : structuredClone(cached.measured);
          sharedBodies.add(bodyId);
          // A complete sync of a drafted release keeps every exact part of
          // its measurement and swaps in the full-quality display mesh. A
          // preview frame only draws it, so it never pays for that here.
          if (complete.draftDisplay && !draftThisBody && !geometryOnly) {
            const draft = complete;
            try {
              complete = withSyncReadMemo(readMemo, () =>
                profileDirectEditStage('draftRefinement', () =>
                  refineDraftDisplay(
                    kernel,
                    shape,
                    draft,
                    1 / millimetresPerUnit(document.units)
                  )
                )
              );
            } catch {
              throw new HistoryCacheIntegrityError(
                'Draft display refinement failed.'
              );
            }
            this.storeMeasuredShape(bodyId, {
              ...cached,
              bytes:
                cached.bytes -
                measuredShapeBytes(cached.measured) +
                measuredShapeBytes(complete),
              measured: complete
            });
          } else {
            // The published mesh is the retained one: its closure verdict
            // is remembered with it.
            const entry = cached;
            displayMeshClosed = () =>
              (entry.displayMeshClosed ??= isClosedConsistentlyOrientedMesh(
                inspectDisplayMeshClosure(
                  entry.measured.vertices,
                  entry.measured.indices
                )
              ));
          }
          const reused = complete;
          measured = reused;
          completeMeasurement = async () => reused;
          reusedMeasurements += 1;
          this.deferredAnalyses.delete(bodyId);
        } else {
          const key = {
            ...(analysisKey ? { analysisKey } : {}),
            solidKey,
            provenanceKey,
            strict: requiresStrictUnionValidation,
            recognizedImportedFeatures: recognizeImportedFeatures,
            measuredOpening: measureOpening
          };
          // A body published before its analysis keeps that analysis with
          // its handles: the same entity (the cache's key and recounted
          // witness, below) runs or keeps deferring it rather than being
          // measured again.
          let bodyAnalysis = this.deferredAnalysisFor(
            kernel,
            bodyId,
            shape,
            key
          );
          // A restored session's stored measurement of this body, when it
          // is served instead of running the analysis (below).
          let served: PersistedBodyMeasurement | undefined;
          if (bodyAnalysis) {
            measured = bodyAnalysis.geometry;
            reusedMeasurements += 1;
            analysisPending += 1;
          } else {
            const reason = !cached
              ? 'no-entry'
              : cached.solidKey !== solidKey
                ? 'solid-handles'
                : cached.analysisKey !== analysisKey
                  ? 'analysis'
                  : cached.strict !== requiresStrictUnionValidation
                    ? 'strictness'
                    : cached.recognizedImportedFeatures !==
                          recognizeImportedFeatures ||
                        cached.measuredOpening !== measureOpening
                      ? 'recognition'
                      : 'provenance';
            measurementMisses[reason] = (measurementMisses[reason] ?? 0) + 1;
            // Inside the replay's read memo: a solid the replay just built (or
            // the last sync measured) is not witnessed or classified again.
            // Each face of the body is read once for the whole measurement —
            // published geometry, recognition and the opening inventory share
            // it — instead of up to three times (see withFaceGeometryMemo).
            const faceGeometry = new Map<number, FaceGeometry | undefined>();
            const faces = shape.solids.flatMap((solid) =>
              Array.from(kernel.getSolidFaces(solid))
            );
            {
              const ready = pendingMesh(kernel, shape.solids);
              if (ready) await raceBuildCancellation(() => ready, cancellation);
              throwIfBuildCancelled(cancellation);
            }
            const stages = new MeasurementStageSink();
            stages.attach(stageReport);
            const prepared = withSyncReadMemo(readMemo, () =>
              withFaceGeometryMemo(
                kernel,
                faces,
                () =>
                  this.prepareShapeMeasurement(
                    kernel,
                    shape,
                    requiresStrictUnionValidation,
                    recognizeImportedFeatures,
                    stages.report,
                    analysisHashes,
                    1 / millimetresPerUnit(document.units),
                    strictVerdicts,
                    measureOpening,
                    this.heldDisplayDeflections.get(bodyId),
                    !deferPlanarProofs,
                    draftThisBody
                  ),
                faceGeometry
              )
            );
            stages.attach(undefined);
            measured = prepared.geometry;
            // A restored session serves the measurement it was captured
            // with, when that was taken with these inputs and says what the
            // captured projection says; the body's geometry is matched to it
            // below before anything is served.
            const stored = storedMeasurements?.get(bodyId);
            served =
              stored &&
              prepared.geometry.volumeScreens &&
              stored.inputKey ===
                measurementInputKey(
                  measurementInputs,
                  prepared.geometry.volumeScreens
                ) &&
              captured!.measurementMatches(bodyId, stored)
                ? stored
                : undefined;
            if (served) servedMeasurements += 1;
            else analysisPending += 1;
            // I03 stored-unit re-capture only: the oracle compares this body's
            // tessellated faces while their handles are live.
            referenceRecaptureHooks()?.noteBodyFaces?.(
              bodyId,
              kernel,
              shape.solids,
              faces
            );
            remeasured += 1;
            if (measured.displayLinearDeflections) {
              this.heldDisplayDeflections.set(
                bodyId,
                measured.displayLinearDeflections
              );
            }
            const witness = measured.witness;
            bodyAnalysis = new DeferredBodyAnalysis(
              {
                ...key,
                witness,
                faceHandleCount: witness.solids.reduce(
                  (count, solid) => count + solid.faces.length,
                  0
                )
              },
              prepared,
              stages,
              { kernel, faces, faceGeometry }
            );
          }
          // Only the live broadcast defers, and only a valid live import's
          // analysis: an edit's explicit analysis, a strict union (its
          // verdict is part of the geometry gate), a draft release and a
          // restored session (matched against its captured, exact
          // projection) are analysed here as before.
          if (
            deferral &&
            !geometryOnly &&
            !seededSession &&
            recognizeImportedFeatures &&
            analysisHashes === undefined &&
            !requiresStrictUnionValidation &&
            !draftThisBody &&
            measured.valid
          ) {
            pendingAnalysis = bodyAnalysis;
            this.deferredAnalyses.set(bodyId, bodyAnalysis);
          } else {
            this.deferredAnalyses.delete(bodyId);
          }
          const analysed = bodyAnalysis;
          const servedMeasurement = served;
          const analyse = async (): Promise<MeasuredShape> => {
            const measured = servedMeasurement
              ? analysed.serve(servedMeasurement)
              : await analysed.run(readMemo, stageReport, async () => {
                  await scheduling.checkpoint();
                  throwIfBuildCancelled(cancellation);
                });
            if (this.deferredAnalyses.get(bodyId) === analysed)
              this.deferredAnalyses.delete(bodyId);
            const witness = measured.witness;
            this.storeMeasuredShape(bodyId, {
              ...analysed.key,
              bytes:
                measuredShapeBytes(measured) +
                new TextEncoder().encode(
                  JSON.stringify(witness) +
                    provenanceKey +
                    solidKey +
                    (analysisKey ?? '')
                ).byteLength,
              measured
            });
            // Measurement may publish lineage leaves read from a retained
            // build snapshot. The mesh buffers and bounds are already owned;
            // detach topology too so a caller cannot mutate that snapshot.
            return {
              ...measured,
              topology: structuredClone(measured.topology)
            };
          };
          // Once: a deferred body analysed ahead of the others is assembled
          // with the rest below.
          let completion: Promise<MeasuredShape> | undefined;
          completeMeasurement = () => (completion ??= analyse());
        }
        // What this body's measurement was taken with, for a captured
        // session to store it under (none for one without its screens).
        if (measured.volumeScreens)
          measurementInputKeys.set(
            bodyId,
            measurementInputKey(measurementInputs, measured.volumeScreens)
          );
        if (
          !consumed &&
          !hiddenBodies.has(bodyId) &&
          shape.solids.length === 1 &&
          measured.faceCount <= MAX_MASS_PROPERTY_QUERY_FACES
        ) {
          massBodies.set(bodyId, { solid: shape.solids[0]! });
        }
        if (!measured.valid) {
          build.warnings.push(
            `Body "${body.name}" failed exact B-rep validation.`
          );
        }
        publishImportDiagnostics();
        if (
          requiresStrictUnionValidation &&
          feature !== undefined &&
          !hasRefusingFeatureWarning(build, feature.featureId) &&
          (!measured.strictValid ||
            measured.meshClosure === null ||
            !isClosedConsistentlyOrientedMesh(measured.meshClosure))
        ) {
          raiseFeatureWarning(
            build,
            feature,
            'Union produced an open, non-manifold, or inconsistently oriented result. Adjust the overlap or placement and try again.',
            'refusal',
            adapterRefusalRecord('union_not_solid')
          );
        } else if (
          !requiresStrictUnionValidation &&
          !geometryOnly &&
          !consumed &&
          !hiddenBodies.has(bodyId) &&
          measured.valid &&
          // A draft mesh is not the display this advisory describes: the
          // refinement that swaps in the full-quality mesh (about 0.3 s
          // later) raises it, so it never flips with the draft.
          !measured.draftDisplay &&
          feature !== undefined &&
          // Imports report their own source-file diagnostics, and an imported
          // sheet or single facet is legitimately open.
          feature.featureKind !== 'imported-step' &&
          feature.featureKind !== 'imported-mesh' &&
          !hasRefusingFeatureWarning(build, feature.featureId) &&
          !displayMeshClosed()
        ) {
          // The B-rep passed validation, so the solid is kept; only its
          // display tessellation has gaps. Say so instead of letting the
          // viewport show holes that look like missing geometry. Only a body
          // with no NURBS face may be called exact here: a NURBS face can be
          // an approximate blend fit, which its feature discloses on its own.
          const hasNurbsFace = shape.solids.some((solid) =>
            Array.from(kernel.getSolidFaces(solid)).some(
              (face) => surfaceTypeOf(kernel, face) === 'bspline'
            )
          );
          // The validator passes a face whose loops cross, and its holes are
          // in the model, so the sentence above must not call it valid.
          const loopsCross = crossingFaceLoops(kernel, shape.solids) !== null;
          raiseFeatureWarning(
            build,
            feature,
            loopsCross
              ? crossedFaceLoopsAdvisory()
              : displayMeshGapsAdvisory(hasNurbsFace),
            'advisory'
          );
        }
        geometryRepresentations[bodyId] = {
          bodyId,
          name: body.name,
          source: feature?.featureKind ?? 'primitive',
          mesh: {
            kind: 'mesh',
            vertices: measured.vertices,
            indices: measured.indices
          },
          faceCount: measured.faceCount,
          // G2: one neutral colour unless someone chose one; the stamp the
          // feature wrote is its legend colour, not the body's.
          color: shownBodyColor(body, features, bodyNodes),
          opacity: bodyOpacityFromMetadata(
            body.metadata?.[BODY_OPACITY_METADATA_KEY]
          ),
          exportableStep: body.exportableStep,
          consumed,
          ...(imported
            ? { importedStepDeclaredSolidCount: imported.declaredSolidCount }
            : {}),
          bbox: measured.bbox,
          ...(measured.valid ? { solidBounds: measured.solidBounds } : {}),
          topology: measured.topology,
          ...(measured.draftDisplay ? { displayQuality: 'draft' as const } : {})
        };
        geometryValid =
          geometryValid &&
          measured.valid &&
          (!requiresStrictUnionValidation ||
            (measured.strictValid &&
              measured.meshClosure !== null &&
              isClosedConsistentlyOrientedMesh(measured.meshClosure)));
        admitRestoredBody(bodyId);
        const deferred = pendingAnalysis;
        if (deferred)
          deferredBodies.push({ bodyId, complete: completeMeasurement });
        finishBodies.push(async () => {
          if (deferred && !analysedNow.has(bodyId)) {
            measurementDone();
            bodyRepresentations[bodyId] = pendingAnalysisBody(
              geometryRepresentations[bodyId]!,
              measured.topology,
              deferred.volumeEstimate
            );
            return;
          }
          const complete = await completeMeasurement();
          measurementDone();
          bodyRepresentations[bodyId] = {
            ...geometryRepresentations[bodyId]!,
            topology: complete.topology,
            volume: complete.volume
          };
        });
        await scheduling.checkpoint();
        throwIfBuildCancelled(cancellation);
        if (body.exportableStep && !consumed) {
          exportableBodyIds.push(bodyId);
        }
      }

      if (geometryOnly) {
        // This is deliberately not a measured-shape cache entry or a mass
        // snapshot (only the preview display cache keeps its meshes). A
        // release must complete current-revision analysis before committing;
        // a preview never creates quantities or analysis proofs.
        const pending = yieldControl?.();
        if (pending) await pending;
        throwIfBuildCancelled(cancellation);
        return profileDirectEditStage('publicationClone', () =>
          structuredClone({
            bodyRepresentations: geometryRepresentations,
            warnings: build.warnings,
            featureWarnings: build.featureWarnings,
            updatedAt: nowIso(),
            analysis: 'pending' as const,
            ...(deferTopology ? { topology: 'pending' as const } : {}),
            // Whoever keeps this preview (a configuration row drawn beside
            // the model) reads a failure in it as one that may yet clear.
            ...(transient ? { waiting: true as const } : {}),
            // #2807: a shown-only build (another configuration row) lists
            // its own standard parts: the lengths each placed, and how many
            // bores of a hole each stands in, as an exact rebuild says them.
            ...(build.standardParts?.size
              ? { standardParts: Object.fromEntries(build.standardParts) }
              : {}),
            // A shown-only build (another configuration row, say) draws its
            // sketches from this build's solve, as an exact rebuild does.
            ...(build.sketchObjectOverrides?.size
              ? {
                  sketchGeometry: {
                    projectId: document.projectId,
                    documentVersion: document.version,
                    objects: Object.fromEntries(build.sketchObjectOverrides)
                  }
                }
              : {})
          })
        );
      }
      if (
        restoredGeometry &&
        geometryValid &&
        !buildRefused() &&
        // Every body was admitted above; this shows the rest with the
        // build's final warnings. The projection is still matched below.
        restoredGeometry.publishRest(analysisPending > 0)
      ) {
        await scheduling.checkpoint(true);
        throwIfBuildCancelled(cancellation);
      } else if (
        onGeometryReady &&
        !seededSession &&
        geometryValid &&
        !buildRefused()
      ) {
        // Publications own buffers/topology; later analysis cannot mutate
        // them. A shared retained measurement is immutable and no analysis
        // runs on it, so in sharing mode it is published as is.
        const share = this.options.shareRetainedMeasurements === true;
        const owned = structuredClone({
          bodyRepresentations: share
            ? Object.fromEntries(
                Object.entries(geometryRepresentations).filter(
                  ([bodyId]) => !sharedBodies.has(bodyId as BodyId)
                )
              )
            : geometryRepresentations,
          warnings: build.warnings,
          featureWarnings: build.featureWarnings,
          updatedAt: nowIso(),
          analysis: 'pending' as const
        });
        const publication: GeometryReadyState = share
          ? {
              ...owned,
              // Body order as built, shared and owned bodies interleaved.
              bodyRepresentations: Object.fromEntries(
                Object.entries(geometryRepresentations).map(
                  ([bodyId, body]) => [
                    bodyId,
                    owned.bodyRepresentations[bodyId as BodyId] ?? {
                      ...body,
                      mesh: { ...body.mesh }
                    }
                  ]
                )
              )
            }
          : owned;
        onGeometryReady(publication);
        await scheduling.checkpoint(true);
        throwIfBuildCancelled(cancellation);
      }
      if (deferral && deferredBodies.length > 0) {
        // Asked-for bodies first, then body order within the budget; the
        // rest are published pending and analysed by a later sync.
        const first = new Set(deferral.analyzeFirst);
        const ordered = [
          ...deferredBodies.filter(({ bodyId }) => first.has(bodyId)),
          ...deferredBodies.filter(({ bodyId }) => !first.has(bodyId))
        ];
        let backgroundStarted: number | undefined;
        for (const { bodyId, complete } of ordered) {
          if (!first.has(bodyId)) {
            const now = performance.now();
            backgroundStarted ??= now;
            if (now - backgroundStarted >= deferral.budgetMs) break;
          }
          await complete();
          analysedNow.add(bodyId);
        }
      }
      for (const finish of finishBodies) await finish();
      throwIfBuildCancelled(cancellation);

      // The last body may itself exhaust the worker budget. Deliver pending
      // edits before publishing any final derived state or live query epoch.
      const pending = yieldControl?.();
      if (pending) await pending;
      throwIfBuildCancelled(cancellation);
      if (seededSession) {
        // Never publish or build on a restored state that differs from what
        // the session showed when it was captured; recovery replays it.
        if (
          !restoreMatching?.projectionMatches(
            seededSession.projectionSignature,
            projectionSignature({
              bodyRepresentations,
              warnings: build.warnings,
              featureWarnings: build.featureWarnings
            })
          )
        ) {
          throw this.rejectSessionRestore(
            'The restored session disagrees with its captured projection.'
          );
        }
        this.sessionRestoreOutcome = 'restored';
        this.sparseRestoredHistory = true;
        this.unvalidatedSeed = false;
        // A replay would have resolved these again; a restore carries them.
        this.edgeSelections.importProject(
          document.projectId,
          seededSession.edgeSelections
        );
      }
      const sessionRestore = this.sessionRestoreOutcome;
      this.sessionRestoreOutcome = null;
      // Nothing replayed, so no checkpoint admission re-read the arena,
      // though the restore (and any temporary measurement checkpoint) may
      // have retired slots: read it here.
      if (replayed === 0) this.refreshArenaWear(kernel);
      this.options.onRebuildCacheEvent?.({
        ...(sessionRestore ? { sessionRestore } : {}),
        kind:
          reusedPrimitives + reusedPreparedFeatures > 0
            ? 'independent-reuse'
            : restored > 0
              ? 'prefix-restore'
              : 'full-rebuild',
        ...(reusedPrimitives > 0 ? { reusedPrimitives } : {}),
        ...(reusedImports > 0 ? { reusedImports } : {}),
        ...(reusedPreparedFeatures > 0 ? { reusedPreparedFeatures } : {}),
        ...(reusedAxialFeatures > 0 ? { reusedAxialFeatures } : {}),
        ...(recycleReason ? { recycleReason } : {}),
        // Only for a full rebuild: independent reuse kept features.
        ...(replayReason &&
        restored === 0 &&
        reusedPrimitives + reusedPreparedFeatures === 0
          ? { replayReason }
          : {}),
        replayed,
        restored,
        remeasured,
        reusedMeasurements,
        ...(servedMeasurements > 0
          ? { storedMeasurements: servedMeasurements }
          : {}),
        ...(this.options.measurementCacheDiagnostics
          ? {
              checkpointMemory: checkpointMemoryStats(kernel),
              measurementCache: {
                hits: reusedMeasurements,
                misses: measurementMisses,
                retainedBytes: this.measuredShapeCacheBytes,
                resetReason: !allowRecovery
                  ? 'measurement-proof'
                  : (cacheResetReason ?? null)
              }
            }
          : {})
      });
      // Section witness meshes of solids this rebuild replaced are of
      // geometry that is gone: released now, not at the next section, which
      // may never come (Section turned off).
      this.sectionWitnessMeshes?.retain(
        kernel,
        new Set([...build.shapes.values()].flatMap((shape) => shape.solids))
      );
      this.currentMassSnapshot = {
        projectId: document.projectId,
        version: document.version,
        epoch: this.massPropertiesEpoch,
        millimetre: 1 / millimetresPerUnit(document.units),
        bodies: massBodies
      };
      const derived: DerivedState = {
        bodyRepresentations,
        ...(analysis ? { editAnalysis: structuredClone(analysis) } : {}),
        exportableBodyIds: exportableBodyIds.filter(
          (id) => !hiddenBodies.has(id)
        ),
        warnings: build.warnings,
        updatedAt: nowIso(),
        ...(build.datumFrames.size > 0
          ? { datumFrames: Object.fromEntries(build.datumFrames) }
          : {}),
        ...(build.standardParts?.size
          ? { standardParts: Object.fromEntries(build.standardParts) }
          : {}),
        ...(build.datumAxes.size > 0
          ? { datumAxes: Object.fromEntries(build.datumAxes) }
          : {}),
        ...(build.datumPoints?.size
          ? { datumPoints: Object.fromEntries(build.datumPoints) }
          : {}),
        ...(build.datumCsys?.size
          ? { datumCsys: Object.fromEntries(build.datumCsys) }
          : {}),
        ...(build.sketchProjections?.size
          ? { sketchProjections: Object.fromEntries(build.sketchProjections) }
          : {}),
        ...(build.sketchProjectionBodies?.size
          ? {
              sketchProjectionBodies: Object.fromEntries(
                build.sketchProjectionBodies
              )
            }
          : {}),
        ...(build.sketchObjectOverrides?.size
          ? {
              sketchGeometry: {
                projectId: document.projectId,
                documentVersion: document.version,
                objects: Object.fromEntries(build.sketchObjectOverrides)
              }
            }
          : {}),
        ...(build.faceReferenceRepairs?.length
          ? { faceReferenceRepairs: build.faceReferenceRepairs }
          : {}),
        ...(build.referenceRepairs.length > 0
          ? { referenceRepairs: build.referenceRepairs }
          : {}),
        ...(build.edgeHashRepairs?.length
          ? { edgeHashRepairs: build.edgeHashRepairs }
          : {}),
        featureWarnings: build.featureWarnings
      };
      if (transient) this.transientResults.add(derived);
      this.lastMeasurementInputKeys = measurementInputKeys;
      return derived;
    } catch (error) {
      // A restored session that showed some of its geometry and then failed
      // (refused, threw or was superseded) withdraws all of it: whatever
      // comes next, the replay below or a newer sync, replaces an empty
      // model rather than one that was never matched.
      restoredGeometry?.withdraw();
      // Cancellation is not a failure to recover from: it commits nothing —
      // no measured shapes, no mass snapshot, no cache event — and rethrows
      // typed, so the last valid model stays and a stale result can never
      // overwrite a newer one. A seeded session it interrupted before its
      // projection was matched is dropped with it.
      if (isBuildCancelled(error)) {
        if (this.unvalidatedSeed) this.invalidateHistoryCache();
        throw error;
      }
      // A restored session that failed before its projection was matched,
      // for whatever reason, is refused like a mismatch: the history
      // replays, so a damaged session never surfaces as a failed sync.
      const restoreFailed = this.unvalidatedSeed;
      if (restoreFailed) this.noteFailedRestore(error);
      this.invalidateHistoryCache();
      if (
        allowRecovery &&
        (error instanceof HistoryCacheIntegrityError || restoreFailed)
      ) {
        return this.syncMeasuredDocument(
          document,
          onProgress,
          onProjection,
          analysis,
          false,
          lineageDemand,
          cancellation,
          onGeometryReady,
          yieldControl,
          geometryOnly,
          deferTopology,
          false,
          proposeCarry,
          // #2463: the retry's own build is the one a row is classified by.
          onBuild,
          checkedBlends,
          deferral
        );
      }
      throw error;
    }
  }

  /**
   * Runs `operate` against a build of `document` on the long-lived history
   * kernel instead of a throwaway one. It restores the retained prefix and
   * replays any uncached suffix, just like syncDocument.
   *
   * Afterwards the kernel is restored to the last retained checkpoint, so
   * the uncached suffix and operation scratch (unit-scaling solid copies,
   * tessellation) vanish. The table stays sound for the next sync.
   * With checkpointing disabled there is nothing to
   * restore to, so the cache is invalidated exactly as a thrown sync would —
   * the next sync rebuilds from scratch either way.
   */
  private withExportBuild<T>(
    document: ProjectDocument,
    operate: (
      kernel: RemusKernel,
      build: ExactBuildResult,
      state: ExportBuildState
    ) => T,
    lineageDemand?: readonly BodyId[],
    run?: ExportBuildRun
  ): Promise<T> {
    return this.runHistoryJob(() =>
      this.withOwnedExportBuild(document, operate, lineageDemand, run)
    );
  }

  private async withOwnedExportBuild<T>(
    document: ProjectDocument,
    operate: (
      kernel: RemusKernel,
      build: ExactBuildResult,
      state: ExportBuildState
    ) => T,
    lineageDemand?: readonly BodyId[],
    run: ExportBuildRun = {}
  ): Promise<T> {
    // A withdrawn request stops at the next safe point of its build too —
    // a source read, a feature boundary — exactly as a superseded sync
    // does: the replay is transactional (no checkpoint of a partial build
    // is kept), and nothing below has run, so there is no scratch to retire.
    const cancellation = this.historySignal(run.cancellation);
    // AS09 (#2898): the writers check the assembly's loops synchronously.
    if ((document.assembly?.joints.length ?? 0) > 0)
      await loadExportLoopCheck();
    const { sources, pinned } = await this.prefetchImportSources(
      document,
      cancellation
    );
    const { kernel, build, transient } = await this.buildWithHistoryCache(
      document,
      sources,
      pinned,
      undefined,
      undefined,
      lineageDemand,
      cancellation,
      run.yieldControl
    );
    try {
      // Awaited, so that an operation which yields between kernel calls (a
      // large section) keeps its build until it is done with it.
      return await operate(kernel, build, {
        clean: !transient && buildRecordIsClean(build.featureWarnings),
        waiting: transient
      });
    } finally {
      this.retireOperationScratch(kernel);
    }
  }

  /**
   * Restores the history kernel to its last retained checkpoint after an
   * operation on a build: the operation's own copies (unit-scaled export
   * solids, a section's cut) are retired, and nothing is replayed. With no
   * checkpoint the cache is invalidated, as a thrown sync would leave it.
   */
  private retireOperationScratch(kernel: RemusKernel): void {
    const last = this.historyCheckpoints.length - 1;
    if (last >= 0) {
      try {
        this.clearCurrentMassSnapshot();
        kernel.restore(this.historyCheckpoints[last]!.checkpointId);
        this.primitiveBuildCache.restoredThrough(
          this.historyCheckpoints[last]!.featureIndex
        );
        this.refreshArenaWear(kernel);
      } catch {
        this.invalidateHistoryCache();
      }
    } else {
      this.invalidateHistoryCache();
    }
  }

  /**
   * F06 (#2464): the row solves this adapter has run
   * (`solveConfigurationRow`), least recently used first, at most
   * `ROW_SKETCH_SOLVE_LIMIT`. A plan and the export that writes it, and
   * each request of a check or a sweep, solve a row once between them. A
   * solve held is the writes that made it, or the reason it did not
   * settle; one the solver itself failed in is never held.
   */
  private rowSketchSolves = new Map<string, HeldRowSketchSolve>();

  /**
   * `modelContentHash` of each document a row was solved from, by object.
   * Sound because a document is never changed in place: every edit makes
   * a new object (`CommandDefinition.apply`), so an object's content, and
   * its hash, are fixed. A caller that mutated one and passed it again
   * would be served the solve of what it was.
   */
  private rowSolveSources = new WeakMap<ProjectDocument, string>();

  /**
   * F06 (#2464): `applied` (row `rowId` applied to `source`, by
   * `documentForConfiguration` for `row` or by
   * `documentForConfigurationExport` for `export`) with the sketches its
   * parameter values drive solved by
   * `ExactKernelAdapterOptions.solveConfigurationRowSketches` and this
   * adapter's solver, and the sketches it may drive.
   *
   * Throws `ConfigurationRowSolveMissingError` when the adapter has no such
   * solve, `ConfigurationRowSolveTransientError` when the solver failed
   * twice over, and the sketch's reason when one does not settle. Every
   * outcome but the solver's failure is held for the same model and row
   * (`rowSketchSolves`), so it is solved once.
   */
  private async solveConfigurationRow(
    source: ProjectDocument,
    applied: ProjectDocument,
    rowId: string,
    applying: 'row' | 'export',
    /**
     * #2552: a caller that can be cancelled (a row's background check)
     * gives the worker a turn before each sketch it solves, and stops there
     * once cancelled: never a held failure.
     */
    interrupt?: RowBuildInterrupt
  ): Promise<{
    document: ProjectDocument;
    drivenSketchIds: readonly SketchId[];
  }> {
    const store = this.options.solveConfigurationRowSketches;
    if (!store) throw new ConfigurationRowSolveMissingError();
    let content = this.rowSolveSources.get(source);
    if (content === undefined) {
      content = modelContentHash(source);
      this.rowSolveSources.set(source, content);
    }
    const key = JSON.stringify([source.projectId, content, rowId, applying]);
    const held = this.rowSketchSolves.get(key);
    if (held) {
      this.holdRowSketchSolve(key, held);
      if ('failure' in held)
        throw Object.assign(
          new Error(held.failure),
          held.sketchId ? { sketchId: held.sketchId } : {},
          held.status ? { status: held.status } : {}
        );
      return {
        document: updateSketchObjects(applied, held.updates),
        drivenSketchIds: held.drivenSketchIds
      };
    }
    const rowName =
      source.configurations?.rows.find((entry) => entry.id === rowId)?.name ??
      rowId;
    const solver: { failed?: ConfigurationRowSolveTransientError } = {};
    // A solver that throws (a worker lost, a kernel fault) says nothing of
    // the row: once more, then the whole solve is this moment's failure.
    const solve = async (candidate: ProjectDocument, sketchId: SketchId) => {
      await interrupt?.yieldControl?.();
      throwIfBuildCancelled(interrupt?.cancellation);
      try {
        return await this.solveSketch(candidate, sketchId);
      } catch (first) {
        if (isBuildCancelled(first)) throw first;
        try {
          return await this.solveSketch(candidate, sketchId);
        } catch (second) {
          if (isBuildCancelled(second)) throw second;
          solver.failed = new ConfigurationRowSolveTransientError(
            rowName,
            second
          );
          throw solver.failed;
        }
      }
    };
    let solved: ConfigurationRowSketchSolve;
    try {
      solved = await store(source, applied, solve);
    } catch (error) {
      if (isBuildCancelled(error)) throw error;
      // Whatever the store made of it, the solver failed: never held.
      if (solver.failed) throw solver.failed;
      const sketchId = rowFailureSketchId(error);
      const status = rowFailureStatus(error);
      this.holdRowSketchSolve(key, {
        failure: error instanceof Error ? error.message : String(error),
        ...(sketchId ? { sketchId } : {}),
        ...(status ? { status } : {})
      });
      throw error;
    }
    this.holdRowSketchSolve(key, {
      drivenSketchIds: [...solved.drivenSketchIds],
      updates: [...solved.updates]
    });
    return {
      document: solved.document,
      drivenSketchIds: solved.drivenSketchIds
    };
  }

  private holdRowSketchSolve(key: string, solve: HeldRowSketchSolve): void {
    this.rowSketchSolves.delete(key);
    this.rowSketchSolves.set(key, solve);
    for (const oldest of this.rowSketchSolves.keys()) {
      if (this.rowSketchSolves.size <= ROW_SKETCH_SOLVE_LIMIT) break;
      this.rowSketchSolves.delete(oldest);
    }
  }

  /**
   * F06 (#2464): `operate` on an exact build of configuration row `rowId`
   * of `document`, built as every reader of another row builds it
   * (`buildConfigurationRowWith`): applied, its driven sketches solved
   * (`solveConfigurationRow`), then built. The result is the row built, a
   * stand-in, or failed with the reason: a row that cannot be applied or
   * solved, whose build throws, or whose build fails in a sketch it drives
   * (`drivenSketchFailure`). A failed row holds no geometry. A cancelled
   * build, a missing row solve and a solver that failed this moment
   * (`ConfigurationRowSolveTransientError`) are never a failed row: they
   * are thrown as they are.
   */
  private withRowBuild<T>(
    document: ProjectDocument,
    rowId: string,
    operate: (
      kernel: RemusKernel,
      build: ExactBuildResult,
      state: ExportBuildState,
      row: ProjectDocument
    ) => T,
    lineageDemand?: readonly BodyId[],
    /**
     * Runs the row's build and `classify` inside it: the export's own
     * build (`withExportBuild`) unless a caller builds the row otherwise
     * (`drawConfigurationRow`, Draw's display build). Either way the row
     * is solved, classified and built by these same steps.
     */
    runBuild: <R>(
      row: ProjectDocument,
      classify: (
        kernel: RemusKernel,
        build: ExactBuildResult,
        state: ExportBuildState
      ) => R
    ) => Promise<R> = (row, classify) =>
      this.withExportBuild(row, classify, lineageDemand),
    /** Cancels the row's solve, and gives the worker turns during it. */
    interrupt?: RowBuildInterrupt
  ): Promise<ConfigurationRowBuild<T>> {
    let driven: readonly SketchId[] = [];
    return buildConfigurationRowWith(document, rowId, {
      solve: async (source, applied) => {
        const solved = await this.solveConfigurationRow(
          source,
          applied,
          rowId,
          'row',
          interrupt
        );
        driven = solved.drivenSketchIds;
        return solved.document;
      },
      build: (row) =>
        runBuild(row, (kernel, build, state) => {
          // A solver that threw while the row built: not a failed row.
          const fault = rowSolverFault(document, rowId, build);
          if (fault) throw fault;
          // A build that waited on a font or a source may yet build
          // otherwise: a stand-in, not a failed row.
          const failure = state.waiting
            ? null
            : drivenSketchFailure(row, build, driven);
          if (failure !== null) throw failure;
          return {
            built: operate(kernel, build, state, row),
            clean: state.clean,
            waiting: state.waiting
          };
        }),
      rethrow: isRowBuildInterruption
    });
  }

  /**
   * F06: each configuration row a part in an export of `bodyIds` names
   * (every part's, without `bodyIds`), built exactly on its own
   * (`withRowBuild`); null when no part in it names another row, so such
   * an export builds nothing more.
   *
   * F06 (#2464): a row that fails is kept apart as failed, with its reason
   * and no geometry (`AssemblyExportRows.failed`). Any part in the export's
   * scope pinned to one refuses the whole export (`failedPinError`); the
   * model's geometry is never written in its place, and no part is left
   * out for it. A solver that failed this moment refuses the export as it
   * is (`ConfigurationRowSolveTransientError`), and an adapter with no row
   * solve refuses any export with a pinned row. `onTransient` hears of a
   * row build that holds a failure of this device's moment
   * (`withExportBuild`).
   */
  private async assemblyExportRows(
    document: ProjectDocument,
    bodyIds?: readonly BodyId[],
    onTransient?: () => void,
    /** Keep each row build's report, for a failure reader. */
    withReport = false
  ): Promise<AssemblyExportRows | null> {
    const rowIds = exportRowIdsFor(
      document,
      bodyIds,
      !!this.options.solveConfigurationRowSketches
    );
    if (rowIds.length === 0) return null;
    const built = new Map<string, BuiltExportRow>();
    const failed = new Map<string, FailedExportRow>();
    for (const rowId of rowIds) {
      const result = await this.withRowBuild(
        document,
        rowId,
        (kernel, build, state, row) => {
          if (state.waiting) onTransient?.();
          const holds = exportBuiltBody(build);
          const bodies = new Set([...build.shapes.keys()].filter(holds));
          const meshes = new Set(
            [...bodies].filter(
              (bodyId) => build.shapes.get(bodyId)!.referenceMesh
            )
          );
          // F06 (#2464): what the file writes for each part pinned here,
          // serialized so it outlives this build (`rowWrittenParts`).
          const solids = new Map<BodyId, Uint8Array>();
          for (const part of assemblyRowDrawnParts(
            document,
            (id) => (id === rowId ? row : undefined),
            (drawn, bodyId) => (drawn === row ? holds(bodyId) : true)
          )) {
            const bodyId = part.rowBodyId;
            if (part.rowId !== rowId || bodyId === null || solids.has(bodyId))
              continue;
            const shape = build.shapes.get(bodyId);
            if (
              shape &&
              holds(bodyId) &&
              !shape.referenceMesh &&
              shape.solids.length > 0
            )
              solids.set(
                bodyId,
                kernel.serializeSolids(Uint32Array.from(shape.solids))
              );
          }
          return {
            built: bodies,
            meshes,
            solids,
            ...(withReport ? { report: exportBuildReport(row, build) } : {})
          };
        }
      );
      switch (result.kind) {
        case 'built':
        case 'stand-in':
          built.set(rowId, {
            document: result.row,
            ...result.built,
            standIn: result.kind === 'stand-in',
            waiting: result.kind === 'stand-in' && result.waiting
          });
          break;
        case 'failed':
          failed.set(rowId, {
            failure: result,
            hidden: failedRowHiddenBodies(document, rowId)
          });
          break;
      }
    }
    return { built, failed };
  }

  /**
   * AS04/F06 (#2388): the geometry of each of `componentIds` that Assemble
   * draws from another configuration row than the active one, by component
   * id; empty when none does, so such a check builds nothing more. Each row
   * is built exactly on its own, and `assemblyRowDrawnParts` (the one place
   * that decides what Assemble draws) picks the body its build shows for
   * each part. The document's own active row is never changed.
   */
  private async assemblyCheckRowParts(
    document: ProjectDocument,
    componentIds: ReadonlySet<string>
  ): Promise<Map<string, AssemblyCheckRowPart>> {
    const out = new Map<string, AssemblyCheckRowPart>();
    for (const [rowId, parts] of assemblyCheckNamedRows(document, componentIds))
      for (const [componentId, part] of await this.assemblyCheckRow(
        document,
        rowId,
        parts,
        componentIds
      ))
        out.set(componentId, part);
    return out;
  }

  /**
   * One row of `assemblyCheckRowParts`: `rowId` built exactly on its own
   * (`withRowBuild`), and what its build shows for each of `parts`, the
   * components that name it. Each comes back, built or not.
   */
  private async assemblyCheckRow(
    document: ProjectDocument,
    rowId: string,
    parts: readonly AssemblyRowNamedPart[],
    /** Every component the check poses, `parts` among them. */
    checked: ReadonlySet<string>
  ): Promise<[string, AssemblyCheckRowPart][]> {
    const componentIds = new Set(parts.map((part) => part.componentId));
    const entry = (
      part: AssemblyRowNamedPart,
      built: boolean,
      solids: Uint8Array | null,
      state: ExportBuildState,
      leftOut = false
    ): [string, AssemblyCheckRowPart] => [
      part.componentId,
      {
        rowId,
        rowName: part.rowName,
        componentName: part.componentName,
        built,
        solids,
        provisional: !state.clean,
        waiting: state.waiting,
        ...(leftOut ? { leftOut: true as const } : {})
      }
    ];
    const result = await this.withRowBuild(
      document,
      rowId,
      (kernel, build, _state, row) => {
        const holds = exportBuiltBody(build);
        return assemblyRowDrawnParts(
          document,
          (id) => (id === rowId ? row : undefined),
          (built, bodyId) => (built === row ? holds(bodyId) : true)
        )
          .filter(
            (part) => part.rowId === rowId && componentIds.has(part.componentId)
          )
          .map((part) => {
            const shape =
              part.rowBodyId === null
                ? undefined
                : build.shapes.get(part.rowBodyId);
            return {
              part,
              solids:
                shape && shape.solids.length > 0
                  ? kernel.serializeSolids(Uint32Array.from(shape.solids))
                  : null
            };
          });
      },
      []
    );
    switch (result.kind) {
      case 'built':
      case 'stand-in': {
        const state = {
          clean: result.kind === 'built',
          waiting: result.kind === 'stand-in' && result.waiting
        };
        return result.built.map(({ part, solids }) =>
          entry(part, true, solids, state, part.rowBodyId === null)
        );
      }
      case 'failed': {
        // The solver failed this moment: the parts are unknown and the
        // check not final (`checkedBuildsState`), and checking again may
        // build the row.
        if (result.error instanceof ConfigurationRowSolveTransientError)
          return parts.map((part) =>
            entry(part, false, null, { clean: false, waiting: true })
          );
        // F06 (#2464): the row fails as the model stands. A part the
        // model and the row both hide is not in the check, as it is not in
        // an export (`failedPinHidden`): it has nothing to check. Only the
        // bodies a checked part may be drawn as count
        // (`checkedComponentCandidates`, Assemble's own resolver): a copy of
        // the part that no checked component can show is not posed. Any
        // other part refuses the check (`failedCheckRowError`).
        const rowHidden = failedRowHiddenBodies(document, rowId);
        const drawn = checkedComponentCandidates(document, rowId, checked);
        return parts.map((part) => {
          const component = document.assembly?.components.find(
            (entry) => entry.id === part.componentId
          );
          if (
            component &&
            failedPinHidden(
              document,
              new Set(
                [...pinnedPartDependents(document, component)].filter(
                  (bodyId) => drawn.has(bodyId)
                )
              ),
              rowHidden
            )
          )
            // Hidden as the model stands and in its row: Assemble draws
            // nothing for it, so no loop runs through it (#2914).
            return entry(
              part,
              true,
              null,
              { clean: true, waiting: false },
              true
            );
          const [componentId, read] = entry(part, false, null, {
            clean: false,
            waiting: false
          });
          return [componentId, { ...read, failure: result.reason }];
        });
      }
    }
  }

  /**
   * The rows built for the sweep in progress, so its refinement requests do
   * not build each of them again. One sweep at a time: a request of any
   * other sweep drops these before it builds anything, so two sweeps'
   * solids are never held at once. It holds serialized solids only, no
   * kernel handle, so nothing in the kernel outlives a request.
   *
   * A row is held under a hash of everything its build reads
   * (`key`), never under the sweep's name: a row is served only to a
   * request whose model hashes the same. `bytes` is what the solids weigh,
   * and stays within `sweepRowByteLimit`.
   */
  private sweepRows: {
    sweep: string;
    bytes: number;
    rows: Map<
      string,
      { key: string; bytes: number; parts: [string, AssemblyCheckRowPart][] }
    >;
  } | null = null;

  /**
   * The most serialized row solids held between a sweep's requests. A row
   * that would pass it is checked all the same and not kept: its next
   * request builds it again.
   */
  private sweepRowByteLimit = SWEEP_ROW_BYTE_LIMIT;

  /**
   * `assemblyCheckRowParts` for one request of the sweep `sweep` names,
   * with the rows that sweep already built taken from `sweepRows`.
   *
   * A held row is used only when its key matches: the hash of the model the
   * request carries (`modelContentHash`: features, parameters and the
   * configuration table, whatever the document's version), the row and the
   * parts that name it. So an edit between two requests, or a caller using
   * a sweep's name again for another model, builds the row again instead of
   * checking what it used to be. A row that failed to build is held too (it
   * weighs nothing), so within one model a pair is never decided at some
   * positions on geometry it lacked at others; a row the solver failed in
   * (`ConfigurationRowSolveTransientError`) is not, as it may build next.
   */
  private async assemblySweepRowParts(
    document: ProjectDocument,
    componentIds: ReadonlySet<string>,
    sweep: string | undefined
  ): Promise<Map<string, AssemblyCheckRowPart>> {
    if (sweep === undefined)
      return this.assemblyCheckRowParts(document, componentIds);
    // Before any build: the last sweep's solids are not kept through it.
    if (this.sweepRows?.sweep !== sweep)
      this.sweepRows = { sweep, bytes: 0, rows: new Map() };
    const held = this.sweepRows;
    const named = assemblyCheckNamedRows(document, componentIds);
    const out = new Map<string, AssemblyCheckRowPart>();
    if (named.size === 0) {
      held.rows.clear();
      held.bytes = 0;
      return out;
    }
    const content = modelContentHash(document);
    // The checked set too: whether a failed row's part is hidden reads
    // which bodies the check draws (`checkedComponentCandidates`).
    const checked = [...componentIds].sort();
    const keyOf = (rowId: string, parts: readonly AssemblyRowNamedPart[]) =>
      JSON.stringify([
        document.projectId,
        content,
        rowId,
        parts.map((part) => part.componentId).sort(),
        checked
      ]);
    // What this request cannot use goes first, to make room.
    for (const [rowId, row] of held.rows) {
      const parts = named.get(rowId);
      if (parts && row.key === keyOf(rowId, parts)) continue;
      held.rows.delete(rowId);
      held.bytes -= row.bytes;
    }
    for (const [rowId, parts] of named) {
      const key = keyOf(rowId, parts);
      // Read by its key every time, never by its id alone: an earlier row's
      // build awaited, and another request of this sweep, for another
      // model, may have stored this row as that model builds it meanwhile.
      const found = held.rows.get(rowId);
      let row = found?.key === key ? found : undefined;
      if (!row) {
        const built = await this.assemblyCheckRow(
          document,
          rowId,
          parts,
          componentIds
        );
        const bytes = built.reduce(
          (sum, [, part]) => sum + (part.solids?.byteLength ?? 0),
          0
        );
        row = { key, bytes, parts: built };
        // Kept only within the budget, and only by the sweep still held:
        // another sweep's request may have replaced it during the build.
        // A row whose build was not clean is never kept: it may hold a
        // stand-in, and the same model can build it otherwise later. Nor
        // is a row the solver failed in (`waiting`); a row that fails as
        // the model stands is kept, so its parts stay unknown. What
        // is held is read again after the build's await: a row of this
        // model stored meanwhile stays, one of another model is replaced.
        const now = held.rows.get(rowId);
        if (
          this.sweepRows === held &&
          now?.key !== key &&
          !built.some(
            ([, part]) => part.waiting || (part.built && part.provisional)
          ) &&
          held.bytes - (now?.bytes ?? 0) + bytes <= this.sweepRowByteLimit
        ) {
          if (now) held.bytes -= now.bytes;
          held.rows.set(rowId, row);
          held.bytes += bytes;
        }
      }
      for (const [componentId, part] of row.parts) out.set(componentId, part);
    }
    return out;
  }

  private exportSolidsFor(
    kernel: RemusKernel,
    build: ExactBuildResult,
    document: ProjectDocument,
    bodyIds: BodyId[],
    exportUnits: UnitSystem = 'mm',
    posed = false,
    rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
  ): number[] {
    return this.exportBodySolidsFor(
      kernel,
      build,
      document,
      bodyIds,
      exportUnits,
      posed,
      rowSolids
    ).flatMap(({ solids }) => solids);
  }

  /** The export solids grouped by the body they belong to, in body order. */
  private exportBodySolidsFor(
    kernel: RemusKernel,
    build: ExactBuildResult,
    document: ProjectDocument,
    bodyIds: BodyId[],
    exportUnits: UnitSystem = 'mm',
    /**
     * AS04: bake each body's assembly placement into its solids, for a
     * writer with no product structure to place it (everything but STEP).
     */
    posed = false,
    /**
     * F06 (#2464): bodies a part draws from its own row, written from that
     * row's serialized solids (`rowWrittenParts`) rather than this build's.
     * Like the unit-scaled copies, they are retired when the export build
     * is restored.
     */
    rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
  ): { bodyId: BodyId; solids: number[] }[] {
    const hidden = getParameterHiddenBodyIds(document);
    // Consumed operands keep their retained shapes in the build, but they are
    // superseded bodies — exporting one would ship a dead body as if it were
    // the model. Skip them exactly like parameter-hidden bodies, so a stale
    // caller list degrades to "nothing left to export" instead of a silent
    // wrong file.
    const bodies = bodyIds
      .filter(
        (id) =>
          rowSolids.has(id) || (!hidden.has(id) && !build.consumed.has(id))
      )
      .map((bodyId) => {
        const fromRow = rowSolids.get(bodyId);
        if (fromRow)
          return {
            bodyId,
            solids: [...kernel.deserializeSolids(fromRow.solids)]
          };
        const shape = build.shapes.get(bodyId);
        if (!shape) {
          throw new Error(`Body ${bodyId} has no exact geometry.`);
        }
        if (shape.referenceMesh) {
          throw new Error(
            'A mesh reference has no exact solid to export. Export it as STL instead.'
          );
        }
        return { bodyId, solids: shape.solids };
      })
      .filter(({ solids }) => solids.length > 0);
    if (bodies.length === 0) {
      throw new Error('Select at least one body to export.');
    }
    const scale = exportLengthScale(document.units, exportUnits);
    const scaled =
      scale === 1
        ? bodies
        : bodies.map(({ bodyId, solids }) => ({
            bodyId,
            solids: solids.map((solid) =>
              kernel.copyAndTransformSolid(solid, uniformScaleMatrix(scale))
            )
          }));
    if (!posed) return scaled;
    const placements = bakedExportPlacements(
      document,
      scaled,
      scale,
      build,
      rowSolids
    );
    if (placements.size === 0) return scaled;
    // Like the unit-scaled copies, these are retired when the export build
    // is restored.
    return scaled.map(({ bodyId, solids }) => {
      const placement = placements.get(bodyId);
      if (!placement) return { bodyId, solids };
      const matrix = rowMajorMatrix(placement);
      return {
        bodyId,
        solids: solids.map((solid) =>
          kernel.copyAndTransformSolid(solid, matrix)
        )
      };
    });
  }

  /**
   * The export solids re-made from their tessellation at an explicit angular
   * tolerance. The paired writers tessellate at the kernel's default angle
   * and take no other, so a tighter angle is applied here: each solid is
   * meshed with it and rebuilt as a mesh-backed solid, which every writer
   * then passes through triangle for triangle.
   */
  private angularExportSolids(
    kernel: RemusKernel,
    io: RemusIo,
    solids: number[],
    deflection: number,
    angularTolerance: number
  ): number[] {
    return solids.flatMap((solid) =>
      this.angularExportSolid(kernel, io, solid, deflection, angularTolerance)
    );
  }

  /**
   * One solid of {@link angularExportSolids}. #2946: the mesh check runs
   * this same rebuild, so it measures (or is refused as) what the writers
   * are handed.
   */
  private angularExportSolid(
    kernel: RemusKernel,
    io: RemusIo,
    solid: number,
    deflection: number,
    angularTolerance: number
  ): number[] {
    const mesh = kernel.tessellateSolid(solid, deflection, angularTolerance);
    try {
      return [
        ...kernel.deserializeSolids(
          io.importIndexedMesh(mesh.positions, mesh.indices)
        )
      ];
    } finally {
      mesh.free();
    }
  }

  async exportIges(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: ExportUnitOptions & { fileName?: string } = {}
  ): Promise<string> {
    return (await this.exportIgesReport(document, bodyIds, options)).text;
  }

  async exportIgesReport(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: ExportUnitOptions & { fileName?: string } = {}
  ): Promise<IgesExportReport> {
    const rows = await this.assemblyExportRows(document, bodyIds);
    const units = options.units ?? 'mm';
    const io = await loadRemusTranslators();
    return this.withExportBuild(document, (kernel, build) => {
      const written = assemblyExportBodyIds(document, build, rows, bodyIds);
      return this.writeIgesBodies(
        kernel,
        io,
        document,
        // IGES has no product structure: each part is written where it sits.
        this.exportBodySolidsFor(
          kernel,
          build,
          document,
          written.bodyIds,
          units,
          true,
          written.rowSolids
        ),
        units,
        options.fileName
      );
    });
  }

  /** IGES 5.3 of `bodies`' solids, already in `units` and posed. */
  private writeIgesBodies(
    kernel: RemusKernel,
    io: RemusIo,
    document: ProjectDocument,
    bodies: { bodyId: BodyId; solids: number[] }[],
    units: UnitSystem,
    fileName: string | undefined
  ): IgesExportReport {
    const shellWarnings = inspectExportShells(kernel, 'IGES', document, bodies);
    const unit = { mm: 'MM', cm: 'CM', m: 'M', inch: 'IN' }[units];
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '.')
      .slice(0, 15);
    const text = decodeText(
      io.exportIgesBrep(
        kernel.serializeSolids(
          new Uint32Array(bodies.flatMap(({ solids }) => solids))
        ),
        JSON.stringify({
          fileName: fileName ?? `${document.name}.igs`,
          productName: document.name,
          timestamp: stamp,
          unit
        })
      )
    );
    return { text, shellWarnings, bodyCount: writtenBodyCount(bodies) };
  }

  async igesAsStep(
    data: ArrayBuffer,
    maxBytes = EXACT_IMPORT_BUDGETS.maxInputBytes
  ): Promise<Uint8Array> {
    const limit = Math.min(maxBytes, EXACT_IMPORT_BUDGETS.maxInputBytes);
    if (data.byteLength > limit)
      throw new Error('IGES source exceeds the import size limit.');
    const io = await loadRemusTranslators();
    const step = io.igesBrepAsStep(
      new Uint8Array(data),
      limit,
      EXACT_IMPORT_BUDGETS.maxEntities
    );
    if (step.byteLength > limit)
      throw new Error('Translated STEP exceeds the import size limit.');
    return step;
  }

  async exportStep(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: StepExportOptions = {}
  ): Promise<string> {
    return (await this.exportStepReport(document, bodyIds, options)).text;
  }

  async exportStepReport(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: StepExportOptions = {}
  ): Promise<StepExportReport> {
    const rows = await this.assemblyExportRows(document, bodyIds);
    const units = options.units ?? 'mm';
    const io = await loadRemusTranslators();
    return this.withExportBuild(document, (kernel, build) => {
      const written = assemblyExportBodyIds(document, build, rows, bodyIds);
      return writeStepBodies(
        kernel,
        io,
        document,
        this.exportBodySolidsFor(
          kernel,
          build,
          document,
          written.bodyIds,
          units,
          false,
          written.rowSolids
        ),
        options,
        build,
        written.rowSolids
      );
    });
  }

  /**
   * F06: the bodies `document` itself shows once built, in body order: not
   * hidden by a parameter or the active configuration, not consumed, not
   * suppressed, with geometry to write (a mesh reference included). Lets a
   * caller export a configuration it has not displayed, whose body list it
   * cannot know without building it.
   */
  async documentExportBodyIds(document: ProjectDocument): Promise<BodyId[]> {
    return (await this.documentExportBodies(document)).map(
      (body) => body.bodyId
    );
  }

  async documentExportBodies(
    document: ProjectDocument
  ): Promise<ExportBodySummary[]> {
    return this.withExportBuild(document, (_kernel, build) =>
      documentShownBodies(document, build)
    );
  }

  async documentExportBuild(
    document: ProjectDocument
  ): Promise<ExportBuildReport> {
    return this.withExportBuild(document, (_kernel, build) =>
      exportBuildReport(document, build)
    );
  }

  async planExactExport(
    document: ProjectDocument,
    target: ExactExportTarget,
    options: ExactExportPlanOptions = {}
  ): Promise<ExactExportPlan> {
    return this.withExactExportPlan(
      document,
      target,
      options,
      (plan) => plan,
      (plan) => plan
    );
  }

  async exportExact(
    format: 'step' | 'iges',
    document: ProjectDocument,
    target: ExactExportTarget,
    options: StepExportOptions & ExactExportPlanOptions = {}
  ): Promise<ExactExportResult> {
    const units = options.units ?? 'mm';
    const io = await loadRemusTranslators();
    const records = await substitutionRecords(target.activeRowFor);
    return this.withExactExportPlan(
      document,
      target,
      options,
      (plan, written, kernel, build, rowSolids) => {
        if (plan.refusal !== null)
          throw new PinnedRowRefusalError(
            plan.refusal,
            plan.substitutable ?? []
          );
        // #2463: what the file records of the parts it writes using the
        // active configuration (only a target that chose some has any).
        const recorded =
          records?.rowSubstitutionLines(plan.substitutions ?? []) ?? [];
        if (format === 'step') {
          const report = writeStepBodies(
            kernel,
            io,
            written,
            this.exportBodySolidsFor(
              kernel,
              build,
              written,
              plan.bodyIds,
              units,
              false,
              rowSolids
            ),
            { ...options, description: recorded },
            build,
            rowSolids
          );
          return { plan, format, report };
        }
        const report = this.writeIgesBodies(
          kernel,
          io,
          written,
          this.exportBodySolidsFor(
            kernel,
            build,
            written,
            plan.bodyIds,
            units,
            true,
            rowSolids
          ),
          units,
          options.fileName
        );
        return {
          plan,
          format,
          report:
            records && recorded.length > 0
              ? {
                  ...report,
                  text: records.recordIgesStartLines(report.text, recorded)
                }
              : report
        };
      },
      (plan) => {
        throw new PinnedRowRefusalError(
          plan.refusal!,
          plan.substitutable ?? []
        );
      }
    );
  }

  /**
   * #2097, #2102, F06: `operate` on the plan of `target`
   * (`exactExportPlanOf` its selection) inside the one exact build the
   * file is written from, so the plan read before an export and the export
   * itself cannot differ. A row that cannot be applied or built is a
   * refusal naming it, handed to `refused` as no build holds it.
   */
  private withExactExportPlan<T>(
    source: ProjectDocument,
    target: ExactExportTarget,
    options: ExactExportPlanOptions,
    operate: (
      plan: ExactExportPlan,
      document: ProjectDocument,
      kernel: RemusKernel,
      build: ExactBuildResult,
      /** F06 (#2464): the plan's bodies a part draws from its own row. */
      rowSolids: ReadonlyMap<BodyId, RowWrittenBody>
    ) => T,
    refused: (plan: ExactExportPlan) => T
  ): Promise<T> {
    return this.withExactExportSelection(
      source,
      target,
      options,
      (selection, { rowName, transient, document, kernel, build }) => {
        const planned = exactExportPlanOf(selection, rowName);
        return operate(
          transient ? { ...planned, transient: true } : planned,
          document,
          kernel,
          build,
          selection.rowSolids ?? NO_ROW_SOLIDS
        );
      },
      (refusal, rowName, transient, substitutable) =>
        refused({
          bodyIds: [],
          meshReferences: [],
          note: null,
          refusal,
          rowName,
          ...(transient ? { transient: true as const } : {}),
          ...(substitutable?.length ? { substitutable } : {})
        })
    );
  }

  /**
   * F06 (#2464): row `rowId` of `source` as its own file writes it, built
   * by the one row build (`buildConfigurationRowWith`): applied as an export
   * applies it (`documentForConfigurationExport`: no part keeps a pin of
   * its own), its driven sketches solved, then built, with `operate` run
   * inside that build. The row fails when it cannot be applied or solved,
   * its build throws, or a sketch it drives fails in the build (a linked
   * sheet that cannot follow the row's edge). Errors `rethrow` names, and a
   * cancelled build, are thrown as they are.
   */
  private buildExportRow<T>(
    source: ProjectDocument,
    rowId: string,
    operate: (
      document: ProjectDocument,
      kernel: RemusKernel,
      build: ExactBuildResult,
      state: ExportBuildState
    ) => T,
    rethrow: (error: unknown) => boolean = () => false
  ): Promise<ConfigurationRowBuild<T>> {
    let driven: readonly SketchId[] = [];
    return buildConfigurationRowWith(source, rowId, {
      apply: documentForConfigurationExport,
      solve: async (from, applied) => {
        const solved = await this.solveConfigurationRow(
          from,
          applied,
          rowId,
          'export'
        );
        driven = solved.drivenSketchIds;
        return solved.document;
      },
      build: (document) =>
        this.withExportBuild(document, (kernel, build, built) => {
          const fault = rowSolverFault(source, rowId, build);
          if (fault) throw fault;
          const failure = built.waiting
            ? null
            : drivenSketchFailure(document, build, driven);
          if (failure !== null) throw failure;
          return {
            built: operate(document, kernel, build, built),
            clean: built.clean,
            waiting: built.waiting
          };
        }),
      rethrow: (error) => isBuildCancelled(error) || rethrow(error)
    });
  }

  /**
   * F06 (#2464): the document a mesh file of configuration row `rowId` is
   * written from, as STEP and IGES of the row are (`buildExportRow`), or
   * the same refusal they give: a row that fails is never written from
   * what its build left. `source` itself for the active row or an unknown
   * one.
   */
  async exportConfigurationRow(
    source: ProjectDocument,
    rowId: string
  ): Promise<ProjectDocument> {
    const table = source.configurations;
    const row =
      table && rowId !== table.activeRowId
        ? table.rows.find((entry) => entry.id === rowId)
        : undefined;
    if (!row) return source;
    const result = await this.buildExportRow(source, row.id, () => null);
    if (result.kind !== 'failed') return result.row;
    // A solver that failed names the row itself, and is of this moment.
    if (result.error instanceof ConfigurationRowSolveTransientError)
      throw result.error;
    throw new Error(exactExportRowRefusal(row.name, result.reason), {
      cause: result.error
    });
  }

  /**
   * #2097, #2102, F06: `operate` on what an export of `target` takes from
   * its builds (`exactExportSelectionIn`), inside the one exact build the
   * file is written from. Another row is built by the one row build
   * (`buildConfigurationRowWith`): applied as its file is written
   * (`documentForConfigurationExport`), its sketches solved
   * (`solveConfigurationRow`), then built. A row that fails (it cannot be
   * applied, solved or built, or its build fails in a sketch it drives) is
   * a refusal naming it, handed to `refused`; a refusal of the moment (a
   * solver that failed) says so (`transient`). A cancelled build throws.
   */
  private async withExactExportSelection<T>(
    source: ProjectDocument,
    target: ExactExportTarget,
    options: ExactExportPlanOptions,
    operate: (
      selection: ExactExportSelection,
      context: {
        rowName: string | null;
        /** A build behind the selection held a failure of the moment. */
        transient: boolean;
        document: ProjectDocument;
        kernel: RemusKernel;
        build: ExactBuildResult;
      }
    ) => T,
    refused: (
      refusal: string,
      rowName: string | null,
      transient?: boolean,
      /** #2463: the parts the user may choose to substitute. */
      substitutable?: readonly RowSubstitution[]
    ) => T
  ): Promise<T> {
    const table = source.configurations;
    const row =
      target.rowId !== null && table && target.rowId !== table.activeRowId
        ? table.rows.find((entry) => entry.id === target.rowId)
        : undefined;
    const rowName = row?.name ?? null;
    const refuse = (error: unknown): T => {
      const text = error instanceof Error ? error.message : String(error);
      // F06 (#2464): a solver that failed names the row itself, and is of
      // this moment: the app does not keep the refusal.
      const transient = error instanceof ConfigurationRowSolveTransientError;
      return refused(
        row && !transient ? exactExportRowRefusal(row.name, text) : text,
        rowName,
        transient,
        row ? undefined : substitutableOf(error)
      );
    };
    if (row) {
      // F06 (#2464): another row is built as every reader of a row builds
      // it (`buildConfigurationRowWith`), applied as its file is written
      // (`documentForConfigurationExport`: no part keeps a pin of its own).
      // A row that fails is the refusal, with its reason: nothing of the
      // model is written for it.
      const state = { planned: false };
      const result = await this.buildExportRow(
        source,
        row.id,
        (document, kernel, build, built) => {
          const selection = exactExportSelectionIn(
            document,
            build,
            null,
            undefined,
            options.failures
          );
          state.planned = true;
          return operate(selection, {
            rowName,
            transient: built.waiting,
            document,
            kernel,
            build
          });
        },
        // What `operate` throws is said as it is.
        () => state.planned
      );
      return result.kind === 'failed' ? refuse(result.error) : result.built;
    }
    const document = source;
    const scope = target.bodyIds;
    // #2097, #2102: a build that read a source this device could not reach
    // yet (or a font still loading) plans this moment, not the document:
    // the plan says so (`transient`), and the app does not keep it.
    let transient = false;
    let rows: AssemblyExportRows | null;
    try {
      // A pinned row that cannot be applied, solved or built is kept as
      // failed, with no geometry (`assemblyExportRows`): a part in scope
      // pinned to it refuses the export (`failedPinError`).
      rows = await this.assemblyExportRows(
        document,
        scope,
        () => {
          transient = true;
        },
        options.failures !== undefined
      );
    } catch (error) {
      if (isBuildCancelled(error)) throw error;
      return refuse(error);
    }
    const state = { planned: false };
    try {
      return await this.withExportBuild(document, (kernel, build, built) => {
        const selection = exactExportSelectionIn(
          document,
          build,
          rows,
          scope,
          options.failures,
          rowOverrideSet(target.activeRowFor)
        );
        state.planned = true;
        return operate(selection, {
          rowName,
          transient: transient || built.waiting,
          document,
          kernel,
          build
        });
      });
    } catch (error) {
      // What `operate` throws is said as it is; a build that failed before
      // there was a selection is the refusal.
      if (isBuildCancelled(error) || state.planned) throw error;
      return refuse(error);
    }
  }

  async exportStepBodies(
    document: ProjectDocument,
    options: StepExportOptions & ExactExportPlanOptions = {}
  ): Promise<StepBodiesExport> {
    if (options.failures)
      return this.exportPlannedStepBodies(document, options);
    // A whole-model export: every part Assemble draws is in it.
    const rows = await this.assemblyExportRows(document);
    const units = options.units ?? 'mm';
    const io = await loadRemusTranslators();
    return this.withExportBuild(document, (kernel, build) => {
      const shown = shownExportBodies(document, build);
      const { skipped } = shown;
      const written = assemblyExportBodyIds(
        document,
        build,
        rows,
        shown.written,
        true
      );
      if (written.bodyIds.length === 0) {
        throw new Error('The project has no solid body to write.');
      }
      const bodies = this.exportBodySolidsFor(
        kernel,
        build,
        document,
        written.bodyIds,
        units,
        false,
        written.rowSolids
      );
      const report = writeStepBodies(
        kernel,
        io,
        document,
        bodies,
        options,
        build,
        written.rowSolids
      );
      return {
        text: report.text,
        bodies: bodies.map(({ bodyId, solids }) => ({
          bodyId,
          solidCount: solids.length
        })),
        colors: exportChosenColors(document, bodies, written.rowSolids),
        rows: exportBodyRows(bodies, written.rowSolids),
        skipped,
        shellWarnings: report.shellWarnings
      };
    });
  }

  /**
   * #2254, F06 (#2464): `exportStepBodies` read as STEP of the whole model
   * is (`withExactExportSelection`, with `options.failures`): a body a
   * failure keeps out, and a part a feature failure in its own pinned row
   * left unbuilt, are left out and named (`failureNote`) rather than
   * written as they stand. A part pinned to a row that fails as a whole
   * refuses the export (`failedPinError`).
   */
  private async exportPlannedStepBodies(
    document: ProjectDocument,
    options: StepExportOptions & ExactExportPlanOptions
  ): Promise<StepBodiesExport> {
    const units = options.units ?? 'mm';
    const io = await loadRemusTranslators();
    return this.withExactExportSelection(
      document,
      { rowId: null },
      options,
      (selection, { document: written, kernel, build }) => {
        if (selection.refusal !== null) throw new Error(selection.refusal);
        if (selection.bodyIds.length === 0)
          throw new Error(
            selection.heldOutNote ?? 'The project has no solid body to write.'
          );
        const kept = new Set(selection.bodyIds);
        const bodies = this.exportBodySolidsFor(
          kernel,
          build,
          written,
          selection.bodyIds,
          units,
          false,
          selection.rowSolids
        );
        const report = writeStepBodies(
          kernel,
          io,
          written,
          bodies,
          options,
          build,
          selection.rowSolids
        );
        return {
          text: report.text,
          bodies: bodies.map(({ bodyId, solids }) => ({
            bodyId,
            solidCount: solids.length
          })),
          colors: exportChosenColors(written, bodies, selection.rowSolids),
          rows: exportBodyRows(bodies, selection.rowSolids),
          skipped: plannedSkips(
            shownExportBodies(written, build).skipped,
            selection,
            kept
          ),
          shellWarnings: report.shellWarnings,
          failureNote: selection.failures?.note ?? null
        };
      },
      (refusal) => {
        throw new Error(refusal);
      }
    );
  }

  async sheetMetalFlatPattern(
    document: ProjectDocument,
    featureId: FeatureId,
    options: ExactExportPlanOptions = {}
  ): Promise<SheetMetalFlatPattern> {
    return this.withExportBuild(document, (kernel, build) => {
      // The pattern is planned on its own, without the fold, so a refusal
      // only the fold raises (folded-overlap, fold-failed) would never reach
      // it. A part the build refused is not a part to cut: refuse with the
      // build's own message.
      const refusal = build.featureWarnings.find(
        (entry) =>
          entry.featureId === featureId &&
          (entry.kind === 'build-failed' ||
            entry.kind === 'refusal' ||
            entry.kind === 'suppressed')
      );
      if (refusal) {
        throw new Error(
          `${refusal.message.split('\n')[0]} The flat pattern is not exported until the part builds.`
        );
      }
      // #2458: a sheet folded from a broken linked projection builds from
      // its last valid geometry with no failure; a pattern of it would cut
      // an outline the model no longer has.
      const stale = options.failures?.sheetSource({
        document,
        build: exportBuildReport(document, build),
        featureId
      });
      if (stale) throw new Error(stale);
      return sheetMetalFlatPattern(
        kernel,
        // The sketches as the build read them: a linked projection that
        // moved is re-projected there, not in the stored document.
        withSketchObjectOverrides(document, build.sketchObjectOverrides),
        getParameterScope(document).scope,
        build,
        featureId,
        millimetresPerUnit(document.units),
        {
          // A later feature the build refused: a Scale scaled nothing, an
          // edit handed its input through.
          failed: (id) =>
            build.featureWarnings.some(
              (entry) => entry.featureId === id && entry.kind === 'build-failed'
            ),
          live: (bodyId) =>
            build.shapes.has(bodyId) && !build.consumed.has(bodyId)
        }
      );
    });
  }

  async sheetMetalFoldPreview(
    document: ProjectDocument,
    featureId: FeatureId,
    fraction: number
  ): Promise<SheetMetalFoldPreview> {
    return this.withExportBuild(document, (kernel, build) => {
      const solid = foldSheetMetalAt(
        kernel,
        withSketchObjectOverrides(document, build.sketchObjectOverrides),
        getParameterScope(document).scope,
        build,
        featureId,
        fraction
      );
      const box = kernel.boundingBox(solid);
      const size = Math.hypot(
        box[3]! - box[0]!,
        box[4]! - box[1]!,
        box[5]! - box[2]!
      );
      const mesh = kernel.tessellateSolid(solid, Math.max(size, 1e-6) * 5e-4);
      try {
        return {
          featureId,
          fraction,
          positions: Float64Array.from(mesh.positions),
          normals: Float64Array.from(mesh.normals),
          indices: Uint32Array.from(mesh.indices),
          volume: kernel.volume(solid, MEASUREMENT_DEFLECTION),
          boundingBox: [box[0]!, box[1]!, box[2]!, box[3]!, box[4]!, box[5]!]
        };
      } finally {
        mesh.free();
      }
    });
  }

  async exportFaceDxf(
    document: ProjectDocument,
    face: DxfFaceSelector,
    options: ExportUnitOptions = {}
  ): Promise<DxfExport> {
    const units = options.units ?? 'mm';
    return this.withExportBuild(document, (kernel, build) => {
      const shape = build.shapes.get(face.bodyId);
      if (!shape) {
        throw new Error(`Body ${face.bodyId} has no exact geometry.`);
      }
      const solid = collapseShape(kernel, shape);
      const { face: faceHandle } = resolveDirectEditFace(
        kernel,
        shape,
        solid,
        face
      );
      // The face resolves on the UNSCALED solid; uniform unit scaling
      // commutes with plane projection, so the extraction scales its 2D
      // output instead of copying the solid.
      const entities = faceDxfEntities(
        kernel,
        faceHandle,
        exportLengthScale(document.units, units),
        millimetresPerUnit(document.units)
      );
      return {
        text: writeDxf(entities, { units }),
        sampledCurves: sampledCurveCount(entities)
      };
    });
  }

  async exportCncLayoutDxf(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options: ExportUnitOptions & { gapMm?: number } = {}
  ): Promise<CncLayoutExport> {
    const { text, placements, refused, warnings, sampledCurves } =
      await this.exportCncLayout(
        document,
        { rowId: null, ...(bodyIds.length > 0 ? { bodyIds } : {}) },
        options
      );
    return { text, placements, refused, warnings, sampledCurves };
  }

  async exportCncLayout(
    source: ProjectDocument,
    target: ExactExportTarget,
    options: ExportUnitOptions & {
      gapMm?: number;
    } & ExactExportPlanOptions = {}
  ): Promise<PlannedCncLayoutExport> {
    const { cncLayout, cncRefusalText } = await import('./exact-cnc-layout');
    const units = options.units ?? 'mm';
    return this.withExactExportSelection(
      source,
      target,
      options,
      (selection, { rowName, document, kernel, build }) => {
        // F06: a part Assemble draws from its own row is not the body this
        // build holds, so the layout is refused by name, as STEP is.
        if (selection.refusal !== null) throw new Error(selection.refusal);
        const parts: CncLayoutPart[] = [];
        const refused: CncLayoutRefusal[] = selection.meshes.map(
          ({ bodyId, name }) => ({ bodyId, name, reason: 'mesh-reference' })
        );
        for (const bodyId of selection.bodyIds) {
          // F06 (#2464): a part drawn from its own row is laid out as that
          // row built it.
          const fromRow = selection.rowSolids?.get(bodyId);
          const solids = fromRow
            ? [...kernel.deserializeSolids(fromRow.solids)]
            : build.shapes.get(bodyId)!.solids;
          const name = bodyName(document, bodyId);
          solids.forEach((solid, index) =>
            parts.push({
              bodyId,
              name:
                solids.length > 1
                  ? `${name} (${index + 1} of ${solids.length})`
                  : name,
              solid
            })
          );
        }
        if (parts.length === 0 && refused.length === 0) {
          // #2254: bodies a failed feature holds back are why, when they are.
          throw new Error(
            selection.heldOutNote ?? 'Select at least one body to export.'
          );
        }
        // The solids are read where the build left them; uniform unit scaling
        // commutes with projection, so the 2D output is scaled instead.
        const { layout, refused: unflat } = cncLayout(kernel, parts, {
          scale: exportLengthScale(document.units, units),
          modelUnitMm: millimetresPerUnit(document.units),
          outputUnitMm: millimetresPerUnit(units),
          ...(options.gapMm !== undefined ? { gapMm: options.gapMm } : {})
        });
        refused.push(...unflat);
        if (!layout) {
          // #2254: with the bodies a failed feature holds back, which no
          // refusal above names.
          throw new Error(
            [
              `Nothing to lay out: ${refused.map(cncRefusalText).join('; ')}.`,
              selection.heldOutNote
            ]
              .filter((part) => part !== null)
              .join(' ')
          );
        }
        // A body the layout leaves out is named once, as left out: the
        // failures are read again over the bodies it holds, so none of
        // them is also said to be exported from stale geometry.
        const laid = new Set(layout.placements.map((entry) => entry.bodyId));
        const failures = selection.failuresOf?.(
          selection.bodyIds.filter((bodyId) => laid.has(bodyId))
        );
        return {
          text: writeDxf(layout.entities, { units, layers: layout.layers }),
          sampledCurves: sampledCurveCount(layout.entities),
          placements: layout.placements,
          refused,
          warnings: refused.map(cncRefusalText),
          rowName,
          ...(failures ? { failures } : {})
        };
      },
      (refusal) => {
        throw new Error(refusal);
      }
    );
  }

  /**
   * The bodies a section applies to when the caller names none: every body
   * the build produced, minus the ones a parameter hides and the ones a
   * later boolean consumed. A body consumed by a later boolean still has a
   * shape in the build — sectioning those too would draw the pre-boolean
   * blank straight through the part that replaced it.
   *
   * This is the DOCUMENT's visibility, not a viewport's. `Hide Body` and
   * `Isolate` write device-local view state that never reaches the
   * document, so a caller with a viewport must name its own bodies.
   */
  private sectionableBodyIds(
    build: ExactBuildResult,
    hidden: ReadonlySet<BodyId>
  ): BodyId[] {
    return [...build.shapes.keys()].filter(
      (bodyId) => !hidden.has(bodyId) && !build.consumed.has(bodyId)
    );
  }

  /**
   * Section every named body at one plane, per body, on the build's own
   * solids. Bodies are sectioned separately rather than fused first: a union
   * would change the geometry being measured, and the kernel refuses a
   * cross-section that falls into disjoint regions anyway.
   */
  private async sectionBuild(
    section: SectionModule,
    kernel: RemusKernel,
    build: ExactBuildResult,
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds: BodyId[] | undefined,
    options: SectionOutlineOptions = {}
  ): Promise<{
    regions: SectionOutlineRegion[];
    refusals: SectionOutlineRefusal[];
    pending: NonNullable<
      RemusKernelAdapter['pendingSectionBoundary']
    >['regions'];
  }> {
    const hidden = getParameterHiddenBodyIds(document);
    const regions: SectionOutlineRegion[] = [];
    const refusals: SectionOutlineRefusal[] = [];
    const pending: NonNullable<
      RemusKernelAdapter['pendingSectionBoundary']
    >['regions'] = [];
    const cancellation = this.historySignal(options.cancellation);
    // Tessellations of solids this build no longer holds are of geometry
    // that is gone: a rebuilt body has new handles.
    const witnessMeshes = (this.sectionWitnessMeshes ??=
      new section.SectionWitnessMeshCache());
    witnessMeshes.retain(
      kernel,
      new Set([...build.shapes.values()].flatMap((shape) => shape.solids))
    );
    const requested = bodyIds ?? this.sectionableBodyIds(build, hidden);
    for (const bodyId of requested) {
      if (hidden.has(bodyId) || build.consumed.has(bodyId)) {
        continue;
      }
      const shape = build.shapes.get(bodyId);
      if (!shape) {
        // A body the caller named that this document never built. Refused by
        // name rather than thrown: a section that loses every body it COULD
        // cut because one id was stale reports an internal diagnostic where
        // a drawing should be. It is not `plane-misses-body`, so it still
        // shuts the export.
        refusals.push({
          bodyId,
          reason: 'unknown-body',
          message: `Body ${bodyId} has no exact geometry in this model.`
        });
        continue;
      }
      for (const solid of shape.solids) {
        // Between solids, never inside one: a superseded section stops
        // here and reports nothing.
        const yielded = options.yieldControl?.();
        if (yielded) await yielded;
        throwIfBuildCancelled(cancellation);
        const outcome = section.exactSolidSection(kernel, solid, plane, {
          witnessMeshes,
          ...(options.deferBoundaryCheck ? { deferBoundaryCheck: true } : {})
        });
        if (outcome.status === 'refused') {
          refusals.push({
            bodyId,
            reason: outcome.reason,
            message: outcome.message
          });
          continue;
        }
        const deferred = outcome.boundaryProbes !== undefined;
        regions.push({
          bodyId,
          area: outcome.area,
          boundary: outcome.boundary,
          loops: outcome.loops,
          positions: outcome.positions,
          indices: outcome.indices,
          ...(deferred ? { boundaryPending: true as const } : {})
        });
        pending.push({
          bodyId,
          solid,
          faces: Array.from(kernel.getSolidFaces(solid)).join(','),
          boundary: outcome.boundaryProbes ?? outcome.boundary
        });
      }
    }
    throwIfBuildCancelled(cancellation);
    return { regions, refusals, pending };
  }

  async sectionOutline(
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds?: BodyId[],
    options: SectionOutlineOptions = {}
  ): Promise<SectionOutlineReport> {
    throwIfBuildCancelled(options.cancellation);
    const section = await loadSectionModule();
    throwIfBuildCancelled(options.cancellation);
    const run: ExportBuildRun = {
      ...(options.cancellation ? { cancellation: options.cancellation } : {}),
      ...(options.yieldControl ? { yieldControl: options.yieldControl } : {})
    };
    return this.withExportBuild(
      document,
      async (kernel, build) => {
        const { regions, refusals, pending } = await this.sectionBuild(
          section,
          kernel,
          build,
          document,
          plane,
          bodyIds,
          options
        );
        if (!options.deferBoundaryCheck) {
          return { plane, regions, refusals };
        }
        // A newer deferred section replaces the older one's pending check.
        this.pendingSectionBoundary = null;
        // The check that follows runs on the NEXT build of this document,
        // which holds only the solids the last retained checkpoint holds:
        // the rest (past a source still to come, past the checkpoints) are
        // retired with this job's scratch and rebuilt under new handles.
        // Their probes are measured now, against the solid they were taken
        // from, so the verdict is the immediate one whatever comes next.
        const retained = this.checkpointedSolids();
        const between = this.boundaryCheckpoint(
          this.historySignal(options.cancellation),
          options.yieldControl
        );
        for (const [index, entry] of pending.entries()) {
          if (typeof entry.boundary === 'string') continue;
          if (retained.has(entry.solid)) continue;
          const verdict = await section.sectionBoundaryVerdictCooperatively(
            kernel,
            entry.solid,
            entry.boundary,
            between
          );
          entry.boundary = verdict;
          const { boundaryPending: _settled, ...region } = regions[index]!;
          regions[index] = { ...region, boundary: verdict };
        }
        if (!regions.some((region) => region.boundaryPending)) {
          return { plane, regions, refusals };
        }
        this.sectionBoundarySerial += 1;
        const token = `section-boundary:${this.sectionBoundarySerial}`;
        this.pendingSectionBoundary = {
          token,
          kernel,
          document,
          // Set by this job's build, which has just completed.
          environment: this.lastBuildEnvironment ?? {
            inputs: token,
            build: token
          },
          regions: pending
        };
        return { plane, regions, refusals, boundaryCheck: { token } };
      },
      undefined,
      run
    );
  }

  /**
   * The solids the last retained checkpoint holds: those an operation's
   * scratch retirement (`retireOperationScratch`) leaves alive, under the
   * same handles, for the next build of an unchanged document.
   */
  private checkpointedSolids(): Set<number> {
    const last = this.historyCheckpoints.at(-1);
    return new Set(
      last
        ? [...last.snapshot.shapes.values()].flatMap((shape) => shape.solids)
        : []
    );
  }

  /**
   * Before a build recycles the history kernel (its replay budget spent,
   * its arena worn out), whichever job's build that is: the pending
   * section's probes are measured on the solids they were taken from, which
   * this kernel still holds under the same handles, so the slot carries
   * every verdict past the recycle. Only for a build of the model the
   * section was cut from: an edit's recycle does not measure a cut the edit
   * made stale. A withdrawn build stops between probes, before anything is
   * recycled, and keeps what it settled. Whatever is left unsettled goes
   * with the kernel.
   */
  private async settleSectionBoundaryBeforeRecycle(
    document: ProjectDocument,
    environmentInputs: string,
    cancellation: BuildCancellationSignal | undefined,
    yieldControl: (() => Promise<void> | void) | undefined
  ): Promise<void> {
    const held = this.pendingSectionBoundary;
    const kernel = this.historyKernel;
    if (
      !held ||
      !kernel ||
      held.kernel !== kernel ||
      settledBoundaries(held.regions) ||
      modelContentHash(held.document) !== modelContentHash(document) ||
      // A source that arrived or went, or a face that loaded, since the
      // cut: the model builds otherwise and the cut is stale.
      held.environment.inputs !== environmentInputs
    )
      return;
    const { sectionBoundaryVerdictCooperatively } = await loadSectionModule();
    const between = this.boundaryCheckpoint(cancellation, yieldControl);
    for (const region of held.regions) {
      const probes = region.boundary;
      if (typeof probes === 'string') continue;
      // The probes are points of this very solid's section: never measured
      // against another, or against one a restore retired.
      try {
        kernel.boundingBox(region.solid);
        if (
          Array.from(kernel.getSolidFaces(region.solid)).join(',') !==
          region.faces
        )
          return;
      } catch {
        return;
      }
      region.boundary = await sectionBoundaryVerdictCooperatively(
        kernel,
        region.solid,
        probes,
        between
      );
    }
  }

  /** Between two boundary probes: a turn for the caller, then its cancel. */
  private boundaryCheckpoint(
    cancellation: BuildCancellationSignal | undefined,
    yieldControl: (() => Promise<void> | void) | undefined
  ): () => Promise<void> | void {
    return () => {
      const yielded = yieldControl?.();
      if (!yielded) return throwIfBuildCancelled(cancellation);
      return yielded.then(() => throwIfBuildCancelled(cancellation));
    };
  }

  async checkSectionBoundary(
    document: ProjectDocument,
    token: string,
    options: {
      cancellation?: BuildCancellationSignal;
      yieldControl?: () => Promise<void> | void;
    } = {}
  ): Promise<SectionBoundaryReport> {
    throwIfBuildCancelled(options.cancellation);
    if (this.pendingSectionBoundary?.token !== token) return null;
    const { sectionBoundaryVerdictCooperatively } = await loadSectionModule();
    throwIfBuildCancelled(options.cancellation);
    const run: ExportBuildRun = {
      ...(options.cancellation ? { cancellation: options.cancellation } : {}),
      ...(options.yieldControl ? { yieldControl: options.yieldControl } : {})
    };
    return this.withExportBuild(
      document,
      async (kernel, build) => {
        const pending = this.pendingSectionBoundary;
        if (pending?.token !== token) return null;
        // A build that read anything else than the cut's did (a source that
        // arrived or went, a face that loaded) is not the model it was cut
        // from, even where it still holds the very solids.
        if (pending.environment.build !== this.lastBuildEnvironment?.build) {
          this.pendingSectionBoundary = null;
          return null;
        }
        // The probes are points of THESE solids' sections: the verdict holds
        // only while the build still holds the very same solids, in the same
        // kernel, with the same faces. A region settled when it was cut
        // measures nothing here, so its solid need not be held.
        if (pending.kernel !== kernel) {
          this.pendingSectionBoundary = null;
          // Recycled since the cut, which measured every probe first: those
          // verdicts stand while the model is the one it was cut from (its
          // build environment is, above).
          const settled = settledBoundaries(pending.regions);
          return settled &&
            modelContentHash(pending.document) === modelContentHash(document)
            ? settled
            : null;
        }
        for (const region of pending.regions) {
          if (typeof region.boundary === 'string') continue;
          const shape = build.shapes.get(region.bodyId);
          if (
            !shape?.solids.includes(region.solid) ||
            Array.from(kernel.getSolidFaces(region.solid)).join(',') !==
              region.faces
          ) {
            this.pendingSectionBoundary = null;
            return null;
          }
        }
        // Between probes the caller reads its messages — a newer cut, an
        // edit — and a withdrawn check stops there. It stays pending until
        // it is settled or superseded, so a check stopped only by this
        // job's end (never by its own withdrawal) is not lost.
        const between = this.boundaryCheckpoint(
          this.historySignal(options.cancellation),
          options.yieldControl
        );
        const boundaries: SectionBoundaryFidelity[] = [];
        for (const region of pending.regions) {
          boundaries.push(
            typeof region.boundary === 'string'
              ? region.boundary
              : await sectionBoundaryVerdictCooperatively(
                  kernel,
                  region.solid,
                  region.boundary,
                  between
                )
          );
        }
        if (this.pendingSectionBoundary === pending) {
          this.pendingSectionBoundary = null;
        }
        return boundaries;
      },
      undefined,
      run
    );
  }

  async exportSectionDxf(
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds?: BodyId[],
    options: ExportUnitOptions = {}
  ): Promise<DxfExport> {
    const units = options.units ?? 'mm';
    const section = await loadSectionModule();
    return this.withExportBuild(document, (kernel, build) => {
      const hidden = getParameterHiddenBodyIds(document);
      const requested = bodyIds ?? this.sectionableBodyIds(build, hidden);
      const faces: number[] = [];
      const witnessMeshes = (this.sectionWitnessMeshes ??=
        new section.SectionWitnessMeshCache());
      let cut = 0;
      for (const bodyId of requested) {
        if (hidden.has(bodyId) || build.consumed.has(bodyId)) {
          continue;
        }
        const shape = build.shapes.get(bodyId);
        if (!shape) {
          // `sectionOutline` reports this as an `unknown-body` refusal and
          // draws the rest; a DRAWING may not quietly lose a named body, so
          // the export fails closed exactly as it does for any other refusal
          // that is not the plane simply missing. The rail's export gate is
          // shut in this state, so reaching here means a caller bypassed it.
          throw new Error(
            `Body ${bodyId} has no exact geometry in this model.`
          );
        }
        for (const solid of shape.solids) {
          // Only the faces are wanted: each edge is written as the kernel
          // holds it, whatever a check of the boundary would say.
          const outcome = section.exactSolidSection(kernel, solid, plane, {
            skipBoundaryCheck: true,
            witnessMeshes
          });
          if (outcome.status === 'ok') {
            faces.push(...outcome.faces);
            cut += 1;
            continue;
          }
          // A plane that simply misses one body of several is not an error;
          // any other refusal would silently drop material from the drawing.
          if (outcome.reason !== 'plane-misses-body') {
            throw new Error(outcome.message);
          }
        }
      }
      if (cut === 0) {
        throw new Error('The section plane does not cut any body.');
      }
      // The section reads the UNSCALED build solids; uniform unit scaling
      // commutes with plane projection, so the 2D output is scaled instead.
      const entities = section.sectionDxfEntities(
        kernel,
        faces,
        plane,
        exportLengthScale(document.units, units),
        millimetresPerUnit(document.units)
      );
      return {
        text: writeDxf(entities, { units }),
        sampledCurves: sampledCurveCount(entities)
      };
    });
  }

  async exportSketchDxf(
    document: ProjectDocument,
    sketchId: SketchId,
    options: ExportUnitOptions = {}
  ): Promise<string> {
    const units = options.units ?? 'mm';
    return this.exportSketchEntities(
      document,
      sketchId,
      exportLengthScale(document.units, units),
      (entities) => writeDxf(entities, { units }),
      'The DXF writer could not assemble the document.'
    );
  }

  async exportSketchSvg(
    document: ProjectDocument,
    sketchId: SketchId,
    options: { transparent?: boolean } = {}
  ): Promise<string> {
    const name = findSketch(document, sketchId)?.name;
    // Scale 1: SVG keeps the document's own units, stated by its width/height.
    return this.exportSketchEntities(
      document,
      sketchId,
      1,
      (entities) =>
        writeSketchSvg(entities, {
          units: document.units,
          ...(name ? { title: name } : {}),
          ...(options.transparent === false ? { transparent: false } : {})
        }),
      'The SVG writer could not assemble the document.'
    );
  }

  /**
   * One saved sketch lowered to exact 2D entities at `scale` per document
   * unit, then handed to a format writer. Shared by the DXF and SVG exports
   * so both refuse the same sketches by the same names.
   */
  private async exportSketchEntities(
    document: ProjectDocument,
    sketchId: SketchId,
    scale: number,
    write: (entities: DxfEntity[]) => string,
    writerFailure: string
  ): Promise<string> {
    const sketch = findSketch(document, sketchId);
    if (!sketch) {
      throw new SketchDxfExportError(
        'sketch-not-found',
        `Sketch ${sketchId} is not in this document.`
      );
    }
    const { scope, errors } = getParameterScope(document);
    if (errors.length > 0) {
      throw new SketchDxfExportError(
        'parameters-invalid',
        `Parameters failed to evaluate: ${errors.join('; ')}`
      );
    }
    try {
      return await this.withExportBuild(document, (_kernel, build) => {
        assertSketchProjectionsValid(build, sketchId);
        // The sketch feature resolves this same basis at its history position
        // during the build — canonical offsets, arbitrary frames, and
        // face-attached lineage alike — so reading it here is exact without a
        // second resolution pass. It is still validated before anything emits.
        const basis = build.sketchBases.get(sketchId);
        if (!basis) {
          throw new SketchDxfExportError(
            'stale-plane-attachment',
            `Sketch "${sketch.name}" has no plane resolved at its history position; its attachment cannot be placed exactly.`
          );
        }
        const outcome = sketchDxfEntities({
          objects: sketch.objectIds.map((id) => {
            const node = document.nodes[id];
            return {
              id,
              data:
                build.sketchObjectOverrides?.get(id) ??
                (node?.kind === 'sketch-object' ? node.data : undefined)
            };
          }),
          scope,
          basis,
          documentUnits: document.units,
          millimeterScale: scale
        });
        if (outcome.status === 'refused') {
          throw new SketchDxfExportError(outcome.reason, outcome.message);
        }
        try {
          return write(outcome.entities);
        } catch (error) {
          throw new SketchDxfExportError(
            'writer-refused',
            error instanceof Error ? error.message : writerFailure
          );
        }
      });
    } catch (error) {
      if (error instanceof SketchDxfExportError) {
        throw error;
      }
      // A face-attached sketch resolves its plane through history-position
      // face lineage inside the build, so a build failure on such a sketch is
      // dominated by attachment resolution: missing, deleted, ambiguous, or
      // non-planar. The original text is kept, so nothing is hidden by the
      // stable reason.
      if (sketch.planeRef.type === 'face') {
        throw new SketchDxfExportError(
          'stale-plane-attachment',
          `Sketch "${sketch.name}" cannot attach to its face exactly (${error instanceof Error ? error.message : 'face lineage failed'}).`
        );
      }
      throw error;
    }
  }

  /** Keep reference facets out of B-rep writers, including mixed selections. */
  private referenceExportMeshes(
    kernel: RemusKernel,
    build: ExactBuildResult,
    document: ProjectDocument,
    bodyIds: BodyId[],
    units: UnitSystem,
    deflection: number,
    angular: number | null = null,
    /** F06 (#2464): bodies written from their own row's solids. */
    rowSolids: ReadonlyMap<BodyId, RowWrittenBody> = NO_ROW_SOLIDS
  ): StlExportMesh[] | null {
    const hidden = getParameterHiddenBodyIds(document);
    const selected = bodyIds.filter(
      (id) => rowSolids.has(id) || (!hidden.has(id) && !build.consumed.has(id))
    );
    if (
      !selected.some(
        (id) => !rowSolids.has(id) && build.shapes.get(id)?.referenceMesh
      )
    )
      return null;
    const scale = exportLengthScale(document.units, units);
    // AS04: every part where the assembly solved it, as the solids are.
    const placements = bakedExportPlacements(
      document,
      selected.map((bodyId) => ({ bodyId })),
      scale,
      build,
      rowSolids
    );
    const placed = (id: BodyId, vertices: Float64Array) => {
      const placement = placements.get(id);
      return placement ? transformedPoints(vertices, placement) : vertices;
    };
    const isReference = (id: BodyId) =>
      !rowSolids.has(id) && !!build.shapes.get(id)?.referenceMesh;
    for (const id of selected)
      if (!rowSolids.has(id) && !build.shapes.has(id))
        throw new Error(`Body ${id} has no geometry to export.`);
    // #2926: the solids scaled and posed first, as every other mesh export
    // writes them, then tessellated: the float32 mesh is narrowed once, in
    // the file's own space. Tessellating in the document's space and placing
    // after narrowed a far part before moving it (a face at x = 16,777,217
    // mm moved by -16,777,216 mm was written at 0, not 1).
    const solidBodies = selected.filter(
      (id) =>
        !isReference(id) &&
        (rowSolids.has(id) || build.shapes.get(id)!.solids.length > 0)
    );
    const posed = new Map(
      (solidBodies.length > 0
        ? this.exportBodySolidsFor(
            kernel,
            build,
            document,
            solidBodies,
            units,
            true,
            rowSolids
          )
        : []
      ).map(({ bodyId, solids }) => [bodyId, solids])
    );
    return selected.flatMap((id) => {
      const reference = isReference(id)
        ? build.shapes.get(id)!.referenceMesh
        : undefined;
      if (reference) {
        return [
          {
            name: id,
            vertices: placed(
              id,
              reference.vertices.map((value) => value * scale)
            ),
            indices: reference.indices
          }
        ];
      }
      return (posed.get(id) ?? []).map((solid) => {
        const mesh = kernel.tessellateSolidGroupedBinary(
          solid,
          deflection,
          angular ?? undefined
        );
        try {
          return {
            name: id,
            vertices: Float64Array.from(mesh.positions),
            indices: mesh.indices.slice()
          };
        } finally {
          mesh.free();
        }
      });
    });
  }

  async exportStl(
    document: ProjectDocument,
    requested: BodyId[],
    deflection: number = STL_EXPORT_DEFLECTION,
    options: MeshExportTolerances &
      MeshRowOverrideOptions &
      MeshExportFailureOptions = {}
  ): Promise<string> {
    // #2825: a failure reader reads each pinned row's build report.
    const rows = await this.assemblyExportRows(
      document,
      requested,
      undefined,
      options.failures !== undefined
    );
    const units = options.units ?? 'mm';
    const angular = explicitAngularTolerance(options.angularTolerance);
    // The deflection is physical millimetres; the solids are in `units`.
    const unitDeflection = deflection / millimetresPerUnit(units);
    const io = await loadRemusTranslators();
    const records = await substitutionRecords(options.activeRowFor);
    return this.withExportBuild(document, (kernel, build) => {
      const { bodyIds, rowSolids, substitutions, scope } = meshExportBodies(
        document,
        build,
        rows,
        requested,
        rowOverrideSet(options.activeRowFor),
        options.failures
      );
      // #2463: STL keeps no record a reader reads, so nothing may stand in.
      if (records && substitutions.length > 0)
        throw new Error(records.unrecordedSubstitutionRefusal('stl-ascii'));
      if (scope) options.onScope?.(scope);
      const referenceMeshes = this.referenceExportMeshes(
        kernel,
        build,
        document,
        bodyIds,
        units,
        unitDeflection,
        angular,
        rowSolids
      );
      if (referenceMeshes)
        return writeAsciiStl(document.name, referenceMeshes, {
          preserveDegenerate: true
        });
      // No mesh format carries an assembly: each part is written posed.
      const scaled = this.exportSolidsFor(
        kernel,
        build,
        document,
        bodyIds,
        units,
        true,
        rowSolids
      );
      const exportSolids =
        angular === null
          ? scaled
          : this.angularExportSolids(
              kernel,
              io,
              scaled,
              unitDeflection,
              angular
            );
      if (exportSolids.length === 1) {
        return decodeText(
          io.exportStlAscii(
            kernel.serializeSolids(new Uint32Array(exportSolids)),
            unitDeflection
          )
        );
      }
      // Several consumers stop at the first `solid` block, so a multi-body
      // export must be one block containing every body's facets.
      const meshes = exportSolids.map((solid, index) => {
        const mesh = kernel.tessellateSolidGroupedBinary(solid, unitDeflection);
        try {
          return {
            name: `body_${index + 1}`,
            vertices: Array.from(mesh.positions),
            indices: Array.from(mesh.indices)
          };
        } finally {
          mesh.free();
        }
      });
      return writeAsciiStl(document.name, meshes);
    });
  }

  async exportMesh(
    document: ProjectDocument,
    requested: BodyId[],
    options: {
      format: MeshExportFormat;
      deflection: number;
      /**
       * I04, OBJ only: write the body colours as a material library too, and
       * return a ZIP holding `<stem>.obj` and `<stem>.mtl`.
       */
      objMaterials?: { stem: string };
    } & MeshExportTolerances &
      MeshRowOverrideOptions &
      MeshExportFailureOptions
  ): Promise<Uint8Array<ArrayBuffer>> {
    const { format, deflection } = options;
    if (!Number.isFinite(deflection) || deflection <= 0) {
      throw new Error('Mesh export deflection must be a positive number.');
    }
    // glTF defines metres, which the root node states over a millimetre
    // tessellation (glb-scene.ts); no other unit can be written into it.
    const units = format === 'glb' ? 'mm' : (options.units ?? 'mm');
    const angular = explicitAngularTolerance(options.angularTolerance);
    if (format === 'stl-ascii') {
      return new TextEncoder().encode(
        await this.exportStl(document, requested, deflection, {
          units,
          ...(angular === null ? {} : { angularTolerance: angular }),
          ...(options.activeRowFor
            ? { activeRowFor: options.activeRowFor }
            : {}),
          ...(options.failures
            ? {
                failures: options.failures,
                ...(options.onScope ? { onScope: options.onScope } : {})
              }
            : {})
        })
      );
    }
    // #2825: a failure reader reads each pinned row's build report.
    const rows = await this.assemblyExportRows(
      document,
      requested,
      undefined,
      options.failures !== undefined
    );
    const unitDeflection = deflection / millimetresPerUnit(units);
    const io = await loadRemusTranslators();
    const records = await substitutionRecords(options.activeRowFor);
    return this.withExportBuild(document, (kernel, build) => {
      const { bodyIds, rowSolids, substitutions, scope } = meshExportBodies(
        document,
        build,
        rows,
        requested,
        rowOverrideSet(options.activeRowFor),
        options.failures
      );
      // #2463: only 3MF records the parts written using the active
      // configuration (its metadata); no other mesh format may hold one.
      if (records && substitutions.length > 0 && format !== '3mf')
        throw new Error(records.unrecordedSubstitutionRefusal(format));
      if (substitutions.length > 0) options.onSubstituted?.(substitutions);
      if (scope) options.onScope?.(scope);
      const meshes =
        format === 'stl-binary'
          ? this.referenceExportMeshes(
              kernel,
              build,
              document,
              bodyIds,
              units,
              unitDeflection,
              angular,
              rowSolids
            )
          : null;
      if (meshes && format === 'stl-binary') return writeBinaryStl(meshes);
      // No mesh format carries an assembly: each part is written posed.
      const scaled = this.exportBodySolidsFor(
        kernel,
        build,
        document,
        bodyIds,
        units,
        true,
        rowSolids
      );
      // Re-meshed per body, so each solid still knows the body it labels.
      const grouped =
        angular === null
          ? scaled
          : scaled.map(({ bodyId, solids }) => ({
              bodyId,
              solids: this.angularExportSolids(
                kernel,
                io,
                solids,
                unitDeflection,
                angular
              )
            }));
      // I04: glTF and OBJ carry each body as its own named, coloured object,
      // so they are written body by body and merged.
      if (format === 'glb' || format === 'obj') {
        const labels = exportSolidLabels(
          document,
          grouped.map(({ bodyId }) => ({ bodyId, solids: [0] })),
          rowSolids
        );
        const parts = grouped.map(({ solids }, index) => {
          const document = kernel.serializeSolids(new Uint32Array(solids));
          return {
            bytes:
              format === 'glb'
                ? io.exportGlb(document, unitDeflection)
                : io.exportObj(document, unitDeflection),
            name: labels[index]!.name,
            color: labels[index]!.color
          };
        });
        if (format === 'glb') return orientGlbForGltf(mergeGlbBodies(parts));
        const stem = options.objMaterials?.stem;
        const merged = mergeObjBodies(
          parts.map((part) => ({ ...part, text: decodeText(part.bytes) })),
          stem ? `${stem}.mtl` : ''
        );
        const encoder = new TextEncoder();
        if (!stem) {
          // Without its library a material names nothing: names only.
          return encoder.encode(
            merged.obj.replace(/^(mtllib|usemtl) .*\n/gm, '')
          );
        }
        return zipSync({
          [`${stem}.obj`]: encoder.encode(merged.obj),
          [`${stem}.mtl`]: encoder.encode(merged.mtl)
        });
      }
      const exportSolids = grouped.flatMap(({ solids }) => solids);
      const bodies = kernel.serializeSolids(new Uint32Array(exportSolids));
      // Every writer takes the whole arena document: bodies stay distinct
      // objects in the 3MF package and merge into one facet stream for the
      // mesh formats — the shapes their consumers expect. wasm-bindgen
      // copies the Vec<u8> into a fresh, never-shared buffer, so the
      // narrowing holds.
      const bytes =
        format === '3mf'
          ? io.export3mf(bodies, unitDeflection)
          : format === 'ply'
            ? io.exportPly(bodies, unitDeflection)
            : io.exportStl(bodies, unitDeflection);
      // 3MF objects carry their body's name and display colour.
      return format === '3mf'
        ? sanitizeThreeMf(bytes, (model) =>
            records
              ? records.recordThreeMfRowSubstitution(
                  labelThreeMfObjects(
                    declareThreeMfUnit(sanitizeThreeMfModel(model), units),
                    exportSolidLabels(document, grouped, rowSolids)
                  ),
                  records.rowSubstitutionLines(substitutions)
                )
              : labelThreeMfObjects(
                  declareThreeMfUnit(sanitizeThreeMfModel(model), units),
                  exportSolidLabels(document, grouped, rowSolids)
                )
          )
        : format === 'stl-binary'
          ? sanitizeBinaryStl(bytes)
          : sanitizeBinaryPly(bytes);
    });
  }

  drawingTessellation(
    document: ProjectDocument,
    bodyIds: BodyId[]
  ): Promise<Record<BodyId, DrawingBodyTessellation>> {
    // Projection reads geometry, not boolean evolution metadata. Match the
    // idle viewport's demand so opening Draw does not upgrade its build to
    // eager probes (and replay an expensive imported model).
    return this.withExportBuild(
      document,
      (kernel, build) => {
        const hidden = getParameterHiddenBodyIds(document);
        const result: Record<BodyId, DrawingBodyTessellation> = {};
        // One budget for the whole request: many modest bodies add up too.
        const budget = { remainingBytes: MAX_DRAWING_TESSELLATION_BYTES };
        for (const bodyId of bodyIds) {
          const shape = build.shapes.get(bodyId);
          if (!shape || hidden.has(bodyId) || build.consumed.has(bodyId))
            throw new Error(`Body ${bodyId} has no exact geometry to draw.`);
          result[bodyId] = drawingTessellationOfShape(kernel, shape, budget);
        }
        return result;
      },
      []
    );
  }

  async surfaceAnalysis(
    document: ProjectDocument,
    bodyIds: BodyId[],
    request: SurfaceAnalysisRequest
  ): Promise<SurfaceAnalysisReport> {
    // Loaded on an analysis's request: it imports nothing the exact chunk
    // runs, so it splits off whole and the chunk does not carry it.
    const { analyzeBodySurfaces } = await import('./exact-surface-analysis');
    return this.withExportBuild(
      document,
      (kernel, build) => {
        const hidden = getParameterHiddenBodyIds(document);
        const missing: string[] = [];
        const bodies: SurfaceAnalysisBody[] = [];
        const unsupported: SurfaceAnalysisUnsupported[] = [];
        for (const bodyId of bodyIds) {
          const shape = build.shapes.get(bodyId);
          if (
            !shape ||
            shape.solids.length === 0 ||
            hidden.has(bodyId) ||
            build.consumed.has(bodyId)
          ) {
            missing.push(bodyId);
            continue;
          }
          const body = analyzeBodySurfaces(
            kernel,
            bodyId,
            shape.solids,
            request,
            unsupported
          );
          if (body) bodies.push(body);
        }
        return { request, bodies, unsupported, missing };
      },
      []
    );
  }

  async assemblyInterference(
    document: ProjectDocument,
    operands: AssemblyInterferenceOperand[]
  ): Promise<AssemblyInterferenceReport> {
    const matrices = operands.map((operand) => rowMajorMatrix(operand.matrix));
    const rows = await this.assemblyCheckRowParts(
      document,
      new Set(operands.map((operand) => operand.componentId))
    );
    const refused = failedCheckRowError(document, rows);
    if (refused) throw refused;
    return this.withExportBuild(
      document,
      (kernel, build, state) => {
        const copies: number[] = [];
        try {
          const resolved = assemblyCheckSolids(
            kernel,
            build,
            document,
            operands,
            rows,
            copies
          );
          const posed: PairwiseClashOperand<string>[] = [];
          operands.forEach((operand, index) => {
            const unknown = resolved.unknown.get(operand.componentId);
            if (unknown) {
              posed.push({ id: operand.componentId, unknown });
              return;
            }
            const source = resolved.solids.get(operand.componentId);
            if (!source) return;
            const solids = source.map((solid) => {
              const copy = kernel.copyAndTransformSolid(
                solid,
                matrices[index]!
              );
              copies.push(copy);
              return copy;
            });
            posed.push({ id: operand.componentId, solids });
          });
          return {
            pairs: pairwiseBodyClash(kernel, posed),
            missing: resolved.missing,
            ...(Object.keys(resolved.configurations).length > 0
              ? { configurations: resolved.configurations }
              : {}),
            ...checkedBuildsState(state, rows)
          };
        } finally {
          for (const copy of copies) {
            try {
              kernel.deleteSolid(copy);
            } catch {
              // The checkpoint restore after this job releases it anyway.
            }
          }
        }
      },
      []
    );
  }

  async assemblyInterferenceSweep(
    document: ProjectDocument,
    components: AssemblySweepComponent[],
    positions: AssemblySweepPosition[],
    sweep?: string
  ): Promise<AssemblySweepWorkerReport> {
    // Checked before the build: a malformed pose refuses the whole sweep.
    const posesAt = positions.map((position) =>
      Object.fromEntries(
        Object.entries(position.matrices).map(([id, matrix]) => [
          id,
          rowMajorMatrix(matrix)
        ])
      )
    );
    const rows = await this.assemblySweepRowParts(
      document,
      new Set(components.map((component) => component.componentId)),
      sweep
    );
    const refused = failedCheckRowError(document, rows);
    if (refused) throw refused;
    return this.withExportBuild(
      document,
      (kernel, build, state) => {
        const restored: number[] = [];
        try {
          const resolved = assemblyCheckSolids(
            kernel,
            build,
            document,
            components,
            rows,
            restored
          );
          const results = positions.map((position, index) => {
            const copies: number[] = [];
            try {
              const posed = new Map<string, number[]>();
              const poseOf = (id: string): number[] | null => {
                const existing = posed.get(id);
                if (existing) return existing;
                const solids = resolved.solids.get(id);
                const matrix = posesAt[index]![id];
                if (!solids || !matrix) return null;
                const placed = solids.map((solid) => {
                  const copy = kernel.copyAndTransformSolid(solid, matrix);
                  copies.push(copy);
                  return copy;
                });
                posed.set(id, placed);
                return placed;
              };
              const pairs: AssemblyInterferenceReport['pairs'] = [];
              for (const [a, b] of position.pairs) {
                // A part whose row could not be built decides no pair.
                const unknown =
                  resolved.unknown.get(a) ?? resolved.unknown.get(b);
                if (unknown) {
                  pairs.push({ a, b, verdict: unknown });
                  continue;
                }
                const solidsA = poseOf(a);
                const solidsB = poseOf(b);
                if (!solidsA || !solidsB) continue;
                pairs.push({
                  a,
                  b,
                  verdict: exactBodyClash(kernel, solidsA, solidsB)
                });
              }
              return { at: position.at, pairs };
            } finally {
              for (const copy of copies) {
                try {
                  kernel.deleteSolid(copy);
                } catch {
                  // The checkpoint restore after this job releases it anyway.
                }
              }
            }
          });
          const leftOut = components
            .map((component) => component.componentId)
            .filter((componentId) => rows.get(componentId)?.leftOut);
          return {
            positions: results,
            missing: resolved.missing,
            ...(Object.keys(resolved.configurations).length > 0
              ? { configurations: resolved.configurations }
              : {}),
            ...checkedBuildsState(state, rows),
            ...(leftOut.length > 0 ? { leftOut } : {})
          };
        } finally {
          for (const solid of restored) {
            try {
              kernel.deleteSolid(solid);
            } catch {
              // The checkpoint restore after this job releases it anyway.
            }
          }
        }
      },
      []
    );
  }

  drawingSection(
    document: ProjectDocument,
    bodyIds: BodyId[],
    plane: DrawingSectionPlane
  ): Promise<Record<BodyId, DrawingSectionBody>> {
    return this.withExportBuild(
      document,
      (kernel, build) => {
        const hidden = getParameterHiddenBodyIds(document);
        const result: Record<BodyId, DrawingSectionBody> = {};
        const budget = { remainingBytes: MAX_DRAWING_TESSELLATION_BYTES };
        let cut = false;
        for (const bodyId of bodyIds) {
          const shape = build.shapes.get(bodyId);
          if (!shape || hidden.has(bodyId) || build.consumed.has(bodyId))
            throw new Error(`Body ${bodyId} has no exact geometry to draw.`);
          const body = drawingSectionOfShape(kernel, shape, plane, budget);
          if (body?.cut) cut = true;
          result[bodyId] = body
            ? {
                vertices: body.vertices,
                indices: body.indices,
                faces: body.faces,
                edges: body.edges,
                ...(body.edgeCurves ? { edgeCurves: body.edgeCurves } : {}),
                cutFaces: body.cutFaces,
                edgeTopology: body.edgeTopology,
                ...(body.approximate ? { approximate: body.approximate } : {}),
                ...(body.crossed ? { crossed: true as const } : {})
              }
            : {
                vertices: new Float32Array(),
                indices: new Uint32Array(),
                faces: [],
                edges: [],
                cutFaces: [],
                edgeTopology: []
              };
        }
        if (!cut) throw new DrawingSectionMissError();
        return result;
      },
      []
    );
  }

  async meshQuality(
    document: ProjectDocument,
    requested: BodyId[],
    deflection: number,
    /**
     * #2498, #2860: the export's request as the mesh writers take it, so
     * the check measures the bodies its files write, or refuses as it does.
     */
    tolerances: MeshQualityOptions = {}
  ): Promise<MeshQualityReport> {
    if (!Number.isFinite(deflection) || deflection <= 0) {
      throw new Error('Mesh quality deflection must be a positive number.');
    }
    const angular = explicitAngularTolerance(tolerances.angularTolerance);
    const units = tolerances.units ?? 'mm';
    // The writers' space: the export unit, at the deflection that is
    // `deflection` millimetres there.
    const unitMm = millimetresPerUnit(units);
    const unitDeflection = deflection / unitMm;
    // #2860: what the export refuses is the check's answer, marked as the
    // export's refusal (`exportRefusal`) rather than a check that failed.
    const refused = (error: unknown): never => {
      if (error instanceof Error && !isBuildCancelled(error))
        Object.assign(error, { exportRefusal: true });
      throw error;
    };
    const rows = await this.assemblyExportRows(
      document,
      requested,
      undefined,
      tolerances.failures !== undefined
    ).catch(refused);
    const records = await substitutionRecords(tolerances.activeRowFor);
    // #2858: loaded on a check's request, so the exact chunk does not carry
    // the writers' precision rules.
    const written = await import('./mesh-written-precision');
    // #2946: with an angle, the check runs the writers' own rebuild.
    const io = angular === null ? null : await loadRemusTranslators();
    return this.withExportBuild(document, (kernel, build) => {
      // #2498: the bodies the mesh writers write, each as they write it:
      // from its part's own row, scaled into the export unit and placed
      // where the assembly solved it (`exportBodySolidsFor`, posed), so the
      // check measures the file's facets rather than the unplaced part.
      // #2860: of each file the export writes (one per body, `perBody`),
      // with the parts the user chose to substitute and nothing else: a
      // file the export refuses refuses the check, as does a substitution
      // a format cannot record (`exportMesh`, `exportStl`).
      const listed: BodyId[] = [];
      const rowSolids: Map<BodyId, RowWrittenBody> & RowSolids = new Map();
      // #2858: the bodies of the file each body is written in.
      const fileOf = new Map<BodyId, BodyId[]>();
      try {
        for (const file of tolerances.perBody
          ? requested.map((bodyId) => [bodyId])
          : [requested]) {
          const selection = meshExportBodies(
            document,
            build,
            rows,
            file,
            rowOverrideSet(tolerances.activeRowFor),
            tolerances.failures
          );
          const unrecorded = tolerances.formats?.find(
            (format) => format !== '3mf'
          );
          if (records && selection.substitutions.length > 0 && unrecorded)
            throw new Error(records.unrecordedSubstitutionRefusal(unrecorded));
          for (const bodyId of selection.bodyIds) {
            if (!listed.includes(bodyId)) listed.push(bodyId);
            fileOf.set(bodyId, selection.bodyIds);
          }
          for (const [bodyId, solid] of selection.rowSolids)
            rowSolids.set(bodyId, solid);
          // The same for every file: the rows are the export's.
          rowSolids.pinned = selection.rowSolids.pinned;
        }
      } catch (error) {
        refused(error);
      }
      const hidden = getParameterHiddenBodyIds(document);
      const bodyIds = listed.filter(
        (id) =>
          rowSolids.has(id) || (!hidden.has(id) && !build.consumed.has(id))
      );
      if (bodyIds.length === 0) {
        throw new Error('Select at least one body to export.');
      }
      for (const bodyId of bodyIds) {
        if (!rowSolids.has(bodyId) && !build.shapes.has(bodyId)) {
          throw new Error(`Body ${bodyId} has no exact geometry.`);
        }
      }
      // A mesh reference has no solid to measure, and a body with no solids
      // nothing to print: both stay a failed check, as before.
      const solidBodies = bodyIds.filter((bodyId) => {
        if (rowSolids.has(bodyId)) return true;
        const shape = build.shapes.get(bodyId)!;
        return !shape.referenceMesh && shape.solids.length > 0;
      });
      // The writers' own preparation: what it refuses (shared-source
      // instances, a placement it cannot bake) the export refuses too.
      let prepared: { bodyId: BodyId; solids: number[] }[] = [];
      try {
        if (solidBodies.length > 0)
          prepared = this.exportBodySolidsFor(
            kernel,
            build,
            document,
            solidBodies,
            units,
            true,
            rowSolids
          );
      } catch (error) {
        refused(error);
      }
      const posed = new Map(
        prepared.map(({ bodyId, solids }) => [bodyId, solids])
      );
      // #2858, #2926: the mesh each selected format writes for a body (how
      // it meshes, the precision it stores, the triangles it keeps), from
      // the file it is written in. Without formats, binary STL's: float32,
      // the coarsest any writer stores.
      const formsOf = (bodyId: BodyId) => {
        const file = (fileOf.get(bodyId) ?? [bodyId]).filter((id) =>
          bodyIds.includes(id)
        );
        return written.meshWrittenForms(
          tolerances.formats,
          {
            solidCount: file.reduce(
              (sum, id) => sum + (posed.get(id)?.length ?? 0),
              0
            ),
            referenceMesh: file.some(
              (id) =>
                !rowSolids.has(id) && !!build.shapes.get(id)?.referenceMesh
            )
          },
          angular
        );
      };
      // #2926: each requested format's own figures, in request order.
      const checkedFormats = tolerances.formats ?? [];
      const perFormat = checkedFormats.map(() => ({
        maxDeviation: 0,
        triangleCount: 0,
        sampled: false
      }));
      const isStl = (format: MeshExportFormat | undefined) =>
        format === 'stl-binary' || format === 'stl-ascii';
      // #2991: what each file keeps, so a file its sanitizer would leave
      // empty refuses the check as it refuses the export.
      const tally = written.writtenFileTally(tolerances.formats);
      const bodies: BodyMeshQuality[] = bodyIds.map((bodyId) => {
        const solids = posed.get(bodyId) ?? [];
        const forms = formsOf(bodyId);
        let boundaryEdges = 0;
        let nonManifoldEdges = 0;
        // #2926: a mesh reference has no exact faces to measure, but STL
        // (the only format that takes one) writes every facet it holds.
        const reference = rowSolids.has(bodyId)
          ? undefined
          : build.shapes.get(bodyId)?.referenceMesh;
        const referenceFacets = reference
          ? Math.floor(reference.indices.length / 3)
          : 0;
        let triangleCount = isStl(checkedFormats[0] ?? 'stl-binary')
          ? referenceFacets
          : 0;
        checkedFormats.forEach((format, index) => {
          if (isStl(format)) perFormat[index]!.triangleCount += referenceFacets;
        });
        let maxDeviation = 0;
        let sampledTriangles = 0;
        let totalTriangles = 0;
        // A body with no solids has nothing to print, which is a failed
        // check, not a vacuous pass.
        let watertight = solids.length > 0;
        // #2946: with an angle, the writers are handed mesh-backed solids
        // re-made from the mesh at that angle (`angularExportSolids`).
        const rebuilds =
          angular !== null &&
          forms.some((form) => form.tessellation === 'rebuilt');
        for (const measured of solids) {
          // The writers' own rebuild: what it refuses, the export refuses.
          let rebuild: number[] | null = null;
          if (rebuilds) {
            try {
              rebuild = this.angularExportSolid(
                kernel,
                io!,
                measured,
                unitDeflection,
                angular
              );
            } catch (error) {
              refused(error);
            }
          }
          // The same tessellation, grouped by face, measured against the
          // exact faces: what the tolerance promises, checked rather than
          // assumed.
          const grouped = kernel.tessellateSolidGroupedBinary(
            measured,
            unitDeflection,
            angular
          );
          try {
            // #2946: the rebuilt solids' triangles, grouped by the exact
            // face each came from in the mesh the rebuild was made of.
            let rebuilt:
              ReturnType<typeof written.rebuiltWrittenMesh> | undefined;
            if (rebuild) {
              const source = written.groupedFloat64Mesh(kernel, measured, {
                deflection: unitDeflection,
                angular
              });
              if (!source)
                throw new Error(
                  'The mesh check could not read this tessellation at the precision the selected format writes.'
                );
              rebuilt = written.rebuiltWrittenMesh(
                kernel,
                source,
                kernel.getSolidFaces(measured).length,
                rebuild,
                unitDeflection
              );
            }
            // #2858, #2926: each selected format's own mesh, at the corners
            // it stores, worst kept: what the files promise. The triangles
            // are counted as the first format's file keeps them (its
            // writer's and sanitizer's filters), not the kernel's welded
            // count, which drops a different set. #2991: so are its edges,
            // in the same space the export tessellates (scaled into the
            // export unit and posed before the file's quantization).
            const deviation = written.measureWrittenSolid(
              kernel,
              measured,
              grouped,
              forms,
              {
                deflection: unitDeflection,
                angular,
                ...(rebuilt ? { rebuilt, rebuild: rebuild! } : {})
              }
            );
            tally.add(fileOf.get(bodyId), forms, deviation);
            boundaryEdges += deviation.boundaryEdges;
            nonManifoldEdges += deviation.nonManifoldEdges;
            watertight &&= deviation.watertight;
            triangleCount += deviation.triangleCount;
            maxDeviation = Math.max(
              maxDeviation,
              deviation.maxDeviation * unitMm
            );
            deviation.forms.forEach((form, index) => {
              const entry = perFormat[index];
              if (!entry) return;
              entry.maxDeviation = Math.max(
                entry.maxDeviation,
                form.maxDeviation * unitMm
              );
              entry.triangleCount += form.triangleCount;
              entry.sampled ||= form.sampled;
            });
            sampledTriangles += deviation.sampledTriangles;
            totalTriangles += deviation.totalTriangles;
          } finally {
            grouped.free();
          }
        }
        return {
          bodyId,
          boundaryEdges,
          nonManifoldEdges,
          watertight,
          triangleCount,
          maxDeviation,
          sampledTriangles,
          totalTriangles
        };
      });
      try {
        tally.check();
      } catch (error) {
        refused(error);
      }
      // #2367: closed bodies can still share material, which no per-body
      // watertightness sees. The exact clash query (AS04's) on every pair
      // whose boxes meet, posed where the files place them; touching and
      // unknown pairs are kept apart from overlaps, and an unknown is never
      // read as clear. A mesh reference has no exact solid to clash, so
      // each of its pairs is unknown rather than left out.
      const overlaps: BodyMeshOverlap[] = [];
      const operands: PairwiseClashOperand<BodyId>[] = bodyIds.map((bodyId) =>
        !rowSolids.has(bodyId) && build.shapes.get(bodyId)?.referenceMesh
          ? {
              id: bodyId,
              unknown: {
                kind: 'unknown',
                reason: 'mesh_reference',
                message: 'a mesh reference has no exact solid to check'
              }
            }
          : { id: bodyId, solids: posed.get(bodyId) ?? [] }
      );
      for (const { a, b, verdict } of nearPairwiseBodyClash(kernel, operands)) {
        const overlap = bodyMeshOverlap(a, b, verdict, unitMm ** 3);
        if (overlap) overlaps.push(overlap);
      }
      return {
        watertight:
          bodies.length > 0 && bodies.every((body) => body.watertight),
        bodies,
        overlaps,
        triangleCount: bodies.reduce(
          (sum, body) => sum + body.triangleCount,
          0
        ),
        maxDeviation: Math.max(0, ...bodies.map((body) => body.maxDeviation)),
        sampled: bodies.some(
          (body) => body.sampledTriangles < body.totalTriangles
        ),
        ...(tolerances.formats ? { formats: perFormat } : {})
      };
    });
  }

  // Synchronous under the hood, but async like every adapter method so the
  // worker boundary and a future off-thread solver need no signature change.
  async solveSketch(
    document: ProjectDocument,
    sketchId: SketchId,
    options: { anchor?: SketchSolveAnchor } = {}
  ): Promise<SketchSolveOutcome> {
    const sketch = findSketch(document, sketchId);
    if (!sketch) {
      throw new Error(`Sketch ${sketchId} not found.`);
    }
    const { solveDocumentSketchWithGcs } =
      await import('./gcs-sketch-document');
    const kernel = new RemusKernel();
    try {
      return solveDocumentSketchWithGcs(kernel, document, sketch, options);
    } finally {
      kernel.free();
    }
  }

  /**
   * One planar sketch edit. Synchronous under the hood like `solveSketch`,
   * and async for the same reason: the worker boundary.
   */
  async sketchPlanarOperation(
    operation: SketchPlanarOperation
  ): Promise<SketchPlanarResult> {
    // Loaded on the edit's request, as the solver is: it imports nothing the
    // exact chunk runs, so it splits off whole.
    const { runSketchPlanarOperation } = await import('./sketch-2d-ops');
    const kernel = new RemusKernel();
    try {
      return runSketchPlanarOperation(kernel, operation);
    } finally {
      kernel.free();
    }
  }

  /**
   * The pre-import probe the app shows before a user commits to an import.
   *
   * K0.6 makes it answer in every case rather than raising in some of them:
   * the caller is asking "should I offer this import at all", and a thrown
   * parse error is a worse SHAPE of answer than `{solid: false}` even when its
   * text is better. The text is not lost — it comes back as `reason`.
   *
   * `solid` and `volume` count only shells the importer would actually accept,
   * so a file whose only shell is open reports no solid and no volume instead
   * of the divergence integral over the faces it happens to have.
   */
  async inspectStep(
    data: string | ArrayBuffer,
    options: {
      /**
       * I02: read the product structure (placed occurrences, names,
       * colours). When the structure reader refuses the file, the flat
       * reader's result is returned with `structureRefusal` saying why.
       */
      structure?: boolean;
    } = {}
  ): Promise<{
    solid: boolean;
    valid: boolean;
    volume: number;
    /** Accepted indices in the original kernel import order, before rejection filtering. */
    solidIndices: number[];
    reason?: string;
    /** Present when the indices number the structure reader's solids. */
    structure?: StepStructure;
    /** Why the structure reader refused, when the flat reader stood in. */
    structureRefusal?: string;
  }> {
    await loadRemusTranslators();
    const kernel = new RemusKernel();
    try {
      const bytes =
        typeof data === 'string'
          ? new TextEncoder().encode(data)
          : new Uint8Array(data);
      let imported: ReturnType<typeof readStepForInspection>;
      try {
        imported = readStepForInspection(
          kernel,
          bytes,
          options.structure === true
        );
      } catch (error) {
        return {
          solid: false,
          valid: false,
          volume: 0,
          solidIndices: [],
          reason: error instanceof Error ? error.message : String(error)
        };
      }
      const { report, structure, structureRefusal } = imported;
      const declared = Array.from(imported.solids);
      const verdicts = declared.map((solid, index) =>
        classifyImportedSolid(diagnoseImportedSolid(kernel, solid, index + 1))
      );
      const accepted = declared.filter(
        (_, index) => verdicts[index]!.kind !== 'not-a-solid'
      );
      const rejections = verdicts.flatMap((verdict) =>
        verdict.kind === 'not-a-solid' ? [verdict.reason] : []
      );
      return {
        ...(structure ? { structure } : {}),
        ...(structureRefusal !== undefined ? { structureRefusal } : {}),
        solid: accepted.length > 0,
        solidIndices: declared.flatMap((_, index) =>
          verdicts[index]!.kind !== 'not-a-solid' ? [index] : []
        ),
        valid:
          declared.length > 0 &&
          verdicts.every((verdict) => verdict.kind === 'solid'),
        volume: accepted.reduce(
          (total, solid) =>
            total + kernel.volume(solid, MEASUREMENT_DEFLECTION),
          0
        ),
        ...(declared.length === 0
          ? { reason: stepImportEmptyReason(report) }
          : accepted.length === 0
            ? { reason: importedStepNoSolidError(rejections) }
            : rejections.length > 0
              ? {
                  reason: importedStepRejectedSolidSummary(
                    rejections,
                    declared.length
                  )
                }
              : {})
      };
    } finally {
      kernel.free();
    }
  }

  releaseEditPreview(): void {
    this.liveSession = null;
    this.coarseFaceMoveFrame = false;
    this.draftDisplaySource = null;
    const kernel = this.historyKernel;
    if (!kernel) return;
    if (hasPreparedGroupEdit(kernel)) {
      const source = this.historyCheckpoints.at(-1);
      try {
        if (source) kernel.restore(source.checkpointId);
      } catch {
        this.invalidateHistoryCache();
        return;
      }
    }
    releasePreparedGroupEdit(kernel);
    releasePreparedFaceMove(kernel);
  }

  dispose(): void {
    if (this.historyKernel) releasePatternMesh(this.historyKernel);
    this.patternWorkers.dispose();
    this.historyGeneration += 1;
    this.clearCurrentMassSnapshot();
    // An active generator still owns its kernel and cancellation token.
    // Cancel it now and release retained state in its ownership finally;
    // queued work from this lifetime must never recreate that state.
    if (!this.historyCancellation) this.clearRetainedState();
  }

  private clearRetainedState(): void {
    // Export and solve methods own short-lived kernels, but the history
    // kernel and its checkpoints are adapter-scoped and must be released.
    this.invalidateHistoryCache();
    // `invalidateHistoryCache` keeps a settled check; a disposed adapter
    // keeps nothing, least of all a document and a freed kernel.
    this.pendingSectionBoundary = null;
    this.sweepRows = null;
    this.importedSteps.clear();
    this.edgeSelections.clear();
    this.meshPayloads.clear();
    this.heldDisplayDeflections.clear();
  }

  /**
   * On-demand per-face recognition over the long-lived history kernel.
   *
   * The document is rebuilt through the same history-cache path as a sync —
   * a prefix restore after the first call, not a throwaway parse — so the
   * query resolves against the exact geometry the Inspector is showing. The
   * seed face resolves by hash plus optional v5 reference, exactly like a
   * direct-edit commit; any resolution miss answers `seed-face-missing`
   * rather than throwing, because a stale pick is a display state, not a
   * build failure. Dimensions are published as measured: the rebuilt solid
   * is already in document units, exactly as the measure pass publishes its
   * `recognizedImportedFeatures`. The refusal reason travels verbatim.
   */
  async recognizeImportedFace(
    input: Parameters<ExactKernelAdapter['recognizeImportedFace']>[0]
  ): Promise<FaceRecognitionSummary> {
    return this.runHistoryJob(() => this.recognizeImportedFaceInHistory(input));
  }

  private async recognizeImportedFaceInHistory(
    input: Parameters<ExactKernelAdapter['recognizeImportedFace']>[0]
  ): Promise<FaceRecognitionSummary> {
    const missing = (message: string): FaceRecognitionSummary => ({
      kind: 'unsupported',
      refusalReason: 'seed-face-missing',
      message
    });
    return this.queryImportedFaceInHistory(
      input,
      missing,
      (kernel, solid, face): FaceRecognitionSummary => {
        const outcome = recognizeImportedFeatureOnSolid(kernel, solid, face);
        if (outcome.status !== 'recognized') {
          return {
            kind: 'unsupported',
            refusalReason: outcome.reason,
            message: recognitionRefusalMessage(outcome.reason)
          };
        }
        // Already document units: the import adopted the solid at
        // 1/UNIT_TO_MM, so scaling again shrank an inch document's 5 mm bore
        // to 0.0078 in, disagreeing with the measure pass by 25.4×.
        const dimensions = importedProofDisplayDimensions(outcome.proof);
        const proofKind = outcome.proof.kind;
        const kindLabel =
          proofKind === 'blind-cylindrical-hole'
            ? 'Blind hole'
            : proofKind === 'counterbore'
              ? 'Counterbore'
              : proofKind === 'countersink'
                ? 'Countersink'
                : proofKind === 'cylindrical-boss'
                  ? 'Boss'
                  : proofKind === 'prismatic-pocket'
                    ? 'Pocket'
                    : 'Taper';
        return {
          kind: 'recognized',
          featureKind: proofKind,
          message: `${kindLabel} recognized from the imported STEP body.`,
          dimensions
        };
      }
    );
  }

  /**
   * The feature Remus's feature model reads at one face of an imported
   * body (`featureAt`), for the face panel. Read-only, like
   * {@link recognizeImportedFace}: a stale pick or a kernel refusal answers
   * `unavailable` with its reason rather than throwing.
   */
  async readImportedFeature(
    input: Parameters<ExactKernelAdapter['readImportedFeature']>[0]
  ): Promise<ImportedFeatureReading> {
    return this.runHistoryJob(() =>
      this.queryImportedFaceInHistory(
        input,
        (message): ImportedFeatureReading => ({
          kind: 'unavailable',
          message
        }),
        (kernel, solid, face): ImportedFeatureReading => {
          try {
            return readImportedFeature(kernel, solid, face);
          } catch (error) {
            return unavailableFeatureReading(error);
          }
        }
      )
    );
  }

  /**
   * Rebuild the document on the long-lived history kernel (a prefix
   * restore, not a throwaway rebuild), resolve one face of one body, run a
   * read-only `query` on it and restore the last history checkpoint. Any
   * resolution miss answers `missing(message)`: a stale pick is a display
   * state, not a build failure.
   */
  private async queryImportedFaceInHistory<T>(
    input: {
      document: ProjectDocument;
      bodyId: BodyId;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
    },
    missing: (message: string) => T,
    query: (kernel: RemusKernel, solid: number, face: number) => T
  ): Promise<T> {
    const { sources, pinned } = await this.prefetchImportSources(
      input.document
    );
    if (documentNeedsTranslators(input.document)) {
      await loadRemusTranslators();
    }
    let kernel: RemusKernel;
    let build: ExactBuildResult;
    try {
      ({ kernel, build } = await this.buildWithHistoryCache(
        input.document,
        sources,
        pinned
      ));
    } catch (error) {
      return missing(
        error instanceof Error
          ? error.message
          : 'The imported body could not be rebuilt.'
      );
    }
    try {
      const shape = build.shapes.get(input.bodyId);
      if (!shape) {
        return missing('The selected body has no exact geometry.');
      }
      const solid = collapseShape(kernel, shape);
      let face: number;
      try {
        face = resolveDirectEditFace(kernel, shape, solid, {
          faceHash: input.faceHash,
          faceReference: input.faceReference
        }).face;
      } catch {
        return missing('The selected face is no longer on the rebuilt body.');
      }
      return query(kernel, solid, face);
    } finally {
      const last = this.historyCheckpoints.length - 1;
      if (last >= 0) {
        try {
          this.clearCurrentMassSnapshot();
          kernel!.restore(this.historyCheckpoints[last]!.checkpointId);
          this.primitiveBuildCache.restoredThrough(
            this.historyCheckpoints[last]!.featureIndex
          );
          // The operation's own copies (unit-scaled export solids) are
          // retired by this restore, which replays nothing.
          this.refreshArenaWear(kernel);
        } catch {
          this.invalidateHistoryCache();
        }
      } else {
        this.invalidateHistoryCache();
      }
    }
  }
}

/** Features whose builders parse a file through the translator module. */
function documentNeedsTranslators(document: ProjectDocument): boolean {
  return listNodesByKind(document, 'feature').some(
    (feature) =>
      feature.featureKind === 'imported-step' ||
      (feature.data.featureKind === 'imported-mesh' &&
        feature.data.triangleCount <= MAX_MESH_SOLID_CONVERSION_TRIANGLES)
  );
}

/** Plan the import's body layout. The candidate rebuild diagnoses and
 * measures every committed body before the import is accepted.
 *
 * W01: given `source` (the bytes' checksum and length) and a translation
 * store, a translation this device already holds is adopted instead of
 * running the translator, and saving a translation this inspection runs is
 * begun before it returns (not awaited), so the validation and geometry
 * rebuilds that follow can read it instead of translating the same bytes
 * again. */
export async function discoverStepLayout(
  data: ArrayBuffer,
  structure: boolean,
  options: {
    source?: { checksumSha256: string; logicalBytes: number };
    translations?: StepTranslationStore;
  } = {}
): Promise<{
  solidIndices: number[];
  structure?: StepStructure;
  structureRefusal?: string;
  /** Before rejection filtering, when the flat reader stood in. */
  flatSolidCount?: number;
}> {
  await loadRemusTranslators();
  const { source, translations: store } = options;
  const keyOf = (reader: StepReaderKind): StepTranslationKey | undefined =>
    source &&
    source.logicalBytes === data.byteLength &&
    /^[0-9a-f]{64}$/.test(source.checksumSha256)
      ? { ...source, reader }
      : undefined;
  const held: Partial<Record<StepReaderKind, StepTranslation>> = {};
  const fresh: [StepTranslationKey, StepTranslation][] = [];
  const rejected: StepTranslationKey[] = [];
  if (store) {
    // The flat reader stands in only when the structure reader refuses, so
    // its entry is read only when the structure one is not held.
    for (const reader of structure
      ? (['structure', 'flat'] as const)
      : (['flat'] as const)) {
      const key = keyOf(reader);
      // A store that fails is a miss, never a failed inspection.
      const translation = key
        ? await store.load(key).catch(() => undefined)
        : undefined;
      if (translation) {
        held[reader] = translation;
        break;
      }
    }
  }
  const translations: HeldStepTranslations = {
    held,
    translated: (reader, translation) => {
      const key = keyOf(reader);
      if (key && translation.document.length > 0)
        fresh.push([key, translation]);
    },
    rejected: (reader) => {
      const key = keyOf(reader);
      if (key) rejected.push(key);
    }
  };
  const kernel = new RemusKernel();
  try {
    let imported: ReturnType<typeof readStepForInspection>;
    try {
      imported = readStepForInspection(
        kernel,
        new Uint8Array(data),
        structure,
        translations
      );
    } catch {
      // Empty discovery lets the commit validator present the reader's refusal.
      return { solidIndices: [] };
    }
    const solidIndices: number[] = [];
    for (const [index, solid] of imported.solids.entries()) {
      if (
        importedSolidRejection(
          importedSolidBoundary(kernel, solid, index + 1)
        ) !== undefined
      )
        continue;
      assertStepImportBodyBudget(solidIndices.length + 1);
      solidIndices.push(index);
    }
    return {
      solidIndices,
      ...(imported.structure ? { structure: imported.structure } : {}),
      ...(imported.structureRefusal !== undefined
        ? {
            structureRefusal: imported.structureRefusal,
            ...(imported.report.solidCount === imported.solids.length
              ? { flatSolidCount: imported.solids.length }
              : {})
          }
        : {})
    };
  } finally {
    kernel.free();
    // Begun, not awaited: the inspection's answer never waits on a
    // best-effort write, so a slow or failing one cannot turn a finished
    // inspection into a timeout. The host keeps the writes alive and lets
    // the validation rebuild wait for them on its own bounded budget
    // (`stepImportWorker.ts`). The store never rejects.
    if (store) {
      for (const key of rejected) void store.discard(key);
      for (const [key, translation] of fresh) void store.save(key, translation);
    }
  }
}

export async function createExactKernelAdapter(
  options: ExactKernelAdapterOptions = {}
): Promise<ExactKernelAdapter> {
  return new RemusKernelAdapter(options);
}

/**
 * The released edit a complete sync may draw with a draft display mesh: a
 * face move or cylinder resize, identified by the history before it (feature
 * ids of a candidate edit are regenerated per pointer frame) and its body.
 * A body a union produced is excluded: its strict closure check reads the
 * display mesh, so it is always meshed at full quality.
 */
function draftDisplayCandidate(
  document: ProjectDocument,
  terminal: FeatureNode | undefined
): { source: string; bodyId: BodyId } | null {
  const data = terminal?.data;
  if (
    !terminal ||
    isFeatureSuppressed(terminal) ||
    data?.featureKind !== 'direct-edit' ||
    (data.operation.kind !== 'offset-face' &&
      data.operation.kind !== 'offset-faces' &&
      data.operation.kind !== 'resize-cylindrical-face')
  )
    return null;
  const body = listNodesByKind(document, 'body').find(
    (candidate) => candidate.bodyId === data.targetBodyId
  );
  const producer = body
    ? listNodesByKind(document, 'feature').find(
        (feature) => feature.featureId === body.featureId
      )
    : undefined;
  if (
    !body ||
    (producer?.data.featureKind === 'boolean' &&
      producer.data.operation === 'union' &&
      !isFeatureSuppressed(producer))
  )
    return null;
  return {
    source: document.featureOrder
      .filter((id) => id !== terminal.featureId)
      .join(','),
    bodyId: data.targetBodyId
  };
}

/**
 * What a document shows of a build, for writing: each body not hidden (by a
 * parameter or the active configuration), not replaced by a later boolean and
 * not switched off by suppression, split into those with solids to write and
 * those skipped with the reason.
 */
/** F06: one body an export writes, as an export dialog lists it. */
export interface ExportBodySummary {
  bodyId: BodyId;
  name: string;
  meshReference?: true;
}

/**
 * F06: what a document's own build says of the bodies an export of it
 * writes (`documentExportBuild`).
 */
export interface ExportBuildReport {
  /** The bodies an export writes (`documentExportBodies`). */
  bodies: ExportBodySummary[];
  /**
   * Every body the build holds geometry for, and whether a later step
   * consumed it. A body the document records that is absent here was built
   * by nothing.
   */
  built: { bodyId: BodyId; consumed: boolean }[];
  /** The build's typed feature-warning record. */
  featureWarnings: FeatureWarning[];
  /** Each linked sketch projection's state, by object id. */
  sketchProjections: Record<string, SketchProjectionState>;
}

/** What `build` of `document` says of an export of it. */
function exportBuildReport(
  document: ProjectDocument,
  build: ExactBuildResult
): ExportBuildReport {
  return {
    bodies: documentShownBodies(document, build),
    built: [...build.shapes.keys()].map((bodyId) => ({
      bodyId,
      consumed: build.consumed.has(bodyId)
    })),
    featureWarnings: structuredClone(build.featureWarnings),
    sketchProjections: structuredClone(
      Object.fromEntries(build.sketchProjections ?? [])
    )
  };
}

/**
 * F06: the bodies a planned whole-model STEP leaves out (`skipped`): the
 * model's shown bodies with nothing written, and every mesh reference the
 * selection left out (`ExactExportSelection.meshes`), one a part draws from
 * its own row included, which the model's own build may hide.
 */
function plannedSkips(
  shown: StepBodiesExport['skipped'],
  selection: Pick<ExactExportSelection, 'meshes' | 'rowRemoved'>,
  kept: ReadonlySet<BodyId>
): StepBodiesExport['skipped'] {
  // The selection decides which mesh references are left out, each read
  // where its part draws it from; a body a pinned row draws nothing for is
  // not in the file, and not said to be missing either.
  const skipped = shown.filter(
    ({ bodyId, reason }) =>
      !kept.has(bodyId) &&
      reason !== 'mesh-reference' &&
      !selection.rowRemoved?.has(bodyId)
  );
  const listed = new Set(skipped.map(({ bodyId }) => bodyId));
  for (const { bodyId } of selection.meshes)
    if (!listed.has(bodyId) && !kept.has(bodyId)) {
      listed.add(bodyId);
      skipped.push({ bodyId, reason: 'mesh-reference' });
    }
  return skipped;
}

function shownExportBodies(
  document: ProjectDocument,
  build: ExactBuildResult
): { written: BodyId[]; skipped: StepBodiesExport['skipped'] } {
  const hidden = getParameterHiddenBodyIds(document);
  const features = new Map(
    listNodesByKind(document, 'feature').map((feature) => [
      feature.featureId,
      feature
    ])
  );
  const bodyNodes = new Map(
    listNodesByKind(document, 'body').map((body) => [body.bodyId, body])
  );
  const written: BodyId[] = [];
  const skipped: StepBodiesExport['skipped'] = [];
  for (const bodyId of document.bodyOrder) {
    const body = bodyNodes.get(bodyId);
    const feature = body ? features.get(body.featureId) : undefined;
    if (
      !body ||
      hidden.has(bodyId) ||
      build.consumed.has(bodyId) ||
      (feature && isFeatureSuppressed(feature) && !build.shapes.has(bodyId))
    ) {
      continue;
    }
    const shape = build.shapes.get(bodyId);
    const reason = !shape
      ? 'failed'
      : shape.referenceMesh
        ? 'mesh-reference'
        : shape.solids.length === 0
          ? 'empty'
          : null;
    if (reason) skipped.push({ bodyId, reason });
    else written.push(bodyId);
  }
  return { written, skipped };
}
export { wrapOrientationProbe } from './exact-wrap';

export {
  blendOrientationCorrespondence,
  compareBlendOrientations,
  computeConversionReferenceMap,
  lineageNameFamily,
  positionTolerance,
  matchScaledProfile,
  matchScaledTopology,
  recaptureWindow,
  scaledWitnessMatches,
  unitConversionGeometryOracle,
  RECAPTURE_WINDOW_QUANTA,
  UNIT_CONVERSION_MEASURE_RTOL,
  type BlendOrientationCorrespondence,
  type ConversionReferenceMapOptions,
  type ConversionReferenceMapResult,
  type ConversionReferenceRefusal,
  type ConversionReferenceRefusalCode,
  type ConversionReferenceReport,
  type GeometryOracleStats,
  type SourceProfileEntity,
  type SourceTopologyEntity,
  type TopologyMatch
} from './units-reference-recapture';
export type {
  BlendEdgeOrientation,
  BlendOrientationReport
} from './blend-orientation';
export { topologyHashOfWitness } from './topology-lineage';
export {
  prepareUnitsConversion,
  presentReferenceRefusal,
  type UnitsConversionPreparation,
  type UnitsConversionPreparationOptions
} from './units-convert-authoring';
