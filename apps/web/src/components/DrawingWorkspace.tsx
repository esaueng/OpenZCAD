import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react';
import {
  Crosshair,
  FileDown,
  Maximize,
  Moon,
  MousePointer2,
  PencilRuler,
  Plus,
  RefreshCw,
  Ruler,
  Scaling,
  ScanSearch,
  SquareSplitVertical,
  Diff,
  Table2,
  Sun,
  Trash2,
  X,
  ZoomIn,
  SquareArrowOutUpRight,
  ZoomOut,
  Camera
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { MoreText } from './MoreText';
import {
  CommittedNumberInput,
  LiveNumberInput,
  NumberInput
} from './forms/NumberInput';
import { ANNOTATION_TOOL_ICONS } from './drawingToolIcons';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { CompactTrayContext, useCompactTrayHost } from './compact/compactSlots';
import type {
  CompactDrawRun,
  CompactDrawSheet,
  CompactDrawSheets
} from './compact/CompactDrawTray';
import { lazyWithStaleChunkNotice } from '../lib/staleChunk';
import type {
  DrawingSectionBody,
  MassPropertiesRead
} from '@openzcad/kernel-adapter/exact';
import { annotationToolStep, viewToolStep } from '../lib/drawing/compactDraw';
import {
  commandFactories,
  composeCommands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  ASSEMBLY_BOM_COLUMNS,
  assemblyComponentBodies,
  sharedAssemblySourceNames,
  assemblyExplodedMatrices,
  assemblyExplodedOpenLoop,
  getParameterHiddenBodyIds,
  updateDrawingView
} from '@openzcad/document-core';
import {
  drawingViewFrame,
  createDrawingAnnotationId,
  createDrawingViewId,
  MAX_DRAWING_DIMENSION_AFFIX_LENGTH,
  MAX_DRAWING_DIMENSION_COUNT,
  drawingAnnotationToleranceFloorError,
  drawingToleranceError,
  drawingToleranceFloorError,
  drawingToleranceUnits,
  DRAWING_ANGLE_DIMENSION_KINDS,
  storedDrawingToleranceAmount,
  pinDrawingToleranceUnits,
  MAX_DRAWING_DIMENSION_DECIMALS,
  MAX_DRAWING_TOLERANCE,
  MAX_DRAWING_IMAGE_WIDTH_MM,
  MAX_DRAWING_SECTION_STEPS,
  MAX_DRAWING_NOTE_LENGTH,
  MIN_DRAWING_IMAGE_WIDTH_MM,
  type DrawingAnnotation,
  type DrawingTolerance,
  type DrawingDetail,
  type DrawingDimension,
  isDrawingDimension,
  isDrawingGeometryAnnotation,
  drawingToleranceHostAllowed,
  DRAWING_GEOMETRIC_CHARACTERISTICS,
  DRAWING_DATUM_REQUIRED_CHARACTERISTICS,
  DRAWING_DIAMETER_ZONE_CHARACTERISTICS,
  DRAWING_FORM_CHARACTERISTICS,
  DRAWING_MATERIAL_CHARACTERISTICS,
  DRAWING_DATUM_MATERIAL_CHARACTERISTICS,
  MAX_DRAWING_DATUM_REFERENCES,
  DRAWING_ISO_GEOMETRIC_CLASSES,
  type DrawingThreadClass,
  type DrawingRadialDimension,
  type DrawingIsoLinearClass,
  type DrawingIsoGeometricClass,
  type DrawingGeometricCharacteristic,
  type DrawingMaterialCondition,
  type UnitSystem,
  displayLengthName,
  type DrawingLineClass,
  type DrawingSheetFormat,
  DRAWING_LINE_CLASSES,
  DRAWING_LINE_CLASS_LABELS,
  MAX_DRAWING_LINE_WIDTH_MM,
  MIN_DRAWING_LINE_WIDTH_MM,
  type DrawingToleranceKind,
  type DrawingAnnotationId,
  DRAWING_PAPER_LABELS,
  DRAWING_PAPER_SIZES_MM,
  DRAWING_SCALE_PRESETS,
  isDrawingScale,
  type DrawingScale,
  DRAWING_VIEW_LABELS,
  DRAWING_VIEW_ORIENTATIONS,
  drawingPaperMm,
  drawingPaperPerModelUnit,
  drawingSectionOrientations,
  drawingSectionCut,
  drawingSectionPlane,
  drawingViewAlignment,
  formatDrawingScale,
  projectedViewSide,
  MAX_DRAWING_TEXT_LENGTH,
  type BodyId,
  type DerivedBodyRepresentation,
  type DrawingPaperSize,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingTitleBlock,
  type DrawingSectionStep,
  type DrawingView,
  type DrawingViewId,
  type DrawingViewOrientation,
  type ProjectDocument,
  hasDraftDisplay,
  drawingViewOrientationLabel,
  drawingViewHasOwnFrame,
  drawingCustomFrameKey,
  drawingCustomViewAngles,
  drawingCustomFrameFromAngles,
  type DrawingCustomFrame
} from '@openzcad/shared';
import {
  readWheelSample,
  WheelGestureClassifier,
  type PointerNavigationMode
} from '@openzcad/viewport/wheel-gesture';
import { DrawingSheetTabs } from './DrawingSheetTabs';
import {
  HistoryStepButtons,
  type HistoryStepButtonsProps
} from './HistoryStepButtons';
import {
  readWheelDeviceMemory,
  writeWheelDeviceMemory
} from '../lib/wheelDeviceMemory';
import {
  deletedSheetSummary,
  deletedViewSummary,
  duplicateDrawingSheet,
  movedSheets,
  nextSheetName,
  sheetOrderSteps
} from '../lib/drawing/sheetEdits';
import { pruneProjectionCache } from '../lib/drawing/projectionCache';
import {
  loadActiveSheet,
  rememberActiveSheet
} from '../lib/drawing/activeSheetMemory';
import {
  DrawingProjectionClient,
  type DrawingProjectionViewRequest
} from '../lib/drawing/projectionClient';
import {
  projectionBuffers,
  type ProjectionBodyInput,
  type ViewProjection
} from '../lib/drawing/projectView';
import {
  autoScaleSheet,
  composeSheetPage,
  sheetPrintNoteRefusal,
  sectionCaption,
  textWidthMm,
  detailCaption,
  auxiliaryCaption,
  sectionLineOnPage,
  SHEET_STROKE_ORDER,
  type ComposedView,
  fitAtSheetScale,
  fitViewsToSheet,
  differingViewScale,
  viewPaperPerModelUnit,
  freeViewCenter,
  nextViewOrientation,
  sheetUnprintableCharacters,
  SHEET_STROKE_WIDTH_MM,
  titleBlockAutoDate,
  titleBlockBox,
  viewPageBox,
  viewPlacementIssue,
  overlappingViews,
  type SheetPage,
  type SheetStroke,
  type SheetText,
  type ViewExtent,
  type ViewPlacementIssue
} from '../lib/drawing/sheetPage';
import {
  fitSheetZoom,
  MAX_SHEET_ZOOM,
  panSheet,
  SHEET_ZOOM_STEP,
  sheetPxPerMm,
  sheetViewBox,
  wheelPixels,
  zoomSheetAt,
  type SheetZoom
} from '../lib/drawing/sheetZoom';
import { tapWording } from '../lib/touchWording';
import {
  drawingExportFileName,
  SheetPictureUnavailableError,
  sheetExportCurvesNote,
  sheetPageToPdf,
  sheetPagesToPdf,
  sheetPageToDxf,
  sheetPageToSvg,
  sheetTextStart
} from '../lib/drawing/sheetExport';
import {
  loadPagePictures,
  pagePictures,
  pictureDataUrl,
  pictureJpegBytes
} from '../lib/drawing/sheetPictures';
import {
  annotationAnchor,
  composeSheetAnnotations,
  defaultDimensionDecimals,
  DEFAULT_BOM_COLUMNS,
  sheetMarkLookup,
  sheetNumberFormat,
  toleranceUnitFactor,
  printedToleranceAmount,
  formatDrawingNumber,
  type DrawingNumberFormat,
  brokenAnnotationAdvice,
  annotationThreadSystem,
  threadClassOptions,
  threadClassSystem,
  type DiameterThread,
  type ThreadSystem,
  sheetBom,
  type SheetBomRows,
  sheetPictures,
  balloonComponent,
  previewAnnotationLayer,
  resolveDrawnSheetAnnotations,
  resolveSheetAnnotations,
  drawingDatumLetters,
  type DatumLetters,
  holeCalloutLookup,
  holeCalloutSnapshot,
  viewHoleCallouts,
  type HoleCalloutLookup,
  type SheetPictureLookup,
  sectionBodyKey,
  explodedBodyKey,
  rowViewBodyKey,
  partRowBodyKey,
  type SheetBom,
  type AnnotationBox,
  type AnnotationResolution
} from '../lib/drawing/annotations';
import { sheetListsParts } from '../lib/drawing/sheetParts';
import {
  allPinnedPartBodies,
  partRowBuilds,
  partRowState,
  partRowSwapper,
  keptPartRowsHeld,
  viewPartRowMismatches,
  type PartRowState,
  type SheetPartRowSwaps,
  type ViewPartRowMismatch
} from '../lib/drawing/viewPartRows';
import {
  sectionViewCut,
  type SectionViewBody
} from '../lib/drawing/sectionViewCut';
import {
  cosmeticThreads,
  partRowCosmeticThreads,
  viewCosmeticThreads
} from '../lib/drawing/cosmeticThreads';
import {
  auditDrawingDimensions,
  type DrawingAudit
} from '../lib/drawing/dimensionAudit';
import {
  rowBodiesEvictions,
  rowBodiesScope,
  type RowBodies
} from '../lib/drawing/rowBodies';
import {
  planAutoDimensions,
  type AutoDimensionPlan
} from '../lib/drawing/autoDimension';
import {
  ANNOTATION_TOOL_LABELS,
  annotationToolHint,
  applyAnnotationPick,
  draftAnnotation,
  draftNotice,
  draftRefusal,
  isGeometryTool,
  isToleranceTool,
  nextDatumLetter,
  drawingViewSignature,
  drawnLines,
  drawnOutlines,
  hitEdge,
  hitFace,
  pickableEdges,
  pickableFaces,
  pickedEnough,
  repairedAnnotation,
  repairNotice,
  repairRefusal,
  repairRimRefusal,
  repairToolKind,
  startAnnotationTool,
  type AnnotationTool,
  type AnnotationToolKind,
  type PickableEdge,
  type PickableFace
} from '../lib/drawing/annotationPicking';
import {
  ANNOTATION_TOOL_KEYS,
  AUXILIARY_TOOL_KEY,
  DETAIL_TOOL_KEY,
  SECTION_TOOL_KEY
} from '../lib/drawing/toolKeys';
import {
  ANNOTATION_TOOL_NAMES,
  DRAWING_NO_SHEET_REASON,
  DRAWING_TOOL_ACTIONS,
  drawingToolAction,
  drawingToolActionForKey,
  type DrawingToolActionId,
  type DrawingToolBridge,
  type DrawingToolStatus
} from '../lib/drawing/toolActions';
import { CHARACTERISTIC_LABELS } from '../lib/drawing/toleranceFrames';

// Draw's compact tray (U12 slice 9) loads only where the compact workspace
// is in force.
const LazyCompactDrawTray = lazyWithStaleChunkNotice(
  () => import('./compact/CompactDrawTray')
);
import { FIT_GRADES, FIT_LETTERS } from '../lib/drawing/isoTolerances';
import {
  ACTIVE_DRAW_FENCE,
  createStarterSheet,
  defaultDrawingPaper,
  drawingSourceFingerprint,
  estimateViewExtent,
  explodedSheetFingerprint,
  explodedViewRefusal,
  NO_EXPLODED_VIEW_REFUSALS,
  type ExplodedViewRefusals,
  placedProjectionInput,
  placedSourceBody,
  sectionInputKey,
  sectionPlaneKey,
  sheetBodyIds,
  sheetFenceParts,
  storedSheetFence,
  withoutActiveDraw,
  type SectionBodyInput
} from '../lib/drawing/sheetSources';
import {
  ROW_SEPARATOR,
  activeRowSheet,
  projectionSheet,
  projectionViewCacheKey,
  projectionViewRow,
  rowBodyKey,
  rowContentKey,
  rowFenceKey,
  rowSheetFingerprint,
  partSheetFingerprint,
  projectionViewPartRows,
  sheetNamedRows,
  viewConfigurationNames,
  viewConfigurationRows,
  viewNamedRows,
  type ProjectionView
} from '../lib/drawing/viewConfigurations';
import { shownProjectName } from '../lib/demoDefinitions';
import { stalledFor, type LiveStall } from '../lib/liveStall';
import {
  NO_ROW_BUILD,
  failedRowMessage,
  failedRowReason,
  isWaiting,
  standInRowMessage,
  type DrawingRowBuild,
  type RequestDrawRow
} from '../lib/drawing/rowBuild';
import {
  drawRowKey,
  heldDrawRowBodies,
  resetDrawRows,
  useDrawRows,
  type DrawRowAsk,
  type DrawRowEntry
} from '../lib/drawing/drawRows';
import { isWorkerOutage } from '../lib/backgroundWork';
import { RowMassReadout } from './RowMassReadout';
import { RowOverrideDialog, type RowOverrideOffer } from './RowOverrideDialog';
import {
  rowSubstitutionLines,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import { saveCadBinaryFile, saveCadTextFile } from '../lib/desktopBridge';
import {
  sectionLineFromDrag,
  sectionPlacement,
  sectionSnapPoints,
  sectionSnapTargets,
  sectionSourceAt,
  sectionSourceRefusalAt,
  type SectionLine
} from '../lib/drawing/sectionTool';
import {
  auxiliaryDraft,
  auxiliaryEdgeRefusal
} from '../lib/drawing/auxiliaryTool';
import {
  customFrameFromCameraPose,
  parseCustomViewAngles
} from '../lib/drawing/customView';
import {
  detailDraft,
  detailRegionFromDrag,
  detailSourceAt,
  customViewAt,
  CUSTOM_VIEW_SOURCE_REFUSAL
} from '../lib/drawing/detailTool';
import type { DrawingAssistantSource } from '../lib/drawing/assistantContext';
import { drawingAssistantSource } from '../lib/drawing/assistantSource';
import { drawingBodyReplacements } from '../lib/drawing/bodySuccessors';
import { viewLabelBaselineMm } from '../lib/drawing/viewLabelPlacement';
import { carriedViewIds, keepViewOnPaper } from '../lib/drawing/keepOnPaper';
import {
  buildFailures,
  sheetRowErrorMessage,
  sheetSourceFailureMessage,
  type SheetFailedBody,
  type SheetRowError
} from '../lib/drawing/sourceFailure';
import {
  nextSectionStepAt,
  sectionStepIds,
  sectionStepPositionError,
  sectionStepsOffLineWarning,
  type SectionStepIds
} from '../lib/drawing/sectionSteps';
import { fieldNumberText, useDisplayUnits } from '../lib/displayUnits';
import {
  DrawingNumberField,
  MODEL_LENGTH_FIELD,
  modelLengthFieldProps
} from './DrawingNumberField';
import { DRAW_TOOL_ORDER, RailMore } from './RailMore';

/**
 * D01 drawing workspace: the sheet canvas and its properties.
 *
 * Every edit is a document command, so it undoes, saves and syncs like any
 * other. The canvas draws the same `SheetPage` the PDF and SVG writers
 * serialize — one page transform for preview and export.
 *
 * The model fence: a sheet remembers a fingerprint of the bodies it draws.
 * When the model no longer matches it, the sheet says so and offers an
 * explicit Update; it never quietly redraws a sheet someone may already have
 * handed off. Until then it keeps the drawing it last made of that model —
 * views, dimensions and export included — when this session has one, and
 * draws outlines only when it does not.
 */
export interface DrawingWorkspaceProps {
  /** Undo and Redo, for the sheet bar; the compact shell has its own pair. */
  history?: HistoryStepButtonsProps;
  document: ProjectDocument;
  /**
   * D02 (v92): a reference image's bytes by checksum, from the project's
   * content-addressed store, for sheet images. Absent: none can be shown.
   */
  loadReferenceImage?: (checksumSha256: string) => Promise<Blob | null>;
  /** The last completed projection of the model; it may lag `document`. */
  bodies: Readonly<Record<string, DerivedBodyRepresentation | undefined>>;
  /**
   * True while `bodies` is not the projection of `document` (a rebuild is in
   * flight). A sheet is never ready, drawn or exported then: old geometry
   * that still matches its fingerprint is not the model the document holds.
   * Sheet edits keep the ready geometry, so they never set this.
   */
  geometryPending: boolean;
  /**
   * #3000: what the geometry worker said will never finish by itself (its
   * hook's `stall`), read of `document` and of the broadcasts posted
   * (`geometryLiveSequence`, `stalledFor`) only while the model is pending.
   * Export of every sheet, which waits for a pending model, stops on it at
   * once, and a sheet's export says it in place of waiting. Absent or null:
   * whatever is pending can still finish.
   */
  geometryStall?: LiveStall | null;
  geometryLiveSequence?: number;
  /**
   * #2382: bodies standing in for a feature that failed to rebuild, by id
   * (`failedHistoryExportBodies`): each is the failed feature's unfinished
   * input, not the design. A sheet that draws one is never marked current,
   * updated or exported from it. Absent: nothing failed.
   */
  failedBodies?: ReadonlyMap<BodyId, { featureName: string }>;
  /**
   * Every feature that failed in the active build, by name, with a body
   * standing in for it or not: held to the same rule as a configuration
   * row's `failedFeatures` (`buildFailures`). Absent: none.
   */
  failedFeatures?: readonly string[];
  /**
   * The rebuild's progress while `geometryPending`, when the geometry worker
   * reports one: the feature it is on, counted from 1.
   */
  rebuildProgress?: { name: string; index: number; total: number } | null;
  /**
   * Bodies a new sheet draws: the live bodies on screen, independent of the
   * selection and the export scope. Empty refuses the new sheet.
   */
  defaultBodyIds: BodyId[];
  /** Prioritises recognition used to classify the sheet's dimensions. */
  demandAnalysis?: (
    document: ProjectDocument,
    bodyIds: readonly BodyId[]
  ) => void;
  /**
   * Each body's canonical drawing tessellation, from the geometry worker.
   * Views project from it, never from `bodies`' display meshes: the display
   * mesh holds an earlier deflection through small edits and meshes again at
   * the nominal one after a reload, so the same model could export
   * different bytes. This one depends only on the exact geometry. `signal`
   * aborts when the workspace closes, so the geometry worker drops work
   * nobody will see.
   */
  requestTessellation: (
    document: ProjectDocument,
    bodyIds: BodyId[],
    signal: AbortSignal
  ) => Promise<Record<string, ProjectionBodyInput>>;
  /**
   * D03: each body cut exactly by a section view's plane, meshed like
   * `requestTessellation`, with its cut faces and edges. Rejects, with the
   * reason the view shows, when the kernel cannot cut the section or the
   * plane misses every body. Absent, section views refuse to draw.
   */
  requestSection?: (
    document: ProjectDocument,
    bodyIds: BodyId[],
    /** v93: with a stepped section's steps. */
    plane: ReturnType<typeof drawingSectionCut>,
    signal: AbortSignal
  ) => Promise<Record<string, SectionBodyInput>>;
  /**
   * F06 (#2463): asks the worker for a configuration row other than the
   * active one, built once by the one row build (`drawConfigurationRow`),
   * with everything its views draw: its status, its views' tessellations
   * and cuts, the bodies their dimensions measure and their mass. Draw
   * keeps one cache of these answers (`useDrawRows`). Formerly, as Assemble
   * draws it and an export writes it. A view on that row projects and cuts
   * the document the build returns (`requestTessellation`,
   * `requestSection`) and measures its bodies, as `bodies` holds the
   * active row's; a failed row's views draw nothing and say why. Absent,
   * a view on another row draws nothing: the active row is never drawn or
   * measured in its place.
   *
   * #2382: a built row's bodies that stand in for a feature that failed in
   * that build, and every feature that failed there, hold the sheet back as
   * `failedBodies` and `failedFeatures` do the active row's.
   */
  requestDrawRow?: RequestDrawRow;
  /**
   * #2805: the assembly parts that show another configuration row, as
   * Assemble reads them, built while a sheet has a parts list or a balloon.
   * Parts lists and balloons list each such part as its own row shows it,
   * the same table Assemble lists and exports. Absent: every part is read
   * from the active row.
   */
  assemblyRows?: SheetBomRows;
  /**
   * #2855: why the parts `assemblyRows` says are being checked are not:
   * the configuration rows' chunk did not load (it is tried again). A
   * parts list waiting on them says so instead of waiting.
   */
  assemblyRowsStalled?: string;
  /**
   * Changes as a text font or an imported source lands in the geometry
   * worker: a row build that waited on one is built again.
   */
  resources?: string;
  /**
   * Counts the geometry worker's respawns: a row the worker could not
   * answer is asked again when it changes, edit or no edit.
   */
  workerSpawns?: number;
  /**
   * F06 (#2463): the mass properties and exact volume of one body of a
   * configuration row's own document, as the one row build made it,
   * measured on a build of that document (`documentMassProperties`).
   * Absent, a view's row shows no mass readout.
   */
  requestMassProperties?: (
    document: ProjectDocument,
    bodyId: BodyId,
    signal: AbortSignal
  ) => Promise<MassPropertiesRead>;
  /** Why drawing edits are refused, or null. */
  editDisabledReason: string | null;
  onCommand: (command: AnyCommand) => boolean;
  onStatus: (
    message: string,
    options?: {
      immediate?: boolean;
      refusal?: boolean;
      tone?: 'ready' | 'warning';
    }
  ) => void;
  /**
   * A notice that offers Undo, for a delete that removes more than was
   * clicked (a sheet's views, a view's sections and dimensions). Absent,
   * it is a plain status.
   */
  onAnnounceUndoable?: (message: string) => void;
  /**
   * What a plain wheel does, as in Build (Settings > Controls): a notch
   * zooms, a trackpad swipe pans. Auto when absent.
   */
  pointerNavigation?: PointerNavigationMode;
  /**
   * D06: the sheet on screen as the assistant reads it, or null when there
   * is none. Called whenever what it measures changes.
   */
  onAssistantSource?: (source: DrawingAssistantSource | null) => void;
  /**
   * The sheet on screen, or null when there is none (and when the workspace
   * closes). The stage's guidance reads it: which sheet is open is this
   * workspace's own state.
   */
  onActiveSheetChange?: (sheetId: DrawingSheetId | null) => void;
  /**
   * Whether a view is picked on it: what the stage's step chip speaks to.
   */
  onViewPickedChange?: (picked: boolean) => void;
  /**
   * An assistant proposal's annotations for one sheet, drawn in place of
   * the sheet's own while the proposal is previewed.
   */
  previewAnnotations?: {
    sheetId: DrawingSheetId;
    annotations: DrawingAnnotation[];
  } | null;
  /**
   * U12: Draw's tools for the workspace's command bar, whenever what one
   * of them can do changes, and null when the workspace closes. A row runs
   * the handler the tool's key and toolbar button run.
   */
  onToolBridge?: (bridge: DrawingToolBridge | null) => void;
  /**
   * D01 (v171): the 3D camera's current pose, or null when the viewport
   * has reported none yet; a custom view is made to look the way it does.
   */
  readCameraPose?: () => {
    position: readonly [number, number, number];
    target: readonly [number, number, number];
    up?: readonly [number, number, number] | undefined;
  } | null;
}

type SheetStatus =
  | { kind: 'ready'; fingerprint: string }
  | { kind: 'pending' }
  | { kind: 'stale'; fingerprint: string }
  | {
      kind: 'replaced';
      fingerprint: string;
      replacements: { from: BodyId; to: BodyId }[];
    }
  | { kind: 'missing'; bodyNames: string[] };

type ViewState =
  | {
      state: 'ready';
      projection: ViewProjection;
      /**
       * F06 (#2463): of a view on another row whose one build waited on a
       * font or a source, the fonts it was drawn with: once one lands the
       * view is drawn again, whether or not Draw is open then.
       */
      waitingAt?: string;
      /**
       * #2840: the bodies this projection drew from a pinned part's own
       * row, each with that row's cache key. Read by everything else that
       * asks how a part was drawn, so nothing trusts a row's later answer
       * for a projection made without it.
       */
      partRows?: ReadonlyMap<BodyId, string>;
      /**
       * #2840: the one build of each of those rows it was drawn from
       * (`drawRowSerial`), by row cache key: what the view measures and
       * calls out must be read from that same build, never a later one.
       */
      partBuilds?: ReadonlyMap<string, number>;
    }
  | { state: 'projecting' }
  | {
      state: 'error';
      message: string;
      /**
       * F06 (#2463): its configuration row has no build to draw (it failed,
       * or this host builds no other row). The sheet labels the view only
       * "Not built", so a long reason never runs off the paper; the reason
       * is its tooltip, and the banner, readout and panel say it in full.
       */
      notBuilt?: true;
      /**
       * #2900: of a section refused beside pinned parts' own rows' cuts, the
       * one build of each of those rows it was refused with: a newer answer
       * may cut a part it could not, so the view is drawn again.
       */
      partBuilds?: ReadonlyMap<string, number>;
      /**
       * #2554: of a refusal read from a row's build that waited on a font or
       * a source, the fonts and sources it was read with (as a ready view's
       * `waitingAt`): once one lands the view is drawn again.
       */
      waitingAt?: string;
    };

function sheetStatus(
  document: ProjectDocument,
  sheet: DrawingSheet,
  bodies: DrawingWorkspaceProps['bodies'],
  geometryPending: boolean,
  fingerprint: string | null,
  /**
   * AS03 (v114): the fence a model fingerprint gives `fenced` (this sheet,
   * or the sheet as a body replacement will save it).
   */
  fence: (base: string, fenced: DrawingSheet) => string = (base) => base,
  /**
   * The fence the sheet was saved with, as its views now read it
   * (`storedSheetFence`): `sheet` here may be without its views on other
   * configuration rows (F06), which the rows' part of the fence is for.
   */
  stored: string = storedSheetFence(sheet, false),
  /**
   * #2840: bodies drawn from pinned parts' own rows that the active build
   * does not show: not missing, as a body only another row builds is not.
   */
  drawnElsewhere: ReadonlySet<BodyId> = new Set()
): SheetStatus {
  const ids = sheetBodyIds(sheet).filter((id) => !drawnElsewhere.has(id));
  // While the model rebuilds, `bodies` may not have caught up with the
  // document (a reload, or an undo that brings a body back): absence there
  // is not deletion yet, so wait before calling anything missing.
  if (geometryPending) return { kind: 'pending' };
  const missing = ids.filter((id) => !bodies[id] || bodies[id].consumed);
  if (missing.length > 0) {
    const replacements = drawingBodyReplacements(document, bodies, ids);
    if (replacements && replacements.length > 0) {
      const targets = new Map(replacements.map(({ from, to }) => [from, to]));
      const fingerprint = drawingSourceFingerprint(bodies, [
        ...new Set(ids.map((id) => targets.get(id) ?? id))
      ]);
      if (fingerprint)
        return {
          kind: 'replaced',
          // Its exploded placements are read off the successor bodies the
          // Update saves, so the sheet is current once it is updated.
          fingerprint: fence(fingerprint, {
            ...sheet,
            views: sheet.views.map((view) => ({
              ...view,
              bodyIds: view.bodyIds.map((id) => targets.get(id) ?? id)
            }))
          }),
          replacements
        };
    }
  }
  if (missing.length > 0)
    return {
      kind: 'missing',
      bodyNames: missing.map((id) => bodies[id]?.name ?? 'a deleted body')
    };
  if (!fingerprint) return { kind: 'pending' };
  // #2435: what it names of the active build is not what it is fenced to.
  return withoutActiveDraw(fingerprint) === stored
    ? { kind: 'ready', fingerprint }
    : { kind: 'stale', fingerprint };
}

/** What a view draws, independent of the model state it draws it from. */
function viewIntentKey(view: DrawingView): string {
  const cut = view.section
    ? `|section:${view.section.depth}${
        // D03 (v91): a free section projects in its own frame.
        view.section.frame
          ? `|frame:${[view.section.frame.direction, view.section.frame.x]
              .map((v) => `${v.x},${v.y},${v.z}`)
              .join('|')}`
          : ''
      }${
        // v93: a stepped section's steps.
        view.section.steps?.length
          ? `|steps:${view.section.steps.map((step) => `${step.at}@${step.depth}`).join(',')}`
          : ''
      }`
    : '';
  // D03 (v81): an auxiliary view projects in its own frame.
  const aux = view.auxiliary
    ? `|aux:${[view.auxiliary.direction, view.auxiliary.x]
        .map((v) => `${v.x},${v.y},${v.z}`)
        .join('|')}`
    : '';
  // F06: a view on another configuration row (`projectionSheet`).
  const row = view.configurationId ? `|row:${view.configurationId}` : '';
  // AS03 (v114): an exploded view places its parts; the sheet's fence
  // carries where.
  const exploded = view.exploded ? '|exploded' : '';
  // D01 (v171): a custom view projects in its own frame.
  const custom = drawingCustomFrameKey(view);
  // #2840: the bodies it draws from pinned parts' own rows.
  const parts = (view as ProjectionView).partRows;
  const partRows = parts ? `|parts:${parts}` : '';
  return `${view.orientation}|${view.hiddenLines}|${[...view.bodyIds].sort().join(',')}${cut}${aux}${custom}${row}${exploded}${partRows}`;
}

/**
 * F06: `sheet` as a kept drawing's projection keys read it: each view on
 * the row it drew when kept, by that drawing's configuration table and model
 * content, rather than the model's current active row.
 */
function keptProjectionSheet(
  sheet: DrawingSheet,
  kept: Pick<KeptDrawing, 'configurations' | 'configurationKey' | 'partRows'>
): DrawingSheet {
  return projectionSheet(
    sheet,
    viewConfigurationRows(
      sheet,
      kept.configurations ? { configurations: kept.configurations } : {}
    ),
    kept.configurationKey,
    kept.partRows
  );
}

/**
 * `view` with the row its counterpart in `keyed` carries, and the bodies it
 * draws from pinned parts' own rows (`projectionSheet`).
 */
function keyedLike(keyed: DrawingSheet, view: DrawingView): DrawingView {
  const counterpart: ProjectionView | undefined = keyed.views.find(
    (entry) => entry.viewId === view.viewId
  );
  const {
    configurationId: _own,
    partRows: _parts,
    ...rest
  } = view as ProjectionView;
  const out: ProjectionView = counterpart?.configurationId
    ? { ...rest, configurationId: counterpart.configurationId }
    : rest;
  if (counterpart?.partRows) out.partRows = counterpart.partRows;
  return out;
}

/** #2840: no view of a sheet draws a pinned part from its own row. */
const NO_PART_ROW_SWAPS: SheetPartRowSwaps = new Map();

/** #2840: each view's bodies drawn from parts' own rows, with each row. */
function partSwapRows(
  swaps: SheetPartRowSwaps | undefined,
  /** Rows an export draws using the active configuration (#2463). */
  substituted?: ReadonlySet<string>
): Map<DrawingViewId, Map<BodyId, string>> {
  const out = new Map<DrawingViewId, Map<BodyId, string>>();
  for (const [viewId, bodies] of swaps ?? []) {
    const rows = new Map<BodyId, string>();
    for (const [bodyId, swap] of bodies)
      if (!substituted?.has(swap.rowId)) rows.set(bodyId, swap.rowId);
    if (rows.size > 0) out.set(viewId, rows);
  }
  return out;
}

/** #2840: every body a sheet draws from a part's own row, with its row. */
function partSwapList(swaps: SheetPartRowSwaps): [BodyId, string][] {
  return [...swaps.values()].flatMap((bodies) =>
    [...bodies].map(([bodyId, swap]): [BodyId, string] => [bodyId, swap.rowId])
  );
}

/** #2840: `sheet` without the bodies its views draw from parts' own rows. */
function withoutPartRows<T extends Pick<DrawingSheet, 'views'>>(
  sheet: T,
  swaps: SheetPartRowSwaps
): T {
  if (swaps.size === 0) return sheet;
  return {
    ...sheet,
    views: sheet.views.map((view) => {
      const drawn = swaps.get(view.viewId);
      return drawn
        ? { ...view, bodyIds: view.bodyIds.filter((id) => !drawn.has(id)) }
        : view;
    })
  };
}

/** Each row build Draw has drawn from, numbered as it lands. */
const drawRowSerials = new WeakMap<object, number>();
let nextDrawRowSerial = 0;

/**
 * #2840: the number of one build of a row (`DrawRowEntry.read`): two
 * answers for one row key, the second asked after the first was let go,
 * are told apart, so a view drawn from one never measures the other.
 */
function drawRowSerial(read: object): number {
  let serial = drawRowSerials.get(read);
  if (serial === undefined) {
    serial = ++nextDrawRowSerial;
    drawRowSerials.set(read, serial);
  }
  return serial;
}

/**
 * #2840: how a view whose projection drew pinned parts from their rows
 * (`ViewState.partRows`) stands against those rows' answers now, all of
 * them in: null while each is the very build it was drawn from
 * (`ViewState.partBuilds`), so what the view measures and calls out of a
 * part is read from the build its outlines are; otherwise not built where a
 * feature failed in the row or the row no longer shows the part, and
 * projecting while it is drawn again from the row's newer answer.
 */
function partRowsDrawnState(
  drawn: Extract<ViewState, { state: 'ready' }>,
  rows: ReadonlyMap<string, RowBodiesState>,
  document: ProjectDocument
): ViewState | null {
  // Drawn again from a row's newer answer, whether that build drew a part
  // from the row or, not showing it, as the active row has it.
  for (const [rowKey, serial] of drawn.partBuilds ?? []) {
    const entry = rows.get(rowKey);
    if (entry?.state === 'ready' && entry.serial !== serial)
      return { state: 'projecting' };
  }
  for (const [bodyId, rowKey] of drawn.partRows ?? []) {
    const entry = rows.get(rowKey);
    if (entry?.state !== 'ready') return { state: 'projecting' };
    const rowName =
      document.configurations?.rows.find(
        (row) => row.id === rowKey.split(ROW_SEPARATOR)[0]
      )?.name ?? rowKey.split(ROW_SEPARATOR)[0]!;
    if (entry.standIn && !entry.waiting)
      return {
        state: 'error',
        message: `${
          entry.failedFeatures.length > 0
            ? entry.failedFeatures.map((name) => `“${name}”`).join(', ')
            : 'A feature'
        } failed to rebuild in the configuration “${rowName}”, which a part this view draws shows.`,
        notBuilt: true
      };
    if (!partRowShows(entry.bodies, entry.row, bodyId))
      return {
        state: 'error',
        message: `${entry.bodies[bodyId]?.name ?? bodyId} is not built in its part’s configuration “${rowName}”.`,
        notBuilt: true
      };
  }
  return null;
}

/**
 * #2840 (PR 3): the key of a section's cut of the parts it draws from one
 * part row (`rowKey`), asked of that row's build apart from any other cut
 * on the plane: a refusal of these parts (one the row does not build, say)
 * is theirs alone, never a view's on that row (F06) or another's parts.
 */
function partSectionKey(view: DrawingView, rowKey: string): string {
  const bodies = [...projectionViewPartRows(view)]
    .flatMap(([bodyId, key]) => (key === rowKey ? [bodyId] : []))
    .sort();
  return `${sectionPlaneKey(view)}|parts:${bodies.join(',')}`;
}

/**
 * #2840: whether a configuration row's build shows `bodyId`: built there,
 * not consumed and not hidden by a parameter. Where it does not, the part
 * the body is made for is not known for certain to be that body there, and
 * the view draws it as the active row does.
 */
function partRowShows(
  bodies: RowBodies,
  row: ProjectDocument,
  bodyId: BodyId
): boolean {
  const body = bodies[bodyId];
  return (
    !!body && !body.consumed && !getParameterHiddenBodyIds(row).has(bodyId)
  );
}

function projectionKey(fingerprint: string, view: DrawingView): string {
  return `${fingerprint}|${viewIntentKey(view)}`;
}

const PAPER_SIZES = Object.keys(DRAWING_PAPER_SIZES_MM) as DrawingPaperSize[];

/** What sheets not on screen may keep of their projections. */
const INACTIVE_PROJECTION_BYTES = 32 * 1024 * 1024;

/**
 * F06: what sheets not on screen may keep of other configuration rows'
 * bodies (their meshes and topology, `rowBodiesBytes`): the builds cached
 * for their views, and the builds their kept drawings measured. Past it the
 * least recently shown go, and are built again when their sheet is shown.
 */
const INACTIVE_ROW_BODIES_BYTES = 64 * 1024 * 1024;
let inactiveRowBodiesBytes = INACTIVE_ROW_BODIES_BYTES;

function viewStateBytes(entry: ViewState): number {
  if (entry.state !== 'ready') return 0;
  let bytes = 0;
  for (const buffer of projectionBuffers(entry.projection))
    bytes += buffer.byteLength;
  return bytes;
}

/**
 * The projections of the project last drawn, kept while Draw is closed. The
 * workspace mounts only in Draw, so leaving it for Build and coming back
 * would otherwise project every view again, which on a detailed part takes
 * seconds. Keys name the model state and the view's intent, so an edit made
 * in the meantime simply misses; the open sheet's pruning bounds the rest.
 * Opening another project starts empty.
 */
let retainedProjections: {
  projectId: string;
  selectedSheetId?: DrawingSheetId;
  cache: Map<string, ViewState>;
  kept: Map<DrawingSheetId, KeptDrawing[]>;
  /** Each sheet's zoom and pan, by the workspace's `zoomKey`. */
  zooms: Map<string, SheetZoom>;
  selectedViewId: DrawingViewId | null;
} | null = null;

/**
 * Kept drawings per sheet, newest first: the one before the latest Update
 * as well, so undoing the Update brings that drawing back.
 */
const KEPT_DRAWINGS_PER_SHEET = 2;

/**
 * #2435: the drawings a sheet keeps, latest first: those of up to
 * `KEPT_DRAWINGS_PER_SHEET` fences it can be shown for, and of each fence up
 * to as many of the active builds a view pinned to the active row drew
 * (`ACTIVE_DRAW_FENCE`), so switching rows never pushes out the drawing of
 * another fence, nor, while a fence has no more than two, the one a switch
 * back draws on again. A third pushes out the oldest, as a third fence does.
 */
function keptWithinLimit<T extends { fingerprint: string }>(
  drawings: readonly T[]
): T[] {
  const perFence = new Map<string, number>();
  return drawings.filter((entry) => {
    const fence = withoutActiveDraw(entry.fingerprint);
    const count = perFence.get(fence);
    const full =
      count === undefined
        ? perFence.size >= KEPT_DRAWINGS_PER_SHEET
        : count >= KEPT_DRAWINGS_PER_SHEET;
    if (full) return false;
    perFence.set(fence, (count ?? 0) + 1);
    return true;
  });
}

/** Two keyed elements in this order, or the other way round. */
const inOrder = (swapped: boolean, first: ReactNode, second: ReactNode) =>
  swapped ? [second, first] : [first, second];

/** What the sheet's chip says when nothing is asked of anyone. */
const UP_TO_DATE = 'Drawing up to date';
/** The export buttons' titles, and the same while the sheet is outdated. */
const EXPORT_TITLES = {
  pdf: 'Export this sheet as a vector PDF',
  svg: 'Export this sheet as SVG',
  dxf: 'Export this sheet as DXF (R12, paper millimeters, a layer per line kind)'
} as const;
const OUTDATED_EXPORT_TITLES = {
  pdf: 'Export this sheet as drawn, before the latest model change',
  svg: 'Export this sheet as SVG, as drawn before the latest model change',
  dxf: 'Export this sheet as DXF, as drawn before the latest model change'
} as const;

/** How far a finger may drift and still tap an annotation tool's pick. */
const PICK_TAP_SLOP_PX = 10;

/**
 * A sheet's last complete drawing: its views' projections by view intent and
 * the bodies its dimensions measured, under the fingerprint it was drawn at.
 * A sheet whose model has since changed keeps drawing, dimensioning and
 * exporting from it until an Update rebinds the sheet to the current model.
 */
interface KeptDrawing {
  fingerprint: string;
  bodies: DrawingWorkspaceProps['bodies'];
  projections: Map<string, ViewProjection>;
  /**
   * M01: the hole callouts of the document it was drawn from, so a kept
   * sheet calls its holes out as drawn until it is Updated.
   */
  holes: HoleCalloutLookup;
  /** AS03 (v114): where its exploded views placed the parts it drew. */
  explodedMatrices: ReadonlyMap<BodyId, readonly number[]> | null;
  /**
   * The parts list its balloons and tables numbered, so a kept sheet's
   * parts list and balloons stay those of the assembly its views drew.
   */
  bom: SheetBom | undefined;
  /**
   * #2840 (PR 3): whether its sheet listed parts (a parts list or a
   * balloon) when it was kept: only then is `bom` read as the sheet's
   * pinned parts show, from their own rows.
   */
  listsParts: boolean;
  /**
   * F06: the configuration table and model content it was drawn at, so
   * each view finds the row it drew then (`keptKeyView`), not the row the
   * model has since switched to.
   */
  configurations: ProjectDocument['configurations'];
  /**
   * #2840: every body a part then pinned to a configuration may have been
   * drawn as (`allPinnedPartBodies`), so it is held while it draws one.
   */
  pinnedBodies: ReadonlySet<BodyId>;
  configurationKey: string;
  /**
   * #2840: each view's bodies drawn from pinned parts' own rows, with each
   * row, as its projections were keyed (`projectionSheet`); and of those,
   * the bodies the rows' builds showed (`partRowShows`), with each row's
   * cache key, by the projection's view intent (`viewIntentKey`), as
   * `projections` holds them: what each projection drew and measured from
   * the rows.
   */
  partRows: ReadonlyMap<DrawingViewId, ReadonlyMap<BodyId, string>>;
  partRowsDrawn: ReadonlyMap<string, ReadonlyMap<BodyId, string>>;
  /**
   * #2840 (PR 3): the one build of each part row each projection was drawn
   * from (`ViewState.partBuilds`), by view intent. Kept again only while
   * each is the build whose bodies `rowBodies` keeps: a projection kept from
   * another build is let go, never measured against it.
   */
  partBuilds: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /**
   * F06: each other row's bodies its views measured, by cache key: only the
   * bodies those views draw (`scopedRowBodies`).
   */
  rowBodies: ReadonlyMap<string, RowBodies>;
  /**
   * F06: each other row's hole callouts, by cache key, read when it was
   * drawn: a view on a row calls its bores out as that row sized them, not
   * as `holes` (the active row's) does. Null where the row could not be read.
   */
  rowHoles: ReadonlyMap<string, HoleCalloutLookup | null>;
  /** When it was last kept, in keeping order: the oldest go first. */
  stamp: number;
  /**
   * When the sheet was first drawn complete from this model (epoch
   * milliseconds), for an export of it to say which drawing was written.
   */
  drawnAt: number;
}

let keptStamp = 0;

/**
 * When a kept drawing was drawn, as an export of it says: the time, with
 * the day when that is not today.
 */
export function keptDrawingWhen(drawnAt: number, now: number): string {
  const drawn = new Date(drawnAt);
  const time = drawn.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });
  return drawn.toDateString() === new Date(now).toDateString()
    ? `at ${time}`
    : `on ${drawn.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
}

/**
 * F06: lets the oldest kept drawings go while what the kept drawings hold of
 * other rows' bodies is over budget. `shown` (the drawing just kept) stays,
 * and a build the row cache still holds costs a kept drawing nothing. A
 * drawing is let go whole, never left with views it can no longer measure:
 * its sheet, if the model has changed since, asks for an Update again.
 */
function pruneKeptRowBodies(
  kept: Map<DrawingSheetId, KeptDrawing[]>,
  shown: KeptDrawing,
  cache: ReadonlyMap<string, RowBodiesState>
): void {
  const free = new Set<RowBodies>();
  for (const entry of cache.values())
    if (entry.state === 'ready') free.add(entry.bodies);
  const evicted = new Set(
    rowBodiesEvictions(
      [...kept.values()]
        .flat()
        .sort((a, b) => a.stamp - b.stamp)
        .map((drawing) => ({
          holder: drawing,
          records: [...drawing.rowBodies.values()],
          active: drawing === shown
        })),
      inactiveRowBodiesBytes,
      free
    )
  );
  if (evicted.size === 0) return;
  for (const [sheetId, drawings] of [...kept]) {
    const left = drawings.filter((drawing) => !evicted.has(drawing));
    if (left.length > 0) kept.set(sheetId, left);
    else kept.delete(sheetId);
  }
}

function retainedFor(projectId: string) {
  if (retainedProjections?.projectId !== projectId)
    retainedProjections = {
      projectId,
      cache: new Map(),
      kept: new Map(),
      zooms: new Map(),
      selectedViewId: null
    };
  return retainedProjections;
}

/**
 * The sheet to show on opening `projectId`: the one shown in this visit, else
 * the one last shown on this device (#2104). An id no sheet has any more
 * falls back to the project's opening sheet.
 */
function shownSheetFor(projectId: string): DrawingSheetId | null {
  return (
    retainedFor(projectId).selectedSheetId ??
    (loadActiveSheet(projectId) as DrawingSheetId | null)
  );
}

function projectionCacheFor(projectId: string): Map<string, ViewState> {
  return retainedFor(projectId).cache;
}

function keptDrawingsFor(
  projectId: string
): Map<DrawingSheetId, KeptDrawing[]> {
  return retainedFor(projectId).kept;
}

/** Forgets the retained projections and kept drawings; for tests. */
// D07: the PMI labels draw frames with the drawing's own geometry, loaded
// with this chunk rather than shared out of it.
export {
  datumFeatureLayout,
  featureControlFrameLayout
} from '../lib/drawing/toleranceFrames';

export function resetRetainedProjections(
  options: {
    /** F06: the inactive row-bodies budget, to exercise its eviction. */
    inactiveRowBodiesBytes?: number;
  } = {}
): void {
  retainedProjections = null;
  resetDrawRows();
  inactiveRowBodiesBytes =
    options.inactiveRowBodiesBytes ?? INACTIVE_ROW_BODIES_BYTES;
}

/**
 * F06: the body ids held for other configuration rows, by cache key: in the
 * row cache, and in each kept drawing; for tests.
 */
export function retainedRowBodyIds(projectId: string): {
  cached: Record<string, string[]>;
  kept: Record<string, string[]>[];
} {
  const retained = retainedFor(projectId);
  const ids = (bodies: RowBodies) => Object.keys(bodies).sort();
  return {
    cached: heldDrawRowBodies(projectId),
    kept: [...retained.kept.values()]
      .flat()
      .map((drawing) =>
        Object.fromEntries(
          [...drawing.rowBodies].map(([key, bodies]) => [key, ids(bodies)])
        )
      )
  };
}

/** Projections for the sheet's views, cached by model and view intent. */
function useViewProjections(
  sheet: DrawingSheet | null,
  /** Every projection key some sheet draws of the current model. */
  wanted: ReadonlySet<string>,
  status: SheetStatus | null,
  document: ProjectDocument,
  requestTessellation: DrawingWorkspaceProps['requestTessellation'],
  requestSection: DrawingWorkspaceProps['requestSection'],
  /** AS03 (v114): where exploded views draw each assembly body. */
  explodedMatrices: ReadonlyMap<BodyId, readonly number[]> | null = null,
  /**
   * F06 (#2463): each row the sheet's views draw, by row key, as Draw's one
   * row cache holds it (`useDrawRows`): a row view is projected from its
   * row's one answer and from nothing else. Null: a host that builds no
   * other row, so such a view draws nothing.
   */
  drawRows: ReadonlyMap<string, DrawRowEntry> | null = null,
  /** Changes as a text font or a source lands in the worker. */
  resources = '',
  /** Counts the geometry worker's respawns. */
  workerSpawns = 0,
  explodedRefusals = NO_EXPLODED_VIEW_REFUSALS,
  /** Whether the active build shows a body (#2840, PR 3: a section's cut). */
  isLive: (bodyId: BodyId) => boolean = () => true
): Map<DrawingViewId, ViewState> {
  const client = useRef<DrawingProjectionClient | null>(null);
  /** Aborted on close: abandons tessellations still queued or running. */
  const closed = useRef<AbortController | null>(null);
  const cache = useRef(projectionCacheFor(document.projectId));
  cache.current = projectionCacheFor(document.projectId);
  /**
   * The 'projecting' markers this workspace put in the cache, so closing it
   * takes back only its own: the cache outlives it, and a marker left behind
   * would keep the next workspace from ever asking for that view.
   */
  const markers = useRef(new Map<string, ViewState>());
  /**
   * The canonical tessellations of the model the sheet on screen is fenced
   * to, per body, so a pass that only toggles hidden lines does not mesh
   * again. Dropped when the fingerprint changes.
   */
  const tessellations = useRef<{
    fingerprint: string;
    /** By tessellation key (`rowBodyKey`): body id, on its configuration row. */
    bodies: Map<string, ProjectionBodyInput>;
    /** D03 cut bodies, per section plane (`sectionPlaneKey`). */
    sections: Map<string, Record<string, SectionBodyInput>>;
  } | null>(null);
  // Read when a pass starts, not effect inputs: a drawing edit replaces the
  // document without changing the model a ready sheet draws.
  const latest = useRef({
    document,
    requestTessellation,
    requestSection,
    explodedMatrices,
    drawRows,
    isLive
  });
  latest.current = {
    document,
    requestTessellation,
    requestSection,
    explodedMatrices,
    drawRows,
    isLive
  };
  /** Failed requests per view, so a worker that keeps failing is not retried forever. */
  const failures = useRef(new Map<string, number>());
  const lastResources = useRef(resources);
  /**
   * #2463: views the worker could not draw, three times, with why: shown,
   * never kept under the view's key, and never asked for again by a pass:
   * cleared only when the worker respawns, a font lands, or the model is
   * built again.
   */
  const outages = useRef(new Map<string, string>());
  const outageTrigger = useRef(`${workerSpawns}|${resources}`);
  const lastFingerprint = useRef<string | null>(null);
  const mounted = useRef(false);
  /**
   * One batch at a time: while one is out, a pass asks for nothing, and the
   * answer's revision runs the next pass for whatever the sheet on screen
   * still lacks. Nothing is ever superseded, so two requests can never take
   * turns cancelling each other's views.
   */
  const outstanding = useRef(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    mounted.current = true;
    const owned = new DrawingProjectionClient();
    const lifetime = new AbortController();
    client.current = owned;
    closed.current = lifetime;
    const ownMarkers = markers.current;
    return () => {
      mounted.current = false;
      for (const [key, marker] of ownMarkers)
        if (cache.current.get(key) === marker) cache.current.delete(key);
      ownMarkers.clear();
      lifetime.abort();
      owned.dispose();
      client.current = null;
      closed.current = null;
    };
  }, []);
  const fingerprint = status?.kind === 'ready' ? status.fingerprint : null;
  useEffect(() => {
    // Keep the cache to what this model's sheets still draw: a deleted view
    // or sheet (the last one included), or a view whose bodies or hidden
    // lines changed, frees its projection. Sheets not on screen keep theirs
    // only within a byte budget, least recently shown first out.
    pruneProjectionCache(
      cache.current,
      wanted,
      new Set(
        sheet && fingerprint
          ? sheet.views.map((view) => projectionKey(fingerprint, view))
          : []
      ),
      INACTIVE_PROJECTION_BYTES,
      viewStateBytes
    );
    for (const key of failures.current.keys())
      if (!wanted.has(key)) failures.current.delete(key);
    // #2463: the worker is back (the model built again, or a font landed):
    // what it could not take is asked again.
    const trigger = `${workerSpawns}|${resources}`;
    if (
      (fingerprint !== null && lastFingerprint.current === null) ||
      outageTrigger.current !== trigger
    ) {
      for (const key of outages.current.keys()) failures.current.delete(key);
      outages.current.clear();
      outageTrigger.current = trigger;
    }
    lastFingerprint.current = fingerprint;
    if (
      !sheet ||
      !fingerprint ||
      !client.current ||
      !closed.current ||
      outstanding.current
    )
      return;
    // Every view this pass still needs goes in one request, with each body's
    // geometry once however many views draw it. A section view's bodies are
    // the model's cut by its plane, asked for once per plane.
    const views: DrawingProjectionViewRequest[] = [];
    // F06: bodies by tessellation key (`rowBodyKey`): a view on another
    // configuration row meshes that row's bodies, kept apart from the
    // active row's.
    const bodyIds = new Set<string>();
    const bodyOf = new Map<string, { row: string | null; id: BodyId }>();
    /** A section's plane, on its view's configuration row. */
    const planeOf = (view: DrawingView): string | null => {
      const plane = sectionPlaneKey(view);
      const cacheKey = projectionViewCacheKey(view);
      return plane && cacheKey ? `${cacheKey}${ROW_SEPARATOR}${plane}` : plane;
    };
    const cuts = new Map<
      string,
      {
        plane: ReturnType<typeof drawingSectionCut>;
        row: string | null;
        /** The plane's own key (`sectionPlaneKey`), as a row's answer has it. */
        plainKey: string;
        bodyIds: Set<BodyId>;
        views: DrawingView[];
      }
    >();
    const sectionKeys = new Map<string, DrawingView>();
    /**
     * AS03 (v114): an exploded view's placed bodies, by projection input
     * key: the tessellation they are moved from and where to.
     */
    const placedOf = new Map<
      string,
      { base: string; matrix: readonly number[] }
    >();
    const passMarkers = new Map<string, ViewState>();
    /** F06: the plain (not section) views of this pass, by their row. */
    const viewKeysByRow = new Map<string, string[]>();
    // F06 (#2463): each configuration row a view draws, from its one
    // answer in Draw's row cache: its views are projected from the
    // tessellations and cuts that answer holds. A row still being asked
    // for, or that the worker could not answer, is not drawn by this pass
    // (nor asked for: the cache asks); a row that fails fails its views for
    // good, in the configuration table's words.
    const { document: model, drawRows: rows } = latest.current;
    // #2463: a font or a source landed. Every view drawn from a build that
    // waited on one is drawn again, on any sheet, open or not (the cache
    // outlives this workspace, and is swept whenever it is read). Never
    // exported meanwhile: such a view is not drawn until its new build is.
    // #2554: and every view refused from such a build is read again.
    for (const [key, entry] of [...cache.current])
      if (
        (entry.state === 'ready' || entry.state === 'error') &&
        entry.waitingAt !== undefined &&
        entry.waitingAt !== resources
      )
        cache.current.delete(key);
    if (lastResources.current !== resources) {
      lastResources.current = resources;
      const known = tessellations.current;
      if (known)
        for (const map of [known.bodies, known.sections])
          for (const key of [...map.keys()])
            if (key.includes(ROW_SEPARATOR)) map.delete(key);
    }
    /** F06: each row's one answer this pass draws from. */
    const rowReads = new Map<
      string,
      Exclude<DrawingRowBuild, { kind: 'failed' }>
    >();
    /** #2463: the fonts a row view's waiting build was drawn with. */
    const viewWaiting = new Map<string, string>();
    /** #2840: each view's bodies drawn from a pinned part's own row. */
    const viewPartRows = new Map<string, ReadonlyMap<BodyId, string>>();
    /** #2840: and the one build of each such row it is drawn from. */
    const viewPartBuilds = new Map<string, ReadonlyMap<string, number>>();
    /** #2840 (PR 3): each section's parts cut in their own rows' builds. */
    const viewPartCuts = new Map<
      string,
      ReadonlyMap<BodyId, { rowKey: string; body: DrawingSectionBody }>
    >();
    /** Whether this pass answered a view itself, with no request. */
    let answered = false;
    for (const view of sheet.views) {
      if (view.exploded && explodedViewRefusal(view, explodedRefusals))
        continue;
      const key = projectionKey(fingerprint, view);
      // #2840: a view drawn from a build of a part's row that the row has
      // since answered again is drawn again from the new answer (a failed
      // one fails it), never kept beside it; #2900: and a section refused
      // beside such a build is asked again.
      const kept = cache.current.get(key);
      if (
        (kept?.state === 'ready' || kept?.state === 'error') &&
        kept.partBuilds
      )
        for (const [rowKey, serial] of kept.partBuilds) {
          const entry = rows?.get(rowKey);
          if (
            (entry?.state === 'ready' &&
              drawRowSerial(entry.read) !== serial) ||
            entry?.state === 'failed'
          ) {
            cache.current.delete(key);
            break;
          }
        }
      if (cache.current.has(key) || passMarkers.has(key)) continue;
      // #2463: the worker could not draw it: never asked again by a pass.
      if (outages.current.has(key)) continue;
      const planeKey = planeOf(view);
      const row = projectionViewRow(view);
      if (row) {
        const entry = rows?.get(projectionViewCacheKey(view)!);
        if (!rows) {
          cache.current.set(key, {
            state: 'error',
            message: NO_ROW_BUILD,
            notBuilt: true
          });
          answered = true;
          continue;
        }
        // Being asked for, or the worker could not answer: not drawn now.
        if (!entry || entry.state === 'loading' || entry.state === 'outage')
          continue;
        if (entry.state === 'failed') {
          cache.current.set(key, {
            state: 'error',
            message: failedRowMessage(model, entry.read),
            notBuilt: true
          });
          answered = true;
          continue;
        }
        // #2463: a body the row's answer has no mesh for (the row hides
        // it, say) leaves only the views drawing it undrawn: never another
        // view of the row.
        if (!view.section) {
          const built = entry.read.built;
          const unbuilt = view.bodyIds.filter((id) => !built.tessellations[id]);
          if (unbuilt.length > 0) {
            cache.current.set(key, {
              state: 'error',
              message:
                built.tessellationError ??
                `${unbuilt
                  .map(
                    (id) => model.derived.bodyRepresentations[id]?.name ?? id
                  )
                  .join(', ')} ${
                  unbuilt.length === 1 ? 'is' : 'are'
                } not built in this configuration.`,
              notBuilt: true,
              // #2554: a build that waited may lack the body only for now.
              ...(entry.waitingAt !== undefined
                ? { waitingAt: entry.waitingAt }
                : {})
            });
            answered = true;
            continue;
          }
        }
        rowReads.set(row, entry.read);
        if (entry.waitingAt !== undefined)
          viewWaiting.set(key, entry.waitingAt);
      }
      // #2840: each pinned part's body drawn from its own row's one answer,
      // once that answer is in: never the active row's while it is built,
      // nor a failed row's. A row that does not show the body (suppressed,
      // consumed or hidden there) leaves it drawn as the active row has it.
      const partRows = projectionViewPartRows(view);
      const fromRow = new Map<BodyId, string>();
      const builds = new Map<string, number>();
      /** PR 3: a section's parts cut in their own rows' builds. */
      const partCuts = new Map<
        BodyId,
        { rowKey: string; body: DrawingSectionBody }
      >();
      if (partRows.size > 0) {
        let waits = false;
        let refusal: string | null = null;
        for (const [bodyId, rowKey] of partRows) {
          const entry = rows?.get(rowKey);
          if (!rows) {
            refusal = NO_ROW_BUILD;
            break;
          }
          if (!entry || entry.state === 'loading' || entry.state === 'outage') {
            waits = true;
            continue;
          }
          if (entry.state === 'failed') {
            refusal = failedRowMessage(model, entry.read);
            break;
          }
          const built = entry.read.built;
          // A feature failed in the row: none of its parts is drawn from
          // it, nor as the active row has them, but as not built.
          if (entry.read.kind === 'stand-in' && !isWaiting(entry.read)) {
            refusal = standInRowMessage(model, entry.read);
            break;
          }
          // A build that waited on a font or a source is drawn again once
          // one lands, whether it shows the body yet or not.
          if (entry.waitingAt !== undefined)
            viewWaiting.set(key, entry.waitingAt);
          // The build it is drawn by, whether it shows the body or not: a
          // newer answer draws it again.
          builds.set(rowKey, drawRowSerial(entry.read));
          if (!partRowShows(built.bodies, entry.read.row, bodyId)) continue;
          if (view.section) {
            // PR 3: a section cuts the part from the same build, by the
            // same plane; never the active row's cut beside its outlines.
            const made = built.sections[partSectionKey(view, rowKey)];
            // Not asked of this build yet: drawn once it is.
            if (!made) {
              waits = true;
              continue;
            }
            const body = 'bodies' in made ? made.bodies[bodyId] : undefined;
            // Not cut there (refused: wholly to one side of the plane, or
            // not built): drawn as the active row cuts it, and named.
            if (!body) continue;
            partCuts.set(bodyId, { rowKey, body });
          } else if (!built.tessellations[bodyId]) {
            refusal =
              built.tessellationError ??
              `${built.bodies[bodyId]?.name ?? bodyId} is not built in its part's configuration.`;
            break;
          }
          const partRow = rowKey.split(ROW_SEPARATOR)[0]!;
          rowReads.set(partRow, entry.read);
          fromRow.set(bodyId, rowKey);
        }
        if (refusal !== null) {
          cache.current.set(key, {
            state: 'error',
            message: refusal,
            notBuilt: true,
            // #2554: read from a build that waited: read again once it lands.
            ...(viewWaiting.has(key)
              ? { waitingAt: viewWaiting.get(key)! }
              : {})
          });
          answered = true;
          continue;
        }
        if (waits) continue;
        if (fromRow.size > 0) viewPartRows.set(key, fromRow);
        if (builds.size > 0) viewPartBuilds.set(key, builds);
        if (partCuts.size > 0) viewPartCuts.set(key, partCuts);
      }
      /** A body's tessellation key: its part's row's, or its view's. */
      const bodyKey = (id: BodyId) =>
        rowBodyKey(fromRow.get(id) ?? projectionViewCacheKey(view), id);
      const bodyRow = (id: BodyId) =>
        fromRow.has(id) ? fromRow.get(id)!.split(ROW_SEPARATOR)[0]! : row;
      if (planeKey && view.section) {
        const cut = cuts.get(planeKey) ?? {
          // v93: a stepped section's steps go with its plane.
          plane: drawingSectionCut(
            { ...view, section: view.section },
            sheet.views.find(
              (entry) => entry.viewId === view.section!.sourceViewId
            )?.orientation
          ),
          row,
          plainKey: sectionPlaneKey(view)!,
          bodyIds: new Set<BodyId>(),
          views: []
        };
        // The active row cuts what it would without part rows (the kernel
        // refuses a cut of bodies none of which the plane crosses, so the
        // set is never narrowed), less a part cut in its own row that the
        // model does not build (#2840, PR 3).
        for (const id of view.bodyIds)
          if (!fromRow.has(id) || latest.current.isLive(id))
            cut.bodyIds.add(id);
        cut.views.push(view);
        cuts.set(planeKey, cut);
        sectionKeys.set(key, view);
      } else {
        for (const id of view.bodyIds) {
          const key = bodyKey(id);
          bodyIds.add(key);
          bodyOf.set(key, { row: bodyRow(id), id });
        }
        const placements = view.exploded
          ? latest.current.explodedMatrices
          : null;
        const rowKey = row ?? '';
        viewKeysByRow.set(rowKey, [...(viewKeysByRow.get(rowKey) ?? []), key]);
        views.push({
          key,
          orientation: view.orientation,
          // D03 (v81) auxiliary and D01 (v171) custom views project in
          // their own frame.
          ...(view.auxiliary || view.customFrame
            ? { frame: drawingViewFrame(view) }
            : {}),
          hiddenLines: view.hiddenLines,
          // In the key's order: the lines come out in body order, and a view
          // whose bodies were removed and re-added must export the same bytes
          // whether its projection was cached or made after a reload.
          bodyIds: [...view.bodyIds].sort().map((id) => {
            const base = bodyKey(id);
            const matrix = placements?.get(id);
            if (!matrix) return base;
            // AS03 (v114): a part an exploded view moves is drawn from a
            // placed copy of the body's tessellation.
            const placed = `${base}${ROW_SEPARATOR}exploded`;
            placedOf.set(placed, { base, matrix });
            return placed;
          })
        });
      }
      const marker: ViewState = { state: 'projecting' };
      cache.current.set(key, marker);
      passMarkers.set(key, marker);
      markers.current.set(key, marker);
    }
    // Shown now: no request will answer these views.
    if (answered && passMarkers.size === 0) setRevision((value) => value + 1);
    if (passMarkers.size > 0) {
      outstanding.current = true;
      const owned = client.current;
      const { signal } = closed.current;
      if (tessellations.current?.fingerprint !== fingerprint)
        tessellations.current = {
          fingerprint,
          bodies: new Map(),
          sections: new Map()
        };
      const known = tessellations.current;
      // F06: a row's meshes and cuts are kept only while a view still draws
      // that row at that model content; a row edit replaces, not adds.
      const rowKeys = new Set(
        sheet.views.flatMap((view) => [
          ...[projectionViewCacheKey(view) ?? []].flat(),
          // #2840: and the rows pinned parts are drawn from.
          ...projectionViewPartRows(view).values()
        ])
      );
      for (const cache of [known.bodies, known.sections])
        for (const key of [...cache.keys()]) {
          const cut = key.lastIndexOf(ROW_SEPARATOR);
          if (cut >= 0 && !rowKeys.has(key.slice(0, cut))) cache.delete(key);
        }
      // F06 (#2463): a row view's bodies are its row's answer's meshes,
      // asked for nowhere else.
      for (const id of bodyIds) {
        const { row, id: bodyId } = bodyOf.get(id)!;
        const input = row
          ? rowReads.get(row)?.built.tessellations[bodyId]
          : undefined;
        if (input) known.bodies.set(id, input);
      }
      const missing = [...bodyIds].filter(
        (id) => !known.bodies.has(id) && bodyOf.get(id)!.row === null
      );
      const {
        document: current,
        requestTessellation: tessellate,
        requestSection: section
      } = latest.current;
      /** #2463: cuts the worker could not make: of the moment, not final. */
      const cutOutages = new Map<string, unknown>();
      /** A section refused by the kernel: final, not a transport failure. */
      const refusals = new Map<string, string>();
      /** #2900: the refused sections whose plane missed every body asked. */
      const misses = new Set<string>();
      /**
       * #2554: of a row's cut, the bodies asked of it that the row does not
       * build, each with why: left out of the cut, not refusing it.
       */
      const absent = new Map<string, Readonly<Record<string, string>>>();
      /** Each section view's bodies as this pass draws them. */
      const viewCuts = new Map<
        string,
        ReadonlyMap<BodyId, SectionViewBody<SectionBodyInput>>
      >();
      /** F06: rows whose bodies could not be meshed, with why. */
      const rowFailures = new Map<string, unknown>();
      /**
       * Forgets a view this pass could not draw, so the next pass asks
       * again; after two more tries it shows the error. A closed client (an
       * unmount, React's development remount) never counts.
       */
      const failView = (key: string, error: unknown) => {
        const marker = passMarkers.get(key);
        // A view already answered keeps its answer, and one another
        // workspace has asked for since is not this pass's to forget.
        markers.current.delete(key);
        if (!marker || cache.current.get(key) !== marker) return;
        const aborted = error instanceof Error && error.name === 'AbortError';
        const tries = (failures.current.get(key) ?? 0) + 1;
        if (!aborted) failures.current.set(key, tries);
        if (aborted || tries < 3) cache.current.delete(key);
        else if (isWorkerOutage(error)) {
          // #2463: of this moment, not of the view: said, never kept.
          cache.current.delete(key);
          outages.current.set(
            key,
            error instanceof Error ? error.message : 'Projection failed.'
          );
        } else
          cache.current.set(key, {
            state: 'error',
            message:
              error instanceof Error ? error.message : 'Projection failed.'
          });
      };
      const sectioned = [...cuts].map(([planeKey, cut]) => {
        // A cut kept from before holds every body asked of it now: a part
        // its own row no longer draws is cut here again.
        const had = known.sections.get(planeKey);
        if (had && [...cut.bodyIds].every((id) => had[id]))
          return Promise.resolve();
        // #2840 (PR 3): every body is a part cut in its own row.
        if (!cut.row && cut.bodyIds.size === 0) {
          known.sections.set(planeKey, {});
          return Promise.resolve();
        }
        if (cut.row) {
          // F06 (#2463): a row's cut is its row's answer's, made in its one
          // build: final either way.
          const made = rowReads.get(cut.row)?.built.sections[cut.plainKey];
          // #2554: the bodies the row does not build, left out of its cut:
          // only the views that draw one are refused for it.
          if (made?.missing) absent.set(planeKey, made.missing);
          if (made && 'bodies' in made)
            known.sections.set(planeKey, made.bodies);
          else {
            refusals.set(
              planeKey,
              made?.refusal ?? 'The section could not be cut.'
            );
            if (made?.missed) misses.add(planeKey);
          }
          return Promise.resolve();
        }
        if (!section)
          return Promise.resolve(
            refusals.set(planeKey, 'Section views cannot be drawn here.')
          ).then(() => undefined);
        return section(
          current,
          [...cut.bodyIds].sort(),
          cut.plane,
          signal
        ).then(
          (bodies) => {
            known.sections.set(planeKey, bodies);
          },
          (error: unknown) => {
            if (error instanceof Error && error.name === 'AbortError')
              throw error;
            // #2463: the worker went away under the cut: of the moment, so
            // its views are tried again, never refused for good.
            if (isWorkerOutage(error)) {
              cutOutages.set(planeKey, error);
              return;
            }
            refusals.set(
              planeKey,
              error instanceof Error
                ? error.message
                : 'The section could not be cut.'
            );
            // #2900: a miss, as the worker tells it apart from a failure.
            if ((error as { missed?: unknown } | null)?.missed === true)
              misses.add(planeKey);
          }
        );
      });
      Promise.all([
        missing.length > 0
          ? // One request per configuration row, each against that row.
            Promise.all(
              [
                ...missing.reduce((groups, key) => {
                  const row = bodyOf.get(key)!.row ?? '';
                  groups.set(row, [...(groups.get(row) ?? []), key]);
                  return groups;
                }, new Map<string, string[]>())
              ].map(async ([row, keys]) => {
                let meshed: Record<string, ProjectionBodyInput>;
                try {
                  meshed = await tessellate(
                    current,
                    keys.map((key) => bodyOf.get(key)!.id).sort(),
                    signal
                  );
                } catch (error) {
                  // F06: a row that cannot be built (a sketch its values
                  // leave unsolvable) fails its own views, not the sheet's.
                  // The active row ('') is a row like any other here.
                  if (error instanceof Error && error.name === 'AbortError')
                    throw error;
                  rowFailures.set(row, error);
                  return [];
                }
                return keys.flatMap((key) => {
                  const input = meshed[bodyOf.get(key)!.id];
                  return input ? [[key, input] as const] : [];
                });
              })
            ).then(
              (entries) =>
                Object.fromEntries(entries.flat()) as Record<
                  string,
                  ProjectionBodyInput
                >
            )
          : Promise.resolve<Record<string, ProjectionBodyInput>>({}),
        ...sectioned
      ])
        .then(([meshed]) => {
          // Closed while the geometry worker meshed: a disposed client
          // would start a fresh worker nobody stops.
          if (client.current !== owned) {
            const closed = new Error('Drawing closed.');
            closed.name = 'AbortError';
            throw closed;
          }
          // Nothing else on the sheet could be drawn: the whole request
          // failed, and is retried and reported as one.
          if (
            rowFailures.size > 0 &&
            cuts.size === 0 &&
            [...viewKeysByRow.keys()].every((row) => rowFailures.has(row))
          )
            throw rowFailures.values().next().value;
          for (const id of missing) {
            const input = meshed[id];
            if (input) known.bodies.set(id, input);
          }
          // F06: a row that could not be meshed answers its own views with
          // the reason, and the rest of the sheet is drawn.
          for (const [row, error] of rowFailures) {
            const failed = new Set(viewKeysByRow.get(row) ?? []);
            for (const key of failed) failView(key, error);
            for (let index = views.length - 1; index >= 0; index -= 1)
              if (failed.has(views[index]!.key)) views.splice(index, 1);
          }
          // Every body or none: a view missing one would look complete.
          const inputs: Record<string, ProjectionBodyInput> = {};
          for (const id of bodyIds) {
            if (rowFailures.has(bodyOf.get(id)!.row ?? '')) continue;
            const input = known.bodies.get(id);
            if (!input) throw new Error(`Body ${id} has no geometry to draw.`);
            inputs[id] = input;
          }
          for (const [key, { base, matrix }] of placedOf)
            if (inputs[base])
              inputs[key] = placedProjectionInput(inputs[base], matrix);
          // Section views project from their cut bodies; a body wholly in
          // front of the plane is simply not in the section. A refused cut
          // is shown on its view at once: retrying cannot change it.
          for (const [key, view] of sectionKeys) {
            const planeKey = planeOf(view)!;
            const outage = cutOutages.get(planeKey);
            if (outage !== undefined) {
              failView(key, outage);
              continue;
            }
            // #2554: a body its row does not build refuses only this view,
            // as the whole cut was refused for it before: never drawn from
            // anything else.
            const missing = absent.get(planeKey);
            const lacking = missing
              ? view.bodyIds.find((id) => missing[id] !== undefined)
              : undefined;
            const refusal =
              lacking !== undefined
                ? missing![lacking]
                : refusals.get(planeKey);
            const cut = known.sections.get(planeKey);
            // #2900: a plane that misses the row's bodies leaves a view
            // whose parts are all cut in their own rows drawn from those.
            const drawn = sectionViewCut<SectionBodyInput>(
              view.bodyIds,
              refusal !== undefined
                ? {
                    refusal,
                    ...(lacking === undefined && misses.has(planeKey)
                      ? { missed: true as const }
                      : {})
                  }
                : cut && { bodies: cut },
              viewPartCuts.get(key)
            );
            if ('refusal' in drawn) {
              markers.current.delete(key);
              cache.current.set(key, {
                state: 'error',
                message: drawn.refusal,
                ...(viewPartBuilds.has(key)
                  ? { partBuilds: viewPartBuilds.get(key)! }
                  : {}),
                // #2554: refused from a build that waited: read again once
                // what it waited on lands.
                ...(viewWaiting.has(key)
                  ? { waitingAt: viewWaiting.get(key)! }
                  : {})
              });
              continue;
            }
            viewCuts.set(key, drawn.bodies);
            const ids: string[] = [];
            for (const id of [...view.bodyIds].sort()) {
              const part = drawn.bodies.get(id);
              const body = part?.body;
              if (!body) throw new Error(`Body ${id} has no geometry to draw.`);
              if (body.indices.length === 0) continue;
              const inputKey = rowBodyKey(
                part?.rowKey ?? projectionViewCacheKey(view),
                sectionInputKey(view, id)
              );
              // Refused by the kernel: the projection cuts its mesh.
              inputs[inputKey] = body.approximate
                ? {
                    ...body,
                    clip: drawingSectionPlane({
                      ...view,
                      section: view.section!
                    })
                  }
                : body;
              ids.push(inputKey);
            }
            views.push({
              key,
              orientation: view.orientation,
              ...(view.section?.frame ? { frame: drawingViewFrame(view) } : {}),
              hiddenLines: view.hiddenLines,
              bodyIds: ids
            });
          }
          /** A section's projection, with its cut bodies' edges for D02. */
          const withSection = (
            key: string,
            projection: ViewProjection
          ): ViewProjection => {
            const view = sectionKeys.get(key);
            const cut = viewCuts.get(key);
            if (!view || !cut) return projection;
            const cutOf = (id: BodyId) => cut.get(id)?.body;
            const approximate = view.bodyIds
              .map((id) => cutOf(id)?.approximate)
              .find((reason) => reason !== undefined);
            return {
              ...projection,
              sectionEdges: Object.fromEntries(
                view.bodyIds.map((id) => [id, cutOf(id)?.edgeTopology ?? []])
              ),
              ...(approximate ? { sectionApproximate: approximate } : {})
            };
          };
          if (views.length === 0) return null;
          // Each view shows as soon as it is projected, not when the
          // slowest view of the sheet is done.
          return owned
            .project(inputs, views, (key, result) => {
              failures.current.delete(key);
              markers.current.delete(key);
              cache.current.set(
                key,
                result.ok
                  ? {
                      state: 'ready',
                      projection: withSection(key, result.projection),
                      ...(viewWaiting.has(key)
                        ? { waitingAt: viewWaiting.get(key)! }
                        : {}),
                      ...(viewPartRows.has(key)
                        ? { partRows: viewPartRows.get(key)! }
                        : {}),
                      ...(viewPartBuilds.has(key)
                        ? { partBuilds: viewPartBuilds.get(key)! }
                        : {})
                    }
                  : { state: 'error', message: result.error }
              );
              if (mounted.current) setRevision((value) => value + 1);
            })
            .then((results) => ({ results, withSection, views }));
        })
        .then(
          (answer) => {
            if (!answer) return;
            const { results, withSection, views: asked } = answer;
            for (const view of asked) {
              const result = results[view.key];
              // An answer clears the transport-failure count: retries are
              // counted per run of failures, not over the key's lifetime.
              failures.current.delete(view.key);
              markers.current.delete(view.key);
              cache.current.set(
                view.key,
                result?.ok
                  ? {
                      state: 'ready',
                      projection: withSection(view.key, result.projection),
                      ...(viewWaiting.has(view.key)
                        ? { waitingAt: viewWaiting.get(view.key)! }
                        : {}),
                      ...(viewPartRows.has(view.key)
                        ? { partRows: viewPartRows.get(view.key)! }
                        : {}),
                      ...(viewPartBuilds.has(view.key)
                        ? { partBuilds: viewPartBuilds.get(view.key)! }
                        : {})
                    }
                  : {
                      state: 'error',
                      message: result?.error ?? 'Projection failed.'
                    }
              );
            }
          },
          (error: unknown) => {
            // The request itself failed — the tessellation was refused, or
            // a worker closed under it or stopped — not any one view: forget
            // the views so the next pass asks again. A worker that keeps
            // failing gets two more tries before the views show the error. A
            // closed client (an unmount, React's development remount) never
            // counts.
            for (const key of passMarkers.keys()) failView(key, error);
          }
        )
        .finally(() => {
          outstanding.current = false;
          if (mounted.current) setRevision((value) => value + 1);
        });
    }
    // `revision` re-runs this pass after each answer, which re-requests any
    // view whose request was dropped.
  }, [
    sheet,
    wanted,
    fingerprint,
    revision,
    resources,
    drawRows,
    workerSpawns,
    explodedRefusals
  ]);
  const states = new Map<DrawingViewId, ViewState>();
  if (sheet)
    for (const view of sheet.views) {
      const refusal =
        view.exploded && explodedViewRefusal(view, explodedRefusals);
      if (refusal) {
        states.set(view.viewId, { state: 'error', message: refusal });
        continue;
      }
      if (!fingerprint) continue;
      const key = projectionKey(fingerprint, view);
      const entry = cache.current.get(key);
      const outage =
        outages.current.get(key) ??
        (() => {
          // #2840: or a row one of its pinned parts is drawn from.
          for (const rowKey of [
            projectionViewCacheKey(view),
            ...projectionViewPartRows(view).values()
          ]) {
            const row = rowKey ? drawRows?.get(rowKey) : undefined;
            if (row?.state === 'outage') return row.message;
          }
          return undefined;
        })();
      if (entry) states.set(view.viewId, entry);
      // #2463: the worker could not take it: said, never kept.
      else if (outage !== undefined)
        states.set(view.viewId, { state: 'error', message: outage });
    }
  return states;
}

type RowBodiesState =
  | { state: 'loading' }
  | {
      state: 'ready';
      bodies: RowBodies;
      /** The bodies it was kept for (`rowBodiesScope`). */
      scope: string;
      /**
       * #2382: the row's bodies that stand in for a feature that failed in
       * this build, whatever the scope: each names a feature, no geometry.
       */
      failed: ReadonlyMap<BodyId, { featureName: string }>;
      /** Every feature that failed in this build, by name, with a body or not. */
      failedFeatures: readonly string[];
      /**
       * F06 (#2463): the row's document as the one row build made it, which
       * its views' hole callouts and mass readout read.
       */
      row: ProjectDocument;
      /** The build stood in (`DrawingRowBuild`): drawn, and held back. */
      standIn: boolean;
      /** It waited on a font or a source: built again when one lands. */
      waiting: boolean;
      /** The one row build it came from (`DrawingRowGeometry.buildId`). */
      buildId?: string;
      /** #2840: that build's number (`drawRowSerial`). */
      serial?: number;
    }
  | { state: 'error'; message: string }
  /**
   * #2463: the worker could not build it, three times: settled (an Update
   * refuses with it) but never the row's answer; built again once the
   * worker is back.
   */
  | { state: 'unavailable'; message: string };

const rowHoleLookups = new WeakMap<ProjectDocument, HoleCalloutLookup | null>();

/**
 * F06: a row's hole callouts, read from the row's document as the one row
 * build made it (its bodies are built from it): null when it cannot be read.
 */
function rowHoleCallouts(row: ProjectDocument): HoleCalloutLookup | null {
  if (rowHoleLookups.has(row)) return rowHoleLookups.get(row)!;
  let lookup: HoleCalloutLookup | null;
  try {
    lookup = holeCalloutSnapshot(row);
  } catch {
    lookup = null;
  }
  rowHoleLookups.set(row, lookup);
  return lookup;
}

/**
 * #2382: what the builds of the configuration rows in `rows` (each cache
 * key with the bodies its views draw) hold a sheet back by: the bodies that
 * stand in for a feature that failed there, and the rows that could not be
 * built at all, or built with a feature failing that left no such body
 * behind. `pending` while a row's build is not in. A fence is saved only for
 * rows that are all in with neither.
 */
function rowBuildFailures(
  rows: Iterable<readonly [string, readonly BodyId[]]>,
  states: ReadonlyMap<string, RowBodiesState>,
  document: Pick<ProjectDocument, 'configurations'>,
  bodyName: (bodyId: BodyId, built: RowBodies) => string
): {
  pending: boolean;
  failed: SheetFailedBody[];
  errors: SheetRowError[];
  /** #2463: rows the worker could not build, with why. */
  unavailable: { rowName: string; message: string }[];
} {
  const failed: SheetFailedBody[] = [];
  const errors: SheetRowError[] = [];
  const unavailable: { rowName: string; message: string }[] = [];
  let pending = false;
  for (const [key, ids] of rows) {
    const built = states.get(key);
    if (!built || built.state === 'loading') {
      pending = true;
      continue;
    }
    const rowId = key.split(ROW_SEPARATOR)[0]!;
    const rowName =
      document.configurations?.rows.find((row) => row.id === rowId)?.name ??
      rowId;
    if (built.state === 'error') {
      errors.push({ rowName, message: built.message });
      continue;
    }
    if (built.state === 'unavailable') {
      unavailable.push({ rowName, message: built.message });
      continue;
    }
    const found = buildFailures(
      ids,
      built,
      (id) => bodyName(id, built.bodies),
      rowName
    );
    failed.push(...found.failed);
    errors.push(...found.errors);
  }
  return { pending, failed, errors, unavailable };
}

/**
 * #2463: why a sheet is held back while the worker could not build rows it
 * draws: of this moment, not of the rows, so it says to try again.
 */
function rowsUnavailableMessage(
  rows: readonly { rowName: string; message: string }[] | undefined
): string | null {
  if (!rows || rows.length === 0) return null;
  const names = [...new Set(rows.map((row) => `“${row.rowName}”`))];
  return `The geometry worker could not build the configuration${
    names.length === 1 ? '' : 's'
  } ${names.join(', ')} (${rows[0]!.message.trim().replace(/[.\s]+$/, '')}). Try again once it is back.`;
}

/**
 * #2840: a kept drawing of an out-of-date sheet draws a body a part pinned
 * to a configuration may be drawn as: which configuration it drew that part
 * in cannot be told from the drawing, so it waits on an Update.
 */
const KEPT_PINNED_PART_REASON =
  'This sheet is out of date and draws a part pinned to a configuration. Update it, then export.';

/**
 * #2463: why a sheet is not exported while a view is drawn from a row build
 * that waited on a font or a source: what it shows may not be the row.
 */
/**
 * #2805: a parts list or balloon on the sheet counts a part whose own
 * configuration row is still being built: its line is not known yet.
 */
const BOM_WAITING_REASON =
  'A listed part’s configuration is still building. Export once it has.';

const WAITING_ROW_REASON =
  'A configuration on this sheet waits for a font or imported file. Export once it has built.';

/** D01 (v171): the New view choices beyond the named orientations. */
const CUSTOM_FROM_CAMERA = 'custom-camera';
const CUSTOM_FROM_ANGLES = 'custom-angles';
type AddViewChoice =
  | DrawingViewOrientation
  | typeof CUSTOM_FROM_CAMERA
  | typeof CUSTOM_FROM_ANGLES;

/** A view's name in the editor: its orientation, or "Section A-A". */
function viewLabel(view: DrawingView): string {
  return view.section
    ? sectionCaption(view.section.label).replace('SECTION', 'Section')
    : view.detail
      ? `Detail ${view.detail.label}`
      : view.auxiliary
        ? `View ${view.auxiliary.label}`
        : drawingViewOrientationLabel(view);
}

function statusMessage(status: SheetStatus): string | null {
  switch (status.kind) {
    case 'ready':
      return null;
    case 'pending':
      return 'Waiting for the model. The views redraw when it’s ready.';
    case 'stale':
      return 'The model changed. Update to redraw the views.';
    case 'replaced':
      return 'A body on this sheet was replaced. Update, then check its dimensions.';
    case 'missing':
      return `${status.bodyNames.join(', ')} no longer exists. Remove it from its views.`;
  }
}

/**
 * #2112: a view's name with the configuration it draws, "Front · Wide",
 * where the sheet's views draw several (`viewConfigurationNames`).
 */
function configuredViewLabel(
  view: DrawingView,
  names: ReadonlyMap<DrawingViewId, string>
): string {
  const name = names.get(view.viewId);
  return name ? `${viewLabel(view)} · ${name}` : viewLabel(view);
}

/** "The Front view", "The Front and Top views", "The Front, Top and Left views". */
function listNames(names: string[]): string {
  const list =
    names.length === 1
      ? names[0]!
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return `The ${list} view${names.length === 1 ? '' : 's'}`;
}

const PLACEMENT_LABELS: Readonly<Record<ViewPlacementIssue, string>> = {
  'off-page': 'off the page',
  'partly-off-page': 'partly off the page',
  'past-border': 'past the border',
  'over-title-block': 'over the title block'
};

function svgPoints(points: number[], height: number): string {
  const out: string[] = [];
  for (let i = 0; i + 1 < points.length; i += 2)
    out.push(
      `${points[i]!.toFixed(3)},${(height - points[i + 1]!).toFixed(3)}`
    );
  return out.join(' ');
}

/**
 * Escape in a field with an unsaved edit puts its value back, and that is
 * all it does: the key is marked handled, so the compact sheet holding the
 * field does not also step back a page. Escape in a field with nothing to
 * put back is left to what holds it.
 */
function resetDraft(
  event: ReactKeyboardEvent<HTMLInputElement>,
  draft: string,
  value: string,
  setDraft: (value: string) => void
) {
  if (draft === value) return;
  event.preventDefault();
  setDraft(value);
}

function TextField(props: {
  label: string;
  value: string;
  placeholder?: string;
  disabled: boolean;
  maxLength?: number;
  /** Printed on the sheet: warn about characters the PDF font lacks. */
  printed?: boolean;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  const commit = () => {
    if (draft !== props.value) props.onCommit(draft);
  };
  const unprintable = props.printed ? sheetUnprintableCharacters(draft) : [];
  return (
    <>
      <label className="drawing-field">
        <span>{props.label}</span>
        <input
          type="text"
          value={draft}
          placeholder={props.placeholder}
          maxLength={props.maxLength ?? MAX_DRAWING_TEXT_LENGTH}
          disabled={props.disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'Escape')
              resetDraft(event, draft, props.value, setDraft);
          }}
        />
      </label>
      {unprintable.length > 0 && (
        // Not blocking: the text is kept, but the sheet font cannot draw
        // these, so preview and exports show "?" for them.
        <p className="drawing-field-warning" role="status">
          {unprintable.join(' ')} will print as &quot;?&quot;: sheet text uses
          the standard PDF Helvetica, which covers Latin-1 only.
        </p>
      )}
    </>
  );
}

/**
 * D07 (v98): a new frame's tolerance, by the units the sheet prints in:
 * about a tenth of a millimetre, a round number in each.
 */
/** An annotation tool's icon, drawn for the compact tray's running row. */
function annotationToolIcon(kind: AnnotationToolKind, size: number) {
  const Icon = ANNOTATION_TOOL_ICONS[kind];
  return <Icon size={size} aria-hidden="true" />;
}

const DEFAULT_FRAME_AMOUNT: Readonly<Record<UnitSystem, number>> = {
  mm: 0.1,
  cm: 0.01,
  m: 0.0001,
  inch: 0.004
};

/** D02 (v92): how long before an unavailable sheet picture is asked again. */
const PICTURE_RETRY_MS = 15_000;

const DARK_PAPER_STORAGE_KEY = 'openzcad.drawing.darkPaper';

/**
 * Dark paper is a per-device editor preference: the canvas only. The PDF
 * and SVG writers never read it, so exports stay black on white.
 */
function readDarkPaper(): boolean {
  try {
    return globalThis.localStorage?.getItem(DARK_PAPER_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDarkPaper(dark: boolean) {
  try {
    globalThis.localStorage?.setItem(DARK_PAPER_STORAGE_KEY, dark ? '1' : '0');
  } catch {
    // Private windows and blocked storage keep the choice for this visit.
  }
}

/** A keydown the drawing shortcuts may take: no field, menu or dialog. */
function drawingShortcutTarget(
  event: KeyboardEvent,
  workspace: HTMLElement | null
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat)
    return false;
  const target = event.target as HTMLElement | null;
  if (!target || !workspace) return false;
  if (target.closest('input, select, textarea, [contenteditable="true"]'))
    return false;
  return target === globalThis.document.body || workspace.contains(target);
}

const ANNOTATION_KIND_LABELS: Readonly<
  Record<DrawingAnnotation['kind'], string>
> = {
  linear: 'Dimension',
  distance: 'Distance',
  radius: 'Radius',
  diameter: 'Diameter',
  angle: 'Angle',
  'arc-angle': 'Arc angle',
  'three-point-angle': '3-point angle',
  chamfer: 'Chamfer',
  note: 'Note',
  'center-mark': 'Center mark',
  'intersection-mark': 'Intersection mark',
  centerline: 'Centerline',
  'bom-table': 'Parts list',
  'hole-table': 'Hole table',
  balloon: 'Balloon',
  image: 'Image',
  'datum-feature': 'Datum feature',
  'feature-control-frame': 'Feature control frame',
  'general-tolerance': 'General tolerances'
};

function annotationTitle(annotation: DrawingAnnotation): string {
  if (annotation.kind === 'centerline')
    return annotation.mode === 'circle'
      ? 'Circular centerline'
      : annotation.mode === 'lines'
        ? 'Centerline between lines'
        : 'Centerline';
  return annotation.kind === 'linear'
    ? `${ANNOTATION_TOOL_LABELS[annotation.direction]} dimension`
    : annotation.kind === 'note' ||
        annotation.kind === 'bom-table' ||
        annotation.kind === 'hole-table' ||
        annotation.kind === 'balloon' ||
        annotation.kind === 'datum-feature' ||
        annotation.kind === 'feature-control-frame' ||
        annotation.kind === 'general-tolerance' ||
        isDrawingGeometryAnnotation(annotation)
      ? ANNOTATION_KIND_LABELS[annotation.kind]
      : `${ANNOTATION_KIND_LABELS[annotation.kind]} dimension`;
}

/** What the list and the canvas call an annotation: its value or text. */
function annotationName(
  annotation: DrawingAnnotation,
  resolution: AnnotationResolution | undefined,
  ready: boolean
): string {
  if (annotation.kind === 'note') return `Note: ${annotation.text}`;
  const title = annotationTitle(annotation);
  if (!ready) return title;
  if (!resolution?.ok) return `${title} (broken)`;
  // A mark states no value: its name is its kind.
  return resolution.resolved.label
    ? `${title} ${resolution.resolved.label}`
    : title;
}

/**
 * A list longer than this shows only its first `LIST_PREVIEW` rows until
 * asked; a large assembly otherwise buries the panel under hundreds of rows.
 * The gap keeps a "Show all" from revealing only one or two more.
 */
const LIST_CLIP_AT = 8;
const LIST_PREVIEW = 5;
const BODY_NAMES_CLIP_AT = 4;
const BODY_NAMES_PREVIEW = 3;

/**
 * Rows of a list, clipped to a preview with a toggle when long. `reveal` is
 * the index of a row that must stay visible (the selection): it expands the
 * list when it falls past the preview.
 */
function ClippedList(props: {
  rows: ReactNode[];
  /** Wraps the visible rows in the list element itself. */
  wrap: (rows: ReactNode[], expanded: boolean) => ReactNode;
  /** What the rows are, for the toggle's accessible name. */
  noun: string;
  reveal?: number;
}) {
  const [open, setOpen] = useState(false);
  const { rows } = props;
  const clipped = rows.length > LIST_CLIP_AT;
  const expanded = !clipped || open || (props.reveal ?? -1) >= LIST_PREVIEW;
  return (
    <>
      {props.wrap(
        expanded ? rows : rows.slice(0, LIST_PREVIEW),
        clipped && expanded
      )}
      {clipped && (props.reveal ?? -1) < LIST_PREVIEW && (
        <button
          type="button"
          className="drawing-list-toggle"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? `Show fewer ${props.noun}`
              : `Show all ${rows.length} ${props.noun}`
          }
          onClick={() => setOpen(!expanded)}
        >
          {expanded ? 'Show fewer' : `Show ${rows.length - LIST_PREVIEW} more`}
        </button>
      )}
    </>
  );
}

/** The bodies a sheet draws, named in full only when there are few. */
function SheetBodies(props: { names: string[] }) {
  const [open, setOpen] = useState(false);
  const { names } = props;
  const clipped = names.length > BODY_NAMES_CLIP_AT;
  const shown =
    clipped && !open
      ? `${names.slice(0, BODY_NAMES_PREVIEW).join(', ')} and ${names.length - BODY_NAMES_PREVIEW} more`
      : names.join(', ');
  return (
    <>
      <p
        className={`drawing-hint${clipped && open ? ' drawing-clipped-text' : ''}`}
        aria-label="Sheet bodies"
      >
        {clipped ? `Bodies · ${names.length}: ` : 'Bodies: '}
        {shown}
      </p>
      {clipped && (
        <button
          type="button"
          className="drawing-list-toggle"
          aria-expanded={open}
          aria-label={
            open
              ? 'Show fewer body names'
              : `Show all ${names.length} body names`
          }
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show fewer' : 'Show all'}
        </button>
      )}
    </>
  );
}

/** The annotations on the sheet, to select one; values only while ready. */
function AnnotationList(props: {
  sheet: DrawingSheet;
  ready: boolean;
  selected: DrawingAnnotation | null;
  resolutions: ReadonlyMap<DrawingAnnotationId, AnnotationResolution>;
  onSelect: (annotationId: DrawingAnnotationId | null) => void;
  /** The compact workspace, where the tools are on the page above. */
  compact?: boolean;
}) {
  const { ready, selected } = props;
  const annotations = props.sheet.annotations ?? [];
  return (
    <div className="drawing-panel-section">
      <h3>Annotations · {annotations.length}</h3>
      {annotations.length > 0 ? (
        <ClippedList
          noun="annotations"
          reveal={annotations.findIndex(
            (annotation) => annotation.annotationId === selected?.annotationId
          )}
          wrap={(rows, expanded) => (
            <div
              className={`drawing-view-list${expanded ? ' is-scrolling' : ''}`}
              role="listbox"
              aria-label="Annotations on this sheet"
            >
              {rows}
            </div>
          )}
          rows={annotations.map((annotation) => {
            const entry = props.resolutions.get(annotation.annotationId);
            const broken = ready && entry !== undefined && !entry.ok;
            return (
              <button
                key={annotation.annotationId}
                type="button"
                role="option"
                aria-selected={
                  annotation.annotationId === selected?.annotationId
                }
                className={`drawing-sheet-item${annotation.annotationId === selected?.annotationId ? ' active' : ''}${broken ? ' is-broken' : ''}`}
                onClick={() => props.onSelect(annotation.annotationId)}
              >
                {annotationName(annotation, entry, ready)}
              </button>
            );
          })}
        />
      ) : (
        <p className="drawing-hint">
          {props.compact
            ? 'Pick a dimension tool above.'
            : 'Pick a dimension tool from the tool rail.'}{' '}
          Values come from the model and refresh on Update.
        </p>
      )}
    </div>
  );
}

/**
 * D03 (v93): where along its line a stepped section's steps may go: the
 * source's extent along the line (its u for a horizontal line, v for a
 * vertical one), in model units.
 */
function sectionStepRange(
  source: DrawingView,
  section: DrawingView,
  drawn: ViewState | undefined
): [number, number] | null {
  if (drawn?.state !== 'ready' || !drawn.projection.bounds) return null;
  const alignment = drawingViewAlignment(
    source.orientation,
    section.orientation
  );
  if (alignment === null) return null;
  const bounds = drawn.projection.bounds;
  return alignment === 'column'
    ? [bounds.minU, bounds.maxU]
    : [bounds.minV, bounds.maxV];
}

/** D03 (v93): a section's steps: where each starts and its own cut. */
function SectionStepFields(props: {
  steps: readonly DrawingSectionStep[];
  firstDepth: number;
  /** World coordinate per stored depth, as the Cut at field shows it. */
  sign: number;
  axisLabel: string;
  /** The shown unit's symbol, and how a model length field shows it. */
  unitLabel: string;
  field: ReturnType<typeof modelLengthFieldProps>;
  /** Decimals of the stored unit a new step's position is rounded to. */
  storedDecimals: number;
  /** The source's extent along the line; null while it is not drawn. */
  bounds: [number, number] | null;
  editable: boolean;
  /** Whether a value still typed as a field goes may commit. */
  canCommitOnLeave: () => boolean;
  onCommit: (steps: DrawingSectionStep[]) => void;
}) {
  const { steps, sign, field } = props;
  const [refusal, setRefusal] = useState<string | null>(null);
  // Steps changed by any other way (an undo, another edit) settle it.
  useEffect(() => setRefusal(null), [steps]);
  // Each step's row and fields are keyed by the step's id, not its place:
  // an undo or a redo that removes a step takes its fields (and a value
  // still typed in one) with it, never handing them to the step after it.
  const known = useRef<SectionStepIds | null>(null);
  const nextId = useRef(0);
  const { ids } = (known.current = sectionStepIds(
    known.current,
    steps,
    () => `step${(nextId.current += 1)}`
  ));
  // The steps as last shown, for a value committed as a field goes.
  const current = useRef({ steps, ids });
  useLayoutEffect(() => {
    current.current = { steps, ids };
  });
  const commit = (next: DrawingSectionStep[]) => {
    setRefusal(null);
    props.onCommit([...next].sort((a, b) => a.at - b.at));
  };
  /**
   * Commits `change` to the step known by `id` in the steps as they now
   * are, or drops it when that step is no longer there.
   */
  const commitTo = (
    id: string,
    change: (
      steps: readonly DrawingSectionStep[],
      index: number
    ) => DrawingSectionStep[] | null
  ) => {
    const now = current.current;
    const index = now.ids.indexOf(id);
    if (index < 0) return;
    const next = change(now.steps, index);
    if (next) commit(next);
  };
  const nextAt = props.bounds
    ? nextSectionStepAt(steps, props.bounds, props.storedDecimals)
    : null;
  const add = () => {
    if (nextAt === null) return;
    const last = steps.at(-1);
    commit([
      ...steps,
      { at: nextAt, depth: last ? last.depth : props.firstDepth }
    ]);
  };
  const full = steps.length >= MAX_DRAWING_SECTION_STEPS;
  const format = (value: number) =>
    `${fieldNumberText(value * field.scale)} ${props.unitLabel}`;
  // #2479: a saved step off the line (the part shrank under it, or a file
  // from before the editor refused one) stays as saved, and is named.
  const offLine = props.bounds
    ? sectionStepsOffLineWarning(steps, props.bounds, format)
    : null;
  return (
    <div className="drawing-section-steps">
      {steps.map((step, index) => (
        <div key={ids[index]} className="drawing-field-row">
          <DrawingNumberField
            label={`Step ${index + 1} at (${props.unitLabel})`}
            value={step.at}
            disabled={!props.editable}
            {...field}
            canCommitOnLeave={props.canCommitOnLeave}
            onCommit={(at) =>
              commitTo(ids[index]!, (now, which) => {
                const error = sectionStepPositionError(
                  now,
                  which,
                  at,
                  format,
                  props.bounds
                );
                if (error) {
                  setRefusal(error);
                  return null;
                }
                return now.map((entry, i) =>
                  i === which ? { ...entry, at } : entry
                );
              })
            }
          />
          <DrawingNumberField
            label={`Step ${index + 1} cut at ${props.axisLabel} (${props.unitLabel})`}
            value={step.depth * sign}
            disabled={!props.editable}
            {...field}
            canCommitOnLeave={props.canCommitOnLeave}
            onCommit={(value) =>
              commitTo(ids[index]!, (now, which) =>
                now.map((entry, i) =>
                  i === which ? { ...entry, depth: value * sign } : entry
                )
              )
            }
          />
          <button
            type="button"
            className="secondary"
            disabled={!props.editable}
            aria-label={`Remove step ${index + 1}`}
            onClick={() => commit(steps.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      {refusal && (
        <p className="drawing-field-warning" role="alert">
          {refusal}
        </p>
      )}
      {offLine && <p className="drawing-field-warning">{offLine}</p>}
      <button
        type="button"
        className="secondary"
        disabled={!props.editable || nextAt === null || full}
        onClick={add}
        title="Step the cutting line to another depth along its run"
      >
        Add step
      </button>
      {props.bounds && nextAt === null && !full && (
        <p className="drawing-hint">
          No room for another step. Move the last one back to add one.
        </p>
      )}
    </div>
  );
}

/** Annotations not yet placed, drawn on the sheet in the accent colour. */
function AnnotationPreview(props: {
  layer: { strokes: SheetStroke[]; texts: SheetText[] };
  paperHeight: number;
  label?: string;
}) {
  const height = props.paperHeight;
  return (
    <g
      className="drawing-annotation-preview"
      {...(props.label ? { 'aria-label': props.label, role: 'img' } : {})}
    >
      {props.layer.strokes.map((stroke, index) => (
        <polyline
          key={index}
          className={stroke.filled ? 'is-filled' : undefined}
          points={`${svgPoints(stroke.points, height)}${stroke.filled ? ` ${svgPoints(stroke.points.slice(0, 2), height)}` : ''}`}
        />
      ))}
      {props.layer.texts.map((text, index) => {
        const start = sheetTextStart(text);
        return (
          <text
            key={index}
            x={start.x}
            y={height - start.y}
            fontSize={text.sizeMm / 0.718}
            transform={
              text.angleDeg
                ? `rotate(${-text.angleDeg} ${start.x} ${height - start.y})`
                : undefined
            }
          >
            {text.text}
          </text>
        );
      })}
    </g>
  );
}

/** What Auto-dimension adds, in words. */
function autoDimensionCount(plan: AutoDimensionPlan): string {
  const count = plan.annotations.length;
  return count === 0
    ? 'Nothing it can add.'
    : `Adds ${count} ${count === 1 ? 'dimension' : 'dimensions'}, shown on the sheet.`;
}

/**
 * The step in hand over the top of the sheet, with the one way out of it
 * every tool shares: Cancel, and its key.
 */
function ToolHint(props: { children: ReactNode; onCancel: () => void }) {
  return (
    <div className="drawing-tool-hint" role="status">
      <span>{props.children}</span>
      <ToolHintCancel onCancel={props.onCancel} />
    </div>
  );
}

function ToolHintCancel(props: { onCancel: () => void }) {
  return (
    <button
      type="button"
      className="drawing-tool-hint-cancel"
      onClick={props.onCancel}
    >
      Cancel <kbd>Esc</kbd>
    </button>
  );
}

/**
 * Auto-dimension's Apply and Cancel, in the place a running tool's step
 * stands: beside the dimensions they decide on. At the end of the
 * properties panel both were under its fold. Focus comes here from the
 * button that started it, which the preview takes away.
 */
function AutoDimensionHint(props: {
  plan: AutoDimensionPlan;
  onApply: () => void;
  onCancel: () => void;
}) {
  const empty = props.plan.annotations.length === 0;
  const hintRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    hintRef.current
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus();
  }, []);
  return (
    <div
      ref={hintRef}
      className="drawing-tool-hint"
      role="group"
      aria-label="Auto-dimension preview"
    >
      <span>{autoDimensionCount(props.plan)}</span>
      <button
        type="button"
        className="primary drawing-tool-hint-apply"
        disabled={empty}
        onClick={props.onApply}
      >
        Apply
      </button>
      <ToolHintCancel onCancel={props.onCancel} />
    </div>
  );
}

/**
 * What the previewed dimensions rest on and what is left for the user,
 * beside the check that names the missing ones; nothing when all is plain.
 */
function AutoDimensionNotes(props: {
  plan: AutoDimensionPlan;
  audit: DrawingAudit;
}) {
  const { plan, audit } = props;
  // The check already lists what no dimension can state yet; only what
  // Auto-dimension leaves for other reasons is listed here.
  const unmeasurable = new Set(audit.unmeasurable.map((f) => f.message));
  const left = plan.skipped.filter((f) => !unmeasurable.has(f.message));
  const waiting = plan.skipped.length - left.length;
  const raw = plan.annotations.filter(
    (annotation) => annotation.provenance?.basis === 'geometry'
  ).length;
  if (
    plan.onHiddenLines === 0 &&
    raw === 0 &&
    !plan.sectionAdvice &&
    plan.skipped.length === 0
  )
    return null;
  return (
    <div
      className="drawing-auto-preview"
      role="group"
      aria-label="Auto-dimension notes"
    >
      {plan.onHiddenLines > 0 && (
        <p className="drawing-hint">
          {plan.onHiddenLines === 1
            ? '1 measures hidden lines'
            : `${plan.onHiddenLines} measure hidden lines`}
          : no view shows that feature visible.
        </p>
      )}
      {raw > 0 && (
        <p className="drawing-hint">
          {raw === 1 ? '1 is' : `${raw} are`} read from raw geometry: no
          recognized feature of the import states {raw === 1 ? 'it' : 'them'}.
        </p>
      )}
      {plan.sectionAdvice && (
        <p className="drawing-hint">{plan.sectionAdvice}</p>
      )}
      {waiting > 0 && (
        <p className="drawing-hint">
          Skips {waiting} it can&apos;t dimension yet, listed below.
        </p>
      )}
      {left.length > 0 && (
        <>
          <p className="drawing-audit-heading is-warning">
            Left for you · {left.length}
          </p>
          <FindingList
            label="Dimensions Auto-dimension leaves for you"
            findings={left}
          />
        </>
      )}
    </div>
  );
}

/** Worded findings, clipped like any long list. */
function FindingList(props: {
  label: string;
  findings: readonly { bodyId: string; message: string }[];
}) {
  return (
    <ClippedList
      noun={props.label.toLowerCase()}
      wrap={(rows, expanded) => (
        <ul
          className={`drawing-audit-list${expanded ? ' is-scrolling' : ''}`}
          aria-label={props.label}
        >
          {rows}
        </ul>
      )}
      rows={props.findings.map((finding, index) => (
        // Keyed by position too: like bodies word findings identically.
        <li key={`${finding.bodyId}:${index}`}>{finding.message}</li>
      ))}
    />
  );
}

/**
 * D06: whether the sheet's dimensions state every size and position the
 * check can read, once. Read from the current model, so only a ready sheet
 * reports; a repeated or unchecked dimension selects on click.
 * Auto-dimension (slice C) starts here; what it would add, Apply and Cancel
 * stand over the sheet, and what it leaves out is noted here.
 */
function DimensionCheck(props: {
  sheet: DrawingSheet;
  ready: boolean;
  audit: DrawingAudit | null;
  resolutions: ReadonlyMap<DrawingAnnotationId, AnnotationResolution>;
  onSelect: (annotationId: DrawingAnnotationId) => void;
  autoDisabledReason: string | null;
  autoPlan: AutoDimensionPlan | null;
  onAuto: () => void;
}) {
  const { sheet, audit } = props;
  if (sheet.views.length === 0) return null;
  const annotations = new Map(
    (sheet.annotations ?? []).map((annotation) => [
      annotation.annotationId,
      annotation
    ])
  );
  const entry = (annotationId: DrawingAnnotationId, message: string) => {
    const annotation = annotations.get(annotationId);
    return (
      <button
        key={annotationId}
        type="button"
        className="drawing-sheet-item drawing-audit-item"
        onClick={() => props.onSelect(annotationId)}
      >
        {annotation
          ? annotationName(
              annotation,
              props.resolutions.get(annotationId),
              props.ready
            )
          : 'Dimension'}
        <span className="drawing-audit-reason">{message}</span>
      </button>
    );
  };
  const uncheckedViews = audit?.uncheckedViews ?? [];
  const complete =
    audit !== null &&
    audit.missing.length === 0 &&
    audit.redundant.length === 0 &&
    // F06: a view whose configuration is not in has not been read at all.
    uncheckedViews.length === 0;
  return (
    <div className="drawing-panel-section">
      <h3>Dimension check</h3>
      {!props.ready || !audit ? (
        <p className="drawing-hint">Checked once the sheet is drawn.</p>
      ) : (
        <>
          <p className="drawing-annotation-value">
            {complete
              ? `Every size and position it reads is stated once (${audit.stated}).`
              : `${audit.stated} of ${audit.required} stated`}
          </p>
          {props.autoPlan ? (
            <AutoDimensionNotes plan={props.autoPlan} audit={audit} />
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={
                props.autoDisabledReason !== null || audit.missing.length === 0
              }
              title={
                props.autoDisabledReason ??
                (audit.missing.length === 0
                  ? 'No dimension it can place is missing.'
                  : 'Add the missing dimensions, previewed before anything changes')
              }
              onClick={props.onAuto}
            >
              <Ruler size={13} aria-hidden="true" /> Auto-dimension
            </button>
          )}
          {audit.missing.length > 0 && (
            <>
              <p className="drawing-audit-heading">
                Missing · {audit.missing.length}
              </p>
              <FindingList
                label="Missing dimensions"
                findings={audit.missing}
              />
            </>
          )}
          {audit.redundant.length > 0 && (
            <>
              <p className="drawing-audit-heading is-warning">
                Repeated · {audit.redundant.length}
              </p>
              <ClippedList
                noun="repeated dimensions"
                wrap={(rows, expanded) => (
                  <div
                    className={`drawing-view-list${expanded ? ' is-scrolling' : ''}`}
                  >
                    {rows}
                  </div>
                )}
                rows={audit.redundant.map((finding) =>
                  entry(finding.annotationId, finding.message)
                )}
              />
            </>
          )}
          {audit.unmeasurable.length > 0 && (
            <>
              <p className="drawing-audit-heading">
                Can&apos;t dimension yet · {audit.unmeasurable.length}
              </p>
              <FindingList
                label="Requirements no dimension can state yet"
                findings={audit.unmeasurable}
              />
            </>
          )}
          {uncheckedViews.length > 0 && (
            <>
              <p className="drawing-audit-heading">
                Views not checked · {uncheckedViews.length}
              </p>
              <FindingList
                label="Views not checked"
                findings={uncheckedViews.map((entry) => ({
                  bodyId: entry.viewId,
                  message: entry.message
                }))}
              />
            </>
          )}
          {audit.unchecked.length > 0 && (
            <>
              <p className="drawing-audit-heading">
                Not checked · {audit.unchecked.length}
              </p>
              <ClippedList
                noun="unchecked dimensions"
                wrap={(rows, expanded) => (
                  <div
                    className={`drawing-view-list${expanded ? ' is-scrolling' : ''}`}
                  >
                    {rows}
                  </div>
                )}
                rows={audit.unchecked.map((finding) =>
                  entry(finding.annotationId, finding.message)
                )}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * D02: the selected annotation's properties. Values are shown only while the
 * sheet is ready: a stale sheet has not been redrawn from the model they
 * would be read from.
 */
function AnnotationProperties(props: {
  selected: DrawingAnnotation;
  ready: boolean;
  /** Re-picking needs a ready, editable sheet with views. */
  canRepick: boolean;
  editable: boolean;
  /** The sheet's number format: its printed units and default precision. */
  numberFormat: DrawingNumberFormat;
  resolutions: ReadonlyMap<DrawingAnnotationId, AnnotationResolution>;
  /** D02 (v92): the project's pictures a sheet image may show. */
  pictures: SheetPictureLookup;
  /** D07 (v98): datum letters declared across the drawing. */
  datumLetters: DatumLetters;
  onTool: (tool: AnnotationTool | null) => void;
  onDeselect: () => void;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
  onDelete: (annotation: DrawingAnnotation) => void;
}) {
  const { selected, ready, editable } = props;
  const resolution = props.resolutions.get(selected.annotationId);
  return (
    <div className="drawing-panel-section is-selection">
      <SelectionHeading
        title={annotationTitle(selected)}
        onDeselect={props.onDeselect}
      />
      {!ready ? (
        <p className="drawing-hint">
          Update the sheet to read this from the model again.
        </p>
      ) : resolution && !resolution.ok ? (
        <p className="drawing-annotation-status" role="alert">
          Broken: {resolution.message}{' '}
          {brokenAnnotationAdvice(selected, resolution)}
        </p>
      ) : resolution?.ok && isDrawingDimension(selected) ? (
        <p className="drawing-annotation-value">
          {resolution.resolved.label}
          {selected.kind === 'angle' ||
          selected.kind === 'arc-angle' ||
          selected.kind === 'three-point-angle' ||
          selected.kind === 'chamfer'
            ? ''
            : ` ${props.numberFormat.units}`}
        </p>
      ) : null}
      {isDrawingGeometryAnnotation(selected) ? (
        <p className="drawing-hint">Dimensions can measure to this mark.</p>
      ) : selected.kind === 'bom-table' ? (
        <BomColumnFields
          selected={selected}
          editable={editable}
          onUpdate={props.onUpdate}
        />
      ) : selected.kind === 'hole-table' ? (
        <p className="drawing-hint">
          Lists the holes seen in its view, read from the model.
        </p>
      ) : selected.kind === 'image' ? (
        <>
          <label className="drawing-field">
            <span>Picture</span>
            <select
              value={
                props.pictures.has(selected.referenceImageId)
                  ? selected.referenceImageId
                  : ''
              }
              disabled={!editable}
              onChange={(event) =>
                event.target.value &&
                props.onUpdate(
                  { ...selected, referenceImageId: event.target.value },
                  'Change sheet image'
                )
              }
            >
              {props.pictures.has(selected.referenceImageId) ? null : (
                <option value="">Deleted picture</option>
              )}
              {[...props.pictures].map(([id, picture]) => (
                <option key={id} value={id}>
                  {picture.name}
                </option>
              ))}
            </select>
          </label>
          <DrawingNumberField
            key={selected.annotationId}
            label="Width (mm)"
            value={selected.widthMm}
            disabled={!editable}
            onCommit={(value) =>
              props.onUpdate(
                {
                  ...selected,
                  widthMm: Math.min(
                    MAX_DRAWING_IMAGE_WIDTH_MM,
                    Math.max(MIN_DRAWING_IMAGE_WIDTH_MM, value)
                  )
                },
                'Resize sheet image'
              )
            }
          />
          <p className="drawing-hint">
            A project picture, printed at this width. Height keeps its shape.
          </p>
        </>
      ) : selected.kind === 'balloon' ? (
        <p className="drawing-hint">
          Shows its part&apos;s item number from the parts list.
        </p>
      ) : selected.kind === 'general-tolerance' ? (
        <GeneralToleranceFields
          selected={selected}
          editable={editable}
          numberFormat={props.numberFormat}
          onUpdate={props.onUpdate}
        />
      ) : selected.kind === 'datum-feature' ||
        selected.kind === 'feature-control-frame' ? (
        <ToleranceAnnotationFields
          selected={selected}
          editable={editable}
          datumLetters={props.datumLetters}
          numberFormat={props.numberFormat}
          onUpdate={props.onUpdate}
        />
      ) : selected.kind === 'note' ? (
        <TextField
          label="Text"
          value={selected.text}
          maxLength={MAX_DRAWING_NOTE_LENGTH}
          printed
          disabled={!editable}
          onCommit={(text) =>
            text.trim() &&
            props.onUpdate({ ...selected, text: text.trim() }, 'Edit note')
          }
        />
      ) : (
        <label className="drawing-field">
          <span>Decimals</span>
          <select
            value={selected.decimals ?? ''}
            disabled={!editable}
            onChange={(event) => {
              const { decimals: _previous, ...rest } = selected;
              props.onUpdate(
                event.target.value === ''
                  ? rest
                  : { ...rest, decimals: Number(event.target.value) },
                'Format dimension'
              );
            }}
          >
            <option value="">
              Default (
              {selected.kind === 'angle' ||
              selected.kind === 'arc-angle' ||
              selected.kind === 'three-point-angle'
                ? props.numberFormat.angleDecimals
                : props.numberFormat.lengthDecimals}
              )
            </option>
            {Array.from(
              { length: MAX_DRAWING_DIMENSION_DECIMALS + 1 },
              (_, decimals) => (
                <option key={decimals} value={decimals}>
                  {decimals}
                </option>
              )
            )}
          </select>
        </label>
      )}
      {isDrawingDimension(selected) && (
        <DimensionFormat
          // An entry left in one of its fields is about this dimension: the
          // next one selected starts with its own values.
          key={selected.annotationId}
          selected={selected}
          editable={editable}
          units={props.numberFormat.units}
          threadSystem={annotationThreadSystem(selected, resolution)}
          onUpdate={props.onUpdate}
        />
      )}
      {selected.provenance && (
        <p className="drawing-hint">
          {selected.provenance.basis === 'geometry'
            ? 'Placed by Auto-dimension from raw geometry.'
            : 'Placed by Auto-dimension.'}{' '}
          Re-picking it makes it yours.
        </p>
      )}
      <div className="drawing-field-row">
        {selected.kind !== 'bom-table' &&
          selected.kind !== 'image' &&
          selected.kind !== 'general-tolerance' &&
          (selected.kind !== 'note' || selected.leader) && (
            <button
              type="button"
              className="secondary"
              disabled={!props.canRepick}
              title="Pick the edges this measures again"
              onClick={() =>
                props.onTool(
                  startAnnotationTool(
                    repairToolKind(selected),
                    selected.annotationId,
                    selected.viewId
                  )
                )
              }
            >
              <Crosshair size={13} aria-hidden="true" /> Re-pick
            </button>
          )}
        <button
          type="button"
          className="secondary"
          disabled={!editable}
          onClick={() => props.onDelete(selected)}
        >
          <Trash2 size={13} aria-hidden="true" /> Delete
        </button>
      </div>
    </div>
  );
}

/** D07 (v98): the single datum letters, A to Z without I, O and Q. */
const DATUM_LETTERS = [...'ABCDEFGHJKLMNPRSTUVWXYZ'];

const MATERIAL_LABELS: Readonly<Record<DrawingMaterialCondition, string>> = {
  mmc: 'MMC (M)',
  lmc: 'LMC (L)'
};

const DATUM_PRECEDENCE = ['Primary', 'Secondary', 'Tertiary'] as const;

/**
 * D07 (v98): a datum symbol's letter, or a frame's characteristic,
 * tolerance, zone, modifier and datum references. Choices the standard
 * forbids for the characteristic are disabled, and changing it drops what
 * it no longer takes, so every update is one the schema accepts.
 */
function ToleranceAnnotationFields(props: {
  selected: Extract<
    DrawingAnnotation,
    { kind: 'datum-feature' | 'feature-control-frame' }
  >;
  editable: boolean;
  datumLetters: DatumLetters;
  numberFormat: DrawingNumberFormat;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const { selected, editable, datumLetters } = props;
  if (selected.kind === 'datum-feature') {
    const free = DATUM_LETTERS.filter(
      (letter) =>
        letter === selected.letter || (datumLetters.get(letter) ?? 0) === 0
    );
    return (
      <>
        <label className="drawing-field">
          <span>Letter</span>
          <select
            value={selected.letter}
            disabled={!editable}
            onChange={(event) =>
              props.onUpdate(
                { ...selected, letter: event.target.value },
                'Change datum letter'
              )
            }
          >
            {free.includes(selected.letter) ? null : (
              <option value={selected.letter}>{selected.letter}</option>
            )}
            {free.map((letter) => (
              <option key={letter} value={letter}>
                {letter}
              </option>
            ))}
          </select>
        </label>
        <p className="drawing-hint">
          Datum {selected.letter}. Frames naming it break if it is renamed or
          deleted.
        </p>
      </>
    );
  }
  const frame = selected;
  const declared = [...datumLetters]
    .filter(([, count]) => count > 0)
    .map(([letter]) => letter)
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const datums = frame.datums ?? [];
  const takesDatums = !DRAWING_FORM_CHARACTERISTICS.includes(
    frame.characteristic
  );
  const datumModifiers = DRAWING_DATUM_MATERIAL_CHARACTERISTICS.includes(
    frame.characteristic
  );
  const update = (
    next: Extract<DrawingAnnotation, { kind: 'feature-control-frame' }>,
    label: string
  ) => props.onUpdate(next, label);
  const withDatums = (
    list: { letter: string; material?: DrawingMaterialCondition }[]
  ) => {
    const { datums: _previous, ...rest } = frame;
    return list.length ? { ...rest, datums: list } : rest;
  };
  const chooseCharacteristic = (
    characteristic: DrawingGeometricCharacteristic
  ) => {
    const { diameterZone, material, datums: previous, ...rest } = frame;
    const keepModifiers =
      DRAWING_DATUM_MATERIAL_CHARACTERISTICS.includes(characteristic);
    const nextDatums = DRAWING_FORM_CHARACTERISTICS.includes(characteristic)
      ? []
      : (previous ?? []).map((reference) =>
          keepModifiers ? reference : { letter: reference.letter }
        );
    // Orientation, runout, concentricity and symmetry need a datum: the
    // first declared one, until another is chosen.
    if (
      nextDatums.length === 0 &&
      DRAWING_DATUM_REQUIRED_CHARACTERISTICS.includes(characteristic) &&
      declared[0]
    )
      nextDatums.push({ letter: declared[0] });
    update(
      {
        ...rest,
        characteristic,
        ...(diameterZone &&
        DRAWING_DIAMETER_ZONE_CHARACTERISTICS.includes(characteristic)
          ? { diameterZone }
          : {}),
        ...(material &&
        DRAWING_MATERIAL_CHARACTERISTICS.includes(characteristic)
          ? { material }
          : {}),
        ...(nextDatums.length ? { datums: nextDatums } : {})
      },
      'Change frame characteristic'
    );
  };
  return (
    <>
      <label className="drawing-field">
        <span>Characteristic</span>
        <select
          value={frame.characteristic}
          disabled={!editable}
          onChange={(event) =>
            chooseCharacteristic(
              event.target.value as DrawingGeometricCharacteristic
            )
          }
        >
          {DRAWING_GEOMETRIC_CHARACTERISTICS.map((characteristic) => (
            <option
              key={characteristic}
              value={characteristic}
              disabled={
                declared.length === 0 &&
                DRAWING_DATUM_REQUIRED_CHARACTERISTICS.includes(characteristic)
              }
            >
              {CHARACTERISTIC_LABELS[characteristic]}
              {characteristic === 'concentricity' ||
              characteristic === 'symmetry'
                ? ' (ISO 1101)'
                : ''}
            </option>
          ))}
        </select>
      </label>
      <FrameAmountField
        key={frame.annotationId}
        value={printedToleranceAmount(
          frame.amount,
          toleranceUnitFactor(frame, props.numberFormat.units)
        )}
        units={props.numberFormat.units}
        disabled={!editable}
        onCommit={(typed) => {
          // v156: a typed amount is in the printed units, stored without
          // rounding in the units the frame is in, else in those.
          const printed = props.numberFormat.units;
          const stored = storedTypedAmount(
            typed,
            toleranceUnitFactor(frame, printed),
            drawingToleranceUnits(frame, printed),
            printed
          );
          if (!stored) return roundingRefusal(typed, unitLabel(printed));
          const next = { ...frame, ...stored };
          if (next.amount <= 0) return 'A frame’s tolerance is more than 0.';
          const floor = drawingAnnotationToleranceFloorError(
            next,
            printed,
            frame
          );
          if (floor) return floor;
          update(next, 'Change frame tolerance');
          return null;
        }}
      />
      <label className="drawing-check">
        <input
          type="checkbox"
          checked={frame.diameterZone === true}
          disabled={
            !editable ||
            !DRAWING_DIAMETER_ZONE_CHARACTERISTICS.includes(
              frame.characteristic
            )
          }
          onChange={(event) => {
            const { diameterZone: _previous, ...rest } = frame;
            update(
              event.target.checked ? { ...rest, diameterZone: true } : rest,
              'Change frame zone'
            );
          }}
        />
        Cylindrical zone (Ø)
      </label>
      <label className="drawing-field">
        <span>Material condition</span>
        <select
          value={frame.material ?? ''}
          disabled={
            !editable ||
            !DRAWING_MATERIAL_CHARACTERISTICS.includes(frame.characteristic)
          }
          onChange={(event) => {
            const { material: _previous, ...rest } = frame;
            const value = event.target.value as DrawingMaterialCondition | '';
            update(
              value ? { ...rest, material: value } : rest,
              'Change frame modifier'
            );
          }}
        >
          <option value="">Regardless of size</option>
          <option value="mmc">{MATERIAL_LABELS.mmc}</option>
          <option value="lmc">{MATERIAL_LABELS.lmc}</option>
        </select>
      </label>
      {takesDatums ? (
        <fieldset className="drawing-bodies">
          <legend>Datums</legend>
          {Array.from({ length: MAX_DRAWING_DATUM_REFERENCES }, (_, index) => {
            const reference = datums[index];
            // A later datum waits for the earlier ones.
            const reachable = index <= datums.length;
            const others = datums
              .filter((_, other) => other !== index)
              .map((entry) => entry.letter);
            // Clearing the primary clears every datum, which a
            // characteristic that needs one cannot take.
            const required = DRAWING_DATUM_REQUIRED_CHARACTERISTICS.includes(
              frame.characteristic
            );
            return (
              <div key={index} className="drawing-field-row">
                <label className="drawing-field">
                  <span>{DATUM_PRECEDENCE[index]}</span>
                  <select
                    value={reference?.letter ?? ''}
                    disabled={!editable || !reachable}
                    onChange={(event) => {
                      const letter = event.target.value;
                      const next = letter
                        ? datums.length > index
                          ? datums.map((entry, at) =>
                              at === index ? { ...entry, letter } : entry
                            )
                          : [...datums, { letter }]
                        : datums.slice(0, index);
                      update(withDatums(next), 'Change frame datums');
                    }}
                  >
                    <option value="" disabled={index === 0 && required}>
                      None
                    </option>
                    {reference && !declared.includes(reference.letter) ? (
                      <option value={reference.letter}>
                        {reference.letter} (undeclared)
                      </option>
                    ) : null}
                    {declared
                      .filter((letter) => !others.includes(letter))
                      .map((letter) => (
                        <option key={letter} value={letter}>
                          {letter}
                        </option>
                      ))}
                  </select>
                </label>
                {datumModifiers ? (
                  <label className="drawing-field">
                    <span>Modifier</span>
                    <select
                      aria-label={`${DATUM_PRECEDENCE[index]} datum modifier`}
                      value={reference?.material ?? ''}
                      disabled={!editable || !reference}
                      onChange={(event) => {
                        const value = event.target.value as
                          DrawingMaterialCondition | '';
                        update(
                          withDatums(
                            datums.map((entry, at) =>
                              at === index
                                ? value
                                  ? { letter: entry.letter, material: value }
                                  : { letter: entry.letter }
                                : entry
                            )
                          ),
                          'Change frame datums'
                        );
                      }}
                    >
                      <option value="">RMB</option>
                      <option value="mmc">MMB (M)</option>
                      <option value="lmc">LMB (L)</option>
                    </select>
                  </label>
                ) : null}
              </div>
            );
          })}
          {declared.length === 0 ? (
            <p className="drawing-hint">
              Place a datum feature symbol (Q) to declare a datum.
            </p>
          ) : null}
        </fieldset>
      ) : (
        <p className="drawing-hint">
          A form tolerance controls the feature alone and names no datum.
        </p>
      )}
    </>
  );
}

/**
 * A tolerance amount as a field shows it: in plain decimals, where
 * `String` would write a converted 0.00000039 as 3.9e-7.
 */
function amountText(value: number): string {
  const text = String(value);
  return /e/i.test(text) ? formatDrawingNumber(value, 12) : text;
}

/** v156: how the editor writes a unit after an amount. */
function unitLabel(units: UnitSystem): string {
  return units === 'inch' ? 'in' : units;
}

/**
 * v156: an amount typed in the printed units as a tolerance stores it,
 * never rounded: in `units`, the units the tolerance is in (`factor`
 * converts them to the printed units), when that states it exactly, else
 * in the printed units; null when neither does.
 */
function storedTypedAmount(
  typed: number,
  factor: number,
  units: UnitSystem,
  printed: UnitSystem
): { amount: number; units: UnitSystem } | null {
  const kept = storedDrawingToleranceAmount(typed / factor);
  if (kept !== null) return { amount: kept, units };
  const restated = storedDrawingToleranceAmount(typed);
  return restated === null ? null : { amount: restated, units: printed };
}

/** v156: why a typed amount (`unit` its label) is refused, not rounded. */
function roundingRefusal(typed: number, unit: string): string {
  return `${amountText(typed)}${unit === '°' ? '' : ' '}${unit} would round: a tolerance stores at most ${MAX_DRAWING_DIMENSION_DECIMALS} decimals.`;
}

/**
 * D07 (v98): a frame's tolerance, positive, in the sheet's printed units.
 * `onCommit` returns why it refused the amount, shown under the field.
 */
function FrameAmountField(props: {
  value: number;
  units: UnitSystem;
  disabled: boolean;
  onCommit: (value: number) => string | null;
}) {
  const [refusal, setRefusal] = useState<string | null>(null);
  return (
    <>
      <label className="drawing-field">
        <span>Tolerance ({props.units === 'inch' ? 'in' : props.units})</span>
        <CommittedNumberInput
          min={0}
          shown={amountText(props.value)}
          disabled={props.disabled}
          aria-label="Frame tolerance"
          onCommit={(value) => {
            if (
              value !== null &&
              value > 0 &&
              value <= MAX_DRAWING_TOLERANCE &&
              value !== props.value
            )
              setRefusal(props.onCommit(value));
          }}
        />
      </label>
      {refusal && (
        <p className="drawing-hint" role="alert">
          {refusal}
        </p>
      )}
    </>
  );
}

/**
 * D06 format flags: a count on radial and chamfer dimensions, Ø on a linear
 * span across a cylinder, and reference dimensions in brackets.
 */
function DimensionFormat(props: {
  selected: DrawingDimension;
  editable: boolean;
  /** The units the sheet prints lengths in. */
  units: UnitSystem;
  /** #2168: the measured tapped hole's thread system; #2213: or none. */
  threadSystem: DiameterThread;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const { selected, editable } = props;
  const counted =
    selected.kind === 'radius' ||
    selected.kind === 'diameter' ||
    selected.kind === 'chamfer'
      ? selected
      : null;
  const flag = <K extends 'reference' | 'diameter'>(
    key: K,
    on: boolean
  ): DrawingAnnotation => {
    const { [key]: _previous, ...rest } = selected as unknown as Record<
      string,
      unknown
    >;
    return (on
      ? { ...rest, [key]: true }
      : rest) as unknown as DrawingAnnotation;
  };
  return (
    <>
      {counted && (
        <label className="drawing-field">
          <span>Count</span>
          <LiveNumberInput
            whole
            min={1}
            max={MAX_DRAWING_DIMENSION_COUNT}
            value={counted.count ?? 1}
            disabled={!editable}
            aria-label="How many like features this states"
            onValue={(value) => {
              const { count: _previous, ...rest } = counted;
              props.onUpdate(
                value >= 2 ? { ...rest, count: value } : rest,
                'Format dimension'
              );
            }}
          />
        </label>
      )}
      {selected.kind === 'distance' &&
        [selected.from, selected.to].some((target) => 'circle' in target) && (
          <label className="drawing-field">
            <span>Measure circles to</span>
            <select
              value={selected.extent ?? ''}
              disabled={!editable}
              onChange={(event) => {
                const { extent: _previous, ...rest } = selected;
                const extent = event.target.value;
                props.onUpdate(
                  extent === 'min' || extent === 'max'
                    ? { ...rest, extent }
                    : rest,
                  'Format dimension'
                );
              }}
            >
              <option value="">Centers</option>
              <option value="min">Near sides (minimum)</option>
              <option value="max">Far sides (maximum)</option>
            </select>
          </label>
        )}
      {selected.kind === 'linear' && (
        <label className="drawing-check">
          <input
            type="checkbox"
            checked={selected.diameter === true}
            disabled={!editable}
            onChange={(event) =>
              props.onUpdate(
                flag('diameter', event.target.checked),
                'Format dimension'
              )
            }
          />
          <span>Ø diameter (across a cylinder seen side-on)</span>
        </label>
      )}
      <label className="drawing-check">
        <input
          type="checkbox"
          checked={selected.reference === true}
          disabled={!editable}
          onChange={(event) => {
            // A reference dimension is stated for information and takes no
            // tolerance (v68): marking one drops it.
            const marked = flag('reference', event.target.checked);
            if (
              event.target.checked &&
              ('tolerance' in marked || 'fit' in marked)
            ) {
              // v105: nor a fit, which is a tolerance.
              const {
                tolerance: _dropped,
                fit: _fit,
                ...rest
              } = marked as unknown as Record<string, unknown>;
              props.onUpdate(
                rest as unknown as DrawingAnnotation,
                'Format dimension'
              );
            } else props.onUpdate(marked, 'Format dimension');
          }}
        />
        <span>Reference dimension (in brackets)</span>
      </label>
      <TextField
        label="Prefix"
        value={selected.prefix ?? ''}
        placeholder="None"
        maxLength={MAX_DRAWING_DIMENSION_AFFIX_LENGTH}
        printed
        disabled={!editable}
        onCommit={(text) =>
          props.onUpdate(affixed(selected, 'prefix', text), 'Format dimension')
        }
      />
      <TextField
        label="Suffix"
        value={selected.suffix ?? ''}
        placeholder="None"
        maxLength={MAX_DRAWING_DIMENSION_AFFIX_LENGTH}
        printed
        disabled={!editable}
        onCommit={(text) =>
          props.onUpdate(affixed(selected, 'suffix', text), 'Format dimension')
        }
      />
      {selected.kind === 'diameter' &&
        'edge' in selected &&
        !selected.counterbore &&
        !selected.countersink && (
          <FitFields
            selected={selected}
            editable={editable}
            threadSystem={props.threadSystem}
            onUpdate={props.onUpdate}
          />
        )}
      <ToleranceFields
        selected={selected}
        editable={editable}
        units={props.units}
        onUpdate={props.onUpdate}
      />
    </>
  );
}

const THREAD_CLASS_GROUPS: readonly {
  system: ThreadSystem;
  label: string;
}[] = [
  { system: 'metric', label: 'ISO 965 (metric)' },
  { system: 'inch', label: 'UN (inch)' }
];

/**
 * D07 (v105): a diameter's ISO 286 fit class, which is its tolerance, and a
 * tapped hole's thread class on its callout. A fit replaces any tolerance
 * and the callout, so choosing one drops them. #2168: only the classes of
 * the tapped hole's thread system are offered; a stored class of the other
 * system shows, disabled, until another is chosen. #2213: a diameter on no
 * tapped hole's bore is offered none, and is told why.
 */
export function FitFields(props: {
  selected: DrawingRadialDimension;
  editable: boolean;
  threadSystem: DiameterThread;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const { selected, editable } = props;
  const classes = threadClassOptions(props.threadSystem);
  const stored = selected.threadClass;
  // #2213: a diameter on no tapped hole's bore takes no class; one stored
  // there anyway (it breaks it) stays choosable away from, to None.
  const unthreaded = props.threadSystem === 'none';
  const unthreadedHint = useId();
  return (
    <>
      <label className="drawing-field">
        <span>Fit (ISO 286)</span>
        <select
          value={selected.fit ?? ''}
          disabled={!editable || selected.reference === true}
          onChange={(event) => {
            const {
              fit: _fit,
              tolerance: _tolerance,
              threadClass: _thread,
              ...rest
            } = selected;
            const fit = event.target.value;
            props.onUpdate(
              fit
                ? { ...rest, fit }
                : {
                    ...rest,
                    ...(selected.threadClass
                      ? { threadClass: selected.threadClass }
                      : {})
                  },
              'Fit diameter'
            );
          }}
        >
          <option value="">None</option>
          <optgroup label="Hole">
            {FIT_LETTERS.hole.flatMap((letter) =>
              FIT_GRADES.map((grade) => (
                <option key={letter + grade} value={`${letter}${grade}`}>
                  {letter}
                  {grade}
                </option>
              ))
            )}
          </optgroup>
          <optgroup label="Shaft">
            {FIT_LETTERS.shaft.flatMap((letter) =>
              FIT_GRADES.map((grade) => (
                <option key={letter + grade} value={`${letter}${grade}`}>
                  {letter}
                  {grade}
                </option>
              ))
            )}
          </optgroup>
        </select>
      </label>
      <label className="drawing-field">
        <span>Thread class</span>
        <select
          value={selected.threadClass ?? ''}
          disabled={
            !editable || selected.fit !== undefined || (unthreaded && !stored)
          }
          aria-describedby={unthreaded ? unthreadedHint : undefined}
          onChange={(event) => {
            const {
              threadClass: _previous,
              tolerance: _tolerance,
              ...rest
            } = selected;
            const value = event.target.value as DrawingThreadClass | '';
            // #2168: a class of the other system would break the callout.
            if (value && !classes.includes(value)) return;
            props.onUpdate(
              value ? { ...rest, threadClass: value } : rest,
              'Class thread'
            );
          }}
        >
          <option value="">None</option>
          {stored && !classes.includes(stored) && (
            <option value={stored} disabled>
              {`${stored} (${unthreaded ? 'not a tapped hole' : 'other thread system'})`}
            </option>
          )}
          {THREAD_CLASS_GROUPS.map(({ system, label }) => {
            const shown = classes.filter(
              (threadClass) => threadClassSystem(threadClass) === system
            );
            return shown.length > 0 ? (
              <optgroup key={system} label={label}>
                {shown.map((threadClass) => (
                  <option key={threadClass} value={threadClass}>
                    {threadClass}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>
      {unthreaded && (
        <p className="drawing-hint" id={unthreadedHint}>
          Thread class applies only to the bore of a tapped hole. This diameter
          measures none, so it takes no class.
        </p>
      )}
    </>
  );
}

/**
 * D07 (v105): a general-tolerance block's scheme: an ISO 2768-1 class (and
 * ISO 2768-2 class), or ± per number of decimals written and on angles.
 */
function GeneralToleranceFields(props: {
  selected: Extract<DrawingAnnotation, { kind: 'general-tolerance' }>;
  editable: boolean;
  numberFormat: DrawingNumberFormat;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const { selected, editable } = props;
  const base = {
    annotationId: selected.annotationId,
    kind: 'general-tolerance' as const,
    placementMm: selected.placementMm
  };
  const update = (next: DrawingAnnotation) =>
    props.onUpdate(next, 'Format general tolerances');
  const inch = props.numberFormat.units === 'inch';
  return (
    <>
      <label className="drawing-field">
        <span>Scheme</span>
        <select
          value={selected.scheme}
          disabled={!editable}
          onChange={(event) =>
            update(
              event.target.value === 'decimal'
                ? {
                    ...base,
                    scheme: 'decimal',
                    // The usual stated block, in the sheet's units.
                    places: inch
                      ? [
                          { decimals: 2, amount: 0.01 },
                          { decimals: 3, amount: 0.005 }
                        ]
                      : [
                          { decimals: 1, amount: 0.1 },
                          { decimals: 2, amount: 0.05 }
                        ],
                    angle: 0.5
                  }
                : { ...base, scheme: 'iso-2768', linearClass: 'm' }
            )
          }
        >
          <option value="iso-2768">ISO 2768</option>
          <option value="decimal">By decimal places</option>
        </select>
      </label>
      {selected.scheme === 'iso-2768' ? (
        <>
          <label className="drawing-field">
            <span>Linear and angular class</span>
            <select
              value={selected.linearClass}
              disabled={!editable}
              onChange={(event) =>
                update({
                  ...selected,
                  linearClass: event.target.value as DrawingIsoLinearClass
                })
              }
            >
              <option value="f">f (fine)</option>
              <option value="m">m (medium)</option>
              <option value="c">c (coarse)</option>
              <option value="v">v (very coarse)</option>
            </select>
          </label>
          <label className="drawing-field">
            <span>Geometric class (ISO 2768-2)</span>
            <select
              value={selected.geometricClass ?? ''}
              disabled={!editable}
              onChange={(event) => {
                const { geometricClass: _previous, ...rest } = selected;
                const value = event.target.value as
                  DrawingIsoGeometricClass | '';
                update(value ? { ...rest, geometricClass: value } : rest);
              }}
            >
              <option value="">None</option>
              {DRAWING_ISO_GEOMETRIC_CLASSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <>
          {[1, 2, 3, 4].map((decimals) => {
            const place = selected.places.find(
              (entry) => entry.decimals === decimals
            );
            const others = selected.places.filter(
              (entry) => entry.decimals !== decimals
            );
            return (
              <OptionalAmountField
                key={decimals}
                label={`X.${'X'.repeat(decimals)} ±`}
                value={place?.amount}
                // The last stated place cannot be cleared.
                required={others.length === 0}
                disabled={!editable}
                onCommit={(amount) =>
                  update({
                    ...selected,
                    places: [
                      ...others,
                      ...(amount === undefined ? [] : [{ decimals, amount }])
                    ].sort((a, b) => a.decimals - b.decimals)
                  })
                }
              />
            );
          })}
          <OptionalAmountField
            label="Angles ± (°)"
            value={selected.angle}
            required={false}
            max={89}
            disabled={!editable}
            onCommit={(angle) => {
              const { angle: _previous, ...rest } = selected;
              update(angle === undefined ? rest : { ...rest, angle });
            }}
          />
        </>
      )}
    </>
  );
}

/** D07 (v105): a positive amount, or blank for none unless `required`. */
function OptionalAmountField(props: {
  label: string;
  value: number | undefined;
  required: boolean;
  max?: number;
  disabled: boolean;
  onCommit: (value: number | undefined) => void;
}) {
  const commit = (value: number | null) => {
    if (value === null) {
      if (!props.required) props.onCommit(undefined);
    } else if (
      value > 0 &&
      value <= (props.max ?? MAX_DRAWING_TOLERANCE) &&
      Number(value.toFixed(MAX_DRAWING_DIMENSION_DECIMALS)) === value &&
      value !== props.value
    )
      props.onCommit(value);
  };
  return (
    <label className="drawing-field">
      <span>{props.label}</span>
      <CommittedNumberInput
        min={0}
        shown={props.value === undefined ? '' : String(props.value)}
        placeholder="None"
        aria-label={props.label}
        disabled={props.disabled}
        onCommit={commit}
      />
    </label>
  );
}

/** v68: `selected` with its prefix or suffix set, or cleared when blank. */
function affixed(
  selected: DrawingDimension,
  key: 'prefix' | 'suffix',
  text: string
): DrawingAnnotation {
  const { [key]: _previous, ...rest } = selected;
  const trimmed = text.trim();
  return trimmed ? { ...rest, [key]: trimmed } : rest;
}

const TOLERANCE_LABELS: Readonly<Record<DrawingToleranceKind, string>> = {
  symmetric: 'Symmetric (±)',
  deviation: 'Deviation (+/−)',
  limits: 'Limits',
  basic: 'Basic (framed)'
};

/**
 * v68: a dimension's tolerance. Amounts are deviations from the measured
 * value, so Limits print the value plus each and follow the model through
 * every Update. The fields show and take them in the sheet's printed units
 * (degrees on an angle); v156 stores a length's with its units, so a later
 * change of the sheet's units converts them. A typed amount is never
 * rounded: it is stored in the units the tolerance is in when they state it
 * exactly, else in the printed units, else refused with a message, as is
 * one finer than the v156 floor (see `setBound`).
 */
function ToleranceFields(props: {
  selected: DrawingDimension;
  editable: boolean;
  /** The units the sheet prints lengths in. */
  units: UnitSystem;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const { selected, editable } = props;
  // v156: why the last typed amount was refused, until another is taken.
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => setRefusal(null), [selected.annotationId]);
  const refusalId = useId();
  const angular = (
    DRAWING_ANGLE_DIMENSION_KINDS as readonly DrawingDimension['kind'][]
  ).includes(selected.kind);
  /** v156: a new or retyped length tolerance is in the printed units. */
  const printed = angular ? {} : { units: props.units };
  const callout =
    selected.kind === 'chamfer' ||
    ('counterbore' in selected && selected.counterbore !== undefined) ||
    ('countersink' in selected && selected.countersink !== undefined);
  if (callout) return null;
  const tolerance = selected.tolerance;
  // v156: what a stored amount reads in the printed units, and the units a
  // kept amount stays in.
  const factor =
    !angular && tolerance && tolerance.kind !== 'basic'
      ? toleranceUnitFactor(tolerance, props.units)
      : 1;
  const shown = (amount: number) => printedToleranceAmount(amount, factor);
  const kept =
    angular || !tolerance || tolerance.kind === 'basic'
      ? printed
      : { units: drawingToleranceUnits(tolerance, props.units) };
  const pairUnits = 'units' in kept ? kept.units : undefined;
  const typedUnit = angular ? '°' : unitLabel(props.units);
  /**
   * One bound of a pair, typed in the printed units: the pair is kept in
   * the units it is in when they state the typed bound exactly (0.005 in is
   * 0.127 mm), else restated in the printed units when both bounds are
   * exact in them, else refused, so neither bound is ever rounded.
   */
  const setBound = (
    pair: Extract<DrawingTolerance, { upper: number }>,
    edited: 'upper' | 'lower',
    value: number
  ) => {
    const join = (typed: number, other: number) =>
      edited === 'upper'
        ? { upper: typed, lower: other }
        : { upper: other, lower: typed };
    const inPair = storedDrawingToleranceAmount(value / factor);
    if (inPair !== null)
      return set(
        {
          kind: pair.kind,
          ...join(inPair, edited === 'upper' ? pair.lower : pair.upper),
          ...(pairUnits === undefined ? {} : { units: pairUnits })
        },
        edited
      );
    const typed = storedDrawingToleranceAmount(value);
    if (typed === null) return setRefusal(roundingRefusal(value, typedUnit));
    const other = storedDrawingToleranceAmount(
      (edited === 'upper' ? pair.lower : pair.upper) * factor
    );
    if (other === null)
      return setRefusal(
        `${amountText(value)} ${typedUnit} would round in ${UNIT_NAMES[pairUnits ?? props.units].toLowerCase()}, the units this tolerance is in, and its other bound would round in ${UNIT_NAMES[props.units].toLowerCase()}.`
      );
    set({ kind: pair.kind, ...join(typed, other), ...printed }, edited);
  };
  /**
   * #2287: why a typed amount leaves a tolerance the document refuses,
   * named against the field it was typed in, as the editor's other
   * refusals (and an assembly limit's minimum and maximum) are, so the
   * field never just reverts.
   */
  const invalidRefusal = (
    next: DrawingTolerance,
    edited: 'upper' | 'lower' | 'amount' | undefined
  ): string => {
    const signed = (amount: number, unit: string) =>
      `${amount > 0 ? '+' : ''}${amountText(amount)}${unit === '°' ? '' : ' '}${unit}`;
    // The bound as the field shows it and, when the pair is in other units,
    // as it is stored, since the field's rounded reading is not the limit
    // (7 mm shows as 0.275591 in, and 0.275590945 in is above it).
    const bound = (amount: number) =>
      factor === 1 || pairUnits === undefined
        ? signed(shown(amount), typedUnit)
        : `${signed(shown(amount), typedUnit)} (${signed(amount, unitLabel(pairUnits))})`;
    if (
      'upper' in next &&
      next.upper <= next.lower &&
      tolerance &&
      'upper' in tolerance
    ) {
      if (edited === 'lower')
        return `The lower deviation must be below the upper, ${bound(tolerance.upper)}.`;
      if (edited === 'upper')
        return `The upper deviation must be above the lower, ${bound(tolerance.lower)}.`;
    }
    if (next.kind === 'symmetric' && next.value <= 0)
      return 'The ± amount must be greater than zero.';
    return `The dimension ${drawingToleranceError(next)}.`;
  };
  const set = (
    next: DrawingTolerance | null,
    edited?: 'upper' | 'lower' | 'amount'
  ) => {
    // v105: a toleranced diameter states its diameter, not a hole's
    // callout, so a thread class goes with the callout.
    const { tolerance: _previous, ...kept } = selected;
    const rest =
      next && 'threadClass' in kept
        ? (({ threadClass: _thread, ...other }) => other)(kept)
        : kept;
    if (next && drawingToleranceError(next))
      return setRefusal(invalidRefusal(next, edited));
    // v156: a new tolerance is at least the floor; what this one already
    // states keeps its meaning.
    const floor =
      next && !angular
        ? drawingToleranceFloorError(next, props.units, tolerance)
        : null;
    setRefusal(floor);
    if (floor) return;
    props.onUpdate(
      next ? { ...rest, tolerance: next } : rest,
      'Tolerance dimension'
    );
  };
  if (selected.reference)
    return (
      <p className="drawing-hint">A reference dimension takes no tolerance.</p>
    );
  if ('fit' in selected && selected.fit)
    return (
      <p className="drawing-hint">
        The fit states this diameter&apos;s tolerance.
      </p>
    );
  return (
    <>
      <label className="drawing-field">
        <span>Tolerance</span>
        <select
          value={tolerance?.kind ?? ''}
          disabled={!editable}
          onChange={(event) => {
            const kind = event.target.value as DrawingToleranceKind | '';
            const step = 0.1;
            if (kind === '') set(null);
            else if (kind === 'basic') set({ kind });
            else if (kind === 'symmetric')
              set(
                tolerance && 'upper' in tolerance
                  ? {
                      kind,
                      value: Math.max(
                        Math.abs(tolerance.upper),
                        Math.abs(tolerance.lower)
                      ),
                      ...kept
                    }
                  : { kind, value: step, ...printed }
              );
            else
              set(
                tolerance && 'upper' in tolerance
                  ? {
                      kind,
                      upper: tolerance.upper,
                      lower: tolerance.lower,
                      ...kept
                    }
                  : tolerance?.kind === 'symmetric'
                    ? {
                        kind,
                        upper: tolerance.value,
                        lower: -tolerance.value,
                        ...kept
                      }
                    : { kind, upper: step, lower: -step, ...printed }
              );
          }}
        >
          <option value="">None</option>
          {(Object.keys(TOLERANCE_LABELS) as DrawingToleranceKind[]).map(
            (kind) => (
              <option key={kind} value={kind}>
                {TOLERANCE_LABELS[kind]}
              </option>
            )
          )}
        </select>
      </label>
      {tolerance?.kind === 'symmetric' && (
        <AmountField
          label="±"
          value={shown(tolerance.value)}
          disabled={!editable}
          describedBy={refusal ? refusalId : undefined}
          onCommit={(value) => {
            const stored = storedTypedAmount(
              value,
              factor,
              pairUnits ?? props.units,
              props.units
            );
            if (!stored) setRefusal(roundingRefusal(value, typedUnit));
            else
              set(
                {
                  kind: 'symmetric',
                  value: stored.amount,
                  ...(angular ? {} : { units: stored.units })
                },
                'amount'
              );
          }}
        />
      )}
      {(tolerance?.kind === 'deviation' || tolerance?.kind === 'limits') && (
        <div className="drawing-field-row">
          <AmountField
            label="Upper"
            value={shown(tolerance.upper)}
            disabled={!editable}
            describedBy={refusal ? refusalId : undefined}
            onCommit={(upper) => setBound(tolerance, 'upper', upper)}
          />
          <AmountField
            label="Lower"
            value={shown(tolerance.lower)}
            disabled={!editable}
            describedBy={refusal ? refusalId : undefined}
            onCommit={(lower) => setBound(tolerance, 'lower', lower)}
          />
        </div>
      )}
      {tolerance &&
        tolerance.kind !== 'basic' &&
        drawingToleranceError(tolerance) === null && (
          <p className="drawing-hint">
            {tolerance.kind === 'symmetric'
              ? 'Plus or minus this amount.'
              : tolerance.kind === 'deviation'
                ? 'Signed deviations from the measured value, upper over lower.'
                : 'The measured value plus each deviation, upper over lower.'}
          </p>
        )}
      {refusal && (
        <p className="drawing-hint" role="alert" id={refusalId}>
          {refusal}
        </p>
      )}
    </>
  );
}

/**
 * A tolerance amount as typed: kept as text until committed, so "-0.05"
 * survives its intermediate "-" and "-0.0"; a value the tolerance refuses
 * (an upper below its lower, a non-positive ±) reverts, and the editor
 * says why in the message `describedBy` names (#2287).
 */
function AmountField(props: {
  label: string;
  value: number;
  disabled: boolean;
  /** The id of the editor's refusal, while one is shown. */
  describedBy?: string;
  onCommit: (value: number) => void;
}) {
  return (
    <label className="drawing-field">
      <span>{props.label}</span>
      <CommittedNumberInput
        shown={amountText(props.value)}
        disabled={props.disabled}
        aria-label={`Tolerance ${props.label === '±' ? 'amount' : props.label.toLowerCase()}`}
        aria-describedby={props.describedBy}
        onCommit={(value) => {
          if (value !== null && value !== props.value) props.onCommit(value);
        }}
      />
    </label>
  );
}

/** The selection's name, and the way back to the sheet's own settings. */
function SelectionHeading(props: { title: string; onDeselect: () => void }) {
  return (
    <div className="drawing-panel-heading">
      <h3 className="drawing-selection-title">{props.title}</h3>
      <button
        type="button"
        className="drawing-deselect"
        aria-label="Back to the sheet"
        title="Back to the sheet (Esc)"
        onClick={props.onDeselect}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The tool rail: a select arrow and the D02 annotation tools, each with a
 * one-key shortcut the workspace listens for while Draw is open.
 */
function DrawingToolRail(props: {
  tool: AnnotationTool | null;
  canUseTool: (kind: AnnotationToolKind) => boolean;
  disabledReason: (kind: AnnotationToolKind) => string;
  onTool: (kind: AnnotationToolKind | null) => void;
  /** D03: the section view tool, beside the annotation tools. */
  section: {
    active: boolean;
    usable: boolean;
    disabledReason: string;
    onToggle: () => void;
  };
  /** D03 (v78): the detail view tool. */
  detail: {
    active: boolean;
    usable: boolean;
    disabledReason: string;
    onToggle: () => void;
  };
  /** D03 (v81): the auxiliary view tool. */
  auxiliary: {
    active: boolean;
    usable: boolean;
    disabledReason: string;
    onToggle: () => void;
  };
}) {
  const { tool, section, detail, auxiliary } = props;
  const groups: AnnotationToolKind[][] = [
    ['horizontal', 'vertical', 'aligned', 'distance'],
    ['radius', 'diameter', 'chamfer'],
    ['angle', 'arc-angle', 'three-point-angle'],
    ['center-mark', 'intersection-mark', 'centerline', 'circle-centerline'],
    ['note', 'balloon', 'parts-list', 'image'],
    // The general-tolerance block and (M01) the hole table are placed from
    // Sheet Properties (and W, Y): a phone-width rail has no row to spare.
    ['datum-feature', 'feature-control-frame']
  ];
  // Select is pressed only when no tool and no view placement (section,
  // detail, auxiliary) is armed: Detail and Auxiliary used to leave it lit
  // and pressed beside them.
  const selectPressed =
    !tool && !section.active && !detail.active && !auxiliary.active;
  return (
    <div
      className="drawing-tool-rail"
      role="toolbar"
      aria-label="Annotation tools"
      aria-orientation="vertical"
    >
      {/* Select and the view tools first: a view comes before its dimensions,
          and last in the column they stood below its fold on a laptop. */}
      <div className="drawing-rail-group">
        <button
          type="button"
          className={`drawing-rail-button${selectPressed ? ' active' : ''}`}
          aria-label="Select"
          aria-pressed={selectPressed}
          title="Select and move views and annotations (Esc)"
          onClick={() => props.onTool(null)}
        >
          <MousePointer2 size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`drawing-rail-button${section.active ? ' active' : ''}`}
          data-rail-tool="section-view"
          aria-label="Section view"
          aria-pressed={section.active}
          aria-keyshortcuts={SECTION_TOOL_KEY}
          disabled={!section.usable}
          title={
            section.usable
              ? `Section view: draw a line across a view (${SECTION_TOOL_KEY})`
              : section.disabledReason
          }
          onClick={section.onToggle}
        >
          <SquareSplitVertical size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`drawing-rail-button${detail.active ? ' active' : ''}`}
          data-rail-tool="detail-view"
          aria-label="Detail view"
          aria-pressed={detail.active}
          aria-keyshortcuts={DETAIL_TOOL_KEY}
          disabled={!detail.usable}
          title={
            detail.usable
              ? `Detail view: drag a circle from its center (${DETAIL_TOOL_KEY})`
              : detail.disabledReason
          }
          onClick={detail.onToggle}
        >
          <ScanSearch size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`drawing-rail-button${auxiliary.active ? ' active' : ''}`}
          data-rail-tool="auxiliary-view"
          aria-label="Auxiliary view"
          aria-pressed={auxiliary.active}
          aria-keyshortcuts={AUXILIARY_TOOL_KEY}
          disabled={!auxiliary.usable}
          title={
            auxiliary.usable
              ? `Auxiliary view: pick an inclined edge, then a side (${AUXILIARY_TOOL_KEY})`
              : auxiliary.disabledReason
          }
          onClick={auxiliary.onToggle}
        >
          <SquareArrowOutUpRight size={16} aria-hidden="true" />
        </button>
      </div>
      {groups.map((group) => (
        <div key={group[0]} className="drawing-rail-group">
          {group.map((kind) => {
            const Icon = ANNOTATION_TOOL_ICONS[kind];
            const active = tool?.kind === kind && !tool.repairId;
            const usable = props.canUseTool(kind);
            const name = ANNOTATION_TOOL_NAMES[kind];
            return (
              <button
                key={kind}
                type="button"
                className={`drawing-rail-button${active ? ' active' : ''}`}
                data-rail-tool={kind}
                aria-label={ANNOTATION_TOOL_LABELS[kind]}
                aria-pressed={active}
                aria-keyshortcuts={ANNOTATION_TOOL_KEYS[kind]}
                disabled={!usable}
                title={
                  usable
                    ? `${name} (${ANNOTATION_TOOL_KEYS[kind]})`
                    : props.disabledReason(kind)
                }
                onClick={() => props.onTool(active ? null : kind)}
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      ))}
      <RailMore
        rail=".drawing-tool-rail"
        order={DRAW_TOOL_ORDER}
        label="More annotation tools"
        className="drawing-rail-button"
      />
    </div>
  );
}

const TITLE_FIELDS: { key: keyof DrawingTitleBlock; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'drawingNumber', label: 'Drawing no.' },
  { key: 'revision', label: 'Revision' },
  { key: 'author', label: 'Drawn by' },
  { key: 'date', label: 'Date' }
];

/** D02 (v94): the fields only the shop title block prints. */
const SHOP_TITLE_FIELDS: { key: keyof DrawingTitleBlock; label: string }[] = [
  { key: 'material', label: 'Material' },
  { key: 'finish', label: 'Finish' },
  { key: 'checkedBy', label: 'Checked by' },
  { key: 'approvedBy', label: 'Approved by' },
  { key: 'company', label: 'Company' },
  { key: 'tolerances', label: 'General tolerances' }
];

const NO_SHEETS: readonly DrawingSheet[] = [];

/**
 * v80: which BOM columns a parts list shows, in the table's order; at least
 * one stays on.
 */
function BomColumnFields(props: {
  selected: Extract<DrawingAnnotation, { kind: 'bom-table' }>;
  editable: boolean;
  onUpdate: (annotation: DrawingAnnotation, label?: string) => void;
}) {
  const shown = props.selected.columns ?? DEFAULT_BOM_COLUMNS;
  return (
    <fieldset className="drawing-bodies">
      <legend>Columns</legend>
      {ASSEMBLY_BOM_COLUMNS.map((column) => (
        <label key={column.key} className="drawing-check">
          <input
            type="checkbox"
            checked={shown.includes(column.key)}
            disabled={
              !props.editable || (shown.length === 1 && shown[0] === column.key)
            }
            onChange={(event) => {
              const next = ASSEMBLY_BOM_COLUMNS.map(
                (entry) => entry.key
              ).filter((key) =>
                key === column.key ? event.target.checked : shown.includes(key)
              );
              const { columns: _previous, ...rest } = props.selected;
              const same =
                next.length === DEFAULT_BOM_COLUMNS.length &&
                next.every((key, index) => key === DEFAULT_BOM_COLUMNS[index]);
              props.onUpdate(
                same ? rest : { ...rest, columns: next },
                'Format parts list'
              );
            }}
          />
          {column.label}
        </label>
      ))}
    </fieldset>
  );
}

const UNIT_NAMES: Readonly<Record<ProjectDocument['units'], string>> = {
  mm: 'Millimeters',
  cm: 'Centimeters',
  m: 'Meters',
  inch: 'Inches'
};

/**
 * D02 (schema v70): the sheet's drawing properties — the units, precision,
 * angle format and decimal separator its dimensions print in, and its print
 * weights. Each change replaces the whole format; a field set back to its
 * default is left out, so a sheet with every default stores none.
 */
function SheetFormatFields(props: {
  format: DrawingSheetFormat | undefined;
  documentUnits: ProjectDocument['units'];
  editable: boolean;
  onChange: (format: DrawingSheetFormat | null) => void;
}) {
  const format = props.format ?? {};
  const units = format.units ?? props.documentUnits;
  const set = <K extends keyof DrawingSheetFormat>(
    key: K,
    value: DrawingSheetFormat[K] | undefined
  ) => {
    const { [key]: _previous, ...rest } = format;
    const next: DrawingSheetFormat =
      value === undefined ? rest : { ...rest, [key]: value };
    props.onChange(Object.keys(next).length > 0 ? next : null);
  };
  const weights = format.lineWidthsMm ?? {};
  const setWeight = (kind: DrawingLineClass, width: number | undefined) => {
    const { [kind]: _previous, ...rest } = weights;
    const next = width === undefined ? rest : { ...rest, [kind]: width };
    set('lineWidthsMm', Object.keys(next).length > 0 ? next : undefined);
  };
  const decimalsOptions = Array.from(
    { length: MAX_DRAWING_DIMENSION_DECIMALS + 1 },
    (_, decimals) => (
      <option key={decimals} value={decimals}>
        {decimals}
      </option>
    )
  );
  return (
    <div className="drawing-panel-section">
      <h3>Drawing properties</h3>
      <label className="drawing-field">
        <span>Dimension units</span>
        <select
          value={format.units ?? ''}
          disabled={!props.editable}
          onChange={(event) =>
            set(
              'units',
              (event.target.value || undefined) as
                ProjectDocument['units'] | undefined
            )
          }
        >
          <option value="">Document ({UNIT_NAMES[props.documentUnits]})</option>
          {(Object.keys(UNIT_NAMES) as ProjectDocument['units'][]).map(
            (key) => (
              <option key={key} value={key}>
                {UNIT_NAMES[key]}
              </option>
            )
          )}
        </select>
      </label>
      <div className="drawing-field-row">
        <label className="drawing-field">
          <span>Length decimals</span>
          <select
            value={format.decimals ?? ''}
            disabled={!props.editable}
            onChange={(event) =>
              set(
                'decimals',
                event.target.value === ''
                  ? undefined
                  : Number(event.target.value)
              )
            }
          >
            <option value="">
              Default ({defaultDimensionDecimals('linear', units)})
            </option>
            {decimalsOptions}
          </select>
        </label>
        <label className="drawing-field">
          <span>Decimal separator</span>
          <select
            value={format.decimalSeparator ?? ''}
            disabled={!props.editable}
            onChange={(event) =>
              set(
                'decimalSeparator',
                event.target.value === 'comma' ? 'comma' : undefined
              )
            }
          >
            <option value="">Point (12.5)</option>
            <option value="comma">Comma (12,5)</option>
          </select>
        </label>
      </div>
      <div className="drawing-field-row">
        <label className="drawing-field">
          <span>Angles</span>
          <select
            value={format.angleFormat ?? 'decimal'}
            disabled={!props.editable}
            onChange={(event) =>
              set(
                'angleFormat',
                event.target.value === 'dms' ? 'dms' : undefined
              )
            }
          >
            <option value="decimal">Decimal</option>
            <option value="dms">Deg, min, sec</option>
          </select>
        </label>
        <label className="drawing-field">
          <span>Angle decimals</span>
          <select
            value={format.angleDecimals ?? ''}
            disabled={!props.editable}
            onChange={(event) =>
              set(
                'angleDecimals',
                event.target.value === ''
                  ? undefined
                  : Number(event.target.value)
              )
            }
          >
            <option value="">
              Default ({defaultDimensionDecimals('angle', units)})
            </option>
            {decimalsOptions}
          </select>
        </label>
      </div>
      <details className="drawing-line-weights">
        <summary>Line weights (mm)</summary>
        {DRAWING_LINE_CLASSES.map((kind) => (
          <WeightField
            key={kind}
            label={DRAWING_LINE_CLASS_LABELS[kind]}
            value={weights[kind]}
            fallback={SHEET_STROKE_WIDTH_MM[kind]}
            disabled={!props.editable}
            onCommit={(width) => setWeight(kind, width)}
          />
        ))}
      </details>
    </div>
  );
}

/**
 * One line class's print weight: blank is the ISO 128 default; a weight
 * outside the bounds reverts.
 */
function WeightField(props: {
  label: string;
  value: number | undefined;
  fallback: number;
  disabled: boolean;
  onCommit: (width: number | undefined) => void;
}) {
  const commit = (width: number | null) => {
    if (width === null) props.onCommit(undefined);
    else if (
      width >= MIN_DRAWING_LINE_WIDTH_MM &&
      width <= MAX_DRAWING_LINE_WIDTH_MM &&
      width !== props.value
    )
      props.onCommit(width);
  };
  return (
    <label className="drawing-field">
      <span>{props.label}</span>
      <CommittedNumberInput
        min={MIN_DRAWING_LINE_WIDTH_MM}
        max={MAX_DRAWING_LINE_WIDTH_MM}
        step={0.05}
        shown={props.value === undefined ? '' : String(props.value)}
        placeholder={String(props.fallback)}
        aria-label={props.label}
        disabled={props.disabled}
        onCommit={commit}
      />
    </label>
  );
}

/** Presets or a typed paper:model ratio. Details keep their explicit scale. */
function ViewScaleField({
  label,
  scale,
  inherited,
  disabled,
  onCommit
}: {
  label: string;
  scale: DrawingScale | undefined;
  inherited?: DrawingScale;
  disabled: boolean;
  onCommit: (scale: DrawingScale | null) => void;
}) {
  const value = scale ? formatDrawingScale(scale) : '';
  const [draft, setDraft] = useState<string | null>(null);
  const resting = value || (inherited ? formatDrawingScale(inherited) : '');
  useEffect(() => setDraft(null), [resting]);
  const match = draft?.trim().match(/^(\d+)\s*:\s*(\d+)$/);
  const typed = match
    ? { numerator: Number(match[1]), denominator: Number(match[2]) }
    : null;
  const invalid = draft !== null && !isDrawingScale(typed);

  const commit = () => {
    if (isDrawingScale(typed) && formatDrawingScale(typed) !== resting)
      onCommit(typed);
    setDraft(null);
  };
  return (
    <div className="drawing-field-row">
      <label className="drawing-field">
        <span>{label}</span>
        <select
          value={value}
          disabled={disabled}
          onChange={(event) => {
            setDraft(null);
            const preset = DRAWING_SCALE_PRESETS.find(
              (entry) => formatDrawingScale(entry) === event.target.value
            );
            if (preset) onCommit(preset);
            else if (event.target.value === '' && inherited) onCommit(null);
          }}
        >
          {inherited && (
            <option value="">Sheet ({formatDrawingScale(inherited)})</option>
          )}
          {DRAWING_SCALE_PRESETS.map((preset) => (
            <option
              key={formatDrawingScale(preset)}
              value={formatDrawingScale(preset)}
            >
              {formatDrawingScale(preset)}
            </option>
          ))}
          {value &&
            !DRAWING_SCALE_PRESETS.some(
              (preset) => formatDrawingScale(preset) === value
            ) && <option value={value}>{value}</option>}
        </select>
      </label>
      <label className="drawing-field">
        <span>Custom ratio</span>
        <input
          type="text"
          value={draft ?? resting}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          title="Paper to model, as two positive whole numbers, for example 3:2"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !invalid) commit();
            if (event.key === 'Escape' && draft !== null) {
              event.stopPropagation();
              setDraft(null);
            }
          }}
        />
      </label>
    </div>
  );
}

export function DrawingWorkspace(props: DrawingWorkspaceProps) {
  const { document, bodies, editDisabledReason } = props;
  // The document as last rendered, for a field committing as it goes.
  const documentRef = useRef(document);
  documentRef.current = document;
  const shownUnits = useDisplayUnits(document.units);
  // A released edit's draft display (`DerivedBodyRepresentation.displayQuality`) is
  // geometry still on its way: its box and mesh are refined a moment later,
  // and a sheet's fingerprint and layout must never read them.
  const geometryPending = props.geometryPending || hasDraftDisplay(bodies);
  const sheets = document.drawings?.sheets ?? NO_SHEETS;
  // As the top bar shows it: a sample's title block read "Demo · …" beside a
  // bar without it. A title typed on the sheet is kept as it is.
  const projectName = shownProjectName(document.name);
  const [selectedSheetId, setSelectedSheetId] = useState<DrawingSheetId | null>(
    () => shownSheetFor(document.projectId)
  );
  // #2104: another project opened in this mount starts from its own sheet,
  // not from an id of the last one that would fall back to its first sheet.
  // One with no sheet of its own that still has the shown one (the same
  // drawing saved to an account under a new id) keeps showing it.
  const [selectionProjectId, setSelectionProjectId] = useState(
    document.projectId
  );
  if (selectionProjectId !== document.projectId) {
    setSelectionProjectId(document.projectId);
    const own = shownSheetFor(document.projectId);
    const has = (id: DrawingSheetId | null) =>
      sheets.some((entry) => entry.sheetId === id);
    if (has(own) || !has(selectedSheetId)) setSelectedSheetId(own);
  }
  // Resolve first entry after geometry is ready too: a project restored in
  // Draw initially has no visible bodies until its rebuild completes.
  const initialSheet = useMemo(() => {
    const visible = new Set(props.defaultBodyIds);
    const matching =
      !geometryPending && visible.size > 0
        ? sheets.filter((entry) => {
            const ids = sheetBodyIds(entry);
            return (
              ids.length === visible.size && ids.every((id) => visible.has(id))
            );
          })
        : [];
    return (matching.length === 1 ? matching[0] : sheets[0]) ?? null;
  }, [sheets, props.defaultBodyIds, geometryPending]);
  const [pdfBatch, setPdfBatch] = useState<{
    document: ProjectDocument;
    pages: readonly SheetPage[];
    includesOutdated: boolean;
  } | null>(null);
  // Geometry and lazy analysis may publish a new document object with
  // the same editable content while a sheet is being prepared.
  const batchChanged =
    pdfBatch !== null &&
    (pdfBatch.document.projectId !== document.projectId ||
      pdfBatch.document.version !== document.version ||
      pdfBatch.document.drawings !== document.drawings ||
      pdfBatch.document.name !== document.name ||
      pdfBatch.document.units !== document.units);
  const editingSheet =
    sheets.find((entry) => entry.sheetId === selectedSheetId) ?? initialSheet;
  // Draw one sheet at a time through the ordinary projection, annotation
  // and export checks. The user's sheet choice is retained throughout.
  const sheet = (pdfBatch && sheets[pdfBatch.pages.length]) || editingSheet;
  /**
   * #2463: the views of this sheet the user chose, for one export, to draw
   * using the active configuration in place of a pinned row that cannot be
   * built (each as a `RowSubstitution` of a view). Held for the document
   * and sheet it was chosen on: an edit, another sheet or the export it was
   * chosen for ends it. Never saved, never offered as a default.
   */
  const [rowSubstitute, setRowSubstitute] = useState<{
    sheetId: DrawingSheetId;
    document: ProjectDocument;
    parts: readonly RowSubstitution[];
  } | null>(null);
  const substituting =
    !pdfBatch &&
    rowSubstitute &&
    rowSubstitute.document === document &&
    rowSubstitute.sheetId === sheet?.sheetId
      ? rowSubstitute
      : null;
  /** The offer the export dialog shows, while it is open. */
  const [rowOffer, setRowOffer] = useState<RowOverrideOffer | null>(null);
  /** The view-to-row map a sheet draws, less the rows being substituted. */
  const drawnViewRows = useCallback(
    (entry: DrawingSheet) => {
      const rows = viewConfigurationRows(entry, document);
      if (substituting?.sheetId === entry.sheetId)
        for (const [viewId, rowId] of [...rows])
          if (substituting.parts.some((part) => part.rowId === rowId))
            rows.delete(viewId);
      return rows;
    },
    [document, substituting]
  );
  // Draw unmounts in Build. Keep the chosen sheet with its projections so
  // returning does not silently open a different body's sheet and draw it.
  useEffect(() => {
    if (geometryPending || !editingSheet) return;
    retainedFor(document.projectId).selectedSheetId = editingSheet.sheetId;
    rememberActiveSheet(document.projectId, editingSheet.sheetId);
    if (selectedSheetId !== editingSheet.sheetId)
      setSelectedSheetId(editingSheet.sheetId);
  }, [document.projectId, geometryPending, selectedSheetId, editingSheet]);
  const { onActiveSheetChange } = props;
  const shownSheetId = editingSheet?.sheetId ?? null;
  useEffect(() => {
    if (!onActiveSheetChange) return;
    onActiveSheetChange(shownSheetId);
    return () => onActiveSheetChange(null);
  }, [onActiveSheetChange, shownSheetId]);
  // The picked view and each sheet's zoom outlast a visit to another mode,
  // as the open sheet does: Draw unmounts there, and coming back put the
  // sheet back to 100 % with nothing picked.
  const [selectedViewId, setSelectedViewId] = useState<DrawingViewId | null>(
    () => retainedFor(document.projectId).selectedViewId
  );
  useEffect(() => {
    retainedFor(document.projectId).selectedViewId = selectedViewId;
  }, [document.projectId, selectedViewId]);
  const selectedView =
    sheet?.views.find((view) => view.viewId === selectedViewId) ?? null;
  const { onViewPickedChange } = props;
  const viewPicked = selectedView !== null;
  useEffect(() => {
    if (!onViewPickedChange) return;
    onViewPickedChange(viewPicked);
    return () => onViewPickedChange(false);
  }, [onViewPickedChange, viewPicked]);
  // "New view" offers the first orientation the sheet does not show yet
  // (review I65); a pick holds until the sheet's views change.
  const addKey = sheet
    ? `${sheet.sheetId}|${sheet.views.map((view) => view.viewId).join(',')}`
    : '';
  const [addChoice, setAddChoice] = useState<{
    key: string;
    orientation: AddViewChoice;
  } | null>(null);
  const addSelection: AddViewChoice =
    addChoice?.key === addKey
      ? addChoice.orientation
      : sheet
        ? nextViewOrientation(sheet)
        : 'front';
  // D01 (v171): a custom view keeps the iso orientation.
  const addCustom =
    addSelection === CUSTOM_FROM_CAMERA || addSelection === CUSTOM_FROM_ANGLES
      ? addSelection
      : null;
  const addOrientation: DrawingViewOrientation = addCustom
    ? 'iso'
    : (addSelection as DrawingViewOrientation);
  const setAddOrientation = (orientation: AddViewChoice) =>
    setAddChoice({ key: addKey, orientation });
  // D01 (v171): the typed angles a new custom view is made from, as typed.
  const [addAngles, setAddAngles] = useState({
    azimuth: '30',
    elevation: '20'
  });
  const [drag, setDrag] = useState<{
    sheetId: DrawingSheetId;
    viewId: DrawingViewId;
    start: { x: number; y: number };
    origin: { x: number; y: number };
    current: { x: number; y: number };
    pxPerMm: number;
  } | null>(null);
  // A drag only counts while its view is still on the sheet shown: a delete,
  // an undo or a sheet switch mid-drag must not move (or preview) a view
  // that is gone.
  const liveDrag =
    drag &&
    sheet?.sheetId === drag.sheetId &&
    sheet.views.some((view) => view.viewId === drag.viewId)
      ? drag
      : null;
  const [tool, setTool] = useState<AnnotationTool | null>(null);
  /**
   * D03 section tool: a drag across a view draws its cutting-plane line
   * (`drag`), then the section view follows the pointer (`line`, `pointer`)
   * until a click places it.
   */
  const [sectionTool, setSectionTool] = useState<{
    drag: { start: [number, number]; current: [number, number] } | null;
    line: SectionLine | null;
    pointer: [number, number] | null;
  } | null>(null);
  /**
   * D03 (v78) detail tool: a circle dragged on a view (`drag`, from its
   * centre), then the detail follows the pointer until a click places it.
   */
  const [detailTool, setDetailTool] = useState<{
    drag: { start: [number, number]; current: [number, number] } | null;
    region: {
      sourceViewId: DrawingViewId;
      center: { u: number; v: number };
      radius: number;
    } | null;
    pointer: [number, number] | null;
  } | null>(null);
  /**
   * D03 (v81) auxiliary tool: the inclined edge picked, then the view
   * follows the pointer, seen from its side of the edge, until a click.
   */
  const [auxiliaryTool, setAuxiliaryTool] = useState<{
    edge: PickableEdge | null;
    pointer: [number, number] | null;
  } | null>(null);
  const [selectedAnnotationId, setSelectedAnnotationId] =
    useState<DrawingAnnotationId | null>(null);
  /**
   * A view just added becomes the pick, and the annotation's pick goes, as
   * when a view is picked from the list or the sheet. A picked annotation
   * takes precedence over a picked view, so the new view's settings never
   * showed while one stayed picked.
   */
  const selectAddedView = (viewId: DrawingViewId) => {
    setSelectedViewId(viewId);
    setSelectedAnnotationId(null);
  };
  /** D06: Auto-dimension's proposal, previewed on the sheet it was made from. */
  const [autoPlan, setAutoPlan] = useState<{
    sheet: DrawingSheet;
    plan: AutoDimensionPlan;
  } | null>(null);
  /** Under the pointer while a tool is active: the edge and paper point. */
  const [hover, setHover] = useState<{
    edge: PickableEdge | null;
    /** A face outline, for the tools that pick faces. */
    face: PickableFace | null;
    point: [number, number];
  } | null>(null);
  const [annotationDrag, setAnnotationDrag] = useState<{
    sheetId: DrawingSheetId;
    annotationId: DrawingAnnotationId;
    start: { x: number; y: number };
    origin: { x: number; y: number };
    current: { x: number; y: number };
    pxPerMm: number;
  } | null>(null);
  const selectedAnnotation =
    sheet?.annotations?.find(
      (entry) => entry.annotationId === selectedAnnotationId
    ) ?? null;
  const liveAnnotationDrag =
    annotationDrag &&
    sheet?.sheetId === annotationDrag.sheetId &&
    sheet.annotations?.some(
      (entry) => entry.annotationId === annotationDrag.annotationId
    )
      ? annotationDrag
      : null;
  const canvasRef = useRef<SVGSVGElement | null>(null);
  // The canvas element as state too, so the wheel listener (which must be
  // non-passive to keep the page from scrolling) follows it in and out.
  const [canvasElement, setCanvasElement] = useState<SVGSVGElement | null>(
    null
  );
  const attachCanvas = useCallback((element: SVGSVGElement | null) => {
    canvasRef.current = element;
    setCanvasElement(element);
  }, []);
  // Sheet zoom, kept per sheet and paper: a new sheet, or a new paper size
  // or orientation, starts fitted; one zoomed before comes back as it was.
  const zoomKey = sheet
    ? `${sheet.sheetId}|${sheet.paper.size}|${sheet.paper.orientation}`
    : '';
  const [zoomEntry, setZoomEntry] = useState<{
    key: string;
    zoom: SheetZoom;
  } | null>(null);
  const zoomPaper = sheet ? drawingPaperMm(sheet.paper) : null;
  const sheetZoom: SheetZoom | null = zoomPaper
    ? zoomEntry?.key === zoomKey
      ? zoomEntry.zoom
      : (retainedFor(document.projectId).zooms.get(zoomKey) ??
        fitSheetZoom(zoomPaper))
    : null;
  // Handlers read the latest zoom between renders: several wheel events or
  // pinch moves can arrive before React renders the first.
  const zoomRef = useRef<SheetZoom | null>(sheetZoom);
  zoomRef.current = sheetZoom;
  const setSheetZoom = (next: SheetZoom) => {
    zoomRef.current = next;
    retainedFor(document.projectId).zooms.set(zoomKey, next);
    setZoomEntry({ key: zoomKey, zoom: next });
  };
  const canvasRect = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
  };
  /** Pan in progress: an empty-paper drag, or the middle button anywhere. */
  const panRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  /** Touch points on the canvas, for a two-finger pinch. */
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  /**
   * A finger down on an annotation tool's pick surface, waiting for its
   * release to pick or place; a second finger or a drag cancels it. It
   * belongs to the tool, at the step, that took the touch: a tool changed
   * or stepped on before the release (a key pressed meanwhile) drops it.
   */
  const pickTapRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    tool: AnnotationTool;
  } | null>(null);
  /**
   * A finger down on an armed view tool's surface (the auxiliary view's
   * edge or place, a section's or a detail's place), waiting for its
   * release to act, as an annotation tool's pick does: a second finger or a
   * drag cancels it, and so does a tool or step changed before the release.
   */
  const viewTapRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    tool: 'auxiliary' | 'section' | 'detail';
    /** The step's own state: the picked edge, the circled region, the line. */
    step: unknown;
  } | null>(null);
  const wheelClassifier = useRef<WheelGestureClassifier | null>(null);
  const wheelRef = useRef<(event: WheelEvent) => void>(() => undefined);
  wheelRef.current = (event: WheelEvent) => {
    const current = zoomRef.current;
    if (!current || !zoomPaper) return;
    const delta = wheelPixels(event);
    // The wheel means what it means in Build (review I66): a notch, Ctrl/
    // Cmd+wheel and a pinch zoom about the pointer, and a trackpad swipe
    // pans, by the same classifier and the same remembered device. Shift
    // keeps a notch scrolling sideways across a zoomed sheet.
    wheelClassifier.current ??= new WheelGestureClassifier({
      device: readWheelDeviceMemory()
    });
    const { intent, learned } = wheelClassifier.current.classify(
      readWheelSample(event),
      props.pointerNavigation ?? 'auto',
      event.timeStamp
    );
    if (learned) writeWheelDeviceMemory(learned);
    if (
      event.ctrlKey ||
      event.metaKey ||
      (intent === 'zoom' && !event.shiftKey)
    ) {
      event.preventDefault();
      setSheetZoom(
        zoomSheetAt(
          current,
          zoomPaper,
          current.zoom * Math.exp(-delta.y * 0.002),
          canvasRect(),
          { x: event.clientX, y: event.clientY }
        )
      );
      return;
    }
    // A swipe pans a zoomed sheet; a fitted one has nowhere to go.
    event.preventDefault();
    if (current.zoom <= 1) return;
    const rect = canvasRect();
    if (!rect) return;
    const x = event.shiftKey && delta.x === 0 ? delta.y : delta.x;
    const y = event.shiftKey && delta.x === 0 ? 0 : delta.y;
    setSheetZoom(panSheet(current, zoomPaper, rect, -x, -y));
  };
  // The canvas's size on screen, so editor overlays (view names) keep a
  // readable size whatever the paper and zoom.
  const [canvasPx, setCanvasPx] = useState<{
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    if (!canvasElement) return;
    const measure = () => {
      const rect = canvasElement.getBoundingClientRect();
      setCanvasPx(
        rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : null
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(canvasElement);
    return () => observer.disconnect();
  }, [canvasElement]);
  const [darkPaper, setDarkPaper] = useState(readDarkPaper);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  // U12 slice 9: in the compact workspace the sheet fills the stage, and the
  // tabs, toolbar, properties and exports are the compact sheet's tray and
  // pages, drawn into the tray slot's anchor. Null in the regular workspace.
  const compactHost = useCompactTrayHost();
  const compact = compactHost !== null;
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  // The width where drawing.css lays the actions in one row read sideways.
  const actionsScroll = useMediaQuery('(max-width: 520px)');
  /** The sheet as the running tool found it; null while none runs. */
  const runSheet = useRef<{ sheet: DrawingSheet | null | undefined } | null>(
    null
  );
  /** A prompt's pointer words: a tap in the compact workspace (U12). */
  const pointerWords = (text: string) => (compact ? tapWording(text) : text);
  useEffect(() => {
    if (!canvasElement) return;
    const listener = (event: WheelEvent) => wheelRef.current(event);
    canvasElement.addEventListener('wheel', listener, { passive: false });
    return () => canvasElement.removeEventListener('wheel', listener);
  }, [canvasElement]);
  const editable = !pdfBatch && editDisabledReason === null;
  /** Says why nothing happened, as a warning rather than a success. */
  const refuse = (message: string) =>
    props.onStatus(message, { tone: 'warning' });
  // Fingerprinting sorts every face and edge hash: once per model or sheet
  // change, never per pointer move of a drag.
  // Each sheet under its own bodies' fingerprint: sheets drawing different
  // bodies keep their projections apart, and switching between them reuses
  // them.
  // A drawing edit replaces every sheet but changes no body, so the
  // fingerprints are kept per body set for as long as the bodies are the
  // same objects: fifty sheets of one body sort its hashes once, and a sheet
  // rename sorts nothing.
  const fingerprintCache = useRef<{
    bodies: DrawingWorkspaceProps['bodies'];
    byBodySet: Map<string, string | null>;
  }>({ bodies, byBodySet: new Map() });
  /**
   * AS03 (v114): where exploded views draw each assembly body, while any
   * sheet has one; null otherwise, so other sheets never read the assembly.
   */
  const sharedSources = useMemo(
    () =>
      document.assembly
        ? sharedAssemblySourceNames(
            document.assembly,
            assemblyComponentBodies(
              document,
              (id) => !!bodies[id] && !bodies[id].consumed
            )
          )
        : NO_EXPLODED_VIEW_REFUSALS.shared,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bodies, document.assembly, document.bodyOrder, document.nodes]
  );
  /**
   * AS09 (#2893): a loop that does not close at the stored joint values,
   * which an exploded view's tree-solved poses would draw open. Read from
   * the whole document, as the toggle needs it before any view is exploded.
   */
  const explodedOpenLoop = useMemo(
    () =>
      assemblyExplodedOpenLoop(
        document,
        (id) => !!bodies[id] && !bodies[id].consumed
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      bodies,
      document.assembly,
      document.bodyOrder,
      document.nodes,
      document.units
    ]
  );
  const explodedRefusals = useMemo<ExplodedViewRefusals>(
    () => ({ shared: sharedSources, openLoop: explodedOpenLoop }),
    [sharedSources, explodedOpenLoop]
  );
  const explodedMatrices = useMemo(
    () =>
      sheets.some((entry) => entry.views.some((view) => view.exploded))
        ? assemblyExplodedMatrices(
            document,
            (id) => !!bodies[id] && !bodies[id].consumed
          )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheets, bodies, document.assembly, document.bodyOrder, document.nodes]
  );
  // #2840: each sheet's in-scope views' bodies drawn from a pinned part's
  // own configuration row (`partRowSwapper`), in a host that builds rows.
  const isLiveBody = useCallback(
    (id: BodyId) => !!bodies[id] && !bodies[id].consumed,
    [bodies]
  );
  const hasRowBuilds = props.requestDrawRow !== undefined;
  const swapPartRows = useMemo(
    () =>
      hasRowBuilds
        ? partRowSwapper(document, { isLive: isLiveBody, explodedMatrices })
        : () => NO_PART_ROW_SWAPS,
    [hasRowBuilds, document, isLiveBody, explodedMatrices]
  );
  const partSwaps = useMemo(
    () => new Map(sheets.map((entry) => [entry.sheetId, swapPartRows(entry)])),
    [sheets, swapPartRows]
  );
  const drawsPartRows = [...partSwaps.values()].some((swaps) => swaps.size > 0);
  // F06: each sheet as projection keys read it, every view carrying the
  // configuration row it draws (a derived view, its source's).
  const namesRow =
    drawsPartRows ||
    sheets.some((entry) => entry.views.some((view) => view.configurationId));
  // Read from the whole document: the key is everything a rebuild reads
  // (the feature order, the parameters, the imports as well as the features
  // and the table), and a drawing edit, which also replaces the document,
  // leaves the key as it was.
  const configurationKey = useMemo(
    () => (namesRow ? rowContentKey(document) : ''),
    [namesRow, document]
  );
  // F06: what each row some view names builds (`rowFenceKey`), whichever row
  // is active: a sheet is fenced to these beside its model fingerprint, so
  // it is stale once a row it draws would build differently than when it
  // was drawn. `configurationKey` stands for the document: no row's build
  // changes while it stays.
  const namedRowIds = useMemo(
    () =>
      JSON.stringify(
        namesRow
          ? [
              ...new Set(
                sheets.flatMap((entry) => [
                  ...sheetNamedRows(entry, document),
                  // #2840: the rows parts are drawn from.
                  ...partSwapList(
                    partSwaps.get(entry.sheetId) ?? NO_PART_ROW_SWAPS
                  ).map(([, rowId]) => rowId)
                ])
              )
            ].sort()
          : []
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [namesRow, sheets, document.configurations, partSwaps]
  );
  const rowFenceKeys = useMemo(
    () =>
      new Map(
        (JSON.parse(namedRowIds) as string[]).map((rowId) => [
          rowId,
          rowFenceKey(document, rowId)
        ])
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [namedRowIds, configurationKey]
  );
  /** A row's key: read off the document for one no view names yet. */
  const rowKeyOf = useCallback(
    (rowId: string) => rowFenceKeys.get(rowId) ?? rowFenceKey(document, rowId),
    [rowFenceKeys, document]
  );
  /**
   * A model fingerprint as `fenced`'s fence: with its exploded views'
   * placements (AS03, v114) and the content of the rows its views name (F06).
   */
  const sheetFence = useCallback(
    (
      base: string,
      fenced: Pick<DrawingSheet, 'views' | 'annotations'>
    ): string =>
      // #2840: and what its views draw from pinned parts' own rows.
      partSheetFingerprint(
        rowSheetFingerprint(
          explodedMatrices
            ? explodedSheetFingerprint(base, fenced, explodedMatrices)
            : base,
          sheetNamedRows(fenced, document),
          rowKeyOf
        ),
        partSwapList(swapPartRows(fenced)),
        rowKeyOf
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [explodedMatrices, document.configurations, rowKeyOf, swapPartRows]
  );
  /** The fence `entry` would be saved with now; null while unknown. */
  const sheetFingerprint = useCallback(
    (entry: DrawingSheet): string | null => {
      if (geometryPending) return null;
      if (fingerprintCache.current.bodies !== bodies)
        fingerprintCache.current = { bodies, byBodySet: new Map() };
      const { byBodySet } = fingerprintCache.current;
      // F06: a sheet whose every view is pinned to a row draws each row's
      // own content, whichever row is active (#2435: one pinned to the
      // active row too), so its model fingerprint stays as it was made and
      // the rows' content alone says whether it is current. Otherwise the
      // fingerprint covers the sheet's bodies as it was made, leaving out
      // only a body that just views on other rows draw and that the active
      // build does not have; moving a view to a row with its body still
      // built leaves the fingerprint as it was.
      const rows = viewConfigurationRows(entry, document);
      // #2840: a body a view draws from a pinned part's own row is read
      // as one a view on another row draws.
      const activeIds = new Set(
        sheetBodyIds(
          activeRowSheet(withoutPartRows(entry, swapPartRows(entry)), rows)
        )
      );
      const fingerprintOf = (ids: readonly BodyId[]): string | null => {
        const key = [...ids].sort().join(',');
        if (!byBodySet.has(key))
          byBodySet.set(key, drawingSourceFingerprint(bodies, ids));
        return byBodySet.get(key)!;
      };
      if (
        entry.views.length > 0 &&
        viewNamedRows(entry, document).size === entry.views.length
      ) {
        // No view on another row is exploded (v114), so the placements a
        // removed exploded view left in the fence no longer count. #2840:
        // a view pinned to the active row may draw pinned parts from their
        // own rows, which stay in the fence.
        const fence = partSheetFingerprint(
          rowSheetFingerprint(
            sheetFenceParts(entry.source.fingerprint).base,
            sheetNamedRows(entry, document),
            rowKeyOf
          ),
          partSwapList(swapPartRows(entry)),
          rowKeyOf
        );
        if (activeIds.size === 0) return fence;
        // #2435: a view pinned to the active row draws the active build, so
        // the drawing is named by it too (`ACTIVE_DRAW_FENCE`): its
        // projections and tessellations are never another row's. Whether
        // the sheet is current reads the fence alone (`withoutActiveDraw`).
        const drawnActive = fingerprintOf([...activeIds]);
        return drawnActive
          ? `${fence}${ACTIVE_DRAW_FENCE}${drawnActive}`
          : null;
      }
      const ids = sheetBodyIds(entry).filter(
        (id) => activeIds.has(id) || (!!bodies[id] && !bodies[id].consumed)
      );
      const base = fingerprintOf(ids);
      // AS03 (v114): a sheet with exploded views is also fenced to where
      // those views place their parts, so posing or pulling a part out in
      // Assemble leaves the sheet stale until an explicit Update.
      return base ? sheetFence(base, entry) : base;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      bodies,
      geometryPending,
      document.configurations,
      rowKeyOf,
      sheetFence,
      swapPartRows
    ]
  );
  const fingerprints = useMemo(
    () =>
      new Map(sheets.map((entry) => [entry.sheetId, sheetFingerprint(entry)])),
    [sheets, sheetFingerprint]
  );
  const keySheets = useMemo(
    () =>
      new Map(
        sheets.map((entry) => [
          entry.sheetId,
          projectionSheet(
            entry,
            viewConfigurationRows(entry, document),
            configurationKey,
            partSwapRows(partSwaps.get(entry.sheetId))
          )
        ])
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheets, document.configurations, configurationKey, partSwaps]
  );
  /**
   * #2463: the sheets as their views are drawn: `keySheets`, but a view of
   * a row being substituted (`substituting`) draws the active row. Rows are
   * still built and weighed as `keySheets` names them: the substitution is
   * the export's alone, never the mass readout's.
   */
  const drawKeySheets = useMemo(
    () =>
      substituting
        ? new Map(
            [...keySheets].map(([sheetId, entry]) => {
              const own = sheets.find((one) => one.sheetId === sheetId);
              return [
                sheetId,
                sheetId === substituting.sheetId && own
                  ? projectionSheet(
                      own,
                      drawnViewRows(own),
                      configurationKey,
                      // #2840: a part on a substituted row is drawn as
                      // today, and the guard names it.
                      partSwapRows(
                        partSwaps.get(sheetId),
                        new Set(substituting.parts.map((part) => part.rowId))
                      )
                    )
                  : entry
              ] as const;
            })
          )
        : keySheets,
    [
      keySheets,
      substituting,
      sheets,
      drawnViewRows,
      configurationKey,
      partSwaps
    ]
  );
  /** A view as its projection key reads it (`projectionSheet`). */
  const keyView = useCallback(
    (sheetId: DrawingSheetId, view: DrawingView): DrawingView => {
      const keyed = drawKeySheets.get(sheetId);
      return keyed ? keyedLike(keyed, view) : view;
    },
    [drawKeySheets]
  );
  const wanted = useMemo(() => {
    const keys = new Set<string>();
    for (const entry of sheets) {
      const fingerprint = fingerprints.get(entry.sheetId);
      if (fingerprint)
        for (const view of entry.views)
          keys.add(projectionKey(fingerprint, keyView(entry.sheetId, view)));
    }
    return keys;
  }, [sheets, fingerprints, keyView]);
  // The fence the sheet on screen was saved with, as its views now read it.
  const storedFence = useMemo(
    () =>
      sheet
        ? storedSheetFence(sheet, sheetNamedRows(sheet, document).length > 0)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, document.configurations]
  );
  const status = useMemo(
    () =>
      sheet
        ? sheetStatus(
            document,
            // F06: a body only another row builds is not missing.
            activeRowSheet(sheet, viewConfigurationRows(sheet, document)),
            bodies,
            geometryPending,
            fingerprints.get(sheet.sheetId) ?? null,
            sheetFence,
            storedFence!,
            // #2840: a part's body only its own row builds is not missing.
            new Set(
              partSwapList(
                partSwaps.get(sheet.sheetId) ?? NO_PART_ROW_SWAPS
              ).flatMap(([bodyId]) => (isLiveBody(bodyId) ? [] : [bodyId]))
            )
          )
        : null,
    [
      document,
      sheet,
      bodies,
      geometryPending,
      fingerprints,
      sheetFence,
      storedFence,
      partSwaps,
      isLiveBody
    ]
  );
  // F06: what the sheet's views on other configuration rows measure, by
  // their cache key: each row's own bodies, never the active row's.
  // Each key with the bodies its views draw, on whichever sheet: all a
  // row's build is kept for (`scopedRowBodies`).
  const drawnOfRow = useMemo(() => {
    const drawn = new Map<string, string[]>();
    for (const entry of keySheets.values())
      for (const view of entry.views) {
        const key = projectionViewCacheKey(view);
        if (key) drawn.set(key, [...(drawn.get(key) ?? []), ...view.bodyIds]);
        // #2840: a pinned part's body drawn from its own row; a section's
        // only cut there (PR 3), which asks for no mesh of it ahead of the
        // row's own views' meshes and cuts.
        if (!view.section)
          for (const [bodyId, rowKey] of projectionViewPartRows(view))
            drawn.set(rowKey, [...(drawn.get(rowKey) ?? []), bodyId]);
      }
    return drawn;
  }, [keySheets]);
  const rowScopes = useMemo(
    () =>
      new Map(
        [...drawnOfRow].map(([key, bodyIds]) => [key, rowBodiesScope(bodyIds)])
      ),
    [drawnOfRow]
  );
  const rowKeys = useMemo(
    () =>
      new Map(
        (sheet ? (keySheets.get(sheet.sheetId)?.views ?? []) : []).flatMap(
          (view) =>
            [
              projectionViewCacheKey(view),
              // #2840: and each row its pinned parts are drawn from.
              ...projectionViewPartRows(view).values()
            ].flatMap((key) =>
              key ? [[key, rowScopes.get(key) ?? ''] as const] : []
            )
        )
      ),
    [sheet, keySheets, rowScopes]
  );
  /**
   * #2382: the Update asked of a stale sheet that draws other configuration
   * rows, held until those rows are built: an Update saves the sheet's
   * fence, and a row whose feature fails must not become what the sheet is
   * fenced to. Null once the rows are in, or the sheet or model moved on.
   */
  const [rowCheck, setRowCheck] = useState<{
    sheetId: DrawingSheetId;
    fingerprint: string;
  } | null>(null);
  const checkingRows =
    rowCheck !== null &&
    sheet?.sheetId === rowCheck.sheetId &&
    (status?.kind === 'stale' || status?.kind === 'replaced') &&
    status.fingerprint === rowCheck.fingerprint;
  /**
   * A current view's move to a configuration row, held until the rows the
   * sheet would then draw are built: the move saves the sheet's fence in
   * the same step, and a row that fails or cannot be built must not become
   * what the sheet is fenced to. `scopes`: those rows' cache keys, each with
   * the bodies kept of its build. Null once they are in, or the sheet or
   * model moved on.
   */
  const [pinCheck, setPinCheck] = useState<{
    sheet: DrawingSheet;
    fingerprint: string;
    viewId: DrawingViewId;
    rowId: string | null;
    scopes: ReadonlyMap<string, string>;
    /**
     * The move was issued: its rows' builds are held until the sheet has
     * it, so the build that checked it is the one its view then draws.
     */
    issued: boolean;
  } | null>(null);
  const checkingPin =
    pinCheck !== null &&
    sheet === pinCheck.sheet &&
    status?.kind === 'ready' &&
    status.fingerprint === pinCheck.fingerprint;
  const pinScopes = checkingPin ? pinCheck.scopes : null;
  const builtKeys = useMemo(
    () => (pinScopes ? new Map([...rowKeys, ...pinScopes]) : rowKeys),
    [rowKeys, pinScopes]
  );
  const builtScopes = useMemo(
    () => (pinScopes ? new Map([...rowScopes, ...pinScopes]) : rowScopes),
    [rowScopes, pinScopes]
  );
  // F06 (#2463): what Draw asks of each row the sheet draws (or a move
  // being checked would draw): the bodies every sheet's views of it draw,
  // and every section view's cut. One request per row and model content;
  // another view on the row asks again for the whole set, under a new key.
  const drawRowAsks = useMemo(() => {
    const asks = new Map<string, DrawRowAsk>();
    for (const [rowKey, scope] of builtKeys) {
      const cuts = new Map<
        string,
        {
          plane: ReturnType<typeof drawingSectionCut>;
          bodyIds: Set<BodyId>;
        }
      >();
      for (const entry of keySheets.values())
        for (const view of entry.views) {
          const plain = view.section ? sectionPlaneKey(view) : null;
          if (!plain) continue;
          // A view on the row cuts all its bodies there; #2840 (PR 3): a
          // section drawing pinned parts from their own row cuts those
          // there, apart (`partSectionKey`).
          const mine =
            projectionViewCacheKey(view) === rowKey
              ? view.bodyIds
              : [...projectionViewPartRows(view)].flatMap(([bodyId, key]) =>
                  key === rowKey ? [bodyId] : []
                );
          if (mine.length === 0) continue;
          const at =
            projectionViewCacheKey(view) === rowKey
              ? plain
              : partSectionKey(view, rowKey);
          const cut = cuts.get(at) ?? {
            plane: drawingSectionCut(
              { ...view, section: view.section! },
              entry.views.find(
                (source) => source.viewId === view.section!.sourceViewId
              )?.orientation
            ),
            bodyIds: new Set<BodyId>()
          };
          for (const id of mine) cut.bodyIds.add(id);
          cuts.set(at, cut);
        }
      const request = {
        bodyIds: (builtScopes.get(rowKey) ?? scope)
          .split('\n')
          .filter((id) => id !== '') as BodyId[],
        // #2840 (PR 3): parts' cuts after the row's own views' cuts, so
        // what they take of the build's one allowance never leaves a view
        // on the row (F06) uncut; a part left uncut is drawn as today.
        sections: [...cuts]
          .sort(
            ([a], [b]) =>
              Number(a.includes('|parts:')) - Number(b.includes('|parts:'))
          )
          .map(([key, cut]) => ({
            key,
            plane: cut.plane,
            bodyIds: [...cut.bodyIds].sort()
          }))
      };
      asks.set(rowKey, { key: drawRowKey(rowKey, request), request });
    }
    return asks;
  }, [builtKeys, builtScopes, keySheets]);
  /**
   * #2554: the fonts and sources the worker holds, as a waiting build is
   * held for: a respawned worker may have what the old one waited on (a
   * download that failed for the moment), so a build that waited is asked
   * for again, and its views drawn again, then too.
   */
  const drawResources = `${props.resources ?? ''}#${props.workerSpawns ?? 0}`;
  // Asked for an out-of-date sheet too: a failure in a row a view draws
  // holds the sheet back, and names itself, as one in the active row does.
  // Never for a sheet whose body was deleted (`missing`), which no Update
  // can fence to a row, nor while the model rebuilds.
  const rowsAsked =
    status?.kind === 'ready' ||
    status?.kind === 'stale' ||
    status?.kind === 'replaced' ||
    checkingRows;
  const drawRows = useDrawRows(
    drawRowAsks,
    rowsAsked,
    document,
    props.requestDrawRow,
    drawResources,
    props.workerSpawns ?? 0,
    inactiveRowBodiesBytes
  );
  /** Each row's bodies, as the rest of Draw reads them, from its answer. */
  const builtRowBodies = useMemo(() => {
    const states = new Map<string, RowBodiesState>();
    if (!props.requestDrawRow) return states;
    for (const [rowKey, entry] of drawRows) {
      if (entry.state === 'ready') {
        const built = entry.read.built;
        states.set(rowKey, {
          state: 'ready',
          bodies: built.bodies,
          scope: builtScopes.get(rowKey) ?? builtKeys.get(rowKey) ?? '',
          failed: built.failedBodies,
          failedFeatures: [
            ...built.failedFeatures,
            ...[...built.failedBodies.values()].map(
              (failed) => failed.featureName
            )
          ],
          row: entry.read.row,
          standIn: entry.read.kind === 'stand-in',
          waiting: isWaiting(entry.read),
          serial: drawRowSerial(entry.read)
        });
      } else if (entry.state === 'failed')
        // The sheet names the row itself (`sheetRowErrorMessage`).
        states.set(rowKey, {
          state: 'error',
          message: failedRowReason(document, entry.read)
        });
      else if (entry.state === 'outage')
        states.set(rowKey, { state: 'unavailable', message: entry.message });
      else states.set(rowKey, { state: 'loading' });
    }
    return states;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawRows, builtScopes, builtKeys, props.requestDrawRow]);
  const liveProjections = useViewProjections(
    sheet
      ? {
          ...sheet,
          views: sheet.views.map((view) => keyView(sheet.sheetId, view))
        }
      : null,
    wanted,
    status,
    document,
    props.requestTessellation,
    props.requestSection,
    explodedMatrices,
    props.requestDrawRow ? drawRows : null,
    drawResources,
    props.workerSpawns,
    explodedRefusals,
    isLiveBody
  );
  // The rows the sheet draws now: never one a move still being checked asks.
  const liveRowBodies = useMemo(
    () =>
      pinScopes
        ? new Map([...builtRowBodies].filter(([key]) => rowKeys.has(key)))
        : builtRowBodies,
    [builtRowBodies, pinScopes, rowKeys]
  );
  /**
   * #2382: the bodies this sheet draws, or would draw once updated, that
   * stand in for a feature that failed to rebuild: in the active build
   * (`failedBodies`), or in the build of another configuration row a view
   * is pinned to, which reports its own. Read once the model is built: such
   * a sheet is never current, never updated, and never exported from that
   * geometry.
   */
  const { failedBodies, failedFeatures } = props;
  /**
   * #2463: the sheet's source failures twice over: as the sheet is (`real`:
   * what Update, a pin move and a kept drawing are held to) and as the next
   * export draws it (`drawn`: a substitution's rows drawn from the active
   * row). A substitution is the export's alone: it never lets an Update,
   * or a fence, past a row that cannot be built.
   */
  type SourceFailures = {
    failed: SheetFailedBody[];
    errors: SheetRowError[];
    unavailable?: { rowName: string; message: string }[];
  };
  const sourceFailureSets = useMemo((): {
    real: SourceFailures;
    drawn: SourceFailures;
  } => {
    const of = (
      viewRows: (entry: DrawingSheet) => Map<DrawingViewId, string>,
      keyed: ReadonlyMap<DrawingSheetId, DrawingSheet>
    ): SourceFailures => {
      if (
        !sheet ||
        !status ||
        (status.kind !== 'ready' &&
          status.kind !== 'stale' &&
          status.kind !== 'replaced')
      )
        return { failed: [], errors: [] };
      const targets =
        status.kind === 'replaced'
          ? new Map(status.replacements.map(({ from, to }) => [from, to]))
          : null;
      const drawnIds = (ids: readonly BodyId[]) =>
        targets ? ids.map((id) => targets.get(id) ?? id) : ids;
      // The active build, held to the rule each other row's is, when a view
      // draws it: a sheet whose views all draw other rows draws none of it.
      const activeViews = activeRowSheet(sheet, viewRows(sheet));
      const active =
        activeViews.views.length > 0
          ? buildFailures(
              drawnIds(sheetBodyIds(activeViews)),
              { failed: failedBodies, failedFeatures },
              (id) => bodies[id]?.name ?? 'A body'
            )
          : { failed: [], errors: [] };
      // Each other row a view draws, once, in view order.
      const rows = new Map<string, BodyId[]>();
      for (const view of keyed.get(sheet.sheetId)?.views ?? []) {
        const key = projectionViewCacheKey(view);
        if (key) rows.set(key, [...(rows.get(key) ?? []), ...view.bodyIds]);
        // #2840: a pinned part's own row is held to the same rule.
        for (const [bodyId, rowKey] of projectionViewPartRows(view))
          rows.set(rowKey, [...(rows.get(rowKey) ?? []), bodyId]);
      }
      const inRows = rowBuildFailures(
        [...rows].map(([key, ids]) => [key, drawnIds(ids)] as const),
        liveRowBodies,
        document,
        (id, built) => built[id]?.name ?? bodies[id]?.name ?? 'A body'
      );
      return {
        failed: [...active.failed, ...inRows.failed],
        errors: [...active.errors, ...inRows.errors],
        unavailable: inRows.unavailable
      };
    };
    const real = of(
      (entry) => viewConfigurationRows(entry, document),
      keySheets
    );
    return {
      real,
      drawn: substituting ? of(drawnViewRows, drawKeySheets) : real
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    sheet,
    status,
    failedBodies,
    failedFeatures,
    bodies,
    document.configurations,
    keySheets,
    drawKeySheets,
    drawnViewRows,
    substituting,
    liveRowBodies
  ]);
  const sourceFailures = sourceFailureSets.real;
  const sourceFailure = sourceFailures.failed;
  /** #2463: what the sheet's file records of its substitution, if any. */
  const substitutionRecord = useMemo(
    () => (substituting ? rowSubstitutionLines(substituting.parts) : undefined),
    [substituting]
  );
  /**
   * The configuration rows this sheet draws, or would once updated, that
   * could not be built at all (a value naming a parameter the model no
   * longer has): held to what a failed feature is. Such a row has no build
   * to fence the sheet to.
   */
  const rowErrors = sourceFailures.errors;
  const sharedExplodedRefusal =
    sheet?.views
      .map((view) =>
        view.exploded ? explodedViewRefusal(view, explodedRefusals) : null
      )
      .find((reason) => reason !== null) ?? null;
  /**
   * #3030: the exploded refusal of the views as an Update saves them, each
   * consumed body by its successor: what the Update is held to, so it is
   * refused up front instead of saving a sheet that is refused at once.
   */
  const updateExplodedRefusal = useMemo(() => {
    if (status?.kind !== 'replaced' || !sheet) return sharedExplodedRefusal;
    const targets = new Map(
      status.replacements.map(({ from, to }) => [from, to])
    );
    return (
      sheet.views
        .map((view) =>
          view.exploded
            ? explodedViewRefusal(
                {
                  // As the Update saves them: one id per body.
                  bodyIds: [
                    ...new Set(view.bodyIds.map((id) => targets.get(id) ?? id))
                  ]
                },
                explodedRefusals
              )
            : null
        )
        .find((reason) => reason !== null) ?? null
    );
  }, [sheet, status, explodedRefusals, sharedExplodedRefusal]);
  /** Why the sheet's source holds `step` back, or null: it is sound. */
  const sourceRefusal = (step: boolean | 'pinning'): string | null =>
    updateExplodedRefusal ??
    sheetSourceFailureMessage(sourceFailure, step) ??
    sheetRowErrorMessage(rowErrors, step) ??
    rowsUnavailableMessage(sourceFailures.unavailable);
  /** #2463: why the next export is held back, a substitution's rows aside. */
  const exportSourceRefusal = (step: boolean): string | null => {
    const { drawn } = sourceFailureSets;
    return (
      updateExplodedRefusal ??
      sheetSourceFailureMessage(drawn.failed, step) ??
      sheetRowErrorMessage(drawn.errors, step) ??
      rowsUnavailableMessage(drawn.unavailable)
    );
  };
  /**
   * Whether every other row the sheet on screen draws has been built, or
   * refused: what a row check waits for. True with no such row.
   */
  const rowsSettled = useMemo(() => {
    for (const key of rowKeys.keys()) {
      const built = liveRowBodies.get(key);
      if (!built || built.state === 'loading') return false;
    }
    return true;
  }, [rowKeys, liveRowBodies]);
  /**
   * #2855: whether the sheet waits on a row build that is being made: one
   * asked for (`rowsAsked`) of a host that builds rows. A row no build is
   * asked of never settles, so nothing that waits on it may wait for it:
   * the export reads its kept drawing, or says why it cannot.
   */
  const rowsBuilding =
    rowsAsked && props.requestDrawRow !== undefined && !rowsSettled;
  /** The Update as the render that asked for it would run it. */
  const commitUpdate = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!rowCheck) return;
    if (!checkingRows) {
      setRowCheck(null);
      return;
    }
    if (!rowsSettled) return;
    setRowCheck(null);
    // A fence is saved only once every row it names has built soundly.
    const refusal = sourceRefusal(true);
    if (refusal) refuse(refusal);
    else commitUpdate.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowCheck, checkingRows, rowsSettled, sourceFailure, rowErrors]);
  /** The held move, as the render its rows came in on would settle it. */
  const settlePin = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!pinCheck) return;
    if (!checkingPin) setPinCheck(null);
    else if (!pinCheck.issued) settlePin.current?.();
  }, [pinCheck, checkingPin, builtRowBodies]);
  const keptDrawings = keptDrawingsFor(document.projectId);
  // M01: a hole's callout data, read from the document by its feature id,
  // for a diameter on its bore to call it out (standard, thread). Bound to
  // this document, so a drawing kept with it keeps reading it.
  // D02 v80: the assembly's BOM table, which parts lists and balloons read.
  // #2805: each part pinned to another row as that row shows it.
  const assemblyRows = props.assemblyRows;
  const liveBomTable = useMemo(
    () => sheetBom(document, assemblyRows),
    [document, assemblyRows]
  );
  // D02 v92: the project's pictures, which sheet images show.
  const pictures = useMemo(() => sheetPictures(document), [document]);
  // D07 v98: datum letters across every sheet, which frames may name.
  const datumLetters = useMemo(
    () => drawingDatumLetters(document.drawings?.sheets ?? []),
    [document.drawings]
  );
  const liveHoleCallouts = useMemo(
    () => holeCalloutLookup(document),
    [document]
  );
  // F06: each other row's hole callouts, by cache key, read from the row's
  // own document as its bodies are built from it: null for a row the model
  // cannot take. The keys carry the model content, so they stand for it.
  const liveRowHoles = useMemo(() => {
    const lookups = new Map<string, HoleCalloutLookup | null>();
    for (const key of rowKeys.keys()) {
      const built = liveRowBodies.get(key);
      lookups.set(
        key,
        built?.state === 'ready' ? rowHoleCallouts(built.row) : null
      );
    }
    return lookups;
  }, [rowKeys, liveRowBodies]);
  // A sheet whose model changed keeps the drawing it last made of the model
  // it is fenced to, so it stays usable until someone chooses to Update it.
  // Not while the model rebuilds: that may yet turn out to match the sheet.
  const keptDrawing =
    sheet &&
    (status?.kind === 'stale' ||
      status?.kind === 'replaced' ||
      status?.kind === 'missing')
      ? (keptDrawings
          .get(sheet.sheetId)
          // #2435: whichever build a view pinned to the active row drew.
          ?.find(
            (entry) => withoutActiveDraw(entry.fingerprint) === storedFence
          ) ?? null)
      : null;
  // #2112: views told apart by the configuration each draws: as kept,
  // while a stale sheet shows the drawing from before a row switch.
  const keptConfigurations = keptDrawing?.configurations;
  const configurationNames = useMemo(
    () =>
      sheet
        ? viewConfigurationNames(sheet, document, keptConfigurations)
        : new Map<DrawingViewId, string>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, document.configurations, keptConfigurations]
  );
  /**
   * #2463: the views this sheet draws from a row that cannot be built (its
   * build failed, or it stood in for a failed feature), each as the
   * substitution the user may choose for one export. Empty while a kept
   * drawing is shown, or once a substitution is chosen.
   */
  const substitutable = useMemo((): RowSubstitution[] => {
    if (!sheet || keptDrawing || substituting) return [];
    const table = document.configurations;
    const activeRowName =
      table?.rows.find((row) => row.id === table.activeRowId)?.name ??
      'the model';
    const out: RowSubstitution[] = [];
    for (const view of keySheets.get(sheet.sheetId)?.views ?? []) {
      const key = projectionViewCacheKey(view);
      const built = key ? liveRowBodies.get(key) : undefined;
      const kind =
        built?.state === 'error'
          ? 'failed'
          : built?.state === 'ready' && built.standIn && !built.waiting
            ? 'stand-in'
            : null;
      if (!kind || !key) continue;
      const rowId = key.split(ROW_SEPARATOR)[0]!;
      out.push({
        componentId: view.viewId,
        componentName: `${viewLabel(view)} view`,
        rowId,
        rowName: table?.rows.find((row) => row.id === rowId)?.name ?? rowId,
        activeRowName,
        kind,
        reason:
          built?.state === 'error'
            ? built.message
            : 'a feature failed to rebuild in it'
      });
    }
    return out;
  }, [sheet, keptDrawing, substituting, keySheets, liveRowBodies, document]);
  // F06: a kept drawing's views keyed by the configuration table and model
  // content it was drawn at, so each finds the row it drew then: a model
  // since switched to another row neither hands a view on the old active row
  // the drawing of another nor loses a view pinned to the new one.
  const keptKeySheet = useMemo(
    () =>
      keptDrawing && sheet ? keptProjectionSheet(sheet, keptDrawing) : null,
    [keptDrawing, sheet]
  );
  /** A view as the drawing on screen keys it (`keyView`, or as kept). */
  const drawnKeyView = useCallback(
    (view: DrawingView): DrawingView => {
      if (!keptKeySheet) return sheet ? keyView(sheet.sheetId, view) : view;
      return keyedLike(keptKeySheet, view);
    },
    [keptKeySheet, sheet, keyView]
  );
  const hasRowBodies = props.requestDrawRow !== undefined;
  const projections = useMemo(() => {
    if (!sheet) return liveProjections;
    if (!keptDrawing) {
      if (rowKeys.size === 0 || !hasRowBodies) return liveProjections;
      // F06: a view on another row is drawn once what it measures is in,
      // so it is never dimensioned or exported from the active row's bodies.
      // #2840: likewise each row a view drew a pinned part from, and only
      // while that row's answer is the finished build the projection was
      // drawn from: a projection kept past its answer is never vouched for
      // by a later answer that stood in or no longer shows the part.
      const states = new Map(liveProjections);
      for (const view of sheet.views) {
        const drawn = states.get(view.viewId);
        if (drawn?.state !== 'ready') continue;
        const key = projectionViewCacheKey(keyView(sheet.sheetId, view));
        const unready = [
          ...(key ? [key] : []),
          ...(drawn.partRows?.values() ?? [])
        ]
          .map((rowKey) => liveRowBodies.get(rowKey))
          .filter((entry) => entry?.state !== 'ready');
        if (unready.length > 0) {
          const rows =
            unready.find((entry) => entry?.state === 'error') ??
            unready.find((entry) => entry?.state === 'unavailable') ??
            unready[0];
          states.set(
            view.viewId,
            rows?.state === 'error'
              ? { state: 'error', message: rows.message, notBuilt: true }
              : rows?.state === 'unavailable'
                ? { state: 'error', message: rows.message }
                : { state: 'projecting' }
          );
          continue;
        }
        const partState = partRowsDrawnState(drawn, liveRowBodies, document);
        if (partState) states.set(view.viewId, partState);
      }
      return states;
    }
    const states = new Map<DrawingViewId, ViewState>();
    for (const view of sheet.views) {
      const projection = keptDrawing.projections.get(
        viewIntentKey(drawnKeyView(view))
      );
      if (projection) states.set(view.viewId, { state: 'ready', projection });
    }
    return states;
  }, [
    keptDrawing,
    sheet,
    liveProjections,
    keyView,
    drawnKeyView,
    rowKeys,
    hasRowBodies,
    liveRowBodies,
    document
  ]);
  /** The bodies the drawing on screen measures: the kept model's, if kept. */
  const modelBodies = keptDrawing?.bodies ?? bodies;
  /**
   * F06: the bodies a view on another configuration row measures, the kept
   * drawing's if kept; null for a view on the active row. Nothing while a
   * row's bodies are not in: never the active row's in their place.
   */
  const rowBodiesOf = useCallback(
    (view: DrawingView): RowBodies | null => {
      const key = projectionViewCacheKey(drawnKeyView(view));
      if (!key) return null;
      if (keptDrawing) return keptDrawing.rowBodies.get(key) ?? {};
      const entry = liveRowBodies.get(key);
      return entry?.state === 'ready' ? entry.bodies : {};
    },
    [drawnKeyView, keptDrawing, liveRowBodies]
  );
  /**
   * #2840: each view's bodies drawn from a pinned part's own row, with the
   * row's cache key, as its projection drew them (`ViewState.partRows`),
   * once that row's build is in; the kept drawing's, if kept. What their
   * annotations measure.
   */
  const partRowsDrawn = useMemo((): ReadonlyMap<
    DrawingViewId,
    ReadonlyMap<BodyId, string>
  > => {
    const out = new Map<DrawingViewId, ReadonlyMap<BodyId, string>>();
    // PR 3: as the kept projection each view shows drew them.
    if (keptDrawing) {
      for (const view of sheet?.views ?? []) {
        const drawn = keptDrawing.partRowsDrawn.get(
          viewIntentKey(drawnKeyView(view))
        );
        if (drawn?.size) out.set(view.viewId, drawn);
      }
      return out;
    }
    for (const view of sheet?.views ?? []) {
      const drawn = projections.get(view.viewId);
      if (drawn?.state === 'ready' && drawn.partRows?.size)
        out.set(view.viewId, drawn.partRows);
    }
    return out;
  }, [keptDrawing, sheet, projections, drawnKeyView]);
  /** #2840: a body a view drew from its part's own row, as measured. */
  const partRowBody = useCallback(
    (viewId: DrawingViewId, bodyId: BodyId) => {
      const rowKey = partRowsDrawn.get(viewId)?.get(bodyId);
      if (!rowKey) return undefined;
      if (keptDrawing) return keptDrawing.rowBodies.get(rowKey)?.[bodyId];
      const entry = liveRowBodies.get(rowKey);
      return entry?.state === 'ready' ? entry.bodies[bodyId] : undefined;
    },
    [partRowsDrawn, keptDrawing, liveRowBodies]
  );
  /** The cache key of each view that draws another row, as drawn. */
  const viewRowKeys = useMemo(
    () =>
      new Map(
        (sheet?.views ?? []).flatMap((view) => {
          const key = projectionViewCacheKey(drawnKeyView(view));
          return key ? [[view.viewId, key] as const] : [];
        })
      ),
    [sheet, drawnKeyView]
  );
  /**
   * Its holes' callouts, likewise: the kept document's, if kept. A view on
   * another configuration row reads that row's (F06), from the same row
   * document its geometry was built from: a hole table or a bore's callout
   * there states that row's size, never the active row's beside its bore.
   */
  const holeCallouts = useMemo(() => {
    const rows = keptDrawing ? keptDrawing.rowHoles : liveRowHoles;
    return viewHoleCallouts(
      keptDrawing?.holes ?? liveHoleCallouts,
      new Map(
        [...viewRowKeys].map(([viewId, key]) => [viewId, rows.get(key) ?? null])
      ),
      // #2840: a body drawn from its part's own row reads that row's, as it
      // draws that row's bore.
      new Map(
        [...partRowsDrawn].map(([viewId, drawn]) => [
          viewId,
          new Map(
            [...drawn].map(([bodyId, rowKey]) => [
              bodyId,
              rows.get(rowKey) ?? null
            ])
          )
        ])
      )
    );
  }, [keptDrawing, liveHoleCallouts, liveRowHoles, viewRowKeys, partRowsDrawn]);
  // D02 v80: likewise its parts list, which a kept sheet's balloons and
  // tables number as the assembly its views drew.
  const bomTable = keptDrawing ? keptDrawing.bom : liveBomTable;
  // M01: the cosmetic threads each view draws, from the same model. A
  // projected or detail view draws its source's configuration row, so the
  // row is read as its projection reads it (`keyView`).
  const viewThreads = useCallback(
    (view: DrawingView) => {
      const keyed = drawnKeyView(view);
      const direction = drawingViewFrame(view).direction;
      const drawn = partRowsDrawn.get(view.viewId);
      if (!drawn)
        return viewCosmeticThreads(keyed, modelBodies, holeCallouts, direction);
      // #2840: a body drawn from its part's own row is threaded as that row
      // builds it and calls its holes out.
      return partRowCosmeticThreads(
        keyed,
        Object.fromEntries(
          keyed.bodyIds.map((id) => [
            id,
            drawn.has(id) ? partRowBody(view.viewId, id) : modelBodies[id]
          ])
        ),
        holeCallouts,
        direction,
        new Set(drawn.keys())
      );
    },
    [drawnKeyView, modelBodies, holeCallouts, partRowsDrawn, partRowBody]
  );
  const liveBodies = useMemo(
    () =>
      document.bodyOrder.filter((id) => {
        const body = bodies[id];
        return body && !body.consumed;
      }),
    [document.bodyOrder, bodies]
  );

  // The sheet as drawn: during a drag, the moved view (and the projected
  // views it carries) at the pointer, by the same rule the command applies.
  const shownSheet = useMemo(() => {
    if (!sheet || pdfBatch) return sheet;
    let shown = sheet;
    const preview = props.previewAnnotations;
    if (preview && preview.sheetId === sheet.sheetId)
      shown = { ...shown, annotations: preview.annotations };
    if (liveDrag)
      shown = updateDrawingView(
        { ...document, drawings: { sheets: [sheet] } },
        {
          sheetId: sheet.sheetId,
          viewId: liveDrag.viewId,
          centerMm: liveDrag.current
        }
      ).drawings!.sheets[0]!;
    if (liveAnnotationDrag && shown.annotations)
      shown = {
        ...shown,
        annotations: shown.annotations.map((entry) =>
          entry.annotationId === liveAnnotationDrag.annotationId
            ? { ...entry, placementMm: liveAnnotationDrag.current }
            : entry
        )
      };
    return shown;
  }, [
    sheet,
    pdfBatch,
    liveDrag,
    liveAnnotationDrag,
    document,
    props.previewAnnotations
  ]);
  const drawnViews: ComposedView[] = useMemo(
    () =>
      shownSheet
        ? shownSheet.views.flatMap((view) => {
            const state = projections.get(view.viewId);
            return state?.state === 'ready'
              ? [{ view, projection: state.projection }]
              : [];
          })
        : [],
    [shownSheet, projections]
  );
  /**
   * #2889: the state of each view on screen that draws pinned parts from
   * their own rows (`projectionViewPartRows`) but is not drawn yet. Which of
   * them its projection draws from those rows is known once it is drawn
   * (`partRowsDrawn`); until then the active row's bodies stand for none of
   * them, so Dimension Check reads nothing of the view.
   */
  const pendingPartRows = useMemo(() => {
    const out = new Map<DrawingViewId, ViewState | undefined>();
    if (keptDrawing) return out;
    for (const view of shownSheet?.views ?? []) {
      const state = projections.get(view.viewId);
      if (state?.state === 'ready') continue;
      if (projectionViewPartRows(drawnKeyView(view)).size > 0)
        out.set(view.viewId, state);
    }
    return out;
  }, [keptDrawing, shownSheet, projections, drawnKeyView]);
  /** #2463: whether a view on screen is drawn from a build that waited. */
  const drawsWaiting = useMemo(
    () =>
      (shownSheet?.views ?? []).some((view) => {
        const drawn = projections.get(view.viewId);
        return drawn?.state === 'ready' && drawn.waitingAt !== undefined;
      }),
    [shownSheet, projections]
  );
  /**
   * The bodies the drawing's dimensions measure: the model's, and beside
   * them each drawn section view's cut bodies (D03), whose edges a
   * dimension on that section resolves against.
   */
  const drawBodies = useMemo(() => {
    const sections = drawnViews.filter(
      ({ view, projection }) => view.section && projection.sectionEdges
    );
    const exploded = drawnViews.filter(({ view }) => view.exploded);
    const rowViews = new Map(
      (shownSheet?.views ?? []).flatMap((view) => {
        const rows = rowBodiesOf(view);
        return rows ? [[view.viewId, { view, rows }] as const] : [];
      })
    );
    if (
      sections.length === 0 &&
      exploded.length === 0 &&
      rowViews.size === 0 &&
      partRowsDrawn.size === 0
    )
      return modelBodies;
    const merged: Record<string, DerivedBodyRepresentation | undefined> = {
      ...modelBodies
    };
    // #2840: a body a view draws from its part's own row measures that
    // row's, as a view on that row would.
    for (const [viewId, drawn] of partRowsDrawn)
      for (const bodyId of drawn.keys()) {
        const body = partRowBody(viewId, bodyId);
        merged[rowViewBodyKey(viewId, bodyId)] = body;
        merged[partRowBodyKey(viewId, bodyId)] = body;
      }
    // F06: a view on another configuration row measures that row's bodies
    // (`rowViewBodyKey`); a body its row does not build is absent there,
    // never stood in for by the active row's.
    for (const { view, rows } of rowViews.values())
      for (const bodyId of view.bodyIds)
        merged[rowViewBodyKey(view.viewId, bodyId)] = rows[bodyId];
    // AS03 (v114): an exploded view's notes and balloons measure its parts
    // where it draws them, from the model the drawing on screen is of.
    const placements = keptDrawing?.explodedMatrices ?? explodedMatrices;
    for (const { view } of exploded)
      for (const bodyId of view.bodyIds) {
        const body = partRowsDrawn.get(view.viewId)?.has(bodyId)
          ? partRowBody(view.viewId, bodyId)
          : modelBodies[bodyId];
        const matrix = placements?.get(bodyId);
        if (body && matrix)
          merged[explodedBodyKey(view.viewId, bodyId)] = placedSourceBody(
            body,
            matrix
          );
      }
    for (const { view, projection } of sections)
      for (const [bodyId, edges] of Object.entries(projection.sectionEdges!)) {
        // Cut from its own row's body: one the active row does not build
        // (or builds otherwise) still measures its cut (F06). #2840 (PR 3):
        // a part cut in its own row is that row's body.
        const body = partRowsDrawn.get(view.viewId)?.has(bodyId as BodyId)
          ? partRowBody(view.viewId, bodyId as BodyId)
          : (rowViews.get(view.viewId)?.rows ?? modelBodies)[bodyId];
        if (!body) continue;
        merged[sectionBodyKey(view.viewId, bodyId)] = {
          ...body,
          topology: { faces: [], edges: [...edges] }
        };
      }
    return merged;
  }, [
    drawnViews,
    shownSheet,
    rowBodiesOf,
    modelBodies,
    keptDrawing,
    explodedMatrices,
    partRowsDrawn,
    partRowBody
  ]);
  // #2840: every body a pinned part may be drawn as, in the model now.
  const pinnedBodies = useMemo(() => allPinnedPartBodies(document), [document]);
  // #2840: a view may draw a part in another configuration than the one
  // the assembly, its parts list and its balloons show it in; a row
  // substituted for this export draws the active one. A kept drawing, shown
  // in place of an out-of-date sheet, is judged as it drew each part
  // instead (`keptPartHeld`).
  /**
   * #2840: how each view drawing a pinned part's body from the part's own
   * row stands (`PartRowState`). A row still being built, failed or not
   * answered counts as right here: the view says so, and the export waits
   * or is refused for it. A row whose build does not show the body leaves
   * it drawn as today, and named.
   */
  const partRowStates = useMemo(() => {
    const out = new Map<DrawingViewId, Map<BodyId, PartRowState>>();
    if (!sheet || keptDrawing) return out;
    for (const view of sheet.views) {
      const keyed = keyView(sheet.sheetId, view);
      const parts = projectionViewPartRows(keyed);
      if (parts.size === 0) continue;
      const states = new Map<BodyId, PartRowState>();
      // As the view's projection drew each body, never as its row's answer
      // now stands: a projection made without that answer drew the body as
      // the active row has it.
      const drawn = projections.get(view.viewId);
      // An exploded view draws every cosmetic thread, on any body, where
      // the body was modelled, not where the view places it.
      const exploded = view.exploded === true;
      const viewThreaded = exploded && viewThreads(view).threads.length > 0;
      for (const bodyId of parts.keys()) {
        // Not drawn yet, or not built: that holds the export itself.
        if (drawn?.state !== 'ready') {
          states.set(bodyId, 'right');
          continue;
        }
        const rowKey = drawn.partRows?.get(bodyId);
        // Drawn as the active row has it: the guard names it.
        if (rowKey === undefined) continue;
        const entry = liveRowBodies.get(rowKey);
        if (entry?.state !== 'ready') {
          states.set(bodyId, 'right');
          continue;
        }
        const holes = liveRowHoles.get(rowKey);
        states.set(
          bodyId,
          partRowState(sheet, bodyId, {
            exploded,
            threaded:
              viewThreaded ||
              (!!holes &&
                cosmeticThreads([entry.bodies[bodyId]], holes).length > 0),
            holesUnread: !holes
          })
        );
      }
      out.set(view.viewId, states);
    }
    return out;
  }, [
    sheet,
    keptDrawing,
    keyView,
    projections,
    liveRowBodies,
    liveRowHoles,
    viewThreads
  ]);
  /**
   * #2856: which bodies each row's build is known to show, read from the
   * builds Draw already has: the pinned parts' rows built for the parts
   * list, once settled, and the active row's own build while it is built
   * with no feature failing. Never built for the asking.
   */
  const assemblyRowParts = props.assemblyRows?.parts;
  const knownRowBuilds = useMemo(
    () =>
      partRowBuilds(
        document,
        assemblyRowParts,
        geometryPending || (failedFeatures?.length ?? 0) > 0
          ? null
          : (bodyId) => isLiveBody(bodyId) && !failedBodies?.has(bodyId)
      ),
    [
      document,
      assemblyRowParts,
      geometryPending,
      failedFeatures,
      failedBodies,
      isLiveBody
    ]
  );
  const partRowMismatches = useMemo(
    () =>
      sheet && !keptDrawing
        ? viewPartRowMismatches(sheet, document, viewLabel, {
            ...(substituting
              ? {
                  substituted: new Set(
                    substituting.parts.map((part) => part.rowId)
                  )
                }
              : {}),
            drawn: partRowStates,
            builds: knownRowBuilds,
            swaps: partSwaps.get(sheet.sheetId) ?? NO_PART_ROW_SWAPS
          })
        : [],
    [
      sheet,
      document,
      substituting,
      keptDrawing,
      partRowStates,
      knownRowBuilds,
      partSwaps
    ]
  );
  /**
   * #2840 (PR 3): a kept drawing is held while a guarded view of it draws a
   * body a part pinned then or now may be drawn as, unless its projection
   * drew that body from the part's own row and everything on it is read
   * from the same build, kept with it (`keptPartRowsHeld`).
   */
  const keptPartHeld = useMemo(() => {
    if (!sheet || !keptDrawing) return false;
    const states = new Map<DrawingViewId, Map<BodyId, PartRowState>>();
    const pinned = new Set([...keptDrawing.pinnedBodies, ...pinnedBodies]);
    // Its parts list, read before the sheet listed parts, is not read as
    // the pinned parts show: nothing of them is vouched for.
    if (sheetListsParts(sheet) && !keptDrawing.listsParts)
      return keptPartRowsHeld(sheet, pinned, states);
    for (const view of sheet.views) {
      const drawn = partRowsDrawn.get(view.viewId);
      if (!drawn) continue;
      // Not drawn from the kept drawing: nothing of it is vouched for.
      if (projections.get(view.viewId)?.state !== 'ready') continue;
      const exploded = view.exploded === true;
      const viewThreaded = exploded && viewThreads(view).threads.length > 0;
      const out = new Map<BodyId, PartRowState>();
      for (const [bodyId, rowKey] of drawn) {
        const body = keptDrawing.rowBodies.get(rowKey)?.[bodyId];
        const holes = keptDrawing.rowHoles.get(rowKey);
        out.set(
          bodyId,
          !body
            ? 'unread'
            : partRowState(sheet, bodyId, {
                exploded,
                threaded:
                  viewThreaded ||
                  (!!holes && cosmeticThreads([body], holes).length > 0),
                holesUnread: !holes
              })
        );
      }
      states.set(view.viewId, out);
    }
    return keptPartRowsHeld(sheet, pinned, states);
  }, [
    sheet,
    keptDrawing,
    pinnedBodies,
    partRowsDrawn,
    projections,
    viewThreads
  ]);
  const drawnStates = projections;
  // Each complete drawing of a ready sheet is kept, by view intent, with the
  // bodies it measured: it outlives this workspace, so a model edit made in
  // Build leaves the sheet as it was drawn until someone Updates it. Views
  // drawn earlier of the same model stay kept, so toggling one back costs
  // nothing.
  useEffect(() => {
    if (!shownSheet || status?.kind !== 'ready') return;
    if (drawnViews.length !== shownSheet.views.length) return;
    // #2382: a drawing of a failed feature's input is not one to fall back on.
    if (sourceFailure.length > 0 || rowErrors.length > 0) return;
    // #2463: nor a drawing of a row build that waited on a font or a
    // source: once one lands, it is not the row, and must not be exported
    // as it.
    if (drawsWaiting) return;
    // #2805: nor one whose parts list or balloons read a part still being
    // built: the drawing kept from before stays the one to fall back on.
    if (liveBomTable?.checking && sheetListsParts(shownSheet)) return;
    const previous = keptDrawings.get(shownSheet.sheetId) ?? [];
    const same = previous.find(
      (entry) => entry.fingerprint === status.fingerprint
    );
    // F06: but not a view's drawing of another row at an earlier model
    // content, which nothing reads again (the views are keyed by this
    // content now): a sheet whose views all draw other rows keeps one
    // fingerprint through every model edit, and would keep them all.
    const projections = new Map(
      [...(same?.projections ?? [])].filter(
        ([key]) =>
          !key.includes(ROW_SEPARATOR) ||
          key.includes(`${ROW_SEPARATOR}${configurationKey}`)
      )
    );
    // F06: with the other rows' bodies its views measure now; only those,
    // since a sheet whose views all draw other rows keeps its fingerprint
    // through every model edit.
    const rowBodies = new Map<string, RowBodies>();
    const rowSerials = new Map<string, number>();
    for (const [key, entry] of liveRowBodies)
      if (entry.state === 'ready') {
        rowBodies.set(key, entry.bodies);
        if (entry.serial !== undefined) rowSerials.set(key, entry.serial);
      }
    // #2840 (PR 3): and how each projection drew pinned parts from their
    // own rows, from which build of each. One kept from before is kept on
    // only while each such build is the one kept now: its row bodies and
    // hole callouts are then those it drew, and otherwise it is let go.
    const keptPartRowsDrawn = new Map<string, ReadonlyMap<BodyId, string>>();
    const keptPartBuilds = new Map<string, ReadonlyMap<string, number>>();
    for (const [intent, builds] of same?.partBuilds ?? []) {
      if (!projections.has(intent)) continue;
      if (
        ![...builds].every(([key, serial]) => rowSerials.get(key) === serial)
      ) {
        projections.delete(intent);
        continue;
      }
      keptPartBuilds.set(intent, builds);
      const drawn = same!.partRowsDrawn.get(intent);
      if (drawn) keptPartRowsDrawn.set(intent, drawn);
    }
    for (const { view, projection } of drawnViews) {
      const intent = viewIntentKey(keyView(shownSheet.sheetId, view));
      projections.set(intent, projection);
      const drawn = partRowsDrawn.get(view.viewId);
      if (drawn?.size) keptPartRowsDrawn.set(intent, drawn);
      else keptPartRowsDrawn.delete(intent);
      const state = drawnStates.get(view.viewId);
      const builds = state?.state === 'ready' ? state.partBuilds : undefined;
      if (builds?.size) keptPartBuilds.set(intent, builds);
      else keptPartBuilds.delete(intent);
    }
    keptStamp += 1;
    const drawing: KeptDrawing = {
      fingerprint: status.fingerprint,
      bodies,
      projections,
      holes: liveHoleCallouts,
      explodedMatrices,
      bom: liveBomTable,
      listsParts: sheetListsParts(shownSheet),
      configurations: document.configurations,
      pinnedBodies,
      configurationKey,
      // #2840: as `keyView` keyed its views, by row id.
      partRows: new Map(
        shownSheet.views.flatMap((view) => {
          const parts = projectionViewPartRows(
            keyView(shownSheet.sheetId, view)
          );
          return parts.size > 0
            ? [
                [
                  view.viewId,
                  new Map(
                    [...parts].map(([bodyId, rowKey]) => [
                      bodyId,
                      rowKey.split(ROW_SEPARATOR)[0]!
                    ])
                  )
                ] as const
              ]
            : [];
        })
      ),
      partRowsDrawn: keptPartRowsDrawn,
      partBuilds: keptPartBuilds,
      rowBodies,
      rowHoles: liveRowHoles,
      stamp: keptStamp,
      drawnAt: same?.drawnAt ?? Date.now()
    };
    keptDrawings.set(
      shownSheet.sheetId,
      keptWithinLimit([
        drawing,
        ...previous.filter((entry) => entry.fingerprint !== status.fingerprint)
      ])
    );
    pruneKeptRowBodies(keptDrawings, drawing, builtRowBodies);
  }, [
    shownSheet,
    status,
    drawnViews,
    bodies,
    keptDrawings,
    liveHoleCallouts,
    keyView,
    explodedMatrices,
    liveBomTable,
    pinnedBodies,
    document.configurations,
    document.projectId,
    configurationKey,
    liveRowBodies,
    liveRowHoles,
    partRowsDrawn,
    drawnStates,
    sourceFailure,
    rowErrors,
    drawsWaiting
  ]);
  // While the model rebuilds the sheet shows its last drawing faded instead
  // of empty outlines; it is only ever seen, never picked from, annotated or
  // exported, since the rebuild may not leave the model it was drawn from.
  const ghostViews: ComposedView[] = useMemo(() => {
    if (!shownSheet || status?.kind !== 'pending') return [];
    const last = keptDrawings.get(shownSheet.sheetId)?.[0];
    if (!last) return [];
    // Each view as that drawing keyed it (F06), as a kept sheet's are.
    const keyed = keptProjectionSheet(shownSheet, last);
    return shownSheet.views.flatMap((view) => {
      const projection = last.projections.get(
        viewIntentKey(keyedLike(keyed, view))
      );
      return projection ? [{ view, projection }] : [];
    });
  }, [shownSheet, status, keptDrawings]);
  // Every annotation against the model the sheet draws: the current one, or
  // the kept one of a sheet not yet updated. Only a drawn sheet draws or
  // reports them. A leader whose edge its view no longer draws at all is
  // broken too, and (v98) a frame whose leader is hidden leaves what hangs
  // from it with nowhere to be drawn (resolveDrawnSheetAnnotations).
  const resolveDrawn = useCallback(
    (target: DrawingSheet) =>
      resolveDrawnSheetAnnotations(
        target,
        drawnViews,
        drawBodies,
        document.units,
        holeCallouts,
        bomTable,
        pictures,
        datumLetters
      ),
    [
      drawBodies,
      document.units,
      drawnViews,
      holeCallouts,
      bomTable,
      pictures,
      datumLetters
    ]
  );
  const resolutions = useMemo(
    () =>
      shownSheet
        ? resolveDrawn(shownSheet)
        : new Map<DrawingAnnotationId, AnnotationResolution>(),
    [shownSheet, resolveDrawn]
  );
  /** Drawn and usable: matches the model, or keeps its earlier drawing. */
  const sheetReady = status?.kind === 'ready' || keptDrawing !== null;
  // The assistant reads the sheet's own annotations, never a preview's, and
  // only once every view is drawn: a partial sheet lists partial edges.
  const { demandAnalysis, onAssistantSource } = props;
  const pendingAnalysisBodyIds = useMemo(
    () =>
      [...new Set(drawnViews.flatMap(({ view }) => view.bodyIds))].filter(
        (bodyId) => modelBodies[bodyId]?.analysis === 'pending'
      ),
    [drawnViews, modelBodies]
  );
  const analysisPending = pendingAnalysisBodyIds.length > 0;
  useEffect(() => {
    if (sheetReady && analysisPending)
      demandAnalysis?.(document, pendingAnalysisBodyIds);
  }, [
    analysisPending,
    demandAnalysis,
    document,
    pendingAnalysisBodyIds,
    sheetReady
  ]);
  const assistantReady =
    !pdfBatch &&
    sheetReady &&
    sheet !== null &&
    drawnViews.length === sheet.views.length &&
    !geometryPending &&
    !analysisPending;
  useEffect(() => {
    if (!onAssistantSource) return;
    if (!sheet) {
      onAssistantSource(null);
      return;
    }
    onAssistantSource(
      drawingAssistantSource({
        sheet,
        views: drawnViews,
        bodies: drawBodies,
        units: document.units,
        ready: assistantReady,
        // #3201: its tapped bores read as the sheet reads them.
        holeCallouts,
        // #3172: broken as the sheet shows it. A preview or a drag shows
        // another sheet, so the sheet's own are resolved then, on demand.
        resolutions: () =>
          shownSheet === sheet ? resolutions : resolveDrawn(sheet)
      })
    );
  }, [
    onAssistantSource,
    sheet,
    shownSheet,
    drawnViews,
    drawBodies,
    document.units,
    assistantReady,
    holeCallouts,
    resolutions,
    resolveDrawn
  ]);
  useEffect(() => () => onAssistantSource?.(null), [onAssistantSource]);
  /** Drawn from an earlier model than the document's: Update redraws it. */
  const outdated =
    status?.kind === 'stale' ||
    status?.kind === 'replaced' ||
    status?.kind === 'missing';
  // F06: the views whose configuration row's geometry is not in, which the
  // check below reports rather than read: with no body to read, what they
  // draw would be left out and the sheet called complete.
  const uncheckedViews = useMemo(() => {
    const unread = new Map<DrawingViewId, string>();
    for (const view of shownSheet?.views ?? []) {
      const key = viewRowKeys.get(view.viewId);
      if (!key) continue;
      const name = viewLabel(view);
      /**
       * The view's bodies its row does not build (a row that suppresses
       * one, say): nothing of them is there to read, so the view is said
       * to be unchecked rather than passed over.
       */
      const unbuilt = (rows: RowBodies) => {
        const names = view.bodyIds
          .filter((bodyId) => !rows[bodyId])
          .map((bodyId) => modelBodies[bodyId]?.name ?? 'a body');
        if (names.length > 0)
          unread.set(
            view.viewId,
            `${name}: its configuration does not build ${[...new Set(names)].join(', ')}, so there is nothing to check.`
          );
      };
      if (keptDrawing) {
        const rows = keptDrawing.rowBodies.get(key);
        if (!rows)
          unread.set(
            view.viewId,
            `${name}: its configuration's geometry was not kept with this drawing. Update the sheet to check it.`
          );
        else unbuilt(rows);
        continue;
      }
      const entry = liveRowBodies.get(key);
      if (entry?.state === 'ready') {
        unbuilt(entry.bodies);
        continue;
      }
      unread.set(
        view.viewId,
        entry?.state === 'error' || entry?.state === 'unavailable'
          ? `${name}: its configuration could not be built (${entry.message})`
          : hasRowBodies
            ? `${name}: its configuration is still being built.`
            : `${name}: its configuration's geometry is unavailable here.`
      );
    }
    // #2889: a view drawing pinned parts from their own rows is read once
    // it is drawn; until then nothing of those parts is there to read.
    for (const view of shownSheet?.views ?? []) {
      if (!pendingPartRows.has(view.viewId) || unread.has(view.viewId))
        continue;
      const state = pendingPartRows.get(view.viewId);
      const name = viewLabel(view);
      unread.set(
        view.viewId,
        state?.state === 'error'
          ? `${name}: a part it draws in its own configuration could not be drawn (${state.message})`
          : `${name}: a part it draws in its own configuration is still being built.`
      );
    }
    return unread;
  }, [
    shownSheet,
    viewRowKeys,
    keptDrawing,
    liveRowBodies,
    hasRowBodies,
    modelBodies,
    pendingPartRows
  ]);
  // D06: checked against the model the sheet draws, as its dimensions are.
  const dimensionAudit = useMemo(() => {
    if (!shownSheet || !sheetReady) return null;
    if (pendingPartRows.size === 0)
      return auditDrawingDimensions(
        shownSheet,
        drawBodies,
        document.units,
        uncheckedViews,
        holeCallouts
      );
    // #2889: a view not yet drawn from its pinned parts' rows is read for
    // nothing (listed unchecked above): no body of it, never the active
    // row's in a part's place, and none of its dimensions, which measure
    // what it will draw. The check's alone: the sheet still resolves them.
    const bodies: Record<string, DerivedBodyRepresentation | undefined> = {
      ...drawBodies
    };
    for (const view of shownSheet.views)
      if (pendingPartRows.has(view.viewId))
        for (const bodyId of view.bodyIds)
          bodies[rowViewBodyKey(view.viewId, bodyId)] = undefined;
    return auditDrawingDimensions(
      {
        ...shownSheet,
        annotations: shownSheet.annotations?.filter(
          (annotation) =>
            !('viewId' in annotation) ||
            annotation.viewId === undefined ||
            !pendingPartRows.has(annotation.viewId)
        )
      },
      bodies,
      document.units,
      uncheckedViews,
      holeCallouts
    );
  }, [
    shownSheet,
    sheetReady,
    drawBodies,
    document.units,
    uncheckedViews,
    pendingPartRows,
    holeCallouts
  ]);
  // A tool picks from one sheet's drawn model: a sheet that stops being
  // ready (a collaborator's model edit, a rebuild), or another sheet taking
  // its place (an undo, a delete, a collaborator's edit), ends it rather
  // than keep picks made in views that sheet no longer has.
  const activeSheetId = sheet?.sheetId ?? null;
  useEffect(() => {
    setTool(null);
    setHover(null);
  }, [sheetReady, activeSheetId]);
  // Within one sheet, a tool also ends when the view it picked in, or the
  // annotation it is re-picking, goes away (a delete, an undo, a
  // collaborator): otherwise every later pick is refused as the wrong view.
  // So does a change to what that view draws (its hidden lines, its
  // bodies): a hidden edge picked with hidden lines on must not be placed
  // once they are off.
  const toolView = tool?.viewId
    ? sheet?.views.find((view) => view.viewId === tool.viewId)
    : undefined;
  const toolOrphaned =
    tool !== null &&
    ((tool.viewId !== undefined && !toolView) ||
      (toolView !== undefined &&
        tool.viewSignature !== undefined &&
        drawingViewSignature(toolView) !== tool.viewSignature) ||
      (tool.repairId !== undefined &&
        !sheet?.annotations?.some(
          (annotation) => annotation.annotationId === tool.repairId
        )));
  useEffect(() => {
    if (!toolOrphaned) return;
    setTool(null);
    setHover(null);
  }, [toolOrphaned]);
  /** `next` with the signature of the view it is pinned to, once it is. */
  const pinnedTool = (next: AnnotationTool): AnnotationTool => {
    if (!next.viewId || next.viewSignature !== undefined) return next;
    const view = sheet?.views.find((entry) => entry.viewId === next.viewId);
    return view ? { ...next, viewSignature: drawingViewSignature(view) } : next;
  };
  const brokenCount = sheetReady
    ? [...resolutions.values()].filter((entry) => !entry.ok).length
    : 0;
  // Section references and note leaders cannot be judged until their views
  // finish drawing. A proposal preview must never delete saved annotations.
  const canDeleteBroken =
    editable &&
    sheetReady &&
    !geometryPending &&
    drawnViews.length === sheet?.views.length &&
    props.previewAnnotations?.sheetId !== sheet?.sheetId;
  // Dimensions measure a view's geometry; a note on the paper needs none,
  // so a ready sheet with no views still takes one.
  const canAnnotate = sheetReady && editable && (sheet?.views.length ?? 0) > 0;
  const hasParts = (bomTable?.rows.length ?? 0) > 0;
  const hasPictures = pictures.size > 0;
  const canUseTool = (kind: AnnotationToolKind) =>
    kind === 'image'
      ? sheetReady && editable && hasPictures
      : kind === 'parts-list'
        ? sheetReady && editable && hasParts
        : kind === 'balloon'
          ? canAnnotate && hasParts
          : kind === 'note' || kind === 'general-tolerance'
            ? sheetReady && editable
            : canAnnotate;
  const toolDisabledReason = (kind: AnnotationToolKind) =>
    !editable
      ? (editDisabledReason ?? 'Drawing edits are unavailable.')
      : !sheetReady
        ? 'Update the sheet to annotate it.'
        : kind === 'image' && !hasPictures
          ? 'Add a picture to the project (Insert image in Build) to place it on the sheet.'
          : (kind === 'parts-list' || kind === 'balloon') && !hasParts
            ? 'Add parts to the assembly (Assemble) to list or balloon them.'
            : kind === 'note' || kind === 'parts-list'
              ? 'Notes are unavailable.'
              : 'Add a view to dimension it.';
  /** One thing at a time: a tool that starts ends the others, and a
   *  previewed Auto-dimension, so one Escape always means the step shown. */
  const endTools = () => {
    setTool(null);
    setSectionTool(null);
    setDetailTool(null);
    setAuxiliaryTool(null);
    setAutoPlan(null);
    setHover(null);
  };
  const endAutoDimension = () => {
    setAutoPlan(null);
    canvasRef.current?.focus();
  };
  const chooseTool = (next: AnnotationTool | null) => {
    endTools();
    if (next) setTool(pinnedTool(next));
    if (next) {
      setPropertiesOpen(false);
      props.onStatus(
        `${ANNOTATION_TOOL_LABELS[next.kind]} placement started.`,
        { immediate: true }
      );
    } else if (tool || sectionTool || detailTool || auxiliaryTool) {
      props.onStatus('Placement canceled.', { immediate: true });
    }
    if (next) canvasRef.current?.focus();
  };
  // Tool keys, and Escape back to the sheet. Window capture, ahead of the
  // workspace's own shortcuts: in Draw a tool key would otherwise only be
  // refused as a modeling tool.
  const workspaceRef = useRef<HTMLElement | null>(null);
  const shortcutRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  shortcutRef.current = (event: KeyboardEvent) => {
    if (!sheet || !drawingShortcutTarget(event, workspaceRef.current)) return;
    if (event.key === 'Escape') {
      // The rail's open "…" menu takes its own first: this listener is the
      // earlier one, and one Escape put the menu away and the tool with it.
      if (workspaceRef.current?.querySelector('.rail-more-menu')) return;
      if (tool || sectionTool || detailTool || auxiliaryTool) chooseTool(null);
      else if (shownAutoPlan) endAutoDimension();
      else if (selectedViewId || selectedAnnotationId) {
        setSelectedViewId(null);
        setSelectedAnnotationId(null);
      } else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.shiftKey) return;
    const action = drawingToolActionForKey(event.key);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    runToolAction(action.id);
  };
  /**
   * Starts a Draw tool, or ends it while it runs: what its key, its toolbar
   * button, its compact tile and its command-bar row all do (U12). A tool
   * that cannot start says why.
   */
  function runToolAction(id: DrawingToolActionId) {
    const action = drawingToolAction(id);
    if (!action) return;
    if (!sheet) {
      refuse(DRAWING_NO_SHEET_REASON);
      return;
    }
    if (action.tool.kind === 'view') {
      if (action.tool.view === 'section') toggleSectionTool();
      else if (action.tool.view === 'detail') toggleDetailTool();
      else toggleAuxiliaryTool();
      return;
    }
    const kind = action.tool.annotation;
    if (!canUseTool(kind)) {
      refuse(toolDisabledReason(kind));
      return;
    }
    chooseTool(
      tool?.kind === kind && !tool.repairId ? null : startAnnotationTool(kind)
    );
  }
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutRef.current(event);
    window.addEventListener('keydown', listener, { capture: true });
    return () =>
      window.removeEventListener('keydown', listener, { capture: true });
  }, []);

  // A proposal holds only for the sheet it was made from: any edit to that
  // sheet (an undo, a collaborator, a model Update) drops it unapplied.
  const shownAutoPlan =
    autoPlan && sheetReady && autoPlan.sheet === sheet ? autoPlan.plan : null;
  const autoDisabledReason = !editable
    ? (editDisabledReason ?? 'Drawing edits are unavailable.')
    : !sheetReady
      ? 'Update the sheet to dimension it.'
      : drawnViews.length < (sheet?.views.length ?? 0)
        ? 'Wait for every view to be drawn.'
        : analysisPending
          ? 'Waiting for exact body analysis.'
          : null;
  const startAutoDimension = () => {
    if (!sheet || !shownSheet || autoDisabledReason) return;
    endTools();
    const plan = planAutoDimensions(
      shownSheet,
      drawnViews,
      drawBodies,
      document.units,
      undefined,
      holeCallouts
    );
    setAutoPlan({ sheet, plan });
    if (plan.annotations.length === 0)
      refuse('Auto-dimension found nothing it can add.');
  };
  const applyAutoDimension = () => {
    if (!sheet || !shownAutoPlan || shownAutoPlan.annotations.length === 0)
      return;
    const { annotations } = shownAutoPlan;
    // One command, so one undo takes every added dimension away again.
    if (
      run(
        composeCommands(
          'Auto-dimension',
          annotations.map((annotation) =>
            commandFactories.addDrawingAnnotation({
              sheetId: sheet.sheetId,
              annotation
            })
          )
        )
      )
    ) {
      endAutoDimension();
      props.onStatus(
        `Added ${annotations.length} ${annotations.length === 1 ? 'dimension' : 'dimensions'}.`
      );
    }
  };

  const run = (command: AnyCommand) => {
    if (!editable) {
      refuse(editDisabledReason ?? 'Drawing edits are unavailable.');
      return false;
    }
    return props.onCommand(command);
  };

  /**
   * AS03 (v114): draws a base view and its projected views exploded, or as
   * modelled. A sheet that was current is rebound to the views as they now
   * draw, so the toggle does not leave it waiting on an Update.
   */
  const toggleExploded = (view: DrawingView, exploded: boolean) => {
    if (!sheet) return;
    // The views the toggle draws exploded: the base and those projected
    // from it, each with its own bodies.
    const refusal =
      exploded &&
      (sheet.views
        .filter(
          (entry) =>
            entry.viewId === view.viewId || entry.parentViewId === view.viewId
        )
        .map((entry) => explodedViewRefusal(entry, explodedRefusals))
        .find((reason) => reason !== null) ??
        null);
    if (refusal) {
      refuse(refusal);
      return;
    }
    let source: DrawingSheet['source'] | undefined;
    // No fence is saved over a row that failed: that sheet waits on an Update.
    if (status?.kind === 'ready' && sourceRefusal(false) === null)
      try {
        const next = updateDrawingView(
          { ...document, drawings: { sheets: [sheet] } },
          { sheetId: sheet.sheetId, viewId: view.viewId, exploded }
        ).drawings!.sheets[0]!;
        const was = sheetFenceParts(status.fingerprint);
        const matrices = assemblyExplodedMatrices(
          document,
          (id) => !!bodies[id] && !bodies[id].consumed
        );
        // The rows its other views name (F06) stay in its fence, and #2840
        // the pinned parts its views draw from their own rows.
        const fingerprint = partSheetFingerprint(
          rowSheetFingerprint(
            explodedSheetFingerprint(was.base, next, matrices),
            sheetNamedRows(next, document),
            rowKeyOf
          ),
          partSwapList(
            hasRowBuilds
              ? partRowSwapper(document, {
                  isLive: isLiveBody,
                  explodedMatrices: matrices
                })(next)
              : NO_PART_ROW_SWAPS
          ),
          rowKeyOf
        );
        // A part the toggle now draws from another row (or no longer does)
        // waits on an Update, which builds that row first.
        if (sheetFenceParts(fingerprint).parts === was.parts)
          source = { fingerprint };
      } catch {
        // Refused: the command below reports why.
      }
    run(
      commandFactories.updateDrawingView(
        {
          sheetId: sheet.sheetId,
          viewId: view.viewId,
          exploded,
          ...(source ? { source } : {})
        },
        exploded ? 'Draw view exploded' : 'Draw view as modelled'
      )
    );
  };

  /**
   * The move of a view to `rowId` as a command, with the fence a current
   * sheet is rebound to in the same step: `fenced` is the fingerprint the
   * sheet is current at now, null where no fence is saved; `rows` the cache
   * key of each other configuration row the sheet would then draw, with the
   * bodies its views draw.
   */
  const pinPlan = (
    current: DrawingSheet,
    viewId: DrawingViewId,
    rowId: string | null
  ): {
    command: AnyCommand;
    fenced: string | null;
    rows: ReadonlyMap<string, readonly BodyId[]>;
  } => {
    const patch = { sheetId: current.sheetId, viewId, configurationId: rowId };
    const edit = commandFactories.updateDrawingView(patch);
    const rows = new Map<string, BodyId[]>();
    let source: DrawingSheet['source'] | undefined;
    if (status?.kind === 'ready')
      try {
        const next = updateDrawingView(
          { ...document, drawings: { sheets: [current] } },
          patch
        ).drawings!.sheets[0]!;
        const fingerprint = sheetFingerprint(next);
        const was = sheetFenceParts(status.fingerprint);
        const now = fingerprint ? sheetFenceParts(fingerprint) : null;
        if (
          fingerprint &&
          now &&
          now.base === was.base &&
          now.exploded === was.exploded &&
          // #2840: nor a move that draws a part from another row.
          now.parts === was.parts &&
          withoutActiveDraw(fingerprint) !== current.source.fingerprint
        ) {
          source = { fingerprint: withoutActiveDraw(fingerprint) };
          const named = viewConfigurationRows(next, document);
          const keyed = projectionSheet(
            next,
            named,
            // As the views are keyed once some view names a row.
            named.size === 0
              ? ''
              : namesRow
                ? configurationKey
                : rowContentKey(document)
          );
          for (const entry of keyed.views) {
            const key = projectionViewCacheKey(entry);
            if (key)
              rows.set(key, [...(rows.get(key) ?? []), ...entry.bodyIds]);
          }
        }
      } catch {
        // Refused: the command reports why.
      }
    return {
      command: source
        ? composeCommands(edit.label, [
            edit,
            commandFactories.updateDrawingSheet({
              sheetId: current.sheetId,
              source
            })
          ])
        : edit,
      fenced: source && status?.kind === 'ready' ? status.fingerprint : null,
      rows
    };
  };
  /** Whether `rows` have all built soundly, or why the move is refused. */
  const pinVerdict = (
    rows: ReadonlyMap<string, readonly BodyId[]>
  ): 'sound' | 'pending' | { refusal: string } => {
    const built = rowBuildFailures(
      rows,
      builtRowBodies,
      document,
      (id, row) => row[id]?.name ?? bodies[id]?.name ?? 'A body'
    );
    const refusal =
      sheetSourceFailureMessage(built.failed, 'pinning') ??
      sheetRowErrorMessage(built.errors, 'pinning') ??
      rowsUnavailableMessage(built.unavailable);
    return refusal ? { refusal } : built.pending ? 'pending' : 'sound';
  };
  /**
   * F06: draws a base view, and the views made from it, from a configuration
   * row, or from the model again. A sheet that was current is rebound to the
   * rows its views now name, in the same step: it is fenced to what those
   * rows build now, not left unfenced or waiting on an Update. One whose
   * model fingerprint the change also moves waits on an Update as before.
   *
   * That fence is saved only once every row the sheet would then draw has
   * built soundly (`rowBuildFailures`): the move waits for a row not built
   * yet, and one that fails, or that the model cannot take, refuses it with
   * the reason, leaving the sheet the verified drawing it was.
   */
  const pinView = (view: DrawingView, rowId: string | null) => {
    if (!sheet) return;
    const plan = pinPlan(sheet, view.viewId, rowId);
    if (!plan.fenced || !hasRowBodies) {
      // Not fenced in this step (an Update checks its rows), or a host
      // that builds no rows, where none can be checked or drawn.
      setPinCheck(null);
      run(plan.command);
      return;
    }
    const verdict = pinVerdict(plan.rows);
    if (verdict === 'sound') {
      setPinCheck(null);
      run(plan.command);
    } else if (verdict === 'pending') {
      if (!editable) {
        refuse(editDisabledReason ?? 'Drawing edits are unavailable.');
        return;
      }
      props.onStatus('Building the configurations this sheet draws…');
      setPinCheck({
        sheet,
        fingerprint: plan.fenced,
        viewId: view.viewId,
        rowId,
        issued: false,
        scopes: new Map(
          [...plan.rows].map(([key, ids]) => [
            key,
            // With what views of any sheet already draw of that build.
            rowBodiesScope([...ids, ...(drawnOfRow.get(key) ?? [])])
          ])
        )
      });
    } else {
      setPinCheck(null);
      refuse(verdict.refusal);
    }
  };
  /**
   * #2856: draws a view in the row its pinned parts show, by setting its
   * base view's Configuration, as the panel's Configuration does.
   */
  const drawInPartRow = ({ offer }: ViewPartRowMismatch) => {
    const base = sheet?.views.find((view) => view.viewId === offer?.baseViewId);
    if (base && offer) pinView(base, offer.rowId);
  };
  settlePin.current = () => {
    if (!pinCheck || !sheet) return;
    // As the sheet and model are now: a row the model has since changed is
    // not the one that was built, and the move is dropped with its check.
    const plan = pinPlan(sheet, pinCheck.viewId, pinCheck.rowId);
    if (
      plan.fenced !== pinCheck.fingerprint ||
      [...plan.rows.keys()].some((key) => !pinCheck.scopes.has(key))
    ) {
      setPinCheck(null);
      return;
    }
    const verdict = pinVerdict(plan.rows);
    if (verdict === 'pending') return;
    if (verdict === 'sound' && run(plan.command)) {
      setPinCheck({ ...pinCheck, issued: true });
      return;
    }
    setPinCheck(null);
    if (verdict !== 'sound') refuse(verdict.refusal);
  };

  const createSheet = () => {
    // The bodies on screen, exactly: hiding every body is a choice, not a
    // reason to draw the hidden ones.
    const bodyIds = props.defaultBodyIds.filter((id) =>
      liveBodies.includes(id)
    );
    if (bodyIds.length === 0) {
      refuse(
        liveBodies.length === 0
          ? 'Add a body to the model before making a drawing.'
          : 'Show at least one body to make a drawing of it.'
      );
      return;
    }
    const fingerprint = drawingSourceFingerprint(bodies, bodyIds);
    if (!fingerprint || geometryPending) {
      refuse('Wait for the model to finish updating, then make the drawing.');
      return;
    }
    const paper = defaultDrawingPaper(document.units);
    let created: DrawingSheet;
    try {
      created = createStarterSheet({
        name: nextSheetName(sheets),
        bodyIds,
        bodies,
        units: document.units,
        paper: { size: paper.size, orientation: 'landscape' },
        projectionAngle: paper.projectionAngle,
        fingerprint
      });
    } catch (error) {
      refuse(
        error instanceof Error ? error.message : 'The sheet could not be made.'
      );
      return;
    }
    if (run(commandFactories.addDrawingSheet({ sheet: created }))) {
      setSelectedSheetId(created.sheetId);
      handFocusTo('sheet');
    }
  };

  // The button that made a sheet or deleted a view goes with what it acted
  // on, and focus fell to the page. It goes to what is next: the sheet's
  // tab, or the views left. Where focus still stands somewhere, it stays.
  const focusNext = useRef<{
    to: 'sheet' | 'views';
    from: Element | null;
  } | null>(null);
  const handFocusTo = (to: 'sheet' | 'views') => {
    focusNext.current = { to, from: globalThis.document.activeElement };
  };
  useEffect(() => {
    const next = focusNext.current;
    const active = globalThis.document.activeElement;
    // Until the edit is drawn, the button still stands.
    if (!next || (active && active === next.from && active.isConnected)) return;
    focusNext.current = null;
    if (active && active !== globalThis.document.body) return;
    const find = (selector: string) =>
      workspaceRef.current?.querySelector<HTMLElement>(selector);
    (next.to === 'sheet'
      ? find('.drawing-sheet-tab.active, .drawing-empty button')
      : (find('.drawing-view-list button') ?? find('[data-views-heading]'))
    )?.focus();
  });

  /** Says what a delete removed, offering Undo where the host can. */
  const announceUndoable = (message: string) =>
    props.onAnnounceUndoable
      ? props.onAnnounceUndoable(message)
      : props.onStatus(message);

  const renameSheet = (sheetId: DrawingSheetId, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    run(
      commandFactories.updateDrawingSheet(
        { sheetId, name: trimmed },
        `Rename drawing to ${trimmed}`
      )
    );
  };

  /**
   * The commands that put the sheets in `next` order, or null (with a
   * status) when a sheet that has to be taken out and put back draws a
   * body no longer in the model: adding it back would be refused.
   */
  const sheetOrderCommands = (next: readonly DrawingSheet[]) => {
    const { remove, add } = sheetOrderSteps(sheets, next);
    const known = new Set(document.bodyOrder);
    const orphaned = add.find((entry) =>
      entry.views.some((view) => view.bodyIds.some((id) => !known.has(id)))
    );
    if (orphaned) {
      refuse(
        `${orphaned.name} draws a body that is no longer in the model. Update or delete it, then move the sheets.`
      );
      return null;
    }
    return [
      ...remove.map((id) =>
        commandFactories.deleteDrawingSheet({ sheetId: id })
      ),
      ...add.map((entry) => commandFactories.addDrawingSheet({ sheet: entry }))
    ];
  };

  const duplicateSheet = (sheetId: DrawingSheetId) => {
    const original = sheets.find((entry) => entry.sheetId === sheetId);
    if (!original) return;
    const copy = duplicateDrawingSheet(original, sheets);
    // Beside its original, not at the end of the strip: one undo step.
    const at = sheets.findIndex((entry) => entry.sheetId === sheetId) + 1;
    const commands = sheetOrderCommands([
      ...sheets.slice(0, at),
      copy,
      ...sheets.slice(at)
    ]);
    if (!commands) return;
    if (!run(composeCommands(`Duplicate ${original.name}`, commands))) return;
    selectSheet(copy.sheetId);
    props.onStatus(`Duplicated ${original.name} as ${copy.name}.`);
  };

  const moveSheet = (sheetId: DrawingSheetId, index: number) => {
    const next = movedSheets(sheets, sheetId, index);
    if (!next) return;
    const commands = sheetOrderCommands(next);
    if (!commands) return;
    const moved = next.findIndex((entry) => entry.sheetId === sheetId);
    if (run(composeCommands('Move sheet', commands)))
      props.onStatus(
        `Moved ${next[moved]!.name} to position ${moved + 1} of ${next.length}.`
      );
  };

  const deleteSheet = (sheetId: DrawingSheetId) => {
    const target = sheets.find((entry) => entry.sheetId === sheetId);
    if (!target) return;
    const message = deletedSheetSummary(target);
    if (!run(commandFactories.deleteDrawingSheet({ sheetId }))) return;
    if (selectedSheetId === sheetId) setSelectedSheetId(null);
    handFocusTo('sheet');
    announceUndoable(message);
  };

  const deleteView = (viewId: DrawingViewId) => {
    if (!sheet) return;
    const message = deletedViewSummary(sheet, viewId, viewLabel);
    if (
      !run(
        commandFactories.deleteDrawingView({ sheetId: sheet.sheetId, viewId })
      )
    )
      return;
    if (selectedViewId === viewId) setSelectedViewId(null);
    handFocusTo('views');
    announceUndoable(message);
  };

  const updateSheet = (
    patch: Omit<
      Parameters<typeof commandFactories.updateDrawingSheet>[0],
      'sheetId'
    >,
    label?: string
  ) => {
    if (!sheet) return;
    run(
      commandFactories.updateDrawingSheet(
        { sheetId: sheet.sheetId, ...patch },
        label
      )
    );
  };

  /** Where a view may go: its outline, and those it carries, on the paper. */
  const heldOnPaper = (
    viewId: DrawingViewId,
    centerMm: { x: number; y: number }
  ): ReturnType<typeof keepViewOnPaper> => {
    const boxOf = (view: DrawingView) => {
      const extent = viewExtents.get(view.viewId);
      return sheet && extent
        ? viewPageBox(view, extent, sheet, document.units)
        : null;
    };
    const view = sheet?.views.find((entry) => entry.viewId === viewId);
    const own = view ? boxOf(view) : null;
    if (!sheet || !view || !own) return { centerMm, stopped: null };
    const carried = carriedViewIds(sheet.views, viewId);
    return keepViewOnPaper(
      sheet,
      own,
      sheet.views.flatMap((entry) =>
        carried.has(entry.viewId) ? (boxOf(entry) ?? []) : []
      ),
      view.centerMm,
      centerMm
    );
  };

  const moveView = (
    viewId: DrawingViewId,
    requested: { x: number; y: number }
  ) => {
    if (!sheet) return;
    const { centerMm, stopped } = heldOnPaper(viewId, requested);
    const nearest = {
      x: Math.round(centerMm.x * 10) / 10,
      y: Math.round(centerMm.y * 10) / 10
    };
    // To the tenth on the paper's side of its edge: half a tenth past it is
    // off the paper, and the sheet is then not exported.
    const held = heldOnPaper(viewId, nearest).centerMm;
    const inward = (key: 'x' | 'y') => {
      const past = nearest[key] - held[key];
      if (Math.abs(past) < 0.001) return nearest[key];
      return Math.round(nearest[key] * 10 - Math.sign(past)) / 10;
    };
    const rounded = { x: inward('x'), y: inward('y') };
    if (
      run(
        commandFactories.updateDrawingView({
          sheetId: sheet.sheetId,
          viewId,
          centerMm: rounded
        })
      ) &&
      stopped
    )
      props.onStatus(`Moved to ${rounded[stopped]} mm, the edge of the sheet.`);
  };

  /** D01 (v171): the frame the 3D camera sees now, or null. */
  const readCameraFrame = (): DrawingCustomFrame | null => {
    const pose = props.readCameraPose?.() ?? null;
    return pose ? customFrameFromCameraPose(pose) : null;
  };

  const addView = () => {
    if (!sheet) return;
    const bodyIds =
      selectedView?.bodyIds ?? sheet.views[0]?.bodyIds ?? props.defaultBodyIds;
    // D01 (v171): a custom view's frame, from the 3D camera or typed angles.
    let customFrame: DrawingCustomFrame | undefined;
    if (addCustom === CUSTOM_FROM_CAMERA) {
      const frame = readCameraFrame();
      if (!frame) {
        refuse(
          'The 3D view has no camera direction to read yet. Turn the model in Build, then add the view again.'
        );
        return;
      }
      customFrame = frame;
    } else if (addCustom === CUSTOM_FROM_ANGLES) {
      const angles = parseCustomViewAngles(addAngles);
      if (typeof angles === 'string') {
        refuse(angles);
        return;
      }
      customFrame = drawingCustomFrameFromAngles(angles);
    }
    const base = customFrame
      ? undefined
      : sheet.views.find(
          (view) =>
            view.parentViewId === undefined &&
            !view.customFrame &&
            drawingViewAlignment(view.orientation, addOrientation) !== null
        );
    const viewBodies = bodyIds.filter((id) => liveBodies.includes(id));
    // A projected view goes beside its base, on the side the projection
    // angle gives it, clear of the base by a gap; anything else goes in the
    // free space nearest the middle of the sheet, clear of the other views.
    let centerMm: { x: number; y: number };
    if (!base) {
      const extent = estimateViewExtent(
        bodies,
        viewBodies,
        addOrientation,
        customFrame
          ? drawingViewFrame({ orientation: addOrientation, customFrame })
          : undefined
      );
      const k = drawingPaperPerModelUnit(sheet.scale, document.units);
      centerMm = freeViewCenter(sheet, viewExtents, document.units, {
        width: extent ? (extent.maxU - extent.minU) * k : 0,
        height: extent ? (extent.maxV - extent.minV) * k : 0
      });
    } else {
      const side = projectedViewSide(
        base.orientation,
        addOrientation,
        sheet.projectionAngle
      );
      const k = drawingPaperPerModelUnit(sheet.scale, document.units);
      const baseExtent = estimateViewExtent(
        bodies,
        base.bodyIds,
        base.orientation
      );
      const baseBox = baseExtent
        ? viewPageBox(base, baseExtent, sheet, document.units)
        : null;
      const box = estimateViewExtent(bodies, viewBodies, addOrientation);
      const gap = 15;
      if (drawingViewAlignment(base.orientation, addOrientation) === 'row') {
        const half =
          ((baseBox?.width ?? 0) + ((box?.maxU ?? 0) - (box?.minU ?? 0)) * k) /
          2;
        centerMm = {
          x: base.centerMm.x + side * (half + gap),
          y: base.centerMm.y
        };
      } else {
        const half =
          ((baseBox?.height ?? 0) + ((box?.maxV ?? 0) - (box?.minV ?? 0)) * k) /
          2;
        centerMm = {
          x: base.centerMm.x,
          y: base.centerMm.y + side * (half + gap)
        };
      }
    }
    const view: DrawingView = {
      viewId: createDrawingViewId(),
      orientation: addOrientation,
      bodyIds: viewBodies,
      centerMm,
      // A custom view draws its hidden edges, as the principal views do.
      hiddenLines: customFrame !== undefined || addOrientation !== 'iso',
      ...(base ? { parentViewId: base.viewId } : {}),
      ...(customFrame ? { customFrame } : {})
    };
    if (view.bodyIds.length === 0) {
      refuse('Pick at least one body for the view.');
      return;
    }
    if (run(commandFactories.addDrawingView({ sheetId: sheet.sheetId, view })))
      selectAddedView(view.viewId);
  };

  const exportSheet = async (format: 'pdf' | 'svg' | 'dxf') => {
    if (!sheet || !sheetReady) return;
    // #2382: never the drawing of a failed feature's input; a kept drawing
    // of the earlier, sound model still exports, as outdated.
    const failure =
      keptDrawing === null
        ? exportSourceRefusal(status?.kind !== 'ready')
        : null;
    if (failure) {
      refuse(failure);
      return;
    }
    const viewStates = sheet.views.map((view) => {
      const state = projections.get(view.viewId);
      return state?.state === 'ready'
        ? { view, projection: state.projection }
        : null;
    });
    if (viewStates.some((entry) => entry === null)) {
      refuse('Wait for every view to finish drawing, then export.');
      return;
    }
    if (brokenCount > 0) {
      refuse('Re-pick or delete the broken annotations, then export.');
      return;
    }
    const drawn = viewStates.filter((entry) => entry !== null);
    const annotationLayer = composeSheetAnnotations(
      sheet,
      drawn,
      resolutions,
      document.units
    );
    const offPaper = offPaperReason(annotationLayer.offPaper);
    if (offPaper) {
      refuse(offPaper);
      return;
    }
    const page = composeSheetPage(
      sheet,
      drawn,
      {
        projectName,
        units: document.units,
        sheetNumber,
        date: autoDate,
        cosmeticThreads: viewThreads,
        ...(substitutionRecord ? { substitution: substitutionRecord } : {})
      },
      annotationLayer
    );
    // #2463: a substitution is chosen for one export: this one.
    if (substituting) setRowSubstitute(null);
    // #2110: nor with an approximate section's note printed over another
    // mark, where it would not be read.
    const crowded = sheetPrintNoteRefusal(page);
    if (crowded) {
      refuse(crowded);
      return;
    }
    const fileName = drawingExportFileName(projectName, sheet.name, format);
    try {
      // D02 (v92): the pictures the page shows, read from the project's
      // store for this export only. DXF leaves them out (R12 has no
      // embedded image), and says so.
      const pictureCount = pagePictures(page.images).size;
      const pdfPictures =
        format === 'pdf'
          ? await loadPagePictures(
              page.images,
              props.loadReferenceImage,
              pictureJpegBytes
            )
          : null;
      const svgPictures =
        format === 'svg'
          ? await loadPagePictures(
              page.images,
              props.loadReferenceImage,
              pictureDataUrl
            )
          : null;
      if (
        pictureCount > 0 &&
        ((format === 'pdf' && !pdfPictures) ||
          (format === 'svg' && !svgPictures))
      )
        throw new SheetPictureUnavailableError();
      const saved =
        format === 'pdf'
          ? await saveCadBinaryFile(
              fileName,
              'pdf',
              sheetPageToPdf(
                page,
                sheet.name,
                pdfPictures ?? undefined
              ) as Uint8Array<ArrayBuffer>
            )
          : await saveCadTextFile(
              fileName,
              format,
              format === 'dxf'
                ? sheetPageToDxf(page)
                : sheetPageToSvg(page, sheet.name, svgPictures ?? undefined)
            );
      const leftOut =
        format === 'dxf' && pictureCount > 0
          ? ' (its pictures are left out: DXF R12 cannot embed them)'
          : '';
      // #2877: a DXF or SVG that writes a curve as chords says so.
      const curves = sheetExportCurvesNote(page, format);
      props.onStatus(
        !saved
          ? 'Drawing export cancelled.'
          : keptDrawing
            ? // Not the model as it is now: the file is the kept drawing.
              `Exported the earlier drawing, drawn ${keptDrawingWhen(keptDrawing.drawnAt, Date.now())}, to ${fileName}${leftOut}.${curves}`
            : `Exported the drawing to ${fileName}${leftOut}.${curves}`
      );
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Drawing export failed.');
    }
  };

  const onViewPointerDown = (
    event: ReactPointerEvent<SVGRectElement>,
    view: DrawingView
  ) => {
    setSelectedViewId(view.viewId);
    setSelectedAnnotationId(null);
    if (!editable || event.button !== 0 || !sheet || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const paper = drawingPaperMm(sheet.paper);
    // Through the zoom: a millimetre of drag on a zoomed sheet is more pixels.
    const pxPerMm = sheetPxPerMm(
      zoomRef.current ?? fitSheetZoom(paper),
      paper,
      rect
    );
    if (!(pxPerMm > 0)) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({
      sheetId: sheet.sheetId,
      viewId: view.viewId,
      start: { x: event.clientX, y: event.clientY },
      origin: view.centerMm,
      current: view.centerMm,
      pxPerMm
    });
  };
  const onViewPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!drag) return;
    setDrag({
      ...drag,
      current: heldOnPaper(drag.viewId, {
        x: drag.origin.x + (event.clientX - drag.start.x) / drag.pxPerMm,
        y: drag.origin.y - (event.clientY - drag.start.y) / drag.pxPerMm
      }).centerMm
    });
  };
  const onViewPointerUp = () => {
    setDrag(null);
    if (!liveDrag) return;
    const moved =
      Math.hypot(
        liveDrag.current.x - liveDrag.origin.x,
        liveDrag.current.y - liveDrag.origin.y
      ) >= 0.2;
    if (moved) moveView(liveDrag.viewId, liveDrag.current);
  };
  const onCanvasKeyDown = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    if (event.key === 'Escape' && tool) {
      event.preventDefault();
      event.stopPropagation();
      setTool(null);
      setHover(null);
      return;
    }
    if (selectedAnnotation && sheet) {
      const step = event.shiftKey ? 10 : 1;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, step],
        ArrowDown: [0, -step]
      };
      const move = delta[event.key];
      if (move) {
        event.preventDefault();
        event.stopPropagation();
        moveAnnotation(selectedAnnotation, {
          x: selectedAnnotation.placementMm.x + move[0],
          y: selectedAnnotation.placementMm.y + move[1]
        });
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        deleteAnnotation(selectedAnnotation);
      }
      return;
    }
    if (!selectedView || !sheet) return;
    const step = event.shiftKey ? 10 : 1;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step]
    };
    const move = delta[event.key];
    // Keys the sheet handles stop here: the workspace's window shortcuts
    // (Delete removes a selected measurement, arrows nudge the model) must
    // not act on the same press.
    if (move) {
      event.preventDefault();
      event.stopPropagation();
      // A projected view moves only along its free axis; a press along the
      // axis it shares with its base is not a move at all.
      const baseId =
        selectedView.parentViewId ?? selectedView.section?.sourceViewId;
      const base = baseId
        ? sheet.views.find((view) => view.viewId === baseId)
        : undefined;
      const alignment = base
        ? drawingViewAlignment(base.orientation, selectedView.orientation)
        : null;
      if (
        (alignment === 'row' && move[0] === 0) ||
        (alignment === 'column' && move[1] === 0)
      )
        return;
      moveView(selectedView.viewId, {
        x: selectedView.centerMm.x + move[0],
        y: selectedView.centerMm.y + move[1]
      });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      deleteView(selectedView.viewId);
    }
  };

  // "2 / 3" in the title block's SHEET cell: where this sheet sits in the
  // set, in tab order (review I63).
  const sheetPosition = sheet
    ? sheets.findIndex((entry) => entry.sheetId === sheet.sheetId) + 1
    : 0;
  // The DATE cell's automatic value until the title block sets one.
  const autoDate = useMemo(
    () => titleBlockAutoDate(document.revisions),
    [document.revisions]
  );
  const sheetNumber = useMemo(
    () => ({ index: Math.max(1, sheetPosition), count: sheets.length }),
    [sheetPosition, sheets.length]
  );

  const composed = useMemo(() => {
    if (!shownSheet) return null;
    if (drawnViews.length === 0 && ghostViews.length > 0)
      return {
        page: composeSheetPage(shownSheet, ghostViews, {
          projectName,
          units: document.units,
          sheetNumber,
          date: autoDate,
          cosmeticThreads: viewThreads
        }),
        boxes: new Map<DrawingAnnotationId, AnnotationBox>(),
        offPaper: [] as DrawingAnnotationId[],
        ghost: true
      };
    const annotations = composeSheetAnnotations(
      shownSheet,
      drawnViews,
      resolutions,
      document.units
    );
    return {
      page: composeSheetPage(
        shownSheet,
        drawnViews,
        {
          projectName,
          units: document.units,
          sheetNumber,
          date: autoDate,
          cosmeticThreads: viewThreads,
          ...(substitutionRecord ? { substitution: substitutionRecord } : {})
        },
        annotations
      ),
      boxes: annotations.boxes,
      offPaper: annotations.offPaper,
      ghost: false
    };
  }, [
    shownSheet,
    drawnViews,
    ghostViews,
    resolutions,
    projectName,
    document.units,
    sheetNumber,
    autoDate,
    viewThreads,
    substitutionRecord
  ]);
  const page: SheetPage | null = composed?.page ?? null;
  // D02 (v92): object URLs for the pictures the page shows, loaded from the
  // project's store once each and released with the workspace.
  const [pictureUrls, setPictureUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  const pictureUrlsRef = useRef(new Map<string, string>());
  const pictureKey = [...pagePictures(page?.images).keys()].sort().join(',');
  const loadPicture = props.loadReferenceImage;
  // A picture not on this device yet (still downloading, offline) is asked
  // for again a little later, so its placeholder does not stay for good.
  const [pictureRetry, setPictureRetry] = useState(0);
  useEffect(() => {
    if (!loadPicture || !pictureKey) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const wanted = pictureKey
      .split(',')
      .filter((checksum) => !pictureUrlsRef.current.has(checksum));
    void (async () => {
      let missing = false;
      for (const checksum of wanted) {
        const blob = await loadPicture(checksum).catch(() => null);
        if (cancelled) return;
        if (!blob) {
          missing = true;
          continue;
        }
        if (pictureUrlsRef.current.has(checksum)) continue;
        pictureUrlsRef.current.set(checksum, URL.createObjectURL(blob));
        setPictureUrls(new Map(pictureUrlsRef.current));
      }
      if (missing && !cancelled)
        retry = setTimeout(
          () => setPictureRetry((count) => count + 1),
          PICTURE_RETRY_MS
        );
    })();
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
    };
  }, [pictureKey, loadPicture, pictureRetry]);
  useEffect(
    () => () => {
      for (const url of pictureUrlsRef.current.values())
        URL.revokeObjectURL(url);
      pictureUrlsRef.current.clear();
    },
    []
  );
  // Each view's projected extent: the drawn one once it is ready, the
  // model's estimate before. The canvas outlines, the placement flags and
  // "Fit views to sheet" all read the same one.
  const viewExtents = useMemo(() => {
    const extents = new Map<DrawingViewId, ViewExtent>();
    for (const view of shownSheet?.views ?? []) {
      const state = projections.get(view.viewId);
      const extent =
        state?.state === 'ready' && state.projection.bounds
          ? state.projection.bounds
          : estimateViewExtent(
              bodies,
              view.bodyIds,
              view.orientation,
              drawingViewHasOwnFrame(view) ? drawingViewFrame(view) : undefined
            );
      if (extent) extents.set(view.viewId, extent);
    }
    return extents;
  }, [shownSheet, projections, bodies]);
  // Where the views were last put down: a notice that came or went under a
  // drag would resize the paper beneath the pointer.
  const placements = useMemo(() => {
    const issues = new Map<DrawingViewId, ViewPlacementIssue>();
    if (!sheet) return issues;
    for (const view of sheet.views) {
      const extent = viewExtents.get(view.viewId);
      const issue = extent
        ? viewPlacementIssue(
            viewPageBox(view, extent, sheet, document.units),
            sheet
          )
        : // Nothing to measure: only a centre off the paper says anything.
          viewPlacementIssue(
              { x: view.centerMm.x, y: view.centerMm.y, width: 0, height: 0 },
              sheet
            ) === 'off-page'
          ? 'off-page'
          : null;
      if (issue) issues.set(view.viewId, issue);
    }
    return issues;
  }, [sheet, viewExtents, document.units]);
  // #2105: views printed over each other, such as an enlarged detail across
  // a neighbour that "Fit views to sheet" moved with it. Said, not blocking.
  const overlaps = useMemo(
    () =>
      shownSheet
        ? overlappingViews(shownSheet, viewExtents, document.units)
        : [],
    [shownSheet, viewExtents, document.units]
  );

  /**
   * Why the sheet cannot export as laid out: a view, or an annotation laid
   * out from `annotationIds` (#2166: a dimension on a view near the edge),
   * runs off the paper, so part of the drawing would silently not print.
   */
  function offPaperReason(
    annotationIds: readonly DrawingAnnotationId[] = []
  ): string | null {
    if (!sheet) return null;
    const names = sheet.views
      .filter((view) => {
        const issue = placements.get(view.viewId);
        return issue === 'off-page' || issue === 'partly-off-page';
      })
      .map((view) => configuredViewLabel(view, configurationNames));
    const marks = annotationIds.flatMap((annotationId) => {
      const annotation = sheet.annotations?.find(
        (entry) => entry.annotationId === annotationId
      );
      return annotation
        ? [
            `“${annotationName(annotation, resolutions.get(annotationId), true)}”`
          ]
        : [];
    });
    const parts: string[] = [];
    if (names.length > 0)
      parts.push(
        `${listNames(names)} ${names.length === 1 ? 'runs' : 'run'} off the paper. Fit views to sheet, or move ${names.length === 1 ? 'it' : 'them'} onto the page, to export.`
      );
    if (marks.length > 0)
      parts.push(
        `${marks.length === 1 ? `The annotation ${marks[0]} runs` : `${marks.length} annotations (${marks.join(', ')}) run`} off the paper and would not print whole. Move ${marks.length === 1 ? 'it, or its view,' : 'them, or their views,'} onto the page to export.`
      );
    return parts.length > 0 ? parts.join(' ') : null;
  }

  /**
   * The view moves that lay `target` out again, by "Fit views to sheet" or
   * "Auto scale", and the scale they need; null when nothing fits. `target`
   * may carry an edit not yet run, such as a new paper.
   */
  const fittedLayout = (target: DrawingSheet, autoScale: boolean) => {
    const fitted = (autoScale ? autoScaleSheet : fitViewsToSheet)(
      target,
      viewExtents,
      document.units
    );
    if (!fitted) return null;
    const scaled =
      formatDrawingScale(fitted.scale) !== formatDrawingScale(target.scale);
    // Bases first: moving one carries its projected views, which are then
    // set to their own fitted centres.
    const depth = (view: DrawingView): number => {
      // A section follows its source as a projected view its base.
      const baseOf = (entry: DrawingView | undefined) =>
        entry?.parentViewId ?? entry?.section?.sourceViewId;
      let count = 0;
      let parent = baseOf(view);
      while (parent && count < target.views.length) {
        count += 1;
        parent = baseOf(target.views.find((entry) => entry.viewId === parent));
      }
      return count;
    };
    const byId = new Map(target.views.map((view) => [view.viewId, view]));
    const moves = [...fitted.centers]
      .sort((a, b) => depth(byId.get(a.viewId)!) - depth(byId.get(b.viewId)!))
      .map(({ viewId, centerMm }) =>
        commandFactories.updateDrawingView({
          sheetId: target.sheetId,
          viewId,
          centerMm
        })
      );
    return { scale: fitted.scale, scaled, moves };
  };

  /** {@link fittedLayout} with oversized views back at the sheet's scale. */
  const returnedLayout = (target: DrawingSheet, autoScale: boolean) =>
    fitAtSheetScale(target, document.units, (next) =>
      fittedLayout(next, autoScale)
    );
  const ownScaleNames = (views: readonly DrawingView[]) =>
    listNames(
      views.map((view) => configuredViewLabel(view, configurationNames))
    );

  const fitViews = (autoScale = false) => {
    if (!sheet) return;
    const label = autoScale ? 'Auto scale' : 'Fit views to sheet';
    // A view too large at a scale of its own fits no paper scale: it goes
    // back to the sheet's, and the notice says so.
    const direct = fittedLayout(sheet, autoScale);
    const returned = direct ? null : returnedLayout(sheet, autoScale);
    const layout = direct ?? returned?.fitted;
    if (!layout) {
      refuse(
        sheet.views.length === 0
          ? `Add a view to ${autoScale ? 'scale it' : 'fit it'} to the sheet.`
          : 'These views do not fit this paper at any scale. Pick a larger paper.'
      );
      return;
    }
    const { scale, scaled, moves } = layout;
    const back = returned?.returned ?? [];
    const commands = [
      ...back.map((view) =>
        commandFactories.updateDrawingView({
          sheetId: sheet.sheetId,
          viewId: view.viewId,
          scale: null
        })
      ),
      ...(scaled
        ? [
            commandFactories.updateDrawingSheet({
              sheetId: sheet.sheetId,
              scale
            })
          ]
        : []),
      ...moves
    ];
    if (run(composeCommands(label, commands)))
      props.onStatus(
        back.length > 0
          ? `${ownScaleNames(back)} ${back.length === 1 ? 'is' : 'are'} back at the sheet’s scale, ${formatDrawingScale(scale)}, to fit the paper.`
          : autoScale
            ? scaled
              ? `Scaled the views to ${formatDrawingScale(scale)}, the largest scale that fits the sheet.`
              : `${formatDrawingScale(scale)} is already the largest scale that fits the sheet.`
            : scaled
              ? `Fitted the views to the sheet at ${formatDrawingScale(scale)}.`
              : 'Fitted the views to the sheet.'
      );
  };

  /**
   * A new paper size or orientation, with the views laid out again on it in
   * the same undo step: the old centres sit wherever the old paper put them,
   * so a smaller sheet left views off the page and export refused (review
   * I64). The fit keeps the views' arrangement and scale, and lowers the
   * scale only when they do not fit.
   */
  const changePaper = (paper: DrawingSheet['paper']) => {
    if (!sheet) return;
    const name = `${DRAWING_PAPER_LABELS[paper.size]} ${paper.orientation}`;
    const layout =
      sheet.views.length > 0 ? fittedLayout({ ...sheet, paper }, false) : null;
    // Its scale is the person's: a change of paper names the view instead.
    const tooLarge =
      layout || sheet.views.length === 0
        ? null
        : returnedLayout({ ...sheet, paper }, false)?.returned;
    const commands = [
      commandFactories.updateDrawingSheet({
        sheetId: sheet.sheetId,
        paper,
        ...(layout?.scaled ? { scale: layout.scale } : {})
      }),
      ...(layout?.moves ?? [])
    ];
    if (!run(composeCommands(`Paper ${name}`, commands))) return;
    if (sheet.views.length === 0) return;
    props.onStatus(
      tooLarge
        ? `Changed the paper to ${name}. ${ownScaleNames(tooLarge)} ${tooLarge.length === 1 ? 'is' : 'are'} too large for it at ${tooLarge.length === 1 ? 'its' : 'their'} own scale; Fit views returns ${tooLarge.length === 1 ? 'it' : 'them'} to the sheet’s.`
        : !layout
          ? `Changed the paper to ${name}. These views do not fit it at any scale; pick a larger paper.`
          : layout.scaled
            ? `Changed the paper to ${name} and fitted the views at ${formatDrawingScale(layout.scale)}.`
            : `Changed the paper to ${name} and fitted the views to it.`
    );
  };
  // Edges a tool can pick, kept while the drawn views and model are the same
  // objects: a pointer move re-renders, it must not re-project every edge.
  const pickCache = useRef<{
    views: ComposedView[];
    bodies: DrawingWorkspaceProps['bodies'];
    edges: PickableEdge[];
    drawn: ReturnType<typeof drawnLines>;
    faces: PickableFace[];
    outlines: ReturnType<typeof drawnOutlines>;
  } | null>(null);
  const currentPickable = (): {
    edges: PickableEdge[];
    drawn: ReturnType<typeof drawnLines>;
    faces: PickableFace[];
    outlines: ReturnType<typeof drawnOutlines>;
  } => {
    if (!shownSheet || !sheetReady)
      return { edges: [], drawn: new Map(), faces: [], outlines: new Map() };
    const cached = pickCache.current;
    if (
      cached &&
      cached.bodies === drawBodies &&
      cached.views.length === drawnViews.length &&
      cached.views.every(
        (entry, index) =>
          entry.view === drawnViews[index]!.view &&
          entry.projection === drawnViews[index]!.projection
      )
    )
      return cached;
    const entry = {
      views: drawnViews,
      bodies: drawBodies,
      edges: pickableEdges(shownSheet, drawnViews, drawBodies, document.units),
      drawn: drawnLines(shownSheet, drawnViews, document.units),
      faces: pickableFaces(shownSheet, drawnViews, drawBodies, document.units),
      outlines: drawnOutlines(shownSheet, drawnViews, document.units)
    };
    pickCache.current = entry;
    return entry;
  };
  const edgeAt = (point: [number, number], pxPerMm: number) => {
    const { edges, drawn } = currentPickable();
    return hitEdge(edges, point, pickTolerance(pxPerMm), drawn);
  };
  const faceAt = (point: [number, number], pxPerMm: number) => {
    const { faces, outlines } = currentPickable();
    return hitFace(faces, point, pickTolerance(pxPerMm), outlines);
  };
  /**
   * v98: the healthy dimension (or, for a datum symbol, frame) whose box
   * holds `point`: what a datum symbol or frame may attach to.
   */
  const toleranceHostAt = (
    point: [number, number],
    kind: AnnotationToolKind
  ): DrawingAnnotation | null => {
    if (!composed || composed.ghost || !shownSheet) return null;
    for (const annotation of shownSheet.annotations ?? []) {
      if (
        (kind !== 'datum-feature' && kind !== 'feature-control-frame') ||
        !drawingToleranceHostAllowed(kind, annotation) ||
        !resolutions.get(annotation.annotationId)?.ok
      )
        continue;
      const box = composed.boxes.get(annotation.annotationId);
      if (
        box &&
        point[0] >= box.x &&
        point[0] <= box.x + box.width &&
        point[1] >= box.y &&
        point[1] <= box.y + box.height
      )
        return annotation;
    }
    return null;
  };
  /**
   * v73: the centre or intersection mark (or, v75, the straight centreline)
   * whose box holds `point`, if any.
   */
  const markAt = (point: [number, number]) => {
    if (!composed || composed.ghost || !shownSheet) return null;
    for (const annotation of shownSheet.annotations ?? []) {
      const centerline =
        annotation.kind === 'centerline' && annotation.mode !== 'circle';
      if (
        annotation.kind !== 'center-mark' &&
        annotation.kind !== 'intersection-mark' &&
        !centerline
      )
        continue;
      if (!resolutions.get(annotation.annotationId)?.ok) continue;
      const box = composed.boxes.get(annotation.annotationId);
      if (
        box &&
        point[0] >= box.x &&
        point[0] <= box.x + box.width &&
        point[1] >= box.y &&
        point[1] <= box.y + box.height
      )
        return {
          annotationId: annotation.annotationId,
          viewId: annotation.viewId,
          ...(centerline ? { centerline: true } : {})
        };
    }
    return null;
  };

  /** A pointer position in paper millimetres (y up), with the zoom. */
  const paperPoint = (event: {
    clientX: number;
    clientY: number;
  }): { point: [number, number]; pxPerMm: number } | null => {
    const svg = canvasRef.current;
    const ctm = svg?.getScreenCTM?.();
    if (!svg || !ctm || !shownSheet) return null;
    const inverse = ctm.inverse();
    const x = inverse.a * event.clientX + inverse.c * event.clientY + inverse.e;
    const y = inverse.b * event.clientX + inverse.d * event.clientY + inverse.f;
    return {
      point: [x, drawingPaperMm(shownSheet.paper).height - y],
      pxPerMm: Math.hypot(ctm.a, ctm.b)
    };
  };
  const viewAt = (point: [number, number]): DrawingView | null => {
    if (!shownSheet) return null;
    for (const { view, projection } of drawnViews) {
      if (!projection.bounds) continue;
      const box = viewPageBox(
        view,
        projection.bounds,
        shownSheet,
        document.units
      );
      if (
        point[0] >= box.x - 3 &&
        point[0] <= box.x + box.width + 3 &&
        point[1] >= box.y - 3 &&
        point[1] <= box.y + box.height + 3
      )
        return view;
    }
    return null;
  };
  const pickTolerance = (pxPerMm: number) => Math.max(0.8, 8 / pxPerMm);

  /**
   * v98: a new datum symbol takes the drawing's next free letter, and a new
   * frame about a tenth of a millimetre in the sheet's printed units.
   */
  const toleranceDefaults = () => {
    const units = sheetNumberFormat(sheet ?? {}, document.units).units;
    return {
      letter: nextDatumLetter(datumLetters.keys()),
      amount: DEFAULT_FRAME_AMOUNT[units],
      // v156: a new frame states the units its amount is in.
      units
    };
  };
  const commitAnnotation = (finished: AnnotationTool, at: [number, number]) => {
    if (!sheet) return;
    const view = finished.viewId
      ? sheet.views.find((entry) => entry.viewId === finished.viewId)
      : undefined;
    if (finished.viewId && !view) {
      // The view went away under the tool (an undo, a collaborator).
      setTool(null);
      refuse('That view is no longer on this sheet.');
      return;
    }
    const round = (value: number) => Math.round(value * 10) / 10;
    const placementMm = view
      ? { x: round(at[0] - view.centerMm.x), y: round(at[1] - view.centerMm.y) }
      : { x: round(at[0]), y: round(at[1]) };
    // v80: a balloon names the assembly component its edge belongs to.
    let componentId: string | undefined;
    if (finished.kind === 'balloon') {
      componentId = balloonComponent(bomTable, finished.edges[0]?.bodyId);
      if (!componentId) {
        refuse('That body is not a part of the assembly.');
        setTool(startAnnotationTool(finished.kind));
        return;
      }
    }
    // v92: an image shows the project's newest picture until another is
    // chosen in Properties.
    const placed =
      finished.kind === 'image' && !finished.pictureId
        ? { ...finished, pictureId: [...pictures.keys()].at(-1) }
        : finished;
    const annotation = draftAnnotation(
      placed,
      createDrawingAnnotationId(),
      placementMm,
      undefined,
      componentId,
      toleranceDefaults()
    );
    if (!annotation) return;
    const refusal = draftRefusal(
      annotation,
      view,
      drawBodies,
      document.units,
      sheetMarkLookup(sheet),
      bomTable,
      holeCallouts
    );
    if (refusal) {
      refuse(refusal);
      setTool(startAnnotationTool(finished.kind));
      return;
    }
    if (
      run(
        commandFactories.addDrawingAnnotation({
          sheetId: sheet.sheetId,
          annotation
        })
      )
    ) {
      setSelectedAnnotationId(annotation.annotationId);
      setSelectedViewId(null);
      if (
        finished.kind === 'note' ||
        finished.kind === 'image' ||
        finished.kind === 'feature-control-frame' ||
        finished.kind === 'general-tolerance'
      )
        setPropertiesOpen(true);
      props.onStatus(
        finished.kind === 'note'
          ? 'Note added. Edit its text in Properties.'
          : finished.kind === 'image'
            ? 'Image added. Choose its picture and width in Properties.'
            : finished.kind === 'general-tolerance'
              ? 'General tolerances added (ISO 2768-m). Choose the class or a stated block in Properties.'
              : finished.kind === 'feature-control-frame'
                ? 'Feature control frame added. Choose its characteristic, tolerance and datums in Properties.'
                : finished.kind === 'datum-feature'
                  ? `Datum ${annotation.kind === 'datum-feature' ? annotation.letter : ''} added.`
                  : finished.kind === 'hole-table'
                    ? [
                        `${ANNOTATION_TOOL_LABELS[finished.kind]} added.`,
                        // M01: never a partial table unsaid (#2092).
                        draftNotice(
                          annotation,
                          view,
                          drawBodies,
                          document.units,
                          holeCallouts
                        )
                      ]
                        .filter(Boolean)
                        .join(' ')
                    : isGeometryTool(finished.kind) ||
                        finished.kind === 'balloon' ||
                        finished.kind === 'parts-list'
                      ? `${ANNOTATION_TOOL_LABELS[finished.kind]} added.`
                      : `${ANNOTATION_TOOL_LABELS[finished.kind]} dimension added.`,
        { immediate: true }
      );
      // A note is placed and then typed; dimensions keep their tool for the
      // next one.
      setTool(
        finished.kind === 'note' ||
          finished.kind === 'parts-list' ||
          finished.kind === 'hole-table' ||
          finished.kind === 'image' ||
          finished.kind === 'feature-control-frame' ||
          finished.kind === 'general-tolerance'
          ? null
          : startAnnotationTool(finished.kind)
      );
    }
  };
  const commitRepair = (finished: AnnotationTool) => {
    const previous = sheet?.annotations?.find(
      (entry) => entry.annotationId === finished.repairId
    );
    setTool(null);
    if (!sheet || !previous) return;
    // v80: a balloon re-picked onto another part names that part.
    const componentId =
      previous.kind === 'balloon'
        ? balloonComponent(bomTable, finished.edges[0]?.bodyId)
        : undefined;
    if (previous.kind === 'balloon' && !componentId) {
      refuse('That body is not a part of the assembly.');
      return;
    }
    const repaired = repairedAnnotation(previous, finished, componentId);
    if (!repaired) {
      refuse('Re-pick in the view this annotation belongs to.');
      return;
    }
    const view = sheet.views.find((entry) => entry.viewId === repaired.viewId);
    // #2163: a fit or thread class the new edge cannot carry refuses the
    // re-pick with what to clear, never drops silently; #2510: so does a
    // hole callout's counterbore or countersink off its own edge.
    const refusal =
      repairRimRefusal(previous, repaired) ??
      repairRefusal(
        repaired,
        view,
        drawBodies,
        document.units,
        sheetMarkLookup(sheet),
        bomTable,
        holeCallouts
      );
    if (refusal) {
      props.onStatus(refusal, { refusal: true });
      return;
    }
    const stored = run(
      commandFactories.updateDrawingAnnotation(
        { sheetId: sheet.sheetId, annotation: repaired },
        repaired.kind === 'note' ? 'Re-pick note leader' : 'Re-pick dimension'
      )
    );
    // A refused update keeps the annotation, and its refusal stays shown.
    if (!stored) return;
    const notice = repairNotice(previous, repaired);
    if (notice) props.onStatus(notice);
  };
  const onPickPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const at = paperPoint(event);
    if (!at || !tool) return;
    const picking = !pickedEnough(tool);
    setHover({
      edge: picking ? edgeAt(at.point, at.pxPerMm) : null,
      face: picking ? faceAt(at.point, at.pxPerMm) : null,
      point: at.point
    });
  };
  const onPickPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0 || !tool) return;
    // A finger picks and places on its release, as a tap: the first finger
    // of a pinch must not commit a dimension before the second one lands.
    if (event.pointerType === 'touch') {
      pickTapRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        tool
      };
      return;
    }
    pickAt(event);
  };
  const onPickPointerUp = (event: ReactPointerEvent<SVGRectElement>) => {
    const tap = pickTapRef.current;
    if (tap?.pointerId !== event.pointerId) return;
    pickTapRef.current = null;
    if (tool && tool === tap.tool) pickAt(tap);
  };
  const pickAt = (event: { clientX: number; clientY: number }) => {
    if (!tool) return;
    const at = paperPoint(event);
    if (!at) return;
    if (pickedEnough(tool)) {
      commitAnnotation(tool, at.point);
      return;
    }
    // v98: a datum symbol or frame attaches to a size dimension (a datum
    // symbol also to a frame) clicked before any edge is picked.
    if (
      isToleranceTool(tool.kind) &&
      tool.edges.length === 0 &&
      tool.hostId === undefined
    ) {
      const host = toleranceHostAt(at.point, tool.kind);
      if (host) {
        const next: AnnotationTool = {
          ...tool,
          hostId: host.annotationId,
          viewId: host.viewId
        };
        if (next.repairId) {
          if (tool.viewId && tool.viewId !== host.viewId) {
            refuse('Re-pick in the view this annotation belongs to.');
            return;
          }
          commitRepair(next);
          return;
        }
        setTool(pinnedTool(next));
        setHover({ edge: null, face: null, point: at.point });
        props.onStatus(
          pointerWords(
            `${ANNOTATION_TOOL_LABELS[tool.kind]}: click where it goes.`
          )
        );
        return;
      }
    }
    const hit = edgeAt(at.point, at.pxPerMm);
    const result = applyAnnotationPick(
      tool,
      hit,
      at.point,
      viewAt(at.point),
      drawBodies,
      faceAt(at.point, at.pxPerMm),
      markAt(at.point)
    );
    if (!result.ok) {
      refuse(result.message);
      return;
    }
    if (result.tool.repairId && pickedEnough(result.tool)) {
      commitRepair(result.tool);
      return;
    }
    // A note on empty paper, and a mark or centreline, has nowhere further
    // to be placed: it is made as soon as its picks are in.
    if (
      result.tool.placed ||
      (isGeometryTool(result.tool.kind) && pickedEnough(result.tool))
    ) {
      commitAnnotation(result.tool, at.point);
      return;
    }
    setTool(pinnedTool(result.tool));
    setHover({ edge: null, face: null, point: at.point });
  };

  // D03 section tool.
  const canSection =
    sheetReady &&
    editable &&
    drawnViews.some(({ view }) => !view.section && view.orientation !== 'iso');
  const sectionDisabledReason = !editable
    ? (editDisabledReason ?? 'Drawing edits are unavailable.')
    : !sheetReady
      ? 'Update the sheet to add a section.'
      : 'Add a front, top or side view to cut a section from.';
  // D03 (v81) auxiliary tool.
  const canAuxiliary = canSection;
  const auxiliaryDisabledReason = sectionDisabledReason.replace(
    'a section',
    'an auxiliary view'
  );
  function toggleAuxiliaryTool() {
    if (auxiliaryTool) {
      chooseTool(null);
      return;
    }
    if (!canAuxiliary) {
      refuse(auxiliaryDisabledReason);
      return;
    }
    endTools();
    setPropertiesOpen(false);
    setAuxiliaryTool({ edge: null, pointer: null });
    props.onStatus('Auxiliary view placement started.', { immediate: true });
    canvasRef.current?.focus();
  }
  /** The auxiliary view the tool would place now, as a preview. */
  const auxiliaryPreview =
    auxiliaryTool?.edge && auxiliaryTool.pointer && shownSheet
      ? auxiliaryDraft(shownSheet, auxiliaryTool.edge, auxiliaryTool.pointer)
      : null;
  /** A finger waits for its release to act on an armed view tool's step. */
  const holdViewTap = (
    event: ReactPointerEvent<SVGRectElement>,
    tool: 'auxiliary' | 'section' | 'detail',
    step: unknown
  ) => {
    viewTapRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      tool,
      step
    };
  };
  /**
   * The finger's release, where it is the one waiting and its tool still
   * stands at the step it landed on; null otherwise.
   */
  const takeViewTap = (
    event: ReactPointerEvent<SVGRectElement>,
    tool: 'auxiliary' | 'section' | 'detail',
    step: unknown
  ): { clientX: number; clientY: number } | null => {
    const tap = viewTapRef.current;
    if (tap?.pointerId !== event.pointerId) return null;
    viewTapRef.current = null;
    return tap.tool === tool && tap.step === step ? event : null;
  };
  /**
   * A press an armed section, detail or auxiliary tool does not take, off
   * every view it could start on: on a zoomed sheet it pans the paper, as a
   * drag on blank paper does with no tool armed. The tool's surface covers
   * the paper, so the canvas never sees the press to pan from it.
   */
  const panInstead = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button === 0 && zoom.zoom > 1) startPan(event);
  };
  const onAuxiliaryPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0 || !auxiliaryTool || !shownSheet) return;
    // Picking the edge, a press off every view pans a zoomed sheet; a
    // still one there is still refused, on its release or at once.
    if (!auxiliaryTool.edge) {
      const at = paperPoint(event);
      const hit = at && edgeAt(at.point, at.pxPerMm);
      // A press on an edge the tool takes never pans, beside a view or
      // over a detail or auxiliary view's box (#2222).
      if (
        at &&
        (!hit || auxiliaryEdgeRefusal(hit)) &&
        !sectionSourceAt(shownSheet, drawnViews, at.point, document.units, 3)
      )
        panInstead(event);
    }
    // A finger picks and places on its release: the first finger of a
    // pinch must not place a view before the second one lands.
    if (event.pointerType === 'touch') {
      holdViewTap(event, 'auxiliary', auxiliaryTool.edge);
      return;
    }
    auxiliaryAt(event);
  };
  const onAuxiliaryPointerUp = (event: ReactPointerEvent<SVGRectElement>) => {
    const tap = takeViewTap(
      event,
      'auxiliary',
      auxiliaryTool ? auxiliaryTool.edge : undefined
    );
    if (tap) auxiliaryAt(tap);
  };
  const auxiliaryAt = (event: { clientX: number; clientY: number }) => {
    if (!auxiliaryTool || !shownSheet) return;
    const at = paperPoint(event);
    if (!at) return;
    if (auxiliaryTool.edge) {
      const draft = auxiliaryDraft(shownSheet, auxiliaryTool.edge, at.point);
      setAuxiliaryTool(null);
      if (!draft) return;
      const view: DrawingView = { ...draft, viewId: createDrawingViewId() };
      if (
        run(
          commandFactories.addDrawingView({ sheetId: shownSheet.sheetId, view })
        )
      )
        selectAddedView(view.viewId);
      return;
    }
    const hit = edgeAt(at.point, at.pxPerMm);
    if (!hit) {
      refuse('Pick an inclined straight edge of a view.');
      return;
    }
    const refusal = auxiliaryEdgeRefusal(hit);
    if (refusal) {
      refuse(refusal);
      return;
    }
    setAuxiliaryTool({ edge: hit, pointer: at.point });
  };
  const onAuxiliaryPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!auxiliaryTool?.edge) return;
    const at = paperPoint(event);
    if (at) setAuxiliaryTool({ ...auxiliaryTool, pointer: at.point });
  };

  // D03 (v78) detail tool.
  const canDetail =
    sheetReady &&
    editable &&
    drawnViews.some(({ view }) => !view.section && !view.detail);
  const detailDisabledReason = !editable
    ? (editDisabledReason ?? 'Drawing edits are unavailable.')
    : !sheetReady
      ? 'Update the sheet to add a detail.'
      : 'Add a view to take a detail from.';
  function toggleDetailTool() {
    if (detailTool) {
      chooseTool(null);
      return;
    }
    if (!canDetail) {
      refuse(detailDisabledReason);
      return;
    }
    endTools();
    setPropertiesOpen(false);
    setDetailTool({ drag: null, region: null, pointer: null });
    props.onStatus('Detail view placement started.', { immediate: true });
    canvasRef.current?.focus();
  }
  const detailSourceView = (viewId: DrawingViewId | undefined) =>
    viewId
      ? shownSheet?.views.find((entry) => entry.viewId === viewId)
      : undefined;
  /** The detail view the tool would place now, as a preview. */
  const detailPreview =
    detailTool?.region && detailTool.pointer && shownSheet
      ? (() => {
          const source = detailSourceView(detailTool.region.sourceViewId);
          return source
            ? detailDraft(
                shownSheet,
                source,
                detailTool.region,
                detailTool.pointer
              )
            : null;
        })()
      : null;
  /** Places the circled detail where the pointer is. */
  const placeDetail = (event: { clientX: number; clientY: number }) => {
    if (!detailTool?.region || !shownSheet) return;
    const at = paperPoint(event);
    if (!at) return;
    const source = detailSourceView(detailTool.region.sourceViewId);
    if (!source) return;
    const view: DrawingView = {
      ...detailDraft(shownSheet, source, detailTool.region, at.point),
      viewId: createDrawingViewId()
    };
    setDetailTool(null);
    if (
      run(
        commandFactories.addDrawingView({ sheetId: shownSheet.sheetId, view })
      )
    )
      selectAddedView(view.viewId);
  };
  const onDetailPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0 || !detailTool || !shownSheet) return;
    if (detailTool.region) {
      // A finger places on its release, as a tap.
      if (event.pointerType === 'touch')
        holdViewTap(event, 'detail', detailTool.region);
      else placeDetail(event);
      return;
    }
    const at = paperPoint(event);
    if (!at) return;
    if (!detailSourceAt(shownSheet, drawnViews, at.point, document.units)) {
      refuse(
        customViewAt(shownSheet, drawnViews, at.point, document.units)
          ? CUSTOM_VIEW_SOURCE_REFUSAL
          : 'Start the detail circle inside a view, at its center.'
      );
      panInstead(event);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDetailTool({
      drag: { start: at.point, current: at.point },
      region: null,
      pointer: null
    });
  };
  const onDetailPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!detailTool) return;
    const at = paperPoint(event);
    if (!at) return;
    if (detailTool.drag)
      setDetailTool({
        ...detailTool,
        drag: { ...detailTool.drag, current: at.point }
      });
    else if (detailTool.region)
      setDetailTool({ ...detailTool, pointer: at.point });
  };
  const onDetailPointerUp = (event: ReactPointerEvent<SVGRectElement>) => {
    const tap = takeViewTap(event, 'detail', detailTool?.region);
    if (tap) {
      placeDetail(tap);
      return;
    }
    if (!detailTool?.drag || !shownSheet) return;
    const at = paperPoint(event);
    const end = at?.point ?? detailTool.drag.current;
    const source = detailSourceAt(
      shownSheet,
      drawnViews,
      detailTool.drag.start,
      document.units
    );
    const region =
      source &&
      detailRegionFromDrag(
        shownSheet,
        source,
        detailTool.drag.start,
        end,
        document.units
      );
    if (!source || !region) {
      setDetailTool({ drag: null, region: null, pointer: null });
      refuse(
        'Drag out from the center of the region to its edge to circle it.'
      );
      return;
    }
    setDetailTool({
      drag: null,
      region: { sourceViewId: source.view.viewId, ...region },
      pointer: end
    });
  };
  function toggleSectionTool() {
    if (sectionTool) {
      chooseTool(null);
      return;
    }
    if (!canSection) {
      refuse(sectionDisabledReason);
      return;
    }
    endTools();
    setPropertiesOpen(false);
    setSectionTool({ drag: null, line: null, pointer: null });
    props.onStatus('Section view placement started.', { immediate: true });
    canvasRef.current?.focus();
  }
  const sectionSource = (line: SectionLine | null) =>
    line
      ? drawnViews.find(({ view }) => view.viewId === line.sourceViewId)
      : undefined;
  /**
   * How far from its source a section's centre must sit to clear it: half
   * of each view's extent across the line, and a gap.
   */
  const sectionReach = (source: DrawingView, line: SectionLine): number => {
    // A free section (v91) is placed where the pointer is.
    if (!shownSheet || line.axis === 'free') return 0;
    const k = drawingPaperPerModelUnit(shownSheet.scale, document.units);
    const across = (extent: ViewExtent | null | undefined) =>
      extent
        ? line.axis === 'horizontal'
          ? extent.maxV - extent.minV
          : extent.maxU - extent.minU
        : 0;
    const orientation = drawingSectionOrientations(
      source.orientation,
      line.axis
    )[0];
    const own = orientation
      ? estimateViewExtent(bodies, source.bodyIds, orientation)
      : null;
    return (
      (across(viewExtents.get(source.viewId)) *
        viewPaperPerModelUnit(source, shownSheet, document.units) +
        across(own) * k) /
        2 +
      15
    );
  };
  /** The section view the tool would place now, as a preview. */
  const sectionDraft =
    sectionTool?.line && sectionTool.pointer && shownSheet
      ? (() => {
          const source = sectionSource(sectionTool.line);
          return source
            ? sectionPlacement(
                shownSheet,
                source.view,
                sectionTool.line,
                sectionTool.pointer,
                source.view.bodyIds,
                sectionReach(source.view, sectionTool.line)
              )
            : null;
        })()
      : null;
  /** Places the section whose line is drawn where the pointer is. */
  const placeSection = (event: { clientX: number; clientY: number }) => {
    if (!sectionTool?.line || !shownSheet) return;
    const at = paperPoint(event);
    if (!at) return;
    const source = sectionSource(sectionTool.line);
    const draft =
      source &&
      sectionPlacement(
        shownSheet,
        source.view,
        sectionTool.line,
        at.point,
        source.view.bodyIds,
        sectionReach(source.view, sectionTool.line)
      );
    if (!draft) return;
    const view: DrawingView = { ...draft, viewId: createDrawingViewId() };
    setSectionTool(null);
    if (
      run(
        commandFactories.addDrawingView({ sheetId: shownSheet.sheetId, view })
      )
    )
      selectAddedView(view.viewId);
  };
  const onSectionPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0 || !sectionTool || !shownSheet) return;
    if (sectionTool.line) {
      // A finger places on its release, as a tap.
      if (event.pointerType === 'touch')
        holdViewTap(event, 'section', sectionTool.line);
      else placeSection(event);
      return;
    }
    const at = paperPoint(event);
    if (!at) return;
    if (!sectionSourceAt(shownSheet, drawnViews, at.point, document.units)) {
      // Refused at the press, naming the view, so no preview is drawn the
      // sheet would refuse on placement (#2222); the tool stays armed.
      refuse(
        sectionSourceRefusalAt(shownSheet, drawnViews, at.point, document.units)
      );
      panInstead(event);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setSectionTool({
      drag: { start: at.point, current: at.point },
      line: null,
      pointer: null
    });
  };
  const onSectionPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!sectionTool) return;
    const at = paperPoint(event);
    if (!at) return;
    if (sectionTool.drag)
      setSectionTool({
        ...sectionTool,
        drag: { ...sectionTool.drag, current: at.point }
      });
    else if (sectionTool.line)
      setSectionTool({ ...sectionTool, pointer: at.point });
  };
  const onSectionPointerUp = (event: ReactPointerEvent<SVGRectElement>) => {
    const tap = takeViewTap(event, 'section', sectionTool?.line);
    if (tap) {
      placeSection(tap);
      return;
    }
    if (!sectionTool?.drag || !shownSheet) return;
    const at = paperPoint(event);
    const end = at?.point ?? sectionTool.drag.current;
    const source = sectionSourceAt(
      shownSheet,
      drawnViews,
      sectionTool.drag.start,
      document.units
    );
    const axis =
      Math.abs(end[0] - sectionTool.drag.start[0]) >=
      Math.abs(end[1] - sectionTool.drag.start[1])
        ? 'horizontal'
        : 'vertical';
    const line =
      source &&
      sectionLineFromDrag(
        shownSheet,
        source,
        sectionTool.drag.start,
        end,
        document.units,
        sectionSnapTargets(source, drawBodies, axis),
        3,
        sectionSnapPoints(source, drawBodies)
      );
    if (!line) {
      setSectionTool({ drag: null, line: null, pointer: null });
      refuse('Drag across the view to draw the section line.');
      return;
    }
    if (
      line.axis !== 'free' &&
      drawingSectionOrientations(source.view.orientation, line.axis).length ===
        0
    ) {
      setSectionTool({ drag: null, line: null, pointer: null });
      refuse(
        `A ${line.axis} section line on the ${DRAWING_VIEW_LABELS[source.view.orientation].toLowerCase()} view has no aligned view to show it in. Draw it the other way.`
      );
      return;
    }
    setSectionTool({ drag: null, line, pointer: end });
  };

  const updateAnnotation = (annotation: DrawingAnnotation, label?: string) => {
    if (!sheet) return;
    run(
      commandFactories.updateDrawingAnnotation(
        { sheetId: sheet.sheetId, annotation },
        label
      )
    );
  };
  const deleteAnnotation = (annotation: DrawingAnnotation) => {
    if (!sheet) return;
    if (
      run(
        commandFactories.deleteDrawingAnnotation({
          sheetId: sheet.sheetId,
          annotationId: annotation.annotationId
        })
      )
    )
      setSelectedAnnotationId(null);
  };
  const deleteBrokenAnnotations = () => {
    if (!sheet || !canDeleteBroken) return;
    const broken = (sheet.annotations ?? []).filter(
      (annotation) => resolutions.get(annotation.annotationId)?.ok === false
    );
    if (broken.length === 0) return;
    if (
      run(
        composeCommands(
          'Delete broken annotations',
          broken.map((annotation) =>
            commandFactories.deleteDrawingAnnotation({
              sheetId: sheet.sheetId,
              annotationId: annotation.annotationId
            })
          )
        )
      )
    ) {
      if (broken.some((entry) => entry.annotationId === selectedAnnotationId))
        setSelectedAnnotationId(null);
      const deleted = `Deleted ${broken.length} broken ${broken.length === 1 ? 'annotation' : 'annotations'}.`;
      // In the compact frame the notice carries Undo, as a deleted sheet
      // or view's does.
      if (compact) announceUndoable(deleted);
      else props.onStatus(`${deleted} Undo to restore.`);
    }
  };
  const moveAnnotation = (
    annotation: DrawingAnnotation,
    placementMm: { x: number; y: number }
  ) =>
    updateAnnotation(
      {
        ...annotation,
        placementMm: {
          x: Math.round(placementMm.x * 10) / 10,
          y: Math.round(placementMm.y * 10) / 10
        }
      },
      'Move annotation'
    );
  const onAnnotationPointerDown = (
    event: ReactPointerEvent<SVGElement>,
    annotation: DrawingAnnotation
  ) => {
    event.stopPropagation();
    setSelectedAnnotationId(annotation.annotationId);
    setSelectedViewId(null);
    if (!editable || event.button !== 0 || !sheet || tool) return;
    const at = paperPoint(event);
    if (!at) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setAnnotationDrag({
      sheetId: sheet.sheetId,
      annotationId: annotation.annotationId,
      start: { x: event.clientX, y: event.clientY },
      origin: annotation.placementMm,
      current: annotation.placementMm,
      pxPerMm: at.pxPerMm
    });
  };
  const onAnnotationPointerMove = (event: ReactPointerEvent<SVGElement>) => {
    if (!annotationDrag) return;
    setAnnotationDrag({
      ...annotationDrag,
      current: {
        x:
          annotationDrag.origin.x +
          (event.clientX - annotationDrag.start.x) / annotationDrag.pxPerMm,
        y:
          annotationDrag.origin.y -
          (event.clientY - annotationDrag.start.y) / annotationDrag.pxPerMm
      }
    });
  };
  const onAnnotationPointerUp = () => {
    setAnnotationDrag(null);
    if (!liveAnnotationDrag) return;
    const annotation = sheet?.annotations?.find(
      (entry) => entry.annotationId === liveAnnotationDrag.annotationId
    );
    const moved =
      Math.hypot(
        liveAnnotationDrag.current.x - liveAnnotationDrag.origin.x,
        liveAnnotationDrag.current.y - liveAnnotationDrag.origin.y
      ) >= 0.2;
    if (annotation && moved)
      moveAnnotation(annotation, liveAnnotationDrag.current);
  };

  const selectSheet = (sheetId: DrawingSheetId) => {
    setSelectedSheetId(sheetId);
    // Chosen by hand, so remembered even before the model has rebuilt.
    retainedFor(document.projectId).selectedSheetId = sheetId;
    rememberActiveSheet(document.projectId, sheetId);
    setSelectedViewId(null);
    setSelectedAnnotationId(null);
    setTool(null);
  };
  // The compact sheets page: what the sheet tabs and their menu do.
  const compactSheets: CompactDrawSheets = {
    sheets,
    activeId: sheet?.sheetId ?? null,
    onSelect: selectSheet,
    onCreate: createSheet,
    onRename: renameSheet,
    onDuplicate: duplicateSheet,
    onMove: moveSheet,
    onDelete: deleteSheet,
    editDisabledReason: editable ? null : editDisabledReason,
    createDisabledReason: !editable
      ? (editDisabledReason ?? 'Drawing edits are unavailable.')
      : geometryPending
        ? 'Waiting for the model to finish updating.'
        : null
  };
  /** Draw's compact tray, in the compact sheet's tray slot. */
  const compactTray = (
    content: CompactDrawSheet | null,
    running: CompactDrawRun | null
  ) => {
    const host = compactHost?.host;
    if (!host) return null;
    return createPortal(
      <CompactTrayContext.Provider value={host.tray}>
        <Suspense fallback={null}>
          <LazyCompactDrawTray
            sheets={compactSheets}
            sheet={content}
            run={running}
          />
        </Suspense>
      </CompactTrayContext.Provider>,
      host.element
    );
  };

  // U12: each tool's status for the workspace's command bar, beside the
  // handler its rows run. Reported when a status changes, not every render.
  const toolStatus = (id: DrawingToolActionId): DrawingToolStatus => {
    const action = drawingToolAction(id);
    if (!action || !sheet)
      return { disabledReason: DRAWING_NO_SHEET_REASON, active: false };
    if (action.tool.kind === 'annotation') {
      const kind = action.tool.annotation;
      return {
        disabledReason: canUseTool(kind) ? null : toolDisabledReason(kind),
        active: tool?.kind === kind && !tool.repairId
      };
    }
    const view = action.tool.view;
    return view === 'section'
      ? {
          disabledReason: canSection ? null : sectionDisabledReason,
          active: sectionTool !== null
        }
      : view === 'detail'
        ? {
            disabledReason: canDetail ? null : detailDisabledReason,
            active: detailTool !== null
          }
        : {
            disabledReason: canAuxiliary ? null : auxiliaryDisabledReason,
            active: auxiliaryTool !== null
          };
  };
  const toolStatuses = Object.fromEntries(
    DRAWING_TOOL_ACTIONS.map((action) => [action.id, toolStatus(action.id)])
  ) as Record<DrawingToolActionId, DrawingToolStatus>;
  const toolStatusKey = JSON.stringify(toolStatuses);
  const runToolActionRef = useRef(runToolAction);
  runToolActionRef.current = runToolAction;
  const onToolBridgeRef = useRef(props.onToolBridge);
  onToolBridgeRef.current = props.onToolBridge;
  useEffect(() => {
    onToolBridgeRef.current?.({
      status: JSON.parse(toolStatusKey) as DrawingToolBridge['status'],
      run: (id) => runToolActionRef.current(id)
    });
  }, [toolStatusKey]);
  useEffect(() => () => onToolBridgeRef.current?.(null), []);
  const message = status ? statusMessage(status) : null;
  // Why the sheet cannot export as laid out: a mark runs off the paper, or
  // (#2110) an approximate section's note has no clear place by it.
  // Judged where things were last put down, as a view's place is: the notice
  // stands above the paper, and one that came or went under a dragged note
  // would resize the paper beneath the pointer.
  const offPaperNow =
    offPaperReason(composed?.offPaper) ??
    (composed && !composed.ghost ? sheetPrintNoteRefusal(composed.page) : null);
  const settledOffPaper = useRef(offPaperNow);
  if (!liveDrag && !liveAnnotationDrag) settledOffPaper.current = offPaperNow;
  const offPaper = settledOffPaper.current;
  // #2382: the model this sheet draws failed to rebuild. Without a kept
  // drawing of the earlier model, nothing on screen is the design.
  const sourceFailureReason = sourceRefusal(status?.kind !== 'ready');
  // #2463: the export alone reads the sheet as a substitution draws it;
  // Update and the sheet's status read it as it is.
  const exportFailureReason = substituting
    ? exportSourceRefusal(status?.kind !== 'ready')
    : sourceFailureReason;
  const failureBlocks =
    sharedExplodedRefusal !== null ||
    (exportFailureReason !== null && keptDrawing === null);
  // A view that cannot be drawn (a section the kernel cannot cut, a model
  // that cannot be meshed) says so by name: it will not finish drawing.
  const refusedView = sheet?.views.find(
    (view) => projections.get(view.viewId)?.state === 'error'
  );
  const refusedState = refusedView && projections.get(refusedView.viewId);
  const refusalReason =
    refusedView && refusedState?.state === 'error'
      ? `${viewLabel(refusedView)} cannot be drawn: ${refusedState.message}`
      : null;
  const viewsPending = sheet?.views.some(
    (view) => projections.get(view.viewId)?.state !== 'ready'
  );
  // #2805: the parts list or a balloon reads a part not built yet.
  const bomWaiting = bomTable?.checking === true && sheetListsParts(sheet);
  // #2855: nothing is checking those parts while the rows' chunk is not
  // loaded, so the export (one sheet or all) says so rather than wait.
  const bomStalled =
    bomWaiting && !keptDrawing ? (props.assemblyRowsStalled ?? null) : null;
  // A ready sheet whose parts list is stalled cannot export, whatever its
  // views or rows are still doing: the batch stops on it at once. Never a
  // pending model, which the batch waits for.
  const bomStops = bomStalled !== null && sheetReady;
  // #2840: a kept drawing held for its pinned parts waits on an Update; when
  // a failed feature or a deleted body withholds the Update, that is said
  // first, as what to do.
  const partRowReason = keptPartHeld
    ? (sourceFailureReason ??
      (status?.kind === 'missing' ? message : null) ??
      KEPT_PINNED_PART_REASON)
    : (partRowMismatches[0]?.reason ?? null);
  // #3000: the model this sheet waits for will not finish by itself.
  const modelStalled = geometryPending
    ? stalledFor(props.geometryStall, props.geometryLiveSequence ?? 0, document)
    : null;
  const exportReason = failureBlocks
    ? exportFailureReason
    : !sheetReady
      ? (modelStalled ?? message)
      : refusalReason
        ? refusalReason
        : partRowReason
          ? partRowReason
          : drawsWaiting
            ? WAITING_ROW_REASON
            : bomWaiting
              ? (bomStalled ?? BOM_WAITING_REASON)
              : viewsPending
                ? outdated
                  ? 'Update the sheet to draw every view, then export.'
                  : 'Drawing the views…'
                : brokenCount > 0
                  ? `${brokenCount === 1 ? 'An annotation has' : `${brokenCount} annotations have`} lost what ${brokenCount === 1 ? 'it measures' : 'they measure'}. Re-pick or delete ${brokenCount === 1 ? 'it' : 'them'} to export.`
                  : offPaper;

  const setExportStatus = useRef(props.onStatus);
  setExportStatus.current = props.onStatus;
  const exportPending =
    !failureBlocks &&
    !bomStops &&
    (status?.kind === 'pending' ||
      rowsBuilding ||
      (sheetReady &&
        !outdated &&
        !refusalReason &&
        !partRowReason &&
        !drawsWaiting &&
        viewsPending) ||
      // #2805: the part's row lands by itself, and the export with it.
      (sheetReady &&
        !refusalReason &&
        !partRowReason &&
        !drawsWaiting &&
        bomWaiting &&
        bomStalled === null));
  const pdfBatchFailure = !pdfBatch
    ? null
    : batchChanged
      ? 'The drawing changed during export. Export all sheets again.'
      : modelStalled && !sheetReady
        ? `${sheet?.name ?? 'Drawing sheet'}: ${modelStalled}`
        : exportReason && !exportPending
          ? `${sheet?.name ?? 'Drawing sheet'}: ${exportReason}`
          : null;
  const batchPage =
    pdfBatch && !exportPending && exportReason === null && !composed?.ghost
      ? page
      : null;
  const batchOutdated = keptDrawing !== null;
  /** The sheets the batch exports: its document's, whatever is now. */
  const batchTotal = pdfBatch?.document.drawings?.sheets.length ?? 0;
  /** The batch step already taken: each step settles once. */
  const batchStepped = useRef<typeof pdfBatch>(null);
  // #2855: after every commit, not on a change of what it reads. The sheet
  // is read in render from caches a worker's answer fills, so a render that
  // React then bails out of (a state set to what it was) can take in the
  // sheet's settling without running an effect; a later commit with the same
  // reading would never step the batch, which then waits for ever.
  // `batchStepped` keeps it to one step per batch state.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Counted against the batch's own sheets: a sheet removed mid-export
    // leaves the batch short of them, and changed (`pdfBatchFailure`).
    if (!pdfBatch || pdfBatch.pages.length >= batchTotal) return;
    if (batchStepped.current === pdfBatch) return;
    if (pdfBatchFailure) {
      batchStepped.current = pdfBatch;
      setPdfBatch(null);
      setExportStatus.current(pdfBatchFailure);
    } else if (batchPage) {
      batchStepped.current = pdfBatch;
      setPdfBatch({
        ...pdfBatch,
        pages: [...pdfBatch.pages, batchPage],
        includesOutdated: pdfBatch.includesOutdated || batchOutdated
      });
    }
  });

  const loadReferenceImage = useRef(props.loadReferenceImage);
  loadReferenceImage.current = props.loadReferenceImage;
  useEffect(() => {
    if (
      !pdfBatch ||
      pdfBatch.pages.length !== pdfBatch.document.drawings?.sheets.length
    )
      return;
    if (batchChanged) {
      setPdfBatch(null);
      setExportStatus.current(
        'The drawing changed during export. Export all sheets again.'
      );
      return;
    }
    let cancelled = false;
    const save = async () => {
      try {
        const images = pdfBatch.pages.flatMap((page) => page.images ?? []);
        const pictures = await loadPagePictures(
          images,
          loadReferenceImage.current,
          pictureJpegBytes
        );
        if (cancelled) return;
        if (images.length > 0 && !pictures)
          throw new SheetPictureUnavailableError();
        const batchName = shownProjectName(pdfBatch.document.name);
        const name = drawingExportFileName(batchName, 'all-sheets', 'pdf');
        const bytes = sheetPagesToPdf(
          pdfBatch.pages,
          batchName,
          pictures ?? undefined
        );
        const saved = await saveCadBinaryFile(
          name,
          'pdf',
          bytes as Uint8Array<ArrayBuffer>
        );
        if (cancelled) return;
        setExportStatus.current(
          saved
            ? `Exported ${pdfBatch.pages.length} sheets to ${name}.${pdfBatch.includesOutdated ? ' Includes drawings from an earlier model.' : ''}`
            : 'Drawing export cancelled.'
        );
      } catch (error) {
        if (!cancelled)
          setExportStatus.current(
            error instanceof Error ? error.message : 'Drawing export failed.'
          );
      } finally {
        if (!cancelled) setPdfBatch(null);
      }
    };
    void save();
    return () => {
      cancelled = true;
    };
  }, [pdfBatch, batchChanged]);

  if (pdfBatch) {
    const saving = pdfBatch.pages.length >= batchTotal;
    return (
      <section className="drawing-workspace" aria-label="Drawings">
        <div className="drawing-empty">
          <p role="status">
            {saving
              ? 'Saving drawing PDF…'
              : `Preparing sheet ${pdfBatch.pages.length + 1} of ${batchTotal}: ${sheet?.name ?? ''}`}
          </p>
          {!saving && (
            <button
              type="button"
              className="secondary"
              onClick={() => setPdfBatch(null)}
            >
              Cancel export
            </button>
          )}
        </div>
      </section>
    );
  }

  const historySteps =
    props.history && !compact ? (
      <div className="drawing-history" role="group" aria-label="Edit">
        <HistoryStepButtons
          {...props.history}
          className="drawing-zoom-button"
          size={14}
        />
      </div>
    ) : null;

  if (!sheet || !shownSheet || !page || !status) {
    return (
      <section
        ref={workspaceRef}
        className="drawing-workspace"
        aria-label="Drawings"
      >
        {compactTray(null, null)}
        {/* Deleting the last sheet lands here; its Undo stays on screen. */}
        {historySteps}
        <div className={`drawing-empty${compact ? '' : ' is-paper'}`}>
          {compact ? (
            <PencilRuler
              className="drawing-empty-mark"
              size={40}
              aria-hidden="true"
            />
          ) : null}
          <h2>Drawings</h2>
          <p>Front, top, side and isometric views, ready for PDF or SVG.</p>
          {/* On the phone the tray's New sheet, in thumb reach, is the one
              way to start: a second button here asked the same twice. */}
          {compact ? null : (
            <button
              type="button"
              className="primary"
              onClick={createSheet}
              disabled={!editable || geometryPending}
              title={
                editDisabledReason ??
                (geometryPending
                  ? 'Waiting for the model to finish updating.'
                  : undefined)
              }
            >
              <Plus size={14} aria-hidden="true" /> New drawing sheet
            </button>
          )}
        </div>
      </section>
    );
  }

  const paper = drawingPaperMm(sheet.paper);
  const startPdfBatch = () => {
    setPdfBatch({ document, pages: [], includesOutdated: false });
  };
  // Not blocking: on the paper, but over the border or the title block.
  const layoutWarning = (() => {
    const names = sheet.views
      .filter((view) => {
        const issue = placements.get(view.viewId);
        return issue === 'past-border' || issue === 'over-title-block';
      })
      .map((view) => configuredViewLabel(view, configurationNames));
    const parts =
      names.length === 0
        ? []
        : [
            `${listNames(names)} ${names.length === 1 ? 'crosses' : 'cross'} the sheet border or the title block.`
          ];
    if (overlaps.length > 0)
      parts.push(
        `${overlaps.map(([a, b]) => `The ${configuredViewLabel(a, configurationNames)} and ${configuredViewLabel(b, configurationNames)} views overlap`).join('; ')}. Move them apart, or change a scale, before printing.`
      );
    return parts.length === 0 ? null : parts.join(' ');
  })();
  const zoom = sheetZoom ?? fitSheetZoom(paper);
  const zoomBy = (factor: number) =>
    setSheetZoom(zoomSheetAt(zoom, paper, zoom.zoom * factor));
  /**
   * Pans with this pointer, captured where it pressed: the canvas, or an
   * armed tool's surface over it (`panInstead`), whose release then still
   * reaches the tool.
   */
  const startPan = (event: ReactPointerEvent<Element>) => {
    panRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  // Capture phase, ahead of the views and annotations: a second finger turns
  // a touch into a pinch (and ends any drag the first one began), and the
  // middle button pans from anywhere on the sheet.
  const onCanvasPointerDownCapture = (
    event: ReactPointerEvent<SVGSVGElement>
  ) => {
    if (event.pointerType === 'touch') {
      const touches = touchesRef.current;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size >= 2) {
        panRef.current = null;
        pickTapRef.current = null;
        viewTapRef.current = null;
        setDrag(null);
        setAnnotationDrag(null);
        // A section line or detail circle being dragged out is dropped, so
        // the pinch's first finger does not draw one.
        setSectionTool((current) =>
          current?.drag ? { drag: null, line: null, pointer: null } : current
        );
        setDetailTool((current) =>
          current?.drag ? { drag: null, region: null, pointer: null } : current
        );
        event.stopPropagation();
        return;
      }
    }
    if (event.button === 1) {
      event.preventDefault();
      event.stopPropagation();
      startPan(event);
    }
  };
  const onCanvasPointerMoveCapture = (
    event: ReactPointerEvent<SVGSVGElement>
  ) => {
    const touches = touchesRef.current;
    const tap = pickTapRef.current;
    if (
      tap?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - tap.clientX, event.clientY - tap.clientY) >
        PICK_TAP_SLOP_PX
    )
      pickTapRef.current = null;
    const viewTap = viewTapRef.current;
    if (
      viewTap?.pointerId === event.pointerId &&
      Math.hypot(
        event.clientX - viewTap.clientX,
        event.clientY - viewTap.clientY
      ) > PICK_TAP_SLOP_PX
    )
      viewTapRef.current = null;
    if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
      if (touches.size === 2) {
        const measure = () => {
          const [a, b] = [...touches.values()] as [
            { x: number; y: number },
            { x: number; y: number }
          ];
          return {
            mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
            distance: Math.hypot(a.x - b.x, a.y - b.y)
          };
        };
        const before = measure();
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const after = measure();
        const rect = canvasRect();
        const current = zoomRef.current;
        if (rect && current && before.distance > 0)
          setSheetZoom(
            panSheet(
              zoomSheetAt(
                current,
                paper,
                (current.zoom * after.distance) / before.distance,
                rect,
                before.mid
              ),
              paper,
              rect,
              after.mid.x - before.mid.x,
              after.mid.y - before.mid.y
            )
          );
        event.stopPropagation();
        return;
      }
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    const pan = panRef.current;
    if (pan?.pointerId !== event.pointerId) return;
    const rect = canvasRect();
    const current = zoomRef.current;
    if (rect && current)
      setSheetZoom(
        panSheet(
          current,
          paper,
          rect,
          event.clientX - pan.x,
          event.clientY - pan.y
        )
      );
    panRef.current = { ...pan, x: event.clientX, y: event.clientY };
    event.stopPropagation();
  };
  const onCanvasPointerEnd = (event: ReactPointerEvent<SVGSVGElement>) => {
    touchesRef.current.delete(event.pointerId);
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
  };
  const scaleOptions = DRAWING_SCALE_PRESETS.some(
    (scale) => formatDrawingScale(scale) === formatDrawingScale(sheet.scale)
  )
    ? DRAWING_SCALE_PRESETS
    : [...DRAWING_SCALE_PRESETS, sheet.scale];
  const block = titleBlockBox(sheet);
  // Auto-dimension's proposal, laid out by the same rule the page uses.
  const autoLayer = shownAutoPlan
    ? composeSheetAnnotations(
        { ...shownSheet, annotations: shownAutoPlan.annotations },
        drawnViews,
        resolveSheetAnnotations(
          { ...shownSheet, annotations: shownAutoPlan.annotations },
          drawBodies,
          document.units,
          holeCallouts
        ),
        document.units
      )
    : null;
  // While a finished tool waits for its placement, the annotation follows
  // the pointer, laid out by the same rule the page uses.
  const preview = (() => {
    if (!tool || !pickedEnough(tool) || tool.repairId || !hover) return null;
    const view = tool.viewId
      ? shownSheet.views.find((entry) => entry.viewId === tool.viewId)
      : undefined;
    const placementMm = view
      ? {
          x: hover.point[0] - view.centerMm.x,
          y: hover.point[1] - view.centerMm.y
        }
      : { x: hover.point[0], y: hover.point[1] };
    // The same defaults the placement commits, so the preview shows it.
    const draft = draftAnnotation(
      tool,
      'dann_preview' as DrawingAnnotationId,
      placementMm,
      undefined,
      undefined,
      toleranceDefaults()
    );
    if (!draft) return null;
    return previewAnnotationLayer(
      shownSheet,
      draft,
      drawnViews,
      drawBodies,
      document.units,
      datumLetters,
      resolutions
    );
  })();

  const deselect = () => {
    setSelectedViewId(null);
    setSelectedAnnotationId(null);
  };
  const toggleDarkPaper = () => {
    const next = !darkPaper;
    setDarkPaper(next);
    writeDarkPaper(next);
  };
  // Editor-only view names keep about 11 px on screen at any paper or zoom.
  const pxPerMm = canvasPx ? sheetPxPerMm(zoom, paper, canvasPx) : 0;
  const labelSizeMm = pxPerMm > 0 ? 11 / pxPerMm : 3.2;
  const ghost = composed?.ghost === true;
  const progress =
    status.kind === 'pending' && props.rebuildProgress
      ? props.rebuildProgress
      : null;
  const viewsOffPaper = [...placements.values()].some(
    (issue) => issue === 'off-page' || issue === 'partly-off-page'
  );
  // Not blocking export by itself, so never a live status: the sheet's
  // status chip and the export refusal stay the only ones.
  const syncLabel =
    status.kind !== 'ready' || sourceFailureReason !== null
      ? null
      : // #2840: a view drawn from a build that waits on a font or a source
        // is drawn again once one lands, whatever else holds the export.
        drawsWaiting ||
          exportReason === 'Drawing the views…' ||
          exportReason === WAITING_ROW_REASON
        ? 'Drawing the views…'
        : viewsOffPaper
          ? 'Views off the paper'
          : UP_TO_DATE;
  // #2382: an Update would mark the drawing of a failed feature's input
  // current, so none is offered until the feature builds.
  const canUpdate =
    (status.kind === 'stale' || status.kind === 'replaced') &&
    sourceFailureReason === null;
  const updateNow = () => {
    if (!canUpdate) return;
    updateSheet({
      source: { fingerprint: withoutActiveDraw(status.fingerprint) },
      ...(status.kind === 'replaced'
        ? { bodyReplacements: status.replacements }
        : {})
    });
  };
  commitUpdate.current = updateNow;
  const onUpdateSheet = () => {
    if (!canUpdate || checkingRows) return;
    // #2382: a view on another configuration row draws that row's own
    // build, which is not made until the sheet is updated. It is made
    // first, so a row whose feature fails is refused here instead of
    // becoming what the sheet is fenced to.
    if (hasRowBodies && !rowsSettled) {
      if (!editable) {
        refuse(editDisabledReason ?? 'Drawing edits are unavailable.');
        return;
      }
      setRowCheck({ sheetId: sheet.sheetId, fingerprint: status.fingerprint });
      return;
    }
    updateNow();
  };
  const updateDisabledReason = !editable
    ? (editDisabledReason ?? 'Drawing edits are unavailable.')
    : checkingRows
      ? 'Building the configurations this sheet draws…'
      : null;
  /** Each export button's title: why it is refused, or what it writes. */
  const exportTitle = (format: 'pdf' | 'svg' | 'dxf') =>
    exportReason ??
    (outdated ? OUTDATED_EXPORT_TITLES[format] : EXPORT_TITLES[format]);
  /** An export now writes the drawing of an earlier model: say so. */
  const outdatedExportWarning =
    outdated && exportReason === null
      ? `${sourceFailureReason ?? message ?? ''} Export uses the sheet as last drawn.`.trim()
      : null;
  // #2382: with the Update withheld for a failed feature, its chip (which
  // says the model changed) is not shown either, and the exports stay on
  // for the kept drawing: the reason is said where a refusal would be, as
  // the compact Export page says it.
  const heldUpdateNotice =
    outdated && sourceFailureReason !== null && !failureBlocks
      ? (outdatedExportWarning ?? sourceFailureReason)
      : null;
  /** #2463: offers the views a row that cannot be built would refuse. */
  const offerSubstitution = () =>
    setRowOffer({
      format: 'Drawing',
      refusal: exportReason ?? '',
      parts: substitutable,
      confirm: () =>
        setRowSubstitute({
          sheetId: sheet.sheetId,
          document,
          parts: substitutable
        })
    });
  /** #2463: the substitution chosen for the next export, said. */
  const substitutingSaid = substituting
    ? `The next export draws ${substituting.parts
        .map((part) => part.componentName)
        .join(', ')} using the active configuration “${
        substituting.parts[0]!.activeRowName
      }”, as the note on the sheet records.`
    : null;
  const exportBlocked =
    failureBlocks ||
    ((!message || keptDrawing !== null) &&
      (brokenCount > 0 ||
        (exportReason !== null &&
          (exportReason === offPaper ||
            exportReason === refusalReason ||
            exportReason === partRowReason))));
  const selection: 'annotation' | 'view' | null = selectedAnnotation
    ? 'annotation'
    : selectedView
      ? 'view'
      : null;

  // The properties panel's sections, by name: the regular workspace's
  // aside shows them together; the compact sheet (U12 slice 9) spreads
  // them over its Annotate, Views and Properties pages.
  const annotationProperties =
    selection === 'annotation' && selectedAnnotation ? (
      <AnnotationProperties
        selected={selectedAnnotation}
        ready={sheetReady}
        canRepick={canAnnotate}
        editable={editable}
        numberFormat={sheetNumberFormat(sheet, document.units)}
        resolutions={resolutions}
        pictures={pictures}
        onTool={chooseTool}
        onDeselect={deselect}
        datumLetters={datumLetters}
        onUpdate={updateAnnotation}
        onDelete={deleteAnnotation}
      />
    ) : null;
  // I03: model lengths (a section's cut and steps, a detail's radius) are
  // shown and typed in the display unit, as File > Units says; paper
  // positions stay in sheet millimetres.
  const lengthUnitLabel = displayLengthName(shownUnits);
  const lengthField = modelLengthFieldProps(document.units, shownUnits);
  // A value still typed in a view's field as it goes (a click on another
  // view on the canvas) commits only while the document still holds that
  // view and is the one it was typed against: an undo or a redo that took
  // the view (or the field) away drops it, never commits it.
  const typedAgainst = document;
  const viewStillHere = (viewId: DrawingViewId) => () => {
    const current = documentRef.current;
    return (
      current === typedAgainst &&
      (current.drawings?.sheets ?? []).some(
        (entry) =>
          entry.sheetId === sheet?.sheetId &&
          entry.views.some((view) => view.viewId === viewId)
      )
    );
  };
  const viewProperties =
    selection === 'view' && selectedView ? (
      // Keyed by the view: a value typed for one view commits to it even
      // when a click on the canvas selects another first.
      <div
        key={`${sheet.sheetId}:${selectedView.viewId}`}
        className="drawing-panel-section is-selection"
      >
        <SelectionHeading
          title={`${viewLabel(selectedView)} view`}
          onDeselect={deselect}
        />
        <div className="drawing-field-row">
          <DrawingNumberField
            label="Center X (mm)"
            value={selectedView.centerMm.x}
            disabled={!editable}
            canCommitOnLeave={viewStillHere(selectedView.viewId)}
            onCommit={(x) =>
              moveView(selectedView.viewId, {
                ...selectedView.centerMm,
                x
              })
            }
          />
          <DrawingNumberField
            label="Center Y (mm)"
            value={selectedView.centerMm.y}
            disabled={!editable}
            canCommitOnLeave={viewStillHere(selectedView.viewId)}
            onCommit={(y) =>
              moveView(selectedView.viewId, {
                ...selectedView.centerMm,
                y
              })
            }
          />
        </div>
        {!selectedView.detail && (
          <ViewScaleField
            label="View scale"
            scale={selectedView.scale}
            inherited={sheet.scale}
            disabled={!editable}
            onCommit={(scale) =>
              run(
                commandFactories.updateDrawingView(
                  {
                    sheetId: sheet.sheetId,
                    viewId: selectedView.viewId,
                    scale
                  },
                  'Scale drawing view'
                )
              )
            }
          />
        )}
        {selectedView.section &&
          (() => {
            const section = selectedView.section;
            const source = sheet.views.find(
              (view) => view.viewId === section.sourceViewId
            );
            // The plane's world coordinate on the axis it is normal to.
            const normal = drawingSectionPlane({
              ...selectedView,
              section
            }).normal;
            const axis =
              Math.abs(normal.x) === 1
                ? 'x'
                : Math.abs(normal.y) === 1
                  ? 'y'
                  : 'z';
            // D03 (v91): a free section's plane is inclined: its offset
            // is along its own normal, from the model origin.
            const free = section.frame !== undefined;
            const sign = free ? 1 : normal[axis];
            const drawn = projections.get(selectedView.viewId);
            const approximate =
              drawn?.state === 'ready'
                ? drawn.projection.sectionApproximate
                : undefined;
            return (
              <>
                <DrawingNumberField
                  label={
                    free
                      ? `Plane offset (${lengthUnitLabel})`
                      : `Cut at ${axis.toUpperCase()} (${lengthUnitLabel})`
                  }
                  value={section.depth * sign}
                  disabled={!editable}
                  {...lengthField}
                  canCommitOnLeave={viewStillHere(selectedView.viewId)}
                  onCommit={(value) =>
                    run(
                      commandFactories.updateDrawingView(
                        {
                          sheetId: sheet.sheetId,
                          viewId: selectedView.viewId,
                          sectionDepth: value * sign
                        },
                        'Move section plane'
                      )
                    )
                  }
                />
                {!free && source && (
                  <SectionStepFields
                    steps={section.steps ?? []}
                    firstDepth={section.depth}
                    sign={sign}
                    axisLabel={axis.toUpperCase()}
                    unitLabel={lengthUnitLabel}
                    field={lengthField}
                    storedDecimals={MODEL_LENGTH_FIELD[document.units].placed}
                    bounds={
                      projections.get(source.viewId)?.state === 'ready'
                        ? (sectionStepRange(
                            source,
                            selectedView,
                            projections.get(source.viewId)
                          ) ?? null)
                        : null
                    }
                    editable={editable}
                    canCommitOnLeave={viewStillHere(selectedView.viewId)}
                    onCommit={(steps) =>
                      run(
                        commandFactories.updateDrawingView(
                          {
                            sheetId: sheet.sheetId,
                            viewId: selectedView.viewId,
                            sectionSteps: steps
                          },
                          steps.length > 0
                            ? 'Edit section steps'
                            : 'Remove section steps'
                        )
                      )
                    }
                  />
                )}
                <p className="drawing-hint">
                  Cut from the{' '}
                  {source
                    ? DRAWING_VIEW_LABELS[source.orientation].toLowerCase()
                    : 'source'}{' '}
                  view along its line {section.label}-{section.label}
                  {free
                    ? ', at an angle: it is placed freely.'
                    : ': it stays aligned with it.'}
                  {drawn?.state === 'ready' ? ' Cut faces are hatched.' : ''}
                </p>
                {/* #2107: what the cut is, from the section's own drawing:
                    nothing is said to be exact before, or without, one. */}
                {drawn?.state === 'error' ? (
                  <p className="drawing-hint" role="note">
                    Section not drawn: {drawn.message}
                  </p>
                ) : drawn?.state !== 'ready' ? (
                  <p className="drawing-hint">
                    The cut is still being computed.
                  </p>
                ) : approximate ? (
                  <p className="drawing-hint" role="note">
                    Approximate cut from the mesh. {approximate} Its cut edges
                    can&apos;t be dimensioned.
                  </p>
                ) : (
                  <p className="drawing-hint">
                    Exact cut. Hidden lines are approximate.
                  </p>
                )}
              </>
            );
          })()}
        {selectedView.detail &&
          (() => {
            const detail = selectedView.detail;
            const source = sheet.views.find(
              (view) => view.viewId === detail.sourceViewId
            );
            const update = (
              patch: Partial<Pick<DrawingDetail, 'radius' | 'scale'>>,
              label: string
            ) =>
              run(
                commandFactories.updateDrawingView(
                  {
                    sheetId: sheet.sheetId,
                    viewId: selectedView.viewId,
                    detail: patch
                  },
                  label
                )
              );
            return (
              <>
                <ViewScaleField
                  label="Detail scale"
                  scale={detail.scale}
                  disabled={!editable}
                  onCommit={(scale) => {
                    if (scale) update({ scale }, 'Scale detail');
                  }}
                />
                <DrawingNumberField
                  label={`Circle radius (${lengthUnitLabel})`}
                  value={detail.radius}
                  disabled={!editable}
                  {...lengthField}
                  canCommitOnLeave={viewStillHere(selectedView.viewId)}
                  onCommit={(value) =>
                    value > 0 && update({ radius: value }, 'Resize detail')
                  }
                />
                <p className="drawing-hint">
                  The part of the{' '}
                  {source ? viewLabel(source).toLowerCase() : 'source'} view
                  inside circle {detail.label}, at its own scale.
                </p>
                <MoreText>
                  The detail view moves freely; its circle stays on the source
                  view.
                </MoreText>
              </>
            );
          })()}
        {selectedView.parentViewId && (
          <p className="drawing-hint">
            Projected from the{' '}
            {DRAWING_VIEW_LABELS[
              sheet.views.find(
                (view) => view.viewId === selectedView.parentViewId
              )!.orientation
            ].toLowerCase()}{' '}
            view: it stays aligned with it.
          </p>
        )}
        {selectedView.customFrame &&
          (() => {
            // D01 (v171): a custom view's direction, as angles; each edit
            // stores the whole frame again, one undo step.
            const angles = drawingCustomViewAngles(selectedView.customFrame);
            const turn = (customFrame: DrawingCustomFrame | null) => {
              if (!customFrame) {
                refuse(
                  'The 3D view has no camera direction to read yet. Turn the model in Build, then try again.'
                );
                return;
              }
              run(
                commandFactories.updateDrawingView(
                  {
                    sheetId: sheet.sheetId,
                    viewId: selectedView.viewId,
                    customFrame
                  },
                  'Turn custom view'
                )
              );
            };
            const field = (
              key: 'azimuth' | 'elevation' | 'roll',
              label: string
            ) => (
              <DrawingNumberField
                key={key}
                label={label}
                value={angles[key]}
                disabled={!editable}
                decimals={3}
                trim
                step={1}
                canCommitOnLeave={viewStillHere(selectedView.viewId)}
                onCommit={(value) => {
                  const next = parseCustomViewAngles({
                    ...angles,
                    [key]: value
                  });
                  if (typeof next === 'string') props.onStatus(next);
                  else turn(drawingCustomFrameFromAngles(next));
                }}
              />
            );
            return (
              <>
                <div className="drawing-field-row">
                  {field('azimuth', 'Azimuth (°)')}
                  {field('elevation', 'Elevation (°)')}
                  {field('roll', 'Roll (°)')}
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={!editable}
                  onClick={() => turn(readCameraFrame())}
                >
                  <Camera size={13} aria-hidden="true" /> Match 3D view
                </button>
                <p className="drawing-hint">
                  Lengths are true only parallel to this view.
                </p>
                <MoreText summary="Details">
                  Azimuth turns from the front toward the right side; elevation
                  looks down from above.
                </MoreText>
              </>
            );
          })()}
        <label className="drawing-check">
          <input
            type="checkbox"
            checked={selectedView.hiddenLines}
            disabled={!editable}
            onChange={(event) =>
              run(
                commandFactories.updateDrawingView({
                  sheetId: sheet.sheetId,
                  viewId: selectedView.viewId,
                  hiddenLines: event.target.checked
                })
              )
            }
          />
          Hidden lines
        </label>
        {((document.assembly?.components.length ?? 0) > 0 ||
          selectedView.exploded) &&
          !selectedView.section &&
          !selectedView.detail &&
          !selectedView.auxiliary &&
          (selectedView.parentViewId ? (
            selectedView.exploded && (
              <p className="drawing-hint">Drawn exploded with its base view.</p>
            )
          ) : (
            <>
              <label className="drawing-check">
                <input
                  type="checkbox"
                  checked={selectedView.exploded === true}
                  disabled={
                    !editable || selectedView.configurationId !== undefined
                  }
                  onChange={(event) =>
                    toggleExploded(selectedView, event.target.checked)
                  }
                />
                Exploded
              </label>
              <p className="drawing-hint">
                {selectedView.configurationId !== undefined
                  ? 'An exploded view draws the active configuration.'
                  : 'Parts drawn as exploded in Assemble. Notes and balloons only.'}
              </p>
            </>
          ))}
        {document.configurations &&
          (selectedView.parentViewId ||
          selectedView.section ||
          selectedView.detail ||
          selectedView.auxiliary ? (
            <p className="drawing-hint">
              Draws its source view’s configuration.
            </p>
          ) : (
            <label className="drawing-field">
              <span>Configuration</span>
              <select
                value={selectedView.configurationId ?? ''}
                disabled={!editable}
                onChange={(event) =>
                  pinView(selectedView, event.target.value || null)
                }
              >
                <option value="">{`Active (${
                  document.configurations.rows.find(
                    (row) => row.id === document.configurations!.activeRowId
                  )?.name ?? 'none'
                })`}</option>
                {document.configurations.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        {(() => {
          // #2840: the view draws a part as the assembly does not show it.
          const mismatch = partRowMismatches.find(
            (entry) => entry.view.viewId === selectedView.viewId
          );
          return mismatch ? (
            <>
              <p className="drawing-hint drawing-row-mismatch" role="note">
                {mismatch.reason}
              </p>
              {mismatch.offer && (
                <button
                  type="button"
                  className="secondary drawing-row-offer"
                  disabled={!editable}
                  title={editDisabledReason ?? undefined}
                  onClick={() => drawInPartRow(mismatch)}
                >
                  {`Draw this view in ${mismatch.offer.rowName}`}
                </button>
              )}
            </>
          ) : null;
        })()}
        {(() => {
          // F06 (#2463): a view on another configuration row weighs that
          // row's own build, or says why it has none.
          // #2463: as the row names it, never as a substitution draws it.
          const rowKey = projectionViewCacheKey(
            keySheets
              .get(sheet.sheetId)
              ?.views.find((view) => view.viewId === selectedView.viewId) ??
              selectedView
          );
          return rowKey && props.requestDrawRow ? (
            <RowMassReadout
              document={document}
              rowKey={rowKey}
              bodyIds={selectedView.bodyIds}
              entry={drawRows.get(rowKey)}
              // #2463: the sheet shows a drawing of an earlier model (or
              // none): the model's row now is not what it shows, so nothing
              // is weighed until the sheet is Updated.
              outOfDate={status?.kind !== 'ready'}
            />
          ) : null;
        })()}
        <fieldset className="drawing-bodies">
          <legend>Bodies</legend>
          {[
            ...liveBodies,
            // Bodies the view still names but the model no longer
            // has: listed so they can be unticked, which is how a
            // sheet blocked on a deleted body is repaired.
            ...selectedView.bodyIds.filter((id) => !liveBodies.includes(id))
          ].map((id) => (
            <label key={id} className="drawing-check">
              <input
                type="checkbox"
                checked={selectedView.bodyIds.includes(id)}
                disabled={
                  !editable ||
                  // A detail or auxiliary view draws its source's bodies.
                  selectedView.detail !== undefined ||
                  selectedView.auxiliary !== undefined ||
                  // Not offered for removal until the rebuild says
                  // whether it is really gone.
                  (geometryPending && !liveBodies.includes(id)) ||
                  (selectedView.bodyIds.length === 1 &&
                    selectedView.bodyIds[0] === id)
                }
                onChange={(event) =>
                  run(
                    commandFactories.updateDrawingView({
                      sheetId: sheet.sheetId,
                      viewId: selectedView.viewId,
                      bodyIds: event.target.checked
                        ? [...selectedView.bodyIds, id]
                        : selectedView.bodyIds.filter((entry) => entry !== id)
                    })
                  )
                }
              />
              {liveBodies.includes(id)
                ? (bodies[id]?.name ?? id)
                : geometryPending
                  ? `${bodies[id]?.name ?? 'Body'} (updating…)`
                  : `${bodies[id]?.name ?? 'Deleted body'} (no longer in the model)`}
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          className="secondary"
          disabled={!editable}
          onClick={() => deleteView(selectedView.viewId)}
        >
          <Trash2 size={13} aria-hidden="true" /> Delete view
        </button>
      </div>
    ) : null;
  const sheetProperties = (
    <div className="drawing-panel-section">
      <h3>Sheet</h3>
      <TextField
        label="Name"
        value={sheet.name}
        disabled={!editable}
        onCommit={(name) =>
          name.trim() &&
          updateSheet({ name }, `Rename drawing to ${name.trim()}`)
        }
      />
      <div className="drawing-field-row">
        <label className="drawing-field">
          <span>Paper</span>
          <select
            value={sheet.paper.size}
            disabled={!editable}
            onChange={(event) =>
              changePaper({
                ...sheet.paper,
                size: event.target.value as DrawingPaperSize
              })
            }
          >
            {PAPER_SIZES.map((size) => (
              <option key={size} value={size}>
                {DRAWING_PAPER_LABELS[size]}
              </option>
            ))}
          </select>
        </label>
        <label className="drawing-field">
          <span>Orientation</span>
          <select
            value={sheet.paper.orientation}
            disabled={!editable}
            onChange={(event) =>
              changePaper({
                ...sheet.paper,
                orientation: event.target
                  .value as DrawingSheet['paper']['orientation']
              })
            }
          >
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </select>
        </label>
      </div>
      <div className="drawing-field-row">
        <label className="drawing-field">
          <span>Scale</span>
          <select
            value={formatDrawingScale(sheet.scale)}
            disabled={!editable}
            onChange={(event) => {
              const scale = scaleOptions.find(
                (option) => formatDrawingScale(option) === event.target.value
              );
              if (scale) updateSheet({ scale });
            }}
          >
            {scaleOptions.map((scale) => (
              <option
                key={formatDrawingScale(scale)}
                value={formatDrawingScale(scale)}
              >
                {formatDrawingScale(scale)}
              </option>
            ))}
          </select>
        </label>
        <label className="drawing-field">
          <span>Projection</span>
          <select
            value={sheet.projectionAngle}
            disabled={!editable}
            onChange={(event) =>
              updateSheet({
                projectionAngle: event.target
                  .value as DrawingSheet['projectionAngle']
              })
            }
          >
            <option value="first">First angle</option>
            <option value="third">Third angle</option>
          </select>
        </label>
      </div>
    </div>
  );
  const viewsSection = (
    <div className="drawing-panel-section">
      <h3 data-views-heading="" tabIndex={-1}>
        Views · {sheet.views.length}
      </h3>
      <SheetBodies
        key={sheet.sheetId}
        names={sheetBodyIds(sheet).map(
          (id) =>
            bodies[id]?.name ??
            Object.values(document.nodes).find(
              (node) => node.kind === 'body' && node.bodyId === id
            )?.name ??
            'Missing body'
        )}
      />
      {sheetBodyIds(sheet).some((id) => !props.defaultBodyIds.includes(id)) && (
        <p className="drawing-hint">
          This sheet keeps its own bodies. Select a view to change them.
        </p>
      )}
      {/* Every view, whether or not it is on the page: a view left off
          the paper (a smaller sheet, an old document) can still be
          picked here, then moved back or deleted. */}
      <div
        className="drawing-view-list"
        role="listbox"
        aria-label="Views on this sheet"
      >
        {sheet.views.map((view) => {
          // The view's whole footprint, not its centre: a view half off
          // the paper exports half a view.
          const issue = placements.get(view.viewId);
          return (
            <button
              key={view.viewId}
              type="button"
              role="option"
              aria-selected={view.viewId === selectedViewId}
              className={`drawing-sheet-item${view.viewId === selectedViewId ? ' active' : ''}`}
              onClick={() => {
                setSelectedViewId(view.viewId);
                setSelectedAnnotationId(null);
              }}
            >
              {configuredViewLabel(view, configurationNames)}
              {issue ? ` (${PLACEMENT_LABELS[issue]})` : ''}
            </button>
          );
        })}
      </div>
      {/* Off the paper is said once, over the sheet, where it blocks
          export. This one blocks nothing, so it is plain text, not a
          live status that would talk over the sheet's own banner. */}
      {!offPaper && layoutWarning && (
        <p className="drawing-field-warning">{layoutWarning}</p>
      )}
      {!selectedView && (
        <p className="drawing-hint">
          {touchOnly
            ? 'Tap a view to edit it. Drag to move it.'
            : 'Select a view to edit it. Drag or use arrow keys (Shift: 10 mm).'}
        </p>
      )}
      <div className="drawing-field-row">
        <label className="drawing-field">
          <span>New view</span>
          <select
            value={addSelection}
            disabled={!editable}
            onChange={(event) =>
              setAddOrientation(event.target.value as AddViewChoice)
            }
          >
            {DRAWING_VIEW_ORIENTATIONS.map((orientation) => (
              <option key={orientation} value={orientation}>
                {DRAWING_VIEW_LABELS[orientation]}
              </option>
            ))}
            <option value={CUSTOM_FROM_CAMERA}>Custom: current 3D view</option>
            <option value={CUSTOM_FROM_ANGLES}>Custom: typed angles</option>
          </select>
        </label>
        <button
          type="button"
          className="secondary"
          disabled={!editable}
          onClick={addView}
        >
          <Plus size={13} aria-hidden="true" /> Add view
        </button>
      </div>
      {addCustom === CUSTOM_FROM_ANGLES && (
        <div className="drawing-field-row">
          <label className="drawing-field">
            <span>Azimuth (°)</span>
            <NumberInput
              value={addAngles.azimuth}
              disabled={!editable}
              onText={(azimuth) =>
                setAddAngles((current) => ({ ...current, azimuth }))
              }
            />
          </label>
          <label className="drawing-field">
            <span>Elevation (°)</span>
            <NumberInput
              min={-90}
              max={90}
              value={addAngles.elevation}
              disabled={!editable}
              onText={(elevation) =>
                setAddAngles((current) => ({ ...current, elevation }))
              }
            />
          </label>
        </div>
      )}
      {addCustom === CUSTOM_FROM_CAMERA && (
        <p className="drawing-hint">
          Looks the way the 3D view looks now. Turn the model in Build first.
        </p>
      )}
      <button
        type="button"
        className="secondary"
        disabled={!editable || sheet.views.length === 0}
        title={editDisabledReason ?? 'Re-fit the views above the title block'}
        onClick={() => fitViews()}
      >
        <Maximize size={13} aria-hidden="true" /> Fit views to sheet
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!editable || sheet.views.length === 0}
        title={
          editDisabledReason ??
          'Space the views evenly at the largest scale that fits'
        }
        onClick={() => fitViews(true)}
      >
        <Scaling size={13} aria-hidden="true" /> Auto scale
      </button>
    </div>
  );
  const annotationList = (
    <AnnotationList
      sheet={sheet}
      compact={compact}
      ready={sheetReady}
      selected={selectedAnnotation}
      resolutions={resolutions}
      onSelect={(annotationId) => {
        setSelectedAnnotationId(annotationId);
        setSelectedViewId(null);
        // In the compact sheet the list is on Annotate: its properties are
        // the Properties page.
        if (compact && annotationId) setPropertiesOpen(true);
      }}
    />
  );
  const dimensionCheck = (
    <DimensionCheck
      sheet={sheet}
      ready={sheetReady}
      audit={dimensionAudit}
      resolutions={resolutions}
      onSelect={(annotationId) => {
        setSelectedAnnotationId(annotationId);
        setSelectedViewId(null);
        if (compact && annotationId) setPropertiesOpen(true);
      }}
      autoDisabledReason={autoDisabledReason}
      autoPlan={shownAutoPlan}
      onAuto={startAutoDimension}
    />
  );
  const sheetFormat = (
    <SheetFormatFields
      format={sheet.format}
      documentUnits={document.units}
      editable={editable}
      onChange={(format) => {
        // v156: a change of the printed units first states the old ones on
        // every tolerance that states none, so each keeps its meaning and
        // prints converted (#2162, #2238).
        const before = sheetNumberFormat(sheet, document.units).units;
        const after = sheetNumberFormat(
          format ? { format } : {},
          document.units
        ).units;
        const annotations = sheet.annotations ?? [];
        const pinned = pinDrawingToleranceUnits(annotations, before);
        updateSheet(
          {
            format,
            ...(before !== after &&
            pinned.some(
              (annotation, index) => annotation !== annotations[index]
            )
              ? { pinToleranceUnits: before }
              : {})
          },
          'Change drawing properties'
        );
      }}
    />
  );
  const generalTolerances = (
    <div className="drawing-panel-section">
      <h3>General tolerances</h3>
      <button
        type="button"
        className="secondary"
        disabled={!canUseTool('general-tolerance')}
        title="Place a block stating ISO 2768 or per-decimal general tolerances (W)"
        onClick={() => chooseTool(startAnnotationTool('general-tolerance'))}
      >
        <Diff size={13} aria-hidden="true" /> Add general tolerances
      </button>
    </div>
  );
  const holeTable = (
    <div className="drawing-panel-section">
      <h3>Hole table</h3>
      <button
        type="button"
        className="secondary"
        disabled={!canUseTool('hole-table')}
        title="Table the holes a view looks down, tagged in the view (Y)"
        onClick={() => chooseTool(startAnnotationTool('hole-table'))}
      >
        <Table2 size={13} aria-hidden="true" /> Add hole table
      </button>
    </div>
  );
  const titleBlock = (
    <div className="drawing-panel-section">
      <h3>Title block</h3>
      <label className="drawing-field">
        <span>Layout</span>
        <select
          value={sheet.titleBlockLayout ?? ''}
          disabled={!editable}
          onChange={(event) =>
            updateSheet(
              {
                titleBlockLayout: event.target.value === 'shop' ? 'shop' : null
              },
              'Change title-block layout'
            )
          }
        >
          <option value="">Compact</option>
          <option value="shop">Shop</option>
        </select>
      </label>
      {sheet.titleBlockLayout === 'shop' && (
        <p className="drawing-hint">
          Adds material, finish, approvals, company and tolerance note.
        </p>
      )}
      {[
        ...TITLE_FIELDS,
        ...(sheet.titleBlockLayout === 'shop' ? SHOP_TITLE_FIELDS : [])
      ].map(({ key, label }) => (
        <TextField
          key={key}
          label={label}
          value={sheet.titleBlock[key] ?? ''}
          placeholder={
            key === 'title'
              ? projectName
              : key === 'date'
                ? autoDate
                : undefined
          }
          printed
          disabled={!editable}
          onCommit={(value) => updateSheet({ titleBlock: { [key]: value } })}
        />
      ))}
    </div>
  );
  const deleteSheetSection = (
    <div className="drawing-panel-section">
      <p className="drawing-hint">
        Curved outlines are approximate to the display tolerance.
      </p>
      <button
        type="button"
        className="secondary drawing-delete-sheet"
        disabled={!editable}
        onClick={() => deleteSheet(sheet.sheetId)}
      >
        <Trash2 size={13} aria-hidden="true" /> Delete sheet
      </button>
    </div>
  );

  // What the running view tool asks for next, on the stage or (compact) as
  // the tray's status.
  const auxiliaryHint = pointerWords(
    auxiliaryTool?.edge
      ? 'Move to the side to see the edge from, then click to place the view.'
      : 'Pick an inclined straight edge of a front, top or side view.'
  );
  const detailHint = pointerWords(
    detailTool?.region
      ? 'Move the detail into place, then click.'
      : 'Drag a circle on a view, out from its center.'
  );
  const sectionHint = pointerWords(
    sectionTool?.line
      ? sectionTool.line.axis === 'free'
        ? 'Click on a side of the line to place the section seen from there.'
        : 'Move the section view into place along its arrows, then click.'
      : 'Drag across a view to draw the section line; at an angle for a free section.'
  );
  // U12 slice 9: the compact tray's content. A running tool's row (its
  // step, Cancel and Done) stands in for the tray while it runs; Done keeps
  // what it placed and ends the tool, which otherwise waits for the next
  // dimension.
  const finishPlacement = () => {
    endTools();
    props.onStatus('Placement finished.', { immediate: true });
  };
  // Done keeps what the run placed, so it waits for the sheet to take
  // something: lit from the first step, it offered to finish nothing.
  const running = Boolean(tool || sectionTool || detailTool || auxiliaryTool);
  if (!running) runSheet.current = null;
  else runSheet.current ??= { sheet };
  const placed = running && runSheet.current?.sheet !== sheet;
  const viewRun = (
    label: string,
    icon: ReactNode,
    step: string,
    hint: string
  ): CompactDrawRun => ({
    label,
    icon,
    step,
    hint,
    onCancel: () => chooseTool(null),
    canFinish: placed,
    onDone: finishPlacement
  });
  const compactRun: CompactDrawRun | null = !compact
    ? null
    : shownAutoPlan
      ? {
          // The proposal is on the sheet: the page folds to show it, with
          // Cancel and Done (its Apply) in the row.
          label: 'Auto-dimension',
          icon: <Ruler size={22} aria-hidden="true" />,
          step:
            shownAutoPlan.annotations.length === 0
              ? 'Nothing to add'
              : `Adds ${shownAutoPlan.annotations.length}`,
          hint: autoDimensionCount(shownAutoPlan),
          onCancel: () => endAutoDimension(),
          canFinish: shownAutoPlan.annotations.length > 0,
          onDone: applyAutoDimension
        }
      : tool
        ? {
            label: ANNOTATION_TOOL_LABELS[tool.kind],
            icon: annotationToolIcon(tool.kind, 22),
            step: annotationToolStep(tool),
            hint: pointerWords(annotationToolHint(tool)),
            onCancel: () => chooseTool(null),
            canFinish: placed,
            onDone: finishPlacement
          }
        : sectionTool
          ? viewRun(
              'Section view',
              <SquareSplitVertical size={22} aria-hidden="true" />,
              viewToolStep('section', {
                picked: sectionTool.line !== null,
                freeSection: sectionTool.line?.axis === 'free'
              }),
              sectionHint
            )
          : detailTool
            ? viewRun(
                'Detail view',
                <ScanSearch size={22} aria-hidden="true" />,
                viewToolStep('detail', { picked: detailTool.region !== null }),
                detailHint
              )
            : auxiliaryTool
              ? viewRun(
                  'Auxiliary view',
                  <SquareArrowOutUpRight size={22} aria-hidden="true" />,
                  viewToolStep('auxiliary', {
                    picked: auxiliaryTool.edge !== null
                  }),
                  auxiliaryHint
                )
              : null;
  const compactSheet: CompactDrawSheet | null = !compact
    ? null
    : {
        annotate: {
          active: tool && !tool.repairId ? tool.kind : null,
          canUse: canUseTool,
          disabledReason: toolDisabledReason,
          onTool: (kind) => runToolAction(`drawing-${kind}`),
          check: dimensionCheck,
          list: annotationList
        },
        viewTools: {
          section: {
            active: sectionTool !== null,
            usable: canSection,
            disabledReason: sectionDisabledReason,
            onToggle: () => runToolAction('drawing-section-view')
          },
          detail: {
            active: detailTool !== null,
            usable: canDetail,
            disabledReason: detailDisabledReason,
            onToggle: () => runToolAction('drawing-detail-view')
          },
          auxiliary: {
            active: auxiliaryTool !== null,
            usable: canAuxiliary,
            disabledReason: auxiliaryDisabledReason,
            onToggle: () => runToolAction('drawing-auxiliary-view')
          }
        },
        views: viewsSection,
        selectedView: viewProperties,
        selectedViewId:
          selection === 'view' && selectedView ? selectedView.viewId : null,
        properties: annotationProperties ?? (
          <>
            {sheetProperties}
            {sheetFormat}
            {titleBlock}
          </>
        ),
        hasSelection: selection !== null,
        exports: {
          reason: exportReason,
          title: exportTitle,
          outdatedWarning: outdatedExportWarning,
          update: canUpdate
            ? {
                disabledReason: updateDisabledReason,
                onUpdate: onUpdateSheet
              }
            : null,
          onExport: (format) => void exportSheet(format),
          onExportAllPdf:
            sheets.length > 1 && !substituting ? startPdfBatch : undefined,
          broken: brokenCount,
          canDeleteBroken,
          onDeleteBroken: deleteBrokenAnnotations,
          onSubstitute:
            exportBlocked && substitutable.length > 0
              ? offerSubstitution
              : null,
          substituting: substituting ? substitutingSaid : null
        },
        propertiesRequested: propertiesOpen,
        onPropertiesShown: () => setPropertiesOpen(false)
      };
  // The sheet's own controls on the compact stage: its zoom (pinch and pan
  // stay), dark paper, and the Update a changed model asks for.
  const compactCanvasControls = (
    <>
      {canUpdate ? (
        <button
          type="button"
          className="compact-draw-chip"
          aria-label="Update"
          disabled={updateDisabledReason !== null}
          title={
            updateDisabledReason ?? 'Redraw this sheet from the current model'
          }
          onClick={onUpdateSheet}
        >
          <RefreshCw size={18} aria-hidden="true" />
          <span aria-hidden="true">Update</span>
        </button>
      ) : status.kind === 'pending' ? (
        <span className="compact-draw-chip is-pending" role="status">
          <span className="compact-selection-dot" aria-hidden="true" />
          <span aria-hidden="true">Updating</span>
          <span className="visually-hidden">{message}</span>
        </span>
      ) : null}
      <div className="compact-draw-zoom" role="toolbar" aria-label="Sheet zoom">
        <button
          type="button"
          className="compact-float-button"
          aria-label="Zoom out"
          disabled={zoom.zoom <= 1}
          onClick={() => zoomBy(1 / SHEET_ZOOM_STEP)}
        >
          <ZoomOut size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compact-float-button"
          aria-label="Zoom in"
          disabled={zoom.zoom >= MAX_SHEET_ZOOM}
          onClick={() => zoomBy(SHEET_ZOOM_STEP)}
        >
          <ZoomIn size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compact-float-button"
          aria-label="Fit sheet"
          disabled={zoom.zoom <= 1}
          onClick={() => setSheetZoom(fitSheetZoom(paper))}
        >
          <Maximize size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compact-float-button"
          aria-label="Dark paper"
          aria-pressed={darkPaper}
          onClick={toggleDarkPaper}
        >
          {darkPaper ? (
            <Sun size={20} aria-hidden="true" />
          ) : (
            <Moon size={20} aria-hidden="true" />
          )}
        </button>
      </div>
    </>
  );

  const banner =
    status.kind === 'missing' ? (
      <div className="drawing-banner is-missing" role="status">
        <span>{message}</span>
      </div>
    ) : substituting && !compact ? (
      <div className="drawing-banner is-substituting" role="status">
        <span>{exportReason ?? substitutingSaid}</span>
        <button
          type="button"
          className="secondary"
          onClick={() => setRowSubstitute(null)}
        >
          Cancel
        </button>
      </div>
    ) : exportBlocked && !compact ? (
      <div className="drawing-banner is-blocked" role="status">
        <span>{exportReason}</span>
        {viewsOffPaper && (
          <button
            type="button"
            className="secondary"
            disabled={!editable}
            title={editDisabledReason ?? undefined}
            onClick={() => fitViews()}
          >
            Fit views
          </button>
        )}
        {exportReason === partRowReason && partRowMismatches[0]?.offer && (
          <button
            type="button"
            className="secondary"
            disabled={!editable}
            title={
              editDisabledReason ??
              'Sets the view’s Configuration, as its panel does. Views made from it follow.'
            }
            onClick={() => drawInPartRow(partRowMismatches[0]!)}
          >
            {`Draw this view in ${partRowMismatches[0].offer.rowName}`}
          </button>
        )}
        {substitutable.length > 0 && (
          <button
            type="button"
            className="secondary"
            onClick={offerSubstitution}
          >
            Export using the active configuration…
          </button>
        )}
        {brokenCount > 0 && (
          <button
            type="button"
            className="secondary"
            disabled={!canDeleteBroken}
            title={
              editDisabledReason ??
              'Delete all broken dimensions and notes on this sheet. Undo restores them together.'
            }
            onClick={deleteBrokenAnnotations}
          >
            <Trash2 size={13} aria-hidden="true" /> Delete all broken
          </button>
        )}
      </div>
    ) : heldUpdateNotice && !compact ? (
      <div className="drawing-banner is-blocked" role="status">
        <span>{heldUpdateNotice}</span>
      </div>
    ) : null;
  const stepHint = tool
    ? annotationToolHint(tool)
    : sectionTool
      ? sectionHint
      : detailTool
        ? detailHint
        : auxiliaryTool
          ? auxiliaryHint
          : null;

  return (
    <section
      ref={workspaceRef}
      className={`drawing-workspace${darkPaper ? ' is-dark-paper' : ''}${propertiesOpen && !compact ? ' is-properties-open' : ''}`}
      aria-label="Drawings"
    >
      {compact && compactTray(compactSheet, compactRun)}
      <div className="drawing-stage">
        {!compact && (
          <div className="drawing-stage-bar">
            <DrawingSheetTabs
              sheets={sheets}
              activeId={sheet.sheetId}
              onSelect={selectSheet}
              onCreate={createSheet}
              onRename={renameSheet}
              onDuplicate={duplicateSheet}
              onMove={moveSheet}
              onDelete={deleteSheet}
              editDisabledReason={editable ? null : editDisabledReason}
              createDisabled={!editable || geometryPending}
              createTitle={
                editDisabledReason ??
                (geometryPending
                  ? 'Waiting for the model to finish updating.'
                  : 'New sheet with the four standard views')
              }
            />
            <div className="drawing-stage-actions">
              <button
                type="button"
                className="secondary drawing-properties-toggle"
                aria-expanded={propertiesOpen}
                aria-controls="drawing-properties"
                onClick={() => {
                  if (!propertiesOpen && (tool || sectionTool)) {
                    chooseTool(null);
                    props.onStatus(
                      'Placement canceled. Drawing properties opened.',
                      { immediate: true }
                    );
                  } else {
                    props.onStatus(
                      propertiesOpen
                        ? 'Drawing properties closed.'
                        : 'Drawing properties opened.',
                      { immediate: true }
                    );
                  }
                  setPropertiesOpen((open) => !open);
                }}
              >
                {propertiesOpen ? 'Hide properties' : 'Properties'}
              </button>
              {syncLabel && (
                <span
                  className={`drawing-sync${viewsOffPaper ? ' is-warning' : ''}${syncLabel === UP_TO_DATE ? ' is-current' : ''}`}
                >
                  <span className="drawing-sync-dot" aria-hidden="true" />
                  {syncLabel}
                </span>
              )}
              {status.kind === 'pending' && (
                <span
                  className="drawing-sync is-pending"
                  role="status"
                  title={message ?? undefined}
                >
                  <span className="drawing-sync-dot" aria-hidden="true" />
                  {progress
                    ? `Rebuilding ${progress.name} (${progress.index} of ${progress.total})`
                    : 'Model updating…'}
                  {progress && progress.total > 0 && (
                    <span
                      className="drawing-progress"
                      role="progressbar"
                      aria-label="Model rebuild"
                      aria-valuemin={0}
                      aria-valuemax={progress.total}
                      aria-valuenow={progress.index}
                    >
                      <span
                        className="drawing-progress-fill"
                        style={{
                          width: `${Math.min(100, (100 * progress.index) / progress.total)}%`
                        }}
                      />
                    </span>
                  )}
                  {/* The whole sentence for assistive tech; the pill shows
                    its gist. */}
                  <span className="visually-hidden">
                    {progress
                      ? `. ${ghost ? 'Showing the last drawing until the views redraw.' : 'The views redraw when it finishes.'}`
                      : `. ${message}`}
                  </span>
                </span>
              )}
              {canUpdate && (
                <span
                  className="drawing-sync is-outdated"
                  role="status"
                  title={message ?? undefined}
                >
                  <span className="drawing-sync-dot" aria-hidden="true" />
                  {status.kind === 'replaced'
                    ? 'Bodies replaced'
                    : 'Model changed'}
                  <span className="visually-hidden">
                    {`. ${message}${keptDrawing ? ' Until then it shows the drawing of the earlier model.' : ''}`}
                  </span>
                  <button
                    type="button"
                    className="drawing-sync-update"
                    disabled={updateDisabledReason !== null}
                    title={
                      updateDisabledReason ??
                      'Redraw this sheet from the current model'
                    }
                    onClick={onUpdateSheet}
                  >
                    <RefreshCw size={12} aria-hidden="true" /> Update
                  </button>
                </span>
              )}
              {historySteps}
              {/* On a phone Export comes before the zoom, which a pinch does
                  there: in the row's own order, so the focus follows it. */}
              {inOrder(
                actionsScroll,
                <div
                  key="zoom"
                  className="drawing-zoom"
                  role="toolbar"
                  aria-label="Sheet zoom"
                >
                  <button
                    type="button"
                    className="drawing-zoom-button"
                    aria-label="Zoom out"
                    title="Zoom out (scroll wheel or pinch on the sheet)"
                    disabled={zoom.zoom <= 1}
                    onClick={() => zoomBy(1 / SHEET_ZOOM_STEP)}
                  >
                    <ZoomOut size={14} aria-hidden="true" />
                  </button>
                  {/* Plain text, not an <output>: that is a live "status", and the
                      sheet's status lines must stay the only ones. */}
                  <span className="drawing-zoom-level" title="Zoom level">
                    {Math.round(zoom.zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    className="drawing-zoom-button"
                    aria-label="Zoom in"
                    title="Zoom in (scroll wheel or pinch on the sheet)"
                    disabled={zoom.zoom >= MAX_SHEET_ZOOM}
                    onClick={() => zoomBy(SHEET_ZOOM_STEP)}
                  >
                    <ZoomIn size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="drawing-zoom-button"
                    aria-label="Fit sheet"
                    title="Show the whole sheet"
                    disabled={zoom.zoom <= 1}
                    onClick={() => setSheetZoom(fitSheetZoom(paper))}
                  >
                    <Maximize size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="drawing-zoom-button"
                    aria-label="Dark paper"
                    aria-pressed={darkPaper}
                    title={
                      darkPaper
                        ? 'Show the paper white. Exports are always white.'
                        : 'Show the paper dark. Exports stay white.'
                    }
                    onClick={toggleDarkPaper}
                  >
                    {darkPaper ? (
                      <Sun size={14} aria-hidden="true" />
                    ) : (
                      <Moon size={14} aria-hidden="true" />
                    )}
                  </button>
                </div>,
                <div key="export" className="drawing-export">
                  {/* Out of date, an export is of the earlier model: Update, or
                      the feature that holds it up, comes first. */}
                  <button
                    type="button"
                    className={outdated ? 'secondary' : 'primary'}
                    disabled={exportReason !== null}
                    title={exportTitle('pdf')}
                    onClick={() => void exportSheet('pdf')}
                  >
                    <FileDown size={13} aria-hidden="true" /> Export PDF
                  </button>
                  {sheets.length > 1 && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={substituting !== null}
                      title="Export every sheet in tab order as one PDF"
                      onClick={startPdfBatch}
                    >
                      Export all sheets PDF
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    aria-label="Export SVG"
                    disabled={exportReason !== null}
                    title={exportTitle('svg')}
                    onClick={() => void exportSheet('svg')}
                  >
                    SVG
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    aria-label="Export DXF"
                    disabled={exportReason !== null}
                    title={exportTitle('dxf')}
                    onClick={() => void exportSheet('dxf')}
                  >
                    DXF
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        {rowOffer && (
          <RowOverrideDialog
            offer={rowOffer}
            onClose={() => setRowOffer(null)}
          />
        )}
        <div className="drawing-canvas-area">
          {/* What stops the sheet, above the paper; then the step in hand,
              over its top edge. In one column, so neither covers the other. */}
          <div className="drawing-stage-notes">
            {banner}
            <div className="drawing-stage-step">
              {!compact && stepHint !== null && (
                <ToolHint onCancel={() => chooseTool(null)}>
                  {stepHint}
                </ToolHint>
              )}
              {!compact && shownAutoPlan && (
                <AutoDimensionHint
                  plan={shownAutoPlan}
                  onApply={applyAutoDimension}
                  onCancel={() => endAutoDimension()}
                />
              )}
            </div>
          </div>
          <svg
            ref={attachCanvas}
            className={`drawing-canvas${zoom.zoom > 1 ? ' is-zoomed' : ''}${ghost ? ' is-ghost' : ''}`}
            role="application"
            aria-label={`Sheet ${sheet.name}`}
            tabIndex={0}
            viewBox={sheetViewBox(zoom, paper)}
            preserveAspectRatio="xMidYMid meet"
            onKeyDown={onCanvasKeyDown}
            onPointerDownCapture={onCanvasPointerDownCapture}
            onPointerMoveCapture={onCanvasPointerMoveCapture}
            onPointerUpCapture={onCanvasPointerEnd}
            onPointerCancelCapture={onCanvasPointerEnd}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) deselect();
              // A zoomed sheet pans by dragging empty paper. An armed
              // section, detail or auxiliary tool's surface covers the
              // paper: a drag on a view draws its line or circle at any
              // zoom, and one off every view pans (`panInstead`). A pinch
              // still zooms, and the zoom buttons still work.
              const target = event.target as Element;
              if (
                event.button === 0 &&
                zoom.zoom > 1 &&
                !target.closest?.(
                  '.drawing-view-hit, .drawing-annotation-hit, .drawing-pick-surface, .drawing-section-surface'
                )
              )
                startPan(event);
            }}
          >
            <rect
              className="drawing-paper"
              width={paper.width}
              height={paper.height}
            />
            {/* D02 (v92): sheet images, beneath the lines. */}
            {(page.images ?? []).map((image, index) => {
              const href = pictureUrls.get(image.checksumSha256);
              const y = paper.height - image.y - image.height;
              return href ? (
                <image
                  key={index}
                  className="drawing-sheet-image"
                  href={href}
                  x={image.x}
                  y={y}
                  width={image.width}
                  height={image.height}
                  preserveAspectRatio="none"
                />
              ) : (
                <rect
                  key={index}
                  className="drawing-sheet-image-pending"
                  x={image.x}
                  y={y}
                  width={image.width}
                  height={image.height}
                />
              );
            })}
            {SHEET_STROKE_ORDER.map((kind) => (
              <g key={kind} className={`drawing-strokes is-${kind}`}>
                {page.strokes
                  .filter((stroke) => stroke.kind === kind)
                  .map((stroke, index) =>
                    stroke.filled ? (
                      <polygon
                        key={index}
                        className="is-filled"
                        points={svgPoints(stroke.points, paper.height)}
                      />
                    ) : stroke.closed ? (
                      <polygon
                        key={index}
                        points={svgPoints(stroke.points, paper.height)}
                      />
                    ) : (
                      <polyline
                        key={index}
                        points={svgPoints(stroke.points, paper.height)}
                      />
                    )
                  )}
              </g>
            ))}
            <g className="drawing-texts">
              {page.texts.map((text, index) => {
                const start = sheetTextStart(text);
                return (
                  <text
                    key={index}
                    x={start.x}
                    y={paper.height - start.y}
                    fontSize={text.sizeMm / 0.718}
                    fontWeight={text.bold ? 'bold' : undefined}
                    transform={
                      text.angleDeg
                        ? `rotate(${-text.angleDeg} ${start.x} ${paper.height - start.y})`
                        : undefined
                    }
                  >
                    {text.text}
                  </text>
                );
              })}
            </g>
            {shownSheet.views.map((view) => {
              const state = projections.get(view.viewId);
              const ghostView = ghost
                ? ghostViews.find((entry) => entry.view === view)
                : undefined;
              const extent =
                state?.state === 'ready' && state.projection.bounds
                  ? state.projection.bounds
                  : (ghostView?.projection.bounds ??
                    estimateViewExtent(
                      bodies,
                      view.bodyIds,
                      view.orientation,
                      drawingViewHasOwnFrame(view)
                        ? drawingViewFrame(view)
                        : undefined
                    ));
              if (!extent) return null;
              const box = viewPageBox(view, extent, shownSheet, document.units);
              const pad = 3;
              const ready = state?.state === 'ready';
              const name = configuredViewLabel(view, configurationNames);
              const scale = differingViewScale(view, shownSheet);
              const label = scale ? `${name} (${scale})` : name;
              // Drawn, these print their own name: "SECTION A-A" does not
              // need "Section A-A" over it. A configuration's row is not in
              // that caption, so a view named by one keeps its label.
              const captioned =
                ready &&
                (view.section || view.detail || view.auxiliary) &&
                !configurationNames.get(view.viewId);
              const notBuilt =
                state?.state === 'error' && state.notBuilt === true;
              const shownLabel =
                state?.state === 'error'
                  ? `${label} — ${notBuilt ? 'Not built' : state.message}`
                  : ready
                    ? label
                    : status.kind === 'ready'
                      ? `${label} — drawing…`
                      : canUpdate
                        ? `${label} — update to draw`
                        : label;
              // #2439: clear of an approximate section's printed note.
              // Its descenders clear the outline a pick or the pointer draws.
              const labelBaseline = viewLabelBaselineMm({
                box,
                pad: pad + 0.4 * labelSizeMm,
                sizeMm: labelSizeMm,
                widthMm: textWidthMm(shownLabel, labelSizeMm),
                texts: page?.texts ?? [],
                paperHeightMm: paper.height
              });
              return (
                <g
                  key={view.viewId}
                  className={`drawing-view${view.viewId === selectedViewId ? ' is-selected' : ''}${ready ? '' : ' is-placeholder'}${notBuilt ? ' is-not-built' : ''}`}
                  data-view={
                    view.section
                      ? `section-${view.section.label}`
                      : view.customFrame
                        ? 'custom'
                        : view.orientation
                  }
                >
                  {notBuilt && state?.state === 'error' && (
                    // The full reason, as the view's tooltip.
                    <title>{`${label} — ${state.message}`}</title>
                  )}
                  {!ready && !ghostView && (
                    <rect
                      className="drawing-view-outline"
                      x={box.x}
                      y={paper.height - box.y - box.height}
                      width={box.width}
                      height={box.height}
                    />
                  )}
                  {/* Editor-only: view names (and drawing/error status) are an
                      overlay for picking views. composeSheetPage never draws
                      them, so PDF and SVG exports carry no view labels. */}
                  {!captioned && (
                    <text
                      className="drawing-view-label"
                      x={box.x}
                      y={paper.height - labelBaseline}
                      fontSize={labelSizeMm}
                    >
                      {shownLabel}
                    </text>
                  )}
                  <rect
                    className="drawing-view-hit"
                    role="button"
                    aria-label={`${name} view`}
                    aria-pressed={view.viewId === selectedViewId}
                    x={box.x - pad}
                    y={paper.height - box.y - box.height - pad}
                    width={box.width + 2 * pad}
                    height={box.height + 2 * pad}
                    onPointerDown={(event) => onViewPointerDown(event, view)}
                    onPointerMove={onViewPointerMove}
                    onPointerUp={onViewPointerUp}
                    onPointerCancel={() => setDrag(null)}
                  />
                </g>
              );
            })}
            <rect
              className="drawing-title-hit"
              x={block.x}
              y={paper.height - block.y - block.height}
              width={block.width}
              height={block.height}
              onPointerDown={deselect}
            />
            {(shownSheet.annotations ?? []).map((annotation) => {
              const id = annotation.annotationId;
              const box = composed?.boxes.get(id);
              const resolution = resolutions.get(id);
              const selectedClass =
                id === selectedAnnotationId ? ' is-selected' : '';
              const name = annotationName(annotation, resolution, sheetReady);
              const handlers = {
                onPointerDown: (event: ReactPointerEvent<SVGElement>) =>
                  onAnnotationPointerDown(event, annotation),
                onPointerMove: onAnnotationPointerMove,
                onPointerUp: onAnnotationPointerUp,
                onPointerCancel: () => setAnnotationDrag(null)
              };
              if (box)
                return (
                  <rect
                    key={id}
                    className={`drawing-annotation-hit${selectedClass}`}
                    role="button"
                    aria-label={name}
                    aria-pressed={id === selectedAnnotationId}
                    data-annotation={annotation.kind}
                    x={box.x}
                    y={paper.height - box.y - box.height}
                    width={box.width}
                    height={box.height}
                    {...handlers}
                  />
                );
              // Broken: kept where it was placed, marked, and still
              // selectable so it can be re-picked or deleted.
              const view = annotation.viewId
                ? shownSheet.views.find(
                    (entry) => entry.viewId === annotation.viewId
                  )
                : undefined;
              if (
                !sheetReady ||
                !resolution ||
                resolution.ok ||
                (view && projections.get(view.viewId)?.state !== 'ready')
              )
                return null;
              const [x, y] = annotationAnchor(annotation, view);
              return (
                <g
                  key={id}
                  className={`drawing-annotation-broken${selectedClass}`}
                >
                  <text x={x} y={paper.height - y}>
                    {annotation.kind === 'note'
                      ? 'Broken leader'
                      : annotation.kind === 'bom-table'
                        ? 'Empty parts list'
                        : annotation.kind === 'balloon'
                          ? 'Broken balloon'
                          : isDrawingGeometryAnnotation(annotation)
                            ? 'Broken mark'
                            : 'Broken dimension'}
                  </text>
                  <rect
                    className="drawing-annotation-hit"
                    role="button"
                    aria-label={name}
                    aria-pressed={id === selectedAnnotationId}
                    data-annotation={annotation.kind}
                    x={x - 1}
                    y={paper.height - y - 4}
                    width={30}
                    height={5.5}
                    {...handlers}
                  />
                </g>
              );
            })}
            {tool && preview && (
              <AnnotationPreview layer={preview} paperHeight={paper.height} />
            )}
            {autoLayer && (
              <AnnotationPreview
                layer={autoLayer}
                paperHeight={paper.height}
                label="Auto-dimension preview"
              />
            )}
            {tool && hover?.edge && tool.kind !== 'chamfer' && (
              <polyline
                className="drawing-pick-highlight"
                points={svgPoints(hover.edge.page.flat(), paper.height)}
              />
            )}
            {tool &&
              hover?.face &&
              (tool.kind === 'chamfer' ||
                ((tool.kind === 'horizontal' || tool.kind === 'vertical') &&
                  (tool.faces.length === 1 || !hover.edge))) &&
              hover.face.lines.map((line, index) => (
                <polyline
                  key={index}
                  className="drawing-pick-highlight"
                  data-pick="face"
                  points={svgPoints(line.flat(), paper.height)}
                />
              ))}
            {tool && (
              <rect
                className="drawing-pick-surface"
                data-tool={tool.kind}
                width={paper.width}
                height={paper.height}
                onPointerDown={onPickPointerDown}
                onPointerUp={onPickPointerUp}
                onPointerCancel={() => {
                  pickTapRef.current = null;
                }}
                onPointerMove={onPickPointerMove}
                onPointerLeave={() => setHover(null)}
              />
            )}
            {sectionTool?.drag && (
              <polyline
                className="drawing-section-preview"
                points={svgPoints(
                  [...sectionTool.drag.start, ...sectionTool.drag.current],
                  paper.height
                )}
              />
            )}
            {sectionDraft &&
              (() => {
                const source = sectionSource(sectionTool!.line);
                const line =
                  source &&
                  sectionLineOnPage(
                    shownSheet,
                    sectionDraft,
                    source,
                    document.units
                  );
                const extent = estimateViewExtent(
                  bodies,
                  sectionDraft.bodyIds,
                  sectionDraft.orientation,
                  sectionDraft.section?.frame
                    ? drawingViewFrame(sectionDraft)
                    : undefined
                );
                const k = drawingPaperPerModelUnit(
                  shownSheet.scale,
                  document.units
                );
                const width = extent ? (extent.maxU - extent.minU) * k : 20;
                const height = extent ? (extent.maxV - extent.minV) * k : 20;
                return (
                  <g className="drawing-section-draft">
                    {line && (
                      <polyline
                        className="drawing-section-preview"
                        points={svgPoints(
                          [...line.from, ...line.to],
                          paper.height
                        )}
                      />
                    )}
                    <rect
                      className="drawing-section-ghost"
                      x={sectionDraft.centerMm.x - width / 2}
                      y={paper.height - sectionDraft.centerMm.y - height / 2}
                      width={width}
                      height={height}
                    />
                    <text
                      className="drawing-view-label"
                      x={sectionDraft.centerMm.x - width / 2}
                      y={
                        paper.height - sectionDraft.centerMm.y + height / 2 + 4
                      }
                      fontSize={3}
                    >
                      {sectionCaption(sectionDraft.section!.label)}
                    </text>
                  </g>
                );
              })()}
            {detailTool?.drag && (
              <circle
                className="drawing-section-preview"
                cx={detailTool.drag.start[0]}
                cy={paper.height - detailTool.drag.start[1]}
                r={Math.hypot(
                  detailTool.drag.current[0] - detailTool.drag.start[0],
                  detailTool.drag.current[1] - detailTool.drag.start[1]
                )}
              />
            )}
            {detailPreview?.detail &&
              (() => {
                const r =
                  detailPreview.detail.radius *
                  drawingPaperPerModelUnit(
                    detailPreview.detail.scale,
                    document.units
                  );
                return (
                  <g className="drawing-section-draft">
                    <circle
                      className="drawing-section-ghost"
                      cx={detailPreview.centerMm.x}
                      cy={paper.height - detailPreview.centerMm.y}
                      r={r}
                    />
                    <text
                      className="drawing-view-label"
                      x={detailPreview.centerMm.x - r}
                      y={paper.height - detailPreview.centerMm.y + r + 4}
                      fontSize={3}
                    >
                      {detailCaption(
                        detailPreview.detail.label,
                        detailPreview.detail.scale
                      )}
                    </text>
                  </g>
                );
              })()}
            {auxiliaryPreview?.auxiliary &&
              (() => {
                const extent = estimateViewExtent(
                  bodies,
                  auxiliaryPreview.bodyIds,
                  auxiliaryPreview.orientation,
                  drawingViewFrame(auxiliaryPreview)
                );
                const k = drawingPaperPerModelUnit(
                  shownSheet.scale,
                  document.units
                );
                const width = extent ? (extent.maxU - extent.minU) * k : 20;
                const height = extent ? (extent.maxV - extent.minV) * k : 20;
                return (
                  <g className="drawing-section-draft">
                    <rect
                      className="drawing-section-ghost"
                      x={auxiliaryPreview.centerMm.x - width / 2}
                      y={
                        paper.height - auxiliaryPreview.centerMm.y - height / 2
                      }
                      width={width}
                      height={height}
                    />
                    <text
                      className="drawing-view-label"
                      x={auxiliaryPreview.centerMm.x - width / 2}
                      y={
                        paper.height -
                        auxiliaryPreview.centerMm.y +
                        height / 2 +
                        4
                      }
                      fontSize={3}
                    >
                      {auxiliaryCaption(auxiliaryPreview.auxiliary.label)}
                    </text>
                  </g>
                );
              })()}
            {auxiliaryTool && (
              <rect
                className="drawing-section-surface"
                aria-label="Auxiliary view edge"
                width={paper.width}
                height={paper.height}
                onPointerDown={onAuxiliaryPointerDown}
                onPointerUp={onAuxiliaryPointerUp}
                onPointerCancel={() => {
                  viewTapRef.current = null;
                }}
                onPointerMove={onAuxiliaryPointerMove}
              />
            )}
            {detailTool && (
              <rect
                className="drawing-section-surface"
                aria-label="Detail circle"
                width={paper.width}
                height={paper.height}
                onPointerDown={onDetailPointerDown}
                onPointerMove={onDetailPointerMove}
                onPointerUp={onDetailPointerUp}
                onPointerCancel={() => {
                  viewTapRef.current = null;
                }}
              />
            )}
            {sectionTool && (
              <rect
                className="drawing-section-surface"
                aria-label="Section line"
                width={paper.width}
                height={paper.height}
                onPointerDown={onSectionPointerDown}
                onPointerMove={onSectionPointerMove}
                onPointerUp={onSectionPointerUp}
                onPointerCancel={() => {
                  viewTapRef.current = null;
                }}
              />
            )}
          </svg>
          {compact ? (
            compactCanvasControls
          ) : (
            <>
              <DrawingToolRail
                tool={tool}
                canUseTool={canUseTool}
                disabledReason={toolDisabledReason}
                onTool={(kind) =>
                  kind ? runToolAction(`drawing-${kind}`) : chooseTool(null)
                }
                section={{
                  active: sectionTool !== null,
                  usable: canSection,
                  disabledReason: sectionDisabledReason,
                  onToggle: () => runToolAction('drawing-section-view')
                }}
                detail={{
                  active: detailTool !== null,
                  usable: canDetail,
                  disabledReason: detailDisabledReason,
                  onToggle: () => runToolAction('drawing-detail-view')
                }}
                auxiliary={{
                  active: auxiliaryTool !== null,
                  usable: canAuxiliary,
                  disabledReason: auxiliaryDisabledReason,
                  onToggle: () => runToolAction('drawing-auxiliary-view')
                }}
              />
            </>
          )}
        </div>
      </div>
      {!compact && (
        <aside
          id="drawing-properties"
          className="drawing-panel"
          aria-label="Drawing properties"
        >
          {annotationProperties ?? viewProperties ?? sheetProperties}
          {viewsSection}
          {annotationList}
          {dimensionCheck}
          {selection === null && (
            <>
              {sheetFormat}
              {generalTolerances}
              {holeTable}
              {titleBlock}
              {deleteSheetSection}
            </>
          )}
        </aside>
      )}
    </section>
  );
}

export default DrawingWorkspace;
