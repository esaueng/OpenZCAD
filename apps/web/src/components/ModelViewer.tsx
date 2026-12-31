import { denseBodyNeedsPreparation } from './viewer/bodyPreparationPolicy';
import {
  isPickPointer,
  NO_PICKS,
  pickPairSplitAcrossEdges,
  pickRestartsDepthCycle,
  recordPick,
  pickSelectsOther,
  secondTapOfPair,
  type PickPair,
  type ViewerPick
} from './viewer/tapPicks';
import {
  cylinderRadiusProxyBounds,
  type RadiusProxyBoundsState
} from './viewer/radiusProxyBounds';
import {
  drawnBoundsReporter,
  drawnOffsetReporter,
  type DrawnBounds
} from '../lib/drawnOffsetReport';
import { sketchReentryId } from '../lib/sketchStart';
import type * as AnalysisOverlayTypes from '@openzcad/viewport/analysis-overlay';
import type { ParameterVisualPreview } from '../lib/parameterVisualPreview';
import type { PreviewTintedBody } from '../lib/previewBodyTint';
import {
  createChipEntryButton,
  nameCommandChip,
  prepareCommandChip,
  spokenChipText
} from '../lib/inPlace/chipNames';
import type { FrameStatsSink } from '../lib/frameStats';
import { spaceMouse } from '../lib/spaceMouse';
import { spaceMouseAction } from '../lib/spaceMouseActions';
import { ParameterPreviewController } from './viewer/parameterPreviewController';
import {
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MutableRefObject
} from 'react';
import { axisDimensionLabel } from '../lib/primitiveDimensionLabel';
import * as THREE from 'three';
import {
  framePlaneHit,
  meshNormal,
  placementFrame,
  principalFrameFor,
  type PlacementFrame
} from '../lib/inPlace/primitives';
import {
  ambientOcclusionEnabled,
  currentRenderProfile,
  type FullRenderScope
} from './viewer/renderProfile';
import { createdBodiesToFrame, type AutoFrameRequest } from '../lib/autoFrame';
import {
  readCubePalette,
  readDatumColor,
  readStagePalette,
  watchStageTheme
} from '../lib/stagePalette';
import {
  projectCube,
  type CubeProjection,
  type OrientationLink
} from './viewer/orientationCube';
import {
  OrientationCubeOverlay,
  readCubeFonts,
  type CubeBox
} from './viewer/orientationCubeOverlay';
import { mark, measure, timed } from '../lib/perf';
import { trackGpuLost } from '../lib/diagnosticSignal';
import { InteractionShaderWarmup } from './viewer/interactionShaderWarmup';
import { usePreparedBodies } from './viewer/usePreparedBodies';
import { drawnScreenReach } from './viewer/drawnReach';
import { boundsStandIn, meshBoundsStandIn } from './viewer/meshBoundsStandIn';
import { SelectionRecede } from './viewer/selectionRecede';
import { faceAheadOfLeadEdge, facesAheadOfEdges } from './viewer/faceSetPick';
import { releasePreparedBodyGeometry } from '../../../../packages/viewport/src/render/preparedBody';
import { reportPresentedGeometry } from '../lib/startupReadiness';
import { useWorkspaceFrameReady } from './WorkspaceLoading';
import { recordEditPhase } from '../lib/editTrace';
import {
  avoidSketchDimensionOverlays,
  buildSketchDimensions
} from './viewer/sketchDimensions';
import { buildSketchRelationGlyphs } from './viewer/sketchRelations';
import {
  buildSketchFilletHud,
  type SketchFilletHudState
} from './viewer/sketchFilletHud';
import { NOTICE_PLACED_EVENT } from '../hooks/useNoticePlaced';
import type { SketchEditOverlay } from '../hooks/useSketchEditPreview';
import {
  alreadyFacesSketch,
  centredSketchPose,
  clearSketchPose,
  drawnPose,
  lookIntoStage,
  sameSketchObjects,
  screenSlide,
  sketchClearMove,
  sketchReturnUp,
  sizeForStage,
  slideIntoStage,
  withRelationsLane
} from './viewer/sketchCamera';
import { sketchObjectsInBox } from '../lib/sketch/boxSelect';
import {
  createSketchCurve,
  SKETCH_COLOR,
  SKETCH_CURVE_WIDTH
} from './viewer/sketchCurve';
import { pointerSlack } from '../lib/pointerSlack';
import { isAppleTouchDevice } from '../lib/appleTouch';
import { renderChipText, setElementText } from '../lib/domText';
import { TouchLoupe } from './viewer/touchLoupe';
import { StationaryDrawTimer } from './viewer/stationaryDrawTimer';
import {
  NavigationResolution,
  displayPixelRatio,
  shadowMapSizeFor,
  viewportPixelRatio,
  viewportSampling,
  withReportedPixelRatio
} from './viewer/renderBudget';
import type { SketchRelationGlyphChip } from '../lib/sketch/relationGlyphs';
import type { SketchDimensionAnnotation } from '../lib/sketch/dimensionAnnotations';
import type {
  BoundaryProvenance,
  SketchComposite,
  SketchDimensionIdentity
} from '@openzcad/shared';
import {
  disposeRetiringOverlays,
  disposeSettledOverlays,
  retireOverlay,
  type RetiringOverlay
} from '../lib/retiringOverlays';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import {
  CSS2DObject,
  CSS2DRenderer
} from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import {
  HoverDwell,
  MOVE_AXIS_COLORS,
  MOVE_AXIS_VECTORS,
  RightClickGestureTracker,
  viewDirectionFor,
  applyDisplayMode,
  applySectionOverlaps,
  applySectionPlane,
  type SectionOverlapPair,
  exactSectionSnapshot,
  sectionClippingPlane,
  updateSectionDisplayPlanes,
  CameraController,
  ANGLE_RIG_KIND,
  buildAngleHandle,
  buildCoilHandle,
  COIL_RIG_KIND,
  LINEAR_RIG_KIND,
  buildLinearHandle,
  buildCylinderRadiusHandle,
  buildEdgeRadiusHandle,
  buildOffsetFaceHandle,
  bodiesInBox,
  topologyInBox,
  boxSelectMode,
  cycleDepthPick,
  resolveSnap,
  translationToSnap,
  snapsFromEdges,
  SNAP_LABELS,
  SNAP_RADIUS_PX,
  isBoxSelectDrag,
  BOX_SELECT_MIN_PX,
  rectFromDrag,
  edgeRunSelections,
  edgeBlendFrame,
  edgePullPlacement,
  offsetHandlePlacement,
  createFaceSetTicks,
  type FaceSetTickFace,
  type FaceSetTicks,
  screenDragAxis,
  headOnPixelsPerUnit,
  screenDragValue,
  pointerAxisTravel,
  type ScreenDragAxis,
  GestureRouter,
  HudLayer,
  TopologyPickList,
  type TopologyPickListEntry,
  PickService,
  SelectionManager,
  animationStepSeconds,
  applyMoveGizmoFocus,
  buildMoveGizmoParts,
  chooseMoveSnapStep,
  chooseRotateSnapStep,
  chooseViewportScale,
  scaleBarAnchor,
  presentedBounds,
  updateCameraClipping,
  clearGroup,
  closestAxisT,
  composeMoveTransform,
  pivotDragStep,
  boxFullyInView,
  computeFitPose,
  computeNormalToFacePose,
  cylinderRadiusPreviewMatrix,
  createBoreProfilePreview,
  createCylinderProfilePreview,
  createLinearProfilePreview,
  createOffsetBodyPreview,
  createStepStretchPreview,
  createBodyGhost,
  type BodyGhost,
  type LinearPreviewProfile,
  type StepPreviewProfile,
  type BorePreviewProfile,
  type CylinderPreviewProfile,
  type CylinderProfilePreview,
  faceTrianglesCentroid,
  createBodyEdgeOverlay,
  withNavigationEdges,
  DEFAULT_TANGENT_EDGE_STYLE,
  type TangentEdgeStyle,
  installSilhouetteUpdates,
  createAnalyticCylinderGhost,
  createFaceHighlightGeometry,
  wholeFaceFrom,
  createAxesGizmo,
  createDimensionGraphic,
  createFatLine,
  measureSnapEdges,
  createFatLineMaterial,
  applyStagePalette,
  createGradientBackdrop,
  createObjectForBody,
  applyCoplanarBodyDepthSlots,
  updateObjectForBody,
  syncBodyShadowCasting,
  updateBodyMaterialOpacity,
  sameBodyProjection,
  sameBodyRenderGeometry,
  sameBodyPickingTopology,
  reuseRenderBodies,
  disposeObject,
  keepProgram,
  createShadowCatcher,
  fitShadowRig,
  groundShadowMapType,
  shadowCasterBounds,
  aimCameraKey,
  createCameraKeyLight,
  createStudioEnvironment,
  createStudioGrid,
  createStudioHemisphereLight,
  DARK_STAGE_PALETTE,
  STUDIO_RIG,
  dimensionLabelLayout,
  directEditDirectionFromNormal,
  fitCameraToObjects,
  forEachMesh,
  isViewerMesh,
  isSameMoveGizmoFocus,
  layoutMeasurementCallouts,
  makeLabel,
  moveCalloutAnchor,
  moveEuler,
  moveGizmoHandleLabel,
  moveGizmoWorldScale,
  normalForTriangle,
  projectToScreen,
  projectedWorldSizePx,
  shouldShowGroundShadow,
  stackPmiCards,
  shouldShowStudioGrid,
  snapTo,
  syncFatLineResolution,
  createFatLineSegments,
  drawFatLineOncePerPixel,
  fatLineDepthBiasForExtent,
  EDGE_SELECTED_COLOR,
  EDGE_SELECTED_WIDTH,
  SELF_HIDDEN_EDGE_OPACITY,
  updateAxesGizmo,
  updateStudioGrid,
  tuneShadowFrustum,
  VIEWPORT_RENDER_ORDER,
  DrawnBodyReport,
  MoveCopyPreview,
  type AxisProjection,
  type CameraPose,
  type ExactSectionRegionDisplay,
  type DirectEditAxis,
  type MoveAxis,
  type MoveGizmoFocus,
  type MoveGizmoVisualData,
  type MoveHandleKind,
  type MovePreview,
  type DepthCycle,
  type DragRig,
  retireRig,
  stepRetiringRigs,
  type MoveSnap,
  type ViewportScale,
  type PickCandidate,
  type PickDetail,
  type PickSnap,
  type ProfilePickTarget,
  type SelectionFilter,
  type SnapCandidate,
  alignTranslationToCenters,
  centerAlignLabel,
  type CenterAlignMatch,
  type CenterAlignTarget,
  type SnapResolution,
  type ProjectionMode,
  type SketchOverlay,
  type ViewRequestTarget,
  type ViewerBodyMaterial,
  type ViewerSettings,
  type FatLineResolution,
  type BodyEdgeOverlay,
  type CalloutBounds,
  type CalloutLayoutItem,
  type DimensionGraphic,
  SELECTION_SEMANTICS,
  AMBIENT_OCCLUSION,
  SettledAmbientOcclusion,
  TranslucentEdgeDepth,
  contextBodyColor,
  recededBodyColor,
  recedeLevelOf,
  isBodyMaterial,
  selectedFaceColor,
  SKETCH_GLIDE_MS,
  sketchGlideEase,
  viewJumpEase,
  type AngleRigParams,
  type CoilRigParams,
  type CameraGlideStyle,
  type HandleVec3,
  type NdcFrame,
  type WheelDevice,
  tweenOrientationFor
} from '@openzcad/viewport';
import {
  PREVIEW_BODY_COLOR,
  UNIT_TO_MM,
  VIEWPORT_FIELD_OF_VIEW_BOUNDS,
  XRAY_OPACITY_BOUNDS,
  convertLength,
  displayLengthName,
  ownEntry,
  type GeometryBodyRepresentation,
  type FaceGeometry,
  type TopologySelection,
  type UnitSystem
} from '@openzcad/shared';
import { formatNumber } from '../lib/model';
import { isBehindCamera } from '../lib/cameraDepth';
import { commentPlacementTarget } from '../lib/commentPlacement';
import {
  chipPanelDodge,
  EDGE_CHIP_MARGIN_PX,
  edgeChipCenterX,
  laneLeavesRoom,
  pinChipPairStart,
  faceOffsetChipState,
  offsetChipTag,
  offsetChipText,
  offsetLimitChipText,
  offsetTotalReading,
  rearmedChipMode,
  regionChipState,
  settledDodge,
  continuesOffsetFace,
  type OffsetChipMode,
  type OffsetFaceIdentity
} from '../lib/offsetChip';
import {
  chipLeader,
  type ChipBounds,
  COMMAND_CHIP_GRIP_CLEARANCE_PX,
  commandChipKeepOuts,
  separateChips
} from '../lib/commandChipLayout';
import {
  compactStageObstacleRects,
  INSPECT_PALETTE_PLACED_EVENT
} from '../lib/inspectPalette';
import { openCommandOptionsRects } from '../lib/inPlace/optionsFold';
import { faceLift } from '../lib/faceDepthBehind';
import { faceTotalSpan } from '../lib/opposingPlaneSpan';
import { roundShownLength, setLiveDiameter } from '../lib/liveLabels';
import { useDisplayUnits } from '../lib/displayUnits';
import type { SelectionCalloutContent } from '../lib/selectionCallout';
import {
  placeSelectionCallouts,
  refreshSelectionCallout,
  renderSelectionCallout,
  MODEL_PANEL_OBSTACLES,
  RIGHT_LANE_MODEL_PANELS,
  SELECTION_CALLOUT_CHIP_CLASS
} from '../lib/selectionCalloutView';
import {
  autoCameraMove,
  latestClearStageId,
  pendingClearStage,
  type ClearStageRequest
} from '../lib/autoCamera';
import {
  boxKey,
  CLEAR_STAGE_CAMERA,
  fitStands,
  givenBack,
  heldThroughTurn,
  holdView,
  sameCanvas,
  stillOwed,
  takenSince,
  viewBeforeSheet,
  type CameraUse,
  type StageCamera,
  type StageFit
} from '../lib/heldView';
import {
  compactSheetCovers,
  compactFootSheetRect,
  compactSheetStands,
  compactSideSheetRect,
  cornersClearOfStage,
  cornersOffCanvas,
  cornersWithinFrame,
  fitFill,
  liftAboveFoot,
  measureClearStage,
  measureClearStageRequestFrame,
  measureCreationFrame,
  measureFitFrame,
  measureOpeningFrame,
  measurePickFrame,
  openingCoverHides,
  sameOpeningFrame,
  shiftIntoFrame
} from '../lib/fitFrame';
import type { DimensionMode } from '../lib/keypad';
import type { ViewportCameraState } from '../lib/workspaceSession';
import { resolveEdge, resolveFace } from '../lib/topologyResolution';
import { snapRecordsExactly } from '../lib/measurePointKinds';
import type { MeasurementViewportAnnotation } from '../lib/measurements';
import {
  buildSketchModeRig,
  type SketchModeRig
} from './viewer/sketchModeController';
import {
  sketchReferenceHover,
  sketchReferenceHoverApplies,
  sketchReferencePick,
  sketchToolTakesReference
} from './viewer/sketchReferencePick';
import {
  REGION_COMMAND_OPACITY,
  REGION_IDLE_OPACITY,
  REGION_SELECTED_OPACITY,
  buildRegionMesh,
  regionsInBox,
  triangulateRegionGeometry,
  type RegionPickData
} from './viewer/regionOverlay';
import {
  boreRimAnchor,
  cylinderDragRadialDelta,
  snapCylinderRadius,
  radiusFromRadialDelta
} from '../lib/interaction/cylinderRadius';
import { edgeLabelPlacement } from '../lib/edgeLabelLayout';
import {
  blendDragStep,
  snapBlendValue
} from '../lib/interaction/blendDragStep';
import {
  lineDirectionLock,
  tangentArcCenter,
  type SketchSnapHint
} from '../lib/sketch/inference';
import {
  extensionTargets,
  modelGuideTargets,
  tangentTargets,
  viewIsOrthogonal,
  type ModelGuidepoint,
  type SketchGuideTarget
} from '../lib/sketch/guides';
import {
  arcDimension,
  arcObjectFromPoints,
  arcPreviewPoints,
  axisLockPoint,
  circleObjectFromDiameter,
  circleObjectFromThreePoints,
  circlePreviewPoints,
  curvePreviewPoints,
  ellipseObjectFromPoints,
  ellipticalArcObject,
  splineClickAction,
  splineFinishRefusal,
  splineObjectFromPoints,
  centerInferenceSegments,
  collectSketchSnapTargets,
  SketchSnapLimitError,
  angleForInProgress,
  dimensionForInProgress,
  lineObjectFromPoints,
  nearestCenterGuideTarget,
  placeSketchObjectGrabPoint,
  sketchObjectGrabbedAlongCurve,
  sketchObjectGrabPoint,
  sketchObjectMovable,
  sketchObjectRotatable,
  snapTargetsForObject,
  sketchMoveChanged,
  sketchHandleAtScreen,
  rebaseSketchMove,
  SketchMovePointerGate,
  sketchMovePointerRole,
  rotateTextObject,
  textRotationFromRingDrag,
  translateSketchObject,
  pointAtDistanceAlongDirection,
  resolveSketchSnap,
  screenRayToPlanePoint,
  SKETCH_SNAP_GLYPHS,
  SKETCH_SNAP_LABELS,
  sketchContentFramePoints,
  sketchEntryPose,
  sketchEntryUp,
  sketchObjectFromDrag,
  snapSketchPoint,
  type SketchPoint,
  type SnapTarget,
  type SnapTargetKind,
  type UnreferencedSnap
} from '../lib/sketch/session';
import {
  nearestSketchCurveSnap,
  SKETCH_DRAG_RELATION_NAMES,
  sketchDragGrab,
  sketchDragRelation,
  type SketchDragGrab,
  type SketchDragRelation
} from '../lib/sketch/dragRelations';
import {
  canPlaceTextDraft,
  textDraftPlaceable,
  textObjectFromPoint
} from '../lib/sketch/textPlacement';
import {
  sketchCurveModeFor,
  type InteractionEvent,
  type SketchCircleMode,
  type SketchCurveMode,
  type SketchMoveHandle,
  type SketchRectangleMode,
  type SketchTextDraft,
  type SketchToolId
} from '../lib/interaction/machine';
import { controlOwnsEnter } from '../lib/exactEntryShortcut';
import {
  compositeSizeLabel,
  dragCompositeShape,
  inscribedPolygonShape,
  isCompositeShape,
  MIN_COMPOSITE_SIZE,
  SLOT_DIMENSIONS,
  threePointRectangleShape,
  slotPreviewPoints,
  slotRadiusAt,
  slotShape,
  typedRectangleShape,
  type CompositeShape,
  type SlotDimension
} from '../lib/sketch/composites';

/**
 * The spline being placed, for a host that shows its progress itself (the
 * compact workspace's status line, U12): its points so far, whether it can
 * finish now, and why a finish was refused.
 */
export interface SketchSplineProgress {
  points: number;
  canFinish: boolean;
  /** Set when a finish (Enter, ✓, the last point again) was refused. */
  refusal?: string;
}

export interface SketchSlotEntry {
  field: SlotDimension;
  label: string;
  anchor: { x: number; y: number };
  preview(value: number): string | null;
  apply(value: number): string | null;
  cancel(): void;
}

/** The machine events a sketch object drag reports. */
type SketchMoveEvent = Extract<
  InteractionEvent,
  { type: 'sketch-move-start' | 'sketch-move-commit' | 'sketch-move-cancel' }
>;
import type { PlaneBasis } from '@openzcad/geometry';
import type {
  BodyId,
  PlaneId,
  SketchConstraintData,
  SketchObjectData,
  Vector3
} from '@openzcad/shared';
import {
  buildPlanePickerRig,
  ghostPlaneTakesPick,
  preferredGhostHit
} from './viewer/planePickerRig';
import { sectionPickTarget } from './viewer/sectionPickTarget';
import {
  buildAxisPickerRig,
  type AxisPickerCandidate
} from './viewer/axisPickerRig';
import {
  buildCurvePickerRig,
  type CurvePickerCandidate
} from './viewer/curvePickerRig';
import {
  buildDatumPlaneRig,
  type DatumPlaneRig,
  type DatumPlaneRigInput
} from './viewer/datumPlaneRig';
import {
  buildDatumAxisRig,
  type DatumAxisRig,
  type DatumAxisRigInput
} from './viewer/datumAxisRig';
import { AssemblyViewport } from './viewer/assemblyViewport';
import { guardTapThrough } from './viewer/tapThroughGuard';
import {
  createTouchNavigation,
  strokeMayYield,
  NO_TOUCH_MODIFIERS,
  type TouchModifiers
} from './viewer/touchNavigation';
import {
  assemblyRenderBodies,
  copiesAfterPick,
  copiesStillPicked,
  pickedAssemblyBody,
  type PickedAssemblyCopies,
  posedPositions,
  posedTopology,
  selectionOnCopies,
  type AssemblyViewModel
} from '../lib/assembly/assemblyView';
import { useAssemblyRuntime } from '../lib/assembly/assemblyRuntime';
import type { DatumPlaneDisplay } from '../lib/datumPlaneDisplay';
import type { ReferenceImageDisplay } from '../lib/referenceImageDisplay';
import {
  buildReferenceImageRig,
  ReferenceTextureCache,
  type ReferenceTextureRequest
} from './viewer/referenceImageRig';
import type {
  DatumAxisDisplay,
  DatumCsysDisplay,
  DatumPointDisplay
} from '../lib/datumAxisDisplay';
import {
  buildDatumMarkerRig,
  type DatumCsysRigInput,
  type DatumMarkerRig,
  type DatumPointRigInput
} from './viewer/datumMarkerRig';
import {
  requiredValueResolver,
  sketchValueResolver
} from '../lib/sketch/valueResolver';
import { reducesMotion } from '../lib/reducedMotion';
import { traceFaceDrag } from '../lib/faceDragTrace';
import { numberKeyboard, readTypedNumber } from '../lib/typedNumber';
import { releaseFocusOutside } from '../lib/viewportFocus';
import {
  IMAGE_UNSELECTED_STYLE,
  renderViewportImage,
  viewportImageMaxSide,
  type ViewportImageSource
} from './viewer/viewportImage';
import {
  readWheelDeviceMemory,
  writeWheelDeviceMemory
} from '../lib/wheelDeviceMemory';
import {
  textLabelSegments,
  topologySelectionLabel,
  topologySelectionLabelSegments,
  type LabelSegment
} from '../lib/topologyLabels';

/**
 * Gives a HUD chip, tag or pin back to the layer that made it, or just drops
 * it from the DOM once the viewer (and its layer) is gone.
 */
function releaseHudElement(
  release: MutableRefObject<((element: HTMLElement) => void) | null>,
  element: HTMLElement
) {
  if (release.current) release.current(element);
  else element.remove();
}

/**
 * What makes two hover picks "the same target" for the dwell: the topology
 * or region under the pointer, never the hit point, so a pointer sliding
 * along one face keeps its highlight while a boundary flicker is absorbed.
 */
function hoverKeyOf(candidate: PickCandidate | null): string | null {
  if (!candidate) {
    return null;
  }
  const selection = candidate.selection;
  return [
    candidate.kind,
    selection?.bodyId ?? '',
    selection?.topologyId ?? '',
    candidate.sketchId ?? '',
    candidate.region?.profileId ?? '',
    candidate.region?.regionFingerprint ?? ''
  ].join(':');
}

export interface FaceResizeCommit {
  bodyId: TopologySelection['bodyId'];
  axis: DirectEditAxis;
  value: number;
}

/** Whether release started validation, could not start, or retained a refusal. */
export type OffsetCommitOutcome = 'started' | 'blocked' | 'refused';

/** An armed face-offset handle: where it sits and which face it edits. */
export interface OffsetHandleTarget {
  /** Full straight-span stretch, proven by the gear's feature ancestry. */
  gearHeightProfilePreview?: LinearPreviewProfile;
  linearProfilePreview?: LinearPreviewProfile;
  stepProfilePreview?: StepPreviewProfile;
  profilePreview?: CylinderPreviewProfile;
  bodyId: string;
  topologyId: string;
  /** The face a committed offset moved to make this one (`FaceTarget`). */
  movedFrom?: string;
  point: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
  /** Displayed displacement; zero when the committed face is restored. */
  initialValue?: number;
  /** Editable chip/keypad input, independent of the displayed displacement. */
  inputValue?: number;
  /** Primitive height when this offset is really an overall-height edit. */
  totalBaseline?: number;
  /** -1 when a drag along the handle subtracts from that total; default +1. */
  totalSense?: 1 | -1;
  /**
   * The released value is being validated: the handle stays where it was
   * let go, and takes no exact entry until the edit commits or is refused.
   * A press takes it again only through `onRetakeLockedHandle`.
   */
  locked?: boolean;
  /**
   * A value is being typed on the keypad. The typed value drives the handle,
   * its ghost and the drag preview; exact frames landing meanwhile re-derive
   * this target without replacing any of them.
   */
  entry?: boolean;
}

/**
 * The handle's value runs along its own normal, which a pick can report
 * facing either way; the step profile's runs along the face's outward normal.
 */
function orientedStepPreview(
  object: THREE.Object3D,
  profile: StepPreviewProfile,
  handleNormal: { x: number; y: number; z: number }
): CylinderProfilePreview | null {
  const preview = createStepStretchPreview(object, profile);
  if (!preview) return null;
  const sense =
    profile.normal.x * handleNormal.x +
      profile.normal.y * handleNormal.y +
      profile.normal.z * handleNormal.z >=
    0
      ? 1
      : -1;
  return {
    cachedBytes: preview.cachedBytes,
    apply: (offset) => preview.apply(sense * offset),
    restore: () => preview.restore()
  };
}

/** An explicit cylindrical-wall radius handle with an immutable world axis. */
export interface CylinderRadiusHandleTarget {
  profilePreview?: CylinderPreviewProfile;
  /** A hole's wall and rim rounds, projected in the viewport while it drags. */
  boreProfilePreview?: BorePreviewProfile;
  /** A hole's handle sits on the rim the camera looks into, not the pick. */
  concavity?: 'hole' | 'boss';
  bodyId: string;
  topologyId: string;
  point: { x: number; y: number; z: number };
  radialDirection: { x: number; y: number; z: number };
  axisStart: { x: number; y: number; z: number };
  axisEnd: { x: number; y: number; z: number };
  originalRadius: number;
  /** True when a radial scene transform exactly represents this body. */
  smoothPreview: boolean;
  /**
   * The released radius is being validated: the handle stays where it was
   * let go, and takes no exact entry until the edit commits or is refused.
   * A press takes it again only through `onRetakeLockedHandle`.
   */
  locked?: boolean;
}

interface VisualProxyController {
  /** Restore the authoritative projection after cancellation or validation failure. */
  restore(): void;
  /** Forget a proxy whose object is about to be replaced by exact geometry. */
  discard(): void;
}

/** Active in-viewport sketch session, derived from the interaction machine. */
/**
 * What the sketch-entry camera glide should frame: the attached face's
 * display triangles, or the world-space bounds of the sketch's committed
 * content on re-entry. Null keeps the pre-framing behavior (orient head-on
 * at the current distance) — a fresh sketch on a canonical plane has nothing
 * to frame.
 */
export type SketchEntryFrame =
  | {
      kind: 'face';
      bodyId: string;
      faceHash: number;
      center: { x: number; y: number; z: number };
    }
  | {
      kind: 'content';
      points: { x: number; y: number; z: number }[];
      /** Back from a command started in it: as it was left, not refitted. */
      resume?: boolean;
    };

export interface SketchModeState {
  basis: PlaneBasis;
  frame: SketchEntryFrame | null;
  tool: SketchToolId;
  circleMode: SketchCircleMode;
  /** The curve slot's type (I01), for the ellipse and spline tools. */
  curveMode?: SketchCurveMode;
  /** The Rectangle tool's type. */
  rectangleMode: SketchRectangleMode;
  /** The Polygon tool's side count. */
  polygonSides: number;
  snapStep: number | null;
  gridVisible: boolean;
  geometrySnapEnabled: boolean;
  inferenceEnabled: boolean;
  /** S08: name the engaged snap in text beside its glyph. */
  snapHints?: boolean;
  snapTolerancePx: number;
  /** True while a line chain (or drag) is in flight; cleared by Escape. */
  drawing: boolean;
  /**
   * I01: whether the reference step (Project) would take a picked edge or
   * face, so its hover lights only what the click would be accepted for.
   * Absent takes any edge or face.
   */
  referenceAccepts?: (selection: TopologySelection) => boolean;
  /**
   * I01: offered the pick under the reference hover, asks for the verified
   * identities a linked pick of it needs and the build publishes on demand.
   * Absent when the step needs none (an unlinked copy).
   */
  referenceDemand?: (selection: TopologySelection) => void;
  /** Committed objects of the session's sketch, rendered in blue. */
  objects: { id: string; data: SketchObjectData }[];
  /** Held-line shape identities qualify names without changing solver picks. */
  composites?: readonly SketchComposite[];
  profiles: { outer: SketchPoint[]; holes: SketchPoint[][] }[];
  selectedObjectId: string | null;
  /** Every selected entity when several are; absent is the primary alone. */
  selectedObjectIds?: readonly string[];
  parameterScope: Record<string, number>;
  units?: UnitSystem;
  /** Plane-local endpoints highlighted by Profile diagnostics on request. */
  diagnosticPoints: { x: number; y: number }[];
  /** Solver-named entities with a measured non-zero residual. */
  constraintDiagnosticObjectIds: string[];
  /**
   * Entities proved fully defined by a zero-DOF solve: every object id, or
   * empty. Sketch-wide by solver-evidence design (the kernel reports one
   * DOF scalar, no per-entity freedom).
   */
  definedObjectIds: string[];
  textOutlineBudgetError?: string | null;
  dimensions: SketchDimensionAnnotation[];
  /** Relation glyph chips, already filtered by the visibility setting. */
  relations?: SketchRelationGlyphChip[];
  /** The drawn curves as plane-local segments; glyphs keep clear of them. */
  relationStrokes?: Float64Array;
  /** Every pickable sketch point as plane-local pairs; glyphs keep off. */
  relationKeepOuts?: Float64Array;
  /**
   * The text card's draft while the text tool composes. Its outline follows
   * the pointer over the plane and a click places it; nothing is placed
   * while the string is empty.
   */
  textDraft?: SketchTextDraft | null;
  /**
   * Why the draft cannot be placed under the text budget, evaluated on the
   * document with the draft and undo history included — what the card
   * shows and the commit asserts. A refused draft draws no outline.
   */
  textDraftBudgetError?: string | null;
  /** A solve or rebuild owns the sketch: the card is disabled, so is a click. */
  textDraftBusy?: boolean;
}

/** A held drag of the selected sketch object (see `sketchMoveRef`). */
interface SketchMoveDrag {
  pointerId: number;
  objectId: string;
  handle: SketchMoveHandle;
  /** The stored data at press time; Escape and a refusal restore it. */
  original: SketchObjectData;
  /**
   * The sketch point that follows the pointer: the object's grab point, or
   * where a line or arc was pressed; for rotation, the press on the ring.
   */
  grab: SketchPoint;
  /** True when `grab` is the object's own grab point and lands exactly. */
  anchored: boolean;
  /** The text origin a rotation turns about. */
  origin: SketchPoint;
  startRotation: number;
  /** Snap candidates from every other object: an object never snaps to itself. */
  targets: SnapTarget[];
  /** The latest moved data, drawn in place of the stored object. */
  preview: SketchObjectData | null;
  /**
   * S05: the rest of a multi-selection, moved with `objectId` (the primary)
   * by the same rigid offset and committed with it as one edit. Empty when
   * one object is dragged.
   */
  group: SketchMoveMember[];
  /**
   * S07: the entity's own point the press took (an end, a centre or a line's
   * midpoint), which relates to what it is dropped on; null for a press
   * between points, a rotation or a multi-selection.
   */
  grabRef: SketchDragGrab | null;
  /** S07: the relation a release here would add, previewed at the snap. */
  relation: SketchDragRelation | null;
  /**
   * S07: whether the curve snap is offered: false once the sketch is over
   * its snap limits and only the origin snaps (`SketchSnapLimitError`).
   */
  curveSnap: boolean;
  /** False until the press travels past the click threshold. */
  active: boolean;
}

/** One other member of a multi-selection drag (see `SketchMoveDrag.group`). */
interface SketchMoveMember {
  objectId: string;
  original: SketchObjectData;
  preview: SketchObjectData | null;
}

/** A released drag's moved data, drawn until the edit it became answers. */
interface SketchMovePending {
  objectId: string;
  data: SketchObjectData;
  /** The stored data the drag started from; a change means it landed. */
  original: SketchObjectData;
  /** S05: the other members of a multi-selection drag. */
  group: {
    objectId: string;
    data: SketchObjectData;
    original: SketchObjectData;
  }[];
}

/** True while a multi-selection drag's members are still what is selected. */
function sameSketchMoveSelection(
  move: SketchMoveDrag,
  selected: readonly string[] | undefined
): boolean {
  const members = new Set([
    move.objectId,
    ...move.group.map((member) => member.objectId)
  ]);
  return (
    selected?.length === members.size && selected.every((id) => members.has(id))
  );
}

/** Every object a held or released drag draws somewhere else. */
function sketchMoveOverrides(
  move: SketchMoveDrag | null,
  pending: SketchMovePending | null
): { objectId: string; data: SketchObjectData }[] {
  if (move?.preview) {
    return [
      { objectId: move.objectId, data: move.preview },
      ...move.group.flatMap((member) =>
        member.preview
          ? [{ objectId: member.objectId, data: member.preview }]
          : []
      )
    ];
  }
  return pending
    ? [
        { objectId: pending.objectId, data: pending.data },
        ...pending.group.map(({ objectId, data }) => ({ objectId, data }))
      ]
    : [];
}

/** Evaluates a sketch value in the session's parameter scope. */
function sketchModeResolver(mode: SketchModeState) {
  return sketchValueResolver(mode.parameterScope, mode.units ?? 'mm');
}

/**
 * Draws the session's committed objects, with one object drawn somewhere
 * else while a drag previews it. The full rebuild runs only when the
 * session changes; per-frame drag updates go to `setPreviewObject` alone.
 */
function drawSketchModeObjects(
  rig: SketchModeRig,
  mode: SketchModeState,
  overrides: readonly { objectId: string; data: SketchObjectData }[] = []
) {
  rig.setObjects(
    mode.objects,
    mode.selectedObjectIds?.length
      ? mode.selectedObjectIds
      : mode.selectedObjectId,
    sketchModeResolver(mode),
    mode.constraintDiagnosticObjectIds,
    mode.definedObjectIds,
    mode.textOutlineBudgetError
  );
  if (overrides.length) {
    rig.setPreviewObjects(
      overrides.map(({ objectId, data }) => ({ id: objectId, data }))
    );
  }
}

/** Sketch curves + detected regions, rendered when direct manipulation is on. */
/**
 * In-plane bounding-box center of a sketch's curves, lifted to world space.
 * This is where the move gizmo sits when a sketch is the target. Null when
 * the sketch has nothing drawable yet (e.g. its font has not loaded).
 */
function sketchViewCenter(view: SketchViewData): THREE.Vector3 | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const curve of view.curves) {
    for (const point of curve.points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  const basis = view.basis;
  return new THREE.Vector3(
    basis.origin.x + basis.u.x * x + basis.v.x * y,
    basis.origin.y + basis.u.y * x + basis.v.y * y,
    basis.origin.z + basis.u.z * x + basis.v.z * y
  );
}

/**
 * One follower arrow of a multi-region extrude: the same pin and swept ghost
 * the armed region rig draws, standing on another selected region.
 */
function buildRegionFollowerRig(
  basis: PlaneBasis,
  region: SketchViewData['regions'][number],
  follower: { samplePoint: { x: number; y: number } }
): DragRig {
  const toWorld = (point: { x: number; y: number }) => ({
    x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
    y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
    z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
  });
  const { positions, indices } = triangulateRegionGeometry(
    region.outer,
    region.holes,
    basis
  );
  return buildOffsetFaceHandle({
    origin: toWorld(follower.samplePoint),
    direction: basis.normal,
    ghostGeometry: null,
    sweep: {
      cap: { positions, indices },
      loops: [region.outer, ...region.holes].map((loop) => loop.map(toWorld))
    }
  });
}

/** U09: one frame of a primitive's footprint drag, in world space. */
export interface FootprintGesture {
  phase: 'move' | 'end';
  /** The plane drawn on: a face's, or a principal plane's. */
  frame: PlacementFrame;
  start: { x: number; y: number; z: number };
  end: { x: number; y: number; z: number };
  /** False for a press that never travelled: a click. */
  moved: boolean;
}

/** U09: one value's handle, as the in-place command hands it over. */
/**
 * A picked body's role in the running command, with the name and box it
 * was picked with: a preview that consumes the body (a subtract's tool)
 * takes it off screen, and its callout still stands where it was.
 */
export interface ViewerBodyPickRole {
  role: string;
  name: string;
  min: HandleVec3;
  max: HandleVec3;
}

export type CommandHandleView = (
  | {
      kind: 'angle';
      params: Omit<AngleRigParams, 'angleDeg'>;
    }
  | {
      kind: 'linear';
      params: { origin: HandleVec3; direction: HandleVec3; scale?: number };
    }
  | {
      kind: 'coil';
      params: Omit<CoilRigParams, 'turns' | 'minTurns' | 'maxTurns'>;
    }
  | { kind: 'chip'; params: { anchor: HandleVec3 } }
  | {
      /** M02: a pattern copy's skip toggle, where the copy stands. */
      kind: 'instance';
      params: {
        anchor: HandleVec3;
        /** The skip key handed back on a toggle; never shown. */
        label: string;
        display?: string;
        skipped: boolean;
      };
    }
) & {
  valueId: string;
  key: string;
  value: number;
  /**
   * Where the rig stands when that is not {@link value}: a refused value's
   * arrow stays on the last value that built (the preview still on screen),
   * at the model, while its chip and keypad read the refused value.
   */
  drawnValue?: number;
  min?: number;
  max?: number;
  /**
   * The step a drag lands on, in place of a length's tenths: 1 for a whole
   * count (a gear's teeth), so the arrow rests where the value does. Shift
   * does not lift it.
   */
  step?: number;
  /** What the chip shows for a value: "R 12 mm", "270°", "3 turns". */
  format(value: number): string;
  /** The command names this value in a refusal: its chip says so. */
  warning?: boolean;
  /**
   * The chip's accessible name for a value, in words: "Radius 12 mm".
   * Without it the chip is named by its visible text.
   */
  describe?(value: number): string;
};

const EMPTY_COMMAND_HANDLES: readonly CommandHandleView[] = [];

/**
 * Marks a command chip refused, or clears the mark: in the warning tone the
 * region arrow's chip uses, and on its rig. Touched only on a change, as the
 * frame loop calls it every frame.
 */
function markCommandChipWarning(entry: CommandRigEntry, warning: boolean) {
  const state = warning ? 'warning' : 'ready';
  if (entry.chip.dataset.state === state) return;
  entry.chip.dataset.state = state;
  entry.chip.setAttribute('aria-invalid', String(warning));
  entry.rig?.setWarning?.(warning);
}
/**
 * How long the opening fit may follow the stage under the workspace cover:
 * longer than any reveal, short of a cover left up by a failed load.
 */
const OPENING_FOLLOW_MS = 15_000;
/**
 * How long a section plane rests before the display overlap between bodies
 * is found: past one slider step, short enough to read as immediate.
 */
const SECTION_OVERLAP_SETTLE_MS = 150;
/**
 * How long a plane held mid-gesture (the slider still grabbed, a key still
 * down) rests before the overlap is found anyway. A pause in a drag is not
 * the plane at rest: on a large model the overlap pass and the occlusion
 * that follows it cost several frames, and a slow drag paused past
 * {@link SECTION_OVERLAP_SETTLE_MS} over and over.
 */
const SECTION_OVERLAP_HELD_MS = 1000;
/** A section plane as text, to tell whether the cut has moved. */
function sectionPlaneKey(plane: THREE.Plane | null): string {
  return plane ? plane.normal.toArray().concat(plane.constant).join(',') : '';
}
/** How far inside the canvas edge a command chip is kept, in CSS pixels. */
const COMMAND_CHIP_MARGIN_PX = 12;
/** How far the offset arrow's glyph reaches each way, in its rig's units. */
const OFFSET_ARROW_REACH = 0.5;
/** Half the width of its heads and its grip, in CSS pixels. */
const OFFSET_ARROW_HALF_WIDTH_PX = 10;
/** How far an axis name tag sits along its line from the line's origin. */
const AXIS_LABEL_OFFSET_PX = 72;
/** An axis tag closer than this to the canvas edge is moved or hidden. */
const AXIS_LABEL_MARGIN_PX = 24;
/**
 * How far a command chip's box centre stands above its point, in chip
 * heights: `.handle-value-chip` is drawn at translate(-50%, -130%).
 */
const COMMAND_CHIP_LIFT = 0.8;
/** The same for a pattern copy's tag, drawn under its point (-50%, 45%). */
const INSTANCE_CHIP_LIFT = -0.95;
function commandChipLift(chip: HTMLElement): number {
  return chip.classList.contains('handle-instance-chip')
    ? INSTANCE_CHIP_LIFT
    : COMMAND_CHIP_LIFT;
}

/** One command value's handle in the viewport: its rig, if it drags, and chip. */
interface CommandRigEntry {
  key: string;
  rig: DragRig | null;
  anchor: THREE.Vector3 | null;
  chip: HTMLDivElement;
}

/**
 * The value a command chip reads: its rig's, which a drag moves, unless the
 * rig is drawn elsewhere (see {@link CommandHandleView.drawnValue}) and is
 * not in the hand.
 */
function commandChipValue(
  entry: CommandRigEntry | undefined,
  view: CommandHandleView | undefined,
  dragging: boolean
): number | undefined {
  if (view && view.drawnValue !== undefined && !dragging) return view.value;
  return entry?.rig ? entry.rig.value() : view?.value;
}

export interface SketchViewData {
  sketchId: string;
  basis: PlaneBasis;
  active: boolean;
  selected: boolean;
  curves: {
    points: { x: number; y: number }[];
    closed: boolean;
    construction: boolean;
  }[];
  regions: {
    profileId: string;
    regionFingerprint: number;
    samplePoint: { x: number; y: number };
    centroid: { x: number; y: number };
    boundingBox: {
      min: { x: number; y: number };
      max: { x: number; y: number };
    };
    sourceEntityIds: string[];
    sourceBoundaryLoops?: BoundaryProvenance;
    area: number;
    outer: { x: number; y: number }[];
    holes: { x: number; y: number }[][];
    /**
     * Shared by every region one entity-wide source supplies (the glyphs of
     * one text object). They are built together, so hovering one lights all.
     */
    buildGroup?: string;
  }[];
}

/** An armed region-extrude handle (drag a detected region into a solid). */
/** The sketch basis moved to an extrusion's start plane (F01, v121). */
function regionStartBasis<
  B extends {
    origin: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
  }
>(basis: B, startOffset: number | undefined): B {
  if (!startOffset) return basis;
  return {
    ...basis,
    origin: {
      x: basis.origin.x + basis.normal.x * startOffset,
      y: basis.origin.y + basis.normal.y * startOffset,
      z: basis.origin.z + basis.normal.z * startOffset
    }
  };
}

export interface RegionHandleTarget {
  sketchId: string;
  regionFingerprint: number;
  samplePoint: { x: number; y: number };
  area: number;
  initialValue?: number;
  /**
   * F01 (v121): how far along the sketch normal the extrusion starts; the
   * arrow and its ghost stand there. Absent is the sketch plane.
   */
  startOffset?: number;
  /**
   * The other selected regions of the same sketch. Each draws its own arrow
   * that follows this one's value, and dragging any of them drives them all.
   */
  followers?: {
    regionFingerprint: number;
    samplePoint: { x: number; y: number };
  }[];
}

/** An armed edge fillet/chamfer handle over the current edge selection. */
export interface EdgeHandleTarget {
  bodyId: string;
  /** The last-picked edge anchors the handle; all edges round together. */
  topologyId: string;
  op: 'fillet' | 'chamfer';
  edgeCount: number;
  /** Restored after a failed exact-kernel validation. */
  initialValue?: number;
  /**
   * A picked fillet's frame, read from its face: the corner it rounds and
   * the pull off it (`blendPullPlacement`), or failing that the pick and its
   * radial line.
   */
  placement?: {
    origin: { x: number; y: number; z: number };
    direction: { x: number; y: number; z: number };
    /** The value the arrow stands on `origin` at; default 0, the corner. */
    baseValue?: number;
    /** As `edgePullPlacement`'s: the arrow's travel per unit value. */
    reach?: number;
  };
  /**
   * Names an edit of an existing blend. A labelled handle offers no
   * Fillet/Chamfer switch; the chip itself reads only the value.
   */
  label?: string;
  /** R0 means delete the producing Fillet feature. */
  allowRemoval?: boolean;
}

export interface OrientationDragControls {
  begin(): void;
  move(deltaX: number, deltaY: number): void;
  end(): void;
}

export interface ExtrudePreview {
  sketchId: string;
  distance: number;
}

/** Transient per-body display patch, applied without touching the document. */
export interface BodyAppearancePreview {
  bodyId: string;
  color?: string;
  opacity?: number;
}

/**
 * Each body's place in the selection recede, read off the colour its mesh is
 * about to be drawn in (`body=0.000` its own colour … `body=1.000` the
 * context dim, `body=x` a colour that is no level of that body's own), so a
 * test sees what the renderer draws rather than what the easer intended.
 * Written only when it changes.
 */
function writeE2ERecedeLevels(
  canvas: HTMLCanvasElement,
  recede: SelectionRecede,
  objectsByBodyId: ReadonlyMap<string, THREE.Object3D>
): void {
  const levels: string[] = [];
  for (const [bodyId, { base }] of recede.entries()) {
    const object = objectsByBodyId.get(bodyId);
    if (!object) continue;
    // Every mesh of the body must agree; one left behind reads as `x`.
    const drawn = new Set<string>();
    forEachMesh(object, (mesh) => {
      const level = recedeLevelOf(base, mesh.material.color);
      drawn.add(level === null ? 'x' : level.toFixed(3));
    });
    if (drawn.size === 0) continue;
    levels.push(`${bodyId}=${drawn.size === 1 ? [...drawn][0] : 'x'}`);
  }
  const value = levels.join(',');
  if ((canvas.dataset.e2eRecedeLevels ?? '') === value) return;
  if (value) canvas.dataset.e2eRecedeLevels = value;
  else delete canvas.dataset.e2eRecedeLevels;
}

/** Runtime-only request to centre and face one exact planar face head-on. */
export interface NormalToFaceRequest {
  bodyId: string;
  topologyId: string;
  /** Makes pressing Space again replay the camera action for the same face. */
  nonce: number;
  /**
   * When the user asked for it (`performance.now()` as they acted); the
   * moment the viewer saw it when absent. An automatic camera move wanted at
   * or before it yields to it, though its glide waits for the face.
   */
  requestedAt?: number;
}

/**
 * What a viewport menu knows besides the pick (design review I18).
 *
 * A right-click used to open the Select other list whenever two targets were
 * stacked under the pointer, and choosing from it only selected: near an
 * edge the action menu was never reached. The menu now opens for the top
 * target and leads with Select other, and a target chosen from that list
 * opens its own menu.
 */
export interface ViewportContextMenuOptions {
  /** Present when two or more targets are stacked under the pointer. */
  selectOther?: { count: number; open(): void };
  /**
   * Opened from the keyboard for the current selection, which the menu acts
   * on as it stands rather than re-picking (a multi-selection stays whole).
   */
  keyboard?: boolean;
  /**
   * Where a right-click landed on a face, for a menu verb that works at a
   * point (Text on face). The menu's own pick carries no detail, so it never
   * arms a drag handle the way a click does.
   */
  faceHit?: PickDetail;
}

type AnalysisOverlayModule = typeof AnalysisOverlayTypes;
let analysisOverlayModule: Promise<AnalysisOverlayModule> | undefined;
/**
 * M09's overlay drawing loads with the first analysis switched on: it has no
 * place in the entry chunk of a session that never turns one on.
 */
const loadAnalysisOverlay = () =>
  (analysisOverlayModule ??= import('@openzcad/viewport/analysis-overlay'));

/** L08: a review comment's pin, drawn at its point on the model. */
export interface CommentPin {
  id: string;
  /** The thread's number, printed on the pin. */
  label: string;
  /** What a screen reader hears for the pin. */
  description: string;
  /** Where it sits on the model as modelled. */
  point: Vector3;
  /** The body it is on, whose pose an assembly's pin follows. */
  bodyId?: string;
  resolved?: boolean;
  active?: boolean;
}

/** D07: one model PMI label, as the PMI module draws it. */
export interface ViewerPmiLabel {
  pmiId: string;
  /**
   * The body the entry's face is on. Assemble draws the label through that
   * body's pose (#2263); `anchor` is where it sits on the body as modelled.
   */
  bodyId: string;
  anchor: { x: number; y: number; z: number };
  /** Standalone SVG markup the PMI module generated (escaped text). */
  svg: string;
  name: string;
  broken: boolean;
  /** #2262: why an AP242 export leaves this resolved frame out. */
  exportNote?: string;
  selected: boolean;
}

export interface ModelViewerProps {
  deferShaderWarmup?: boolean;
  parameterVisualPreview?: ParameterVisualPreview | null;
  bodies: GeometryBodyRepresentation[];
  sketches: SketchOverlay[];
  /** Runtime-only View-mode measurements rendered above exact geometry. */
  measurementAnnotations: MeasurementViewportAnnotation[];
  /**
   * D07: the model's PMI, each a frame or datum symbol (SVG drawn by the
   * PMI module) anchored at a point on its face; broken ones show amber.
   */
  pmiLabels?: readonly ViewerPmiLabel[];
  /** Bodies highlighted in the viewport, in pick order. */
  selectedBodyIds: string[];
  /**
   * U11: what each picked body is to the running command, by body id (a
   * boolean's "Base" and "Tool"). Where given, a picked body's callout reads
   * its role in place of its pick number, from the first pick on, as the
   * command's Options list names it.
   */
  bodyPickRoles?: Readonly<Record<string, ViewerBodyPickRole>> | null;
  /**
   * M11: the running command's switch has hidden each picked body's own
   * label (its role or pick number). The chip over the whole pick stays.
   */
  bodyPickLabelsHidden?: boolean;
  selectedTopology: TopologySelection | null;
  /** Exact blend faces created only in the currently published preview. */
  previewFaceHighlights: TopologySelection[];
  /**
   * The faces a History row brings into focus. They are drawn as a selected
   * face is — their own colour, lifted, with the rest receding — where the
   * blend preview above keeps the accent fill of geometry not yet made.
   */
  focusFaces?: readonly TopologySelection[];
  /**
   * M13: the edges and faces a hovered measurement measured, drawn as the
   * pointer's hover draws one (the hover face film and edge), without
   * changing selection.
   */
  measureHighlights?: readonly TopologySelection[];
  /**
   * What the selection chip anchored to the pick carries besides its name:
   * measurement, verbs, clear. Null leaves the name-only label.
   */
  selectionCallout?: SelectionCalloutContent | null;
  /**
   * Whether the pick wears a label in the viewport at all. Off while the
   * workspace names the pick in its bar and carries its verbs on the rail,
   * so the model shows only the handle and its value. Several picked bodies still
   * wear their pick numbers: those say which body is which, not what to do.
   */
  pickLabel?: boolean;
  /** Consumed bodies a History row brings into focus, drawn as ghosts. */
  focusGhostBodies?: readonly GeometryBodyRepresentation[];
  /** Exact edges highlighted for a single edge-modifier operation. */
  selectedEdges: TopologySelection[];
  /** Select-other popup follows the direct-manipulation experiment gate. */
  pickListEnabled: boolean;
  settings: ViewerSettings;
  /**
   * Kernel-computed section geometry for the plane at rest, drawn in place of
   * the clipped preview's display caps. Null while the plane is moving or
   * while the exact section is still being computed — the approximation owns
   * the drag, so the slider never waits on the kernel.
   */
  exactSection: ExactSectionRegionDisplay[] | null;
  /** Increment to re-fit the camera to the current geometry. */
  fitSignal: number;
  /**
   * When the user asked for the latest Fit (`performance.now()` as they
   * acted); the moment the viewer saw it when absent. An automatic camera
   * move wanted at or before it yields to it (`autoCameraMove`).
   */
  fitRequestedAt?: number;
  /**
   * Increment to finish the spline being placed, open, through its points
   * so far: Enter's job, for a hand with no keyboard (U12 slice 6).
   */
  finishSketchCurveSignal?: number;
  /**
   * A local commit and the exact bodies it published. An independently added
   * body outside the view may be framed; edits preserve the user's camera.
   */
  autoFrame?: AutoFrameRequest | null;
  /**
   * A value typed for a command that is creating a body, with the preview
   * it built: a preview that left the clear stage is reframed into it. Never
   * set for an edit, whose camera is the user's. `cancelled` once that
   * command ends having made nothing: the view from before comes back.
   */
  creationFrame?: AutoFrameRequest | 'cancelled' | null;
  /**
   * Added to when something has just opened over the stage (the section
   * controls, an assistant proposal's preview): the model, previews
   * included, is reframed into the clear stage if any of it now stands
   * outside it. The view keeps its direction; a model already clear stays.
   * A request taken back before it ran (its sheet closed) is no longer
   * listed, and one the user's own camera request followed is dropped.
   */
  clearStageRequests?: readonly ClearStageRequest[];
  /** Set to move the camera to a view target; nonce forces re-runs. */
  viewRequest: {
    view: ViewRequestTarget;
    nonce: number;
    /** When the user asked for it, as for `fitRequestedAt`. */
    requestedAt?: number;
  } | null;
  /** Set to centre and frame an exact planar face; nonce forces re-runs. */
  normalToFaceRequest: NormalToFaceRequest | null;
  units: string;
  /** Primitive box bodies whose planar faces can drive document dimensions. */
  editableBodyIds: string[];
  /**
   * A command is armed that owns dragging (an in-place Extrude's region or
   * edit), whether or not its handles are drawn yet: a press on a body then
   * never starts the legacy face resize. Its handles load with its bar, so
   * without this a press before they arrive resized the body underneath.
   */
  dragsHeldByCommand?: boolean;
  movePreview: MovePreview | null;
  /**
   * A committed Move whose rebuild is still in flight. The body stays posed
   * at this transform (no gizmo) until new meshes arrive and the hold clears
   * in the same commit.
   */
  moveCommitHold: MovePreview | null;
  /**
   * Drag-phase body appearance patch applied straight to the live material so
   * slider drags stay at pointer rate. The committed value arrives through
   * `bodies` on the next rebuild; null restores the committed look.
   */
  appearancePreview: BodyAppearancePreview | null;
  projection: ProjectionMode;
  /** Per-project camera pose restored before the first automatic fit. */
  initialView: ViewportCameraState | null;
  /** Live camera pose emitted synchronously as navigation changes it. */
  onViewChange(view: ViewportCameraState): void;
  /** Final camera pose emitted after navigation or a camera glide settles. */
  onViewSettled(view: ViewportCameraState): void;
  onGeometryPresented?(durationMs: number, visible: boolean): void;
  geometryTrace?: {
    projectId: string;
    version: number;
    analysis: 'pending' | 'ready';
  };
  /**
   * Which bodies this viewer is drawing somewhere other than where the
   * document built them — moved, resized or hidden, by any mechanism.
   *
   * Reported from the frame itself rather than from whatever posed them (see
   * `DrawnBodyReport`), because posing a mesh needs no declaration and the
   * Move gizmo makes none — it writes `object.position` in a pointer handler
   * and no state outside this component knows. The workspace folds this into
   * `ViewportGeometry`, and the exact section refuses on it: a section of a
   * body that is no longer where the plane cuts is a drawing of nothing
   * anybody is looking at.
   */
  onBodiesDrawnElsewhere?(bodyIds: string[]): void;
  /**
   * M09 first slice: the bodies whose display caps overlap inside the
   * section cut, after every section pass (empty when none, or no cut).
   * Display evidence from the tessellation, never an exact clash answer.
   */
  onSectionOverlap?(pairs: SectionOverlapPair[]): void;
  /**
   * The section plane is being moved by a gesture that has not ended: the
   * slider is still held, or a key is still down. The cut follows it; the
   * overlap between bodies and the settled ambient occlusion wait for the
   * gesture to end (or for {@link SECTION_OVERLAP_HELD_MS} without a move).
   */
  sectionMoving?: boolean;
  /**
   * M09 analysis overlay: per-body meshes coloured from the exact kernel's
   * samples, drawn over the bodies they analyse. Null draws none.
   */
  analysisOverlay?: AnalysisOverlayTypes.AnalysisOverlayDisplay | null;
  /** Scroll-wheel auto-detection just proved a different pointing device. */
  onWheelDeviceLearned?(device: WheelDevice): void;
  /** Imperative sink for per-frame axis projections (no React re-render). */
  orientationRef: MutableRefObject<OrientationLink | null>;
  /** Imperative bridge from the SVG view cube into the live camera rig. */
  orientationDragRef: MutableRefObject<OrientationDragControls | null>;
  normalToSketchRef: MutableRefObject<(() => void) | null>;
  /** Imperative sink for the zoom-aware scale without React frame updates. */
  scaleIndicatorRef: MutableRefObject<
    ((scale: ViewportScale | null) => void) | null
  >;
  /**
   * Imperative sink for the sketch grid spacing ("5 mm"), or null when no
   * grid is shown. When a host renders one (the viewport dock), the readout
   * lives there and the floating HUD label stays hidden.
   */
  sketchGridReadoutRef?: MutableRefObject<
    ((label: string | null) => void) | null
  >;
  /**
   * Imperative sink for every drawn frame's timing and draw load, filled
   * only while the frame rate overlay is showing.
   */
  frameStatsRef?: MutableRefObject<FrameStatsSink | null>;
  onSelectTopology(
    selection: TopologySelection | null,
    additive: boolean,
    detail?: PickDetail
  ): void;
  /**
   * True while `onSelectTopology` refuses picks: the bodies drawn are worker
   * meshes the document has not committed yet. The e2e select hooks then
   * report no selection instead of one the host dropped.
   */
  topologyPicksHeld?: boolean;
  /** What the pointer is allowed to select. */
  selectionFilter: SelectionFilter;
  /** Bodies swept by a drag rectangle; empty clears the selection. */
  onBoxSelect(bodyIds: string[]): void;
  /**
   * Faces or edges swept by a drag rectangle while the selection filter is
   * Face or Edge; empty clears the selection. Absent, those sweeps take
   * bodies, as every other filter's do.
   */
  onBoxSelectTopology?(
    selections: TopologySelection[],
    kind: 'face' | 'edge'
  ): void;
  /** Perspective field of view, in degrees; orthographic ignores it. */
  fieldOfView?: number;
  /** Face opacity in X-ray (`settings.xray`), 0–1. */
  xrayOpacity?: number;
  /** How resting fillet and blend rims draw in Shaded + edges. */
  tangentEdges?: TangentEdgeStyle;
  /**
   * A whole smooth run of edges at once, from double-clicking one of them.
   *
   * Separate from `onSelectTopology` because the edges have to land in one
   * update: replaying them additively would read the same stale selection
   * each time and keep only the last.
   */
  onSelectEdgeChain(selections: TopologySelection[]): void;
  /** Armed face-offset handle (selection-first direct manipulation). */
  offsetHandle: OffsetHandleTarget | null;
  /**
   * M07: an armed face set offset's faces, each drawn with a small tick on
   * its own normal that rides the handle's value, so the user sees which
   * way every face moves. Drawn only while `offsetHandle` is.
   */
  offsetSetTicks?: readonly FaceSetTickFace[] | null;
  /** Semantic selection remains available while geometry temporarily withdraws the handle. */
  offsetDragTarget: Pick<OffsetHandleTarget, 'bodyId' | 'topologyId'> | null;
  /** Streamed signed offset; App coalesces exact rebuilds. */
  onOffsetPreview(offset: number, exactGeometry?: boolean): void;
  /**
   * The offset the viewer's own mesh proxy draws the offset face at,
   * whenever that changes; null once it draws the part as it is (restored,
   * discarded, or replaced by exact bodies). The one source for what a
   * proxy shows: a rejected deformation that keeps the last drawable mesh
   * reports nothing new.
   */
  onOffsetProxyShown?: (offset: number | null) => void;
  /**
   * Where the viewer's own radial mesh proxy draws what it moved for a
   * cylinder radius drag (the wall, and any rim round or cap that moves
   * with it), as a world box, whenever that changes; null once it draws
   * the part as it is (restored, discarded for exact bodies, or a profile
   * the proxy could not follow).
   */
  onCylinderRadiusProxyShown?: (bounds: DrawnBounds | null) => void;
  /**
   * Fired when an offset-handle drag releases with a non-zero offset.
   * `reading.total`: the Total the chip showed at release, when it read one.
   */
  onOffsetCommit(
    offset: number,
    reading?: { total: number }
  ): OffsetCommitOutcome;
  /**
   * Clears exact preview geometry and restores the original reference.
   * `atOriginal`: the hand let go back on the face's original position,
   * rather than abandoning the drag (Escape, a press that stayed put).
   * True when a release this drag retook (`onRetakeLockedHandle`) lands
   * instead: the handle and the let-go preview then stay at the value the
   * drag started from, as after a release, rather than restoring the face.
   */
  onOffsetCancel(atOriginal?: boolean): boolean | void;
  /** Current exact preview or release validation refused this offset. */
  offsetPreviewInvalid: boolean;
  /**
   * Where the refused offset's limit lies, signed like the offset, when the
   * refusal named one. The chip shows it beside the value it refused.
   */
  offsetPreviewLimit?: number | null;
  offsetWallContact?: boolean;
  /**
   * The live preview gave up on this gesture: the handle still moves, the
   * geometry no longer follows. Shown on the value chip so frozen geometry
   * reads as a decision rather than a hang.
   */
  previewDeferred: boolean;
  /** Value chip tapped: open exact entry prefilled with the current offset. */
  onOpenOffsetKeypad(
    currentOffset: number,
    totalBaseline?: number,
    totalSense?: 1 | -1
  ): boolean;
  /**
   * Whether the armed face offset's tag offers Total beside Offset (a span
   * is known to switch to), as it changes; null while no face offset's tag
   * is shown. The prompt names only the modes the tag offers.
   */
  onOffsetTotalOffered?(offered: boolean | null): void;
  /** Imperative sink receiving the chip anchor in host pixels each frame. */
  keypadAnchorRef: MutableRefObject<
    ((point: { x: number; y: number } | null) => void) | null
  >;
  /** Imperative setter letting exact entry drive the handle preview. */
  offsetSetterRef: MutableRefObject<((offset: number) => void) | null>;
  /** Dedicated cylindrical-wall handle; never reuses face translation. */
  cylinderRadiusHandle: CylinderRadiusHandleTarget | null;
  /** Whether the radial handle reads/accepts Ø or R; geometry remains radius. */
  cylinderDimensionMode: DimensionMode;
  onCylinderDimensionModeChange(mode: DimensionMode): void;
  /** Imperative bridge to the React-owned selection readout. */
  cylinderRadiusLabelSetterRef: MutableRefObject<
    ((radius: number | null) => void) | null
  >;
  /** Streamed absolute radius; exact geometry is optional for safe proxies. */
  onCylinderRadiusPreview(radius: number, exactGeometry: boolean): void;
  /** Fired once on release with the absolute radius. */
  onCylinderRadiusCommit(radius: number): boolean;
  /**
   * Clears transient exact geometry without creating history. `atOriginal`:
   * the hand let go back on the wall's original radius, rather than
   * abandoning the drag (Escape, a press that stayed put). True when a
   * retaken release lands instead; see `onOffsetCancel`. Also called when
   * `onCylinderRadiusCommit` refuses a retaken drag's radius.
   */
  onCylinderRadiusCancel(atOriginal?: boolean): boolean | void;
  /**
   * A press on an offset or radius handle locked while its release
   * validates. True when the host set that release aside for a new gesture
   * (see `useDirectEditCommit` `supersede`): the press then drags the handle
   * from where it was let go. Without it, or on false, a locked handle
   * ignores the press as before.
   */
  onRetakeLockedHandle?(): boolean;
  /** Value chip tapped: open exact entry for the absolute radius. */
  onOpenCylinderRadiusKeypad(
    radius: number,
    dimensionMode: DimensionMode
  ): boolean;
  /** Escape reaches the active imperative pointer session through this ref. */
  cancelDirectManipulationRef: MutableRefObject<(() => boolean) | null>;
  /**
   * Opens exact entry for whichever handle is armed, and reports whether one
   * was. The chip's click does the same thing; this is how the keyboard
   * reaches it, so drag-or-type holds without a pointer.
   */
  openExactEntryRef: MutableRefObject<(() => boolean) | null>;
  /** Armed edge fillet/chamfer handle (selection-first direct manipulation). */
  edgeHandle: EdgeHandleTarget | null;
  /** Streamed while an edge-radius drag is in flight (throttled by App). */
  onEdgeRadiusPreview(size: number): void;
  /** Fired when the radius drag releases (or exact entry commits). */
  onEdgeCommit(size: number): void;
  /** Restores the base document after a canceled/no-op edge-radius gesture. */
  onEdgeCancel(): void;
  /** Edge value chip tapped: open exact entry for the radius/distance. */
  onOpenEdgeKeypad(currentSize: number): boolean;
  /** The edge tag tapped: switch the armed edges between fillet and chamfer. */
  onToggleEdgeOp?(): void;
  /**
   * Semantic lifecycle signal for direct-manipulation drags: every handle
   * drag that holds the pointer reports its start and end here. `source`:
   * the Move gizmo, a primitive face's resize (which no operation owns), or
   * `teardown`, the scene going away under a drag still held.
   */
  onDirectManipulationChange(
    dragging: boolean,
    source?: 'move' | 'face' | 'teardown'
  ): void;
  /** Region-detected sketch rendering (curves + orange hover fills). */
  sketchViews: SketchViewData[];
  /** Stable ids of persistently selected bounded cells. */
  selectedProfileIds: string[];
  /** Extrude is actively requesting one or more profiles. */
  profileSelectionMode: boolean;
  /** A detected region was clicked: arm the extrude handle. */
  onSelectRegion(
    region: RegionPickData,
    modifiers: { additive: boolean; toggle: boolean }
  ): void;
  onBoxSelectRegions?(regions: RegionPickData[], additive: boolean): void;
  onHoverRegion(region: RegionPickData | null): void;
  /**
   * The Sketch tool is armed and waiting for a plane: show the three ghost
   * quads at the origin so picking one is a click in the model.
   */
  planePickerArmed: boolean;
  /** Distance the ghost quads sit along their normals, as typed in the prompt. */
  planePickerOffset: number;
  /** A ghost plane was clicked, at `point` on it. */
  onPickPlane(plane: PlaneId, point?: Vector3): void;
  /**
   * U09: an in-place command waiting on (or showing) its axis: the lines
   * that can be picked, drawn long and clickable, and the picked one.
   */
  axisPicker?: {
    candidates: readonly AxisPickerCandidate[];
    selectedId: string | null;
  } | null;
  /** An axis line was clicked. */
  onPickAxis?(id: string): void;
  /**
   * U09: an in-place command's handles, one per value. A handle's `key`
   * changes when its rig must be rebuilt (a new profile or axis); its value
   * survives within one key. A `chip` handle has no drag, only its chip.
   */
  commandHandles?: readonly CommandHandleView[];
  /** A handle moved to a new value (drag frames). */
  onCommandHandlePreview?(valueId: string, value: number): void;
  /** A drag let go at this value. */
  onCommandHandleRelease?(valueId: string, value: number): void;
  /** A handle's chip was tapped; true when a keypad opened. */
  onOpenCommandKeypad?(valueId: string, value: number): boolean;
  /** M02: a pattern copy's chip clicked: skip that copy, or bring it back. */
  onToggleCommandInstance?(label: string): void;
  /**
   * Which chip the open keypad rides, where an offset arrow and command
   * handles stand together (the in-place Extrude): `offset` the arrow's,
   * `{ command }` that handle's, `none` neither (a keypad opened from the
   * command bar stays where it opened). Absent: the arrow's chip and the
   * command chip dragged last (else the first) each anchor it, as before.
   */
  keypadAnchorOwner?: 'offset' | 'none' | { command: string };
  /** Filled with a setter the keypad uses to move a command handle. */
  commandSetterRef?: MutableRefObject<
    ((valueId: string, value: number) => void) | null
  >;
  /** U09: sketch curves an in-place command can pick (a sweep's path). */
  curvePicker?: {
    candidates: readonly CurvePickerCandidate[];
    selectedIds: readonly string[];
  } | null;
  /** A curve was clicked; Shift asks to add rather than start over. */
  onPickCurve?(id: string, additive: boolean): void;
  /** A datum plane was clicked where nothing in the model was under it. */
  onPickDatum?(featureId: string, point?: Vector3): void;
  /**
   * U09: a plane a click that hits nothing pickable lands on (a picture
   * being placed): the click is reported at the point on it, not as an
   * empty selection.
   */
  placementPlane?: { origin: Vector3; normal: Vector3 } | null;
  onPlacementClick?(point: Vector3): void;
  /** L08: review comment pins; a press on one reports its id. */
  commentPins?: readonly CommentPin[];
  onCommentPinClick?(id: string): void;
  /**
   * L08: a comment is being placed. A press reports only the body surface
   * under it, through `onSelectTopology`; no sketch, region, plane or
   * placement handler sees it.
   */
  commentPlacing?: boolean;
  /**
   * U09: a primitive placed by a press-drag. A press on a flat face of one of
   * `bodyIds` draws on that face's plane, anywhere else on the ground (or
   * the upright principal plane facing the view, when the ground is
   * edge-on). The drag's outline is drawn at once; the exact solid follows.
   */
  footprintPicker?: {
    shape: 'rectangle' | 'circle';
    bodyIds: readonly string[];
    /** The command it belongs to: a new one retires a drag in progress. */
    session: number;
  } | null;
  /** Each frame of a footprint drag, and its release. */
  onFootprint?(gesture: FootprintGesture): void;
  /**
   * Committed R01 datum planes, drawn on the frames the exact build resolved.
   * Hidden, suppressed and unresolved datums are simply absent.
   */
  datumPlanes?: readonly DatumPlaneDisplay[];
  /**
   * Committed R01 datum axes, drawn along the lines the exact build
   * resolved. Hidden, suppressed and unresolved axes are simply absent.
   */
  datumAxes?: readonly DatumAxisDisplay[];
  /**
   * M11 (D2): straight model edges a command holds by their exact ends (a
   * Split plane's two edges), drawn in the picked-edge style from those ends
   * whichever body is on screen: the committed body, a preview's halves, or
   * the body under a refusal. Nothing here is picked or matched by id.
   */
  pickedEdgeLines?: readonly { start: Vector3; end: Vector3 }[];
  /**
   * Committed R01 (schema v99) datum points and coordinate systems, at the
   * positions and frames the exact build resolved.
   */
  datumMarkers?: {
    points: readonly DatumPointDisplay[];
    systems: readonly DatumCsysDisplay[];
  };
  /**
   * I05 reference images, laid on their planes. Hidden images and images
   * whose plane has not resolved are simply absent.
   */
  referenceImages?: readonly ReferenceImageDisplay[];
  /**
   * The bytes behind a reference image, by checksum: from this device's
   * source store, else the image's archived artifact. Null when neither has
   * them; the image then draws as an empty frame.
   */
  loadReferenceImage?: (checksumSha256: string) => Promise<Blob | null>;
  /**
   * What measuring the hovered target would report, for the preview chip.
   * Null when measuring is off or the pick has nothing honest to say.
   */
  onMeasurePreview?:
    | ((
        selection: TopologySelection,
        point: { x: number; y: number; z: number },
        snap?: PickSnap
      ) => string | null)
    | null;
  /**
   * M13: the snap kinds a measuring pick may lock onto (a Distance pick
   * asked for midpoints offers only midpoints); null offers every kind.
   */
  measureSnapKinds?: readonly PickSnap['kind'][] | null;
  /**
   * M10: a host picking model points (Move by two points). While set, a
   * click on the model reports the snapped point (an endpoint, midpoint or
   * centre the glyph names, else the surface point) and selects nothing;
   * the hover shows the same snap glyph measuring does.
   */
  onPointPick?:
    | ((pick: {
        point: { x: number; y: number; z: number };
        kind: PickSnap['kind'] | null;
      }) => void)
    | null;
  /** Armed region-extrude handle; shares the arrow-rig drag machinery. */
  regionHandle: RegionHandleTarget | null;
  /** Recheck Extrude clearance when an explicit request restores its panels. */
  modelPanelsHidden?: boolean;
  /**
   * F01: a host waiting for a body face (an extrude's to-face target). A
   * click then resolves to the nearest face under the pointer only — never
   * a sketch region, ghost plane or datum drawn in front of it.
   */
  facePickOnly?: boolean;
  /**
   * An armed section pick: a click names the plane to cut on, never a
   * selection. It takes the nearest of a face, a sketch's profile (on a face
   * it lies on, too), a datum plane in front of the model, or a ghost plane
   * where its click would win (see sectionPickTarget), and reports it
   * through the usual callback for each. Read alongside `facePickOnly`, which
   * keeps the topology stack to faces.
   */
  sectionPlanePick?: boolean;
  /**
   * The surfaces (`plane`, `cylinder`, ...) a running command takes when it
   * takes only some: hover and click go to the nearest such face under the
   * pointer, through anything in front of it, so a bore's wall is reached
   * through the host's top. Where none is under the pointer, both behave
   * as usual and the command explains what it wants.
   */
  facePickSurfaces?: readonly string[] | null;
  /**
   * The running command takes whole bodies: hovering any face or edge lights
   * the body its click would take.
   */
  wholeBodyPick?: boolean;
  /**
   * The body whose faces the host holds as a face set, when a Shift pick
   * adds to it. A Shift pick on that body then takes the face under the
   * pointer ahead of its boundary edge (`facesAheadOfEdges`).
   */
  faceSetPickBodyId?: string | null;
  /**
   * A running command takes faces and no edges (Hole, Shell): a tap whose
   * stack leads with an edge takes the first surface under the finger when
   * it is a face of that edge's body (`faceAheadOfLeadEdge`). A face a few
   * dozen pixels across lies wholly inside a finger's edge band, so a tap on
   * it picked the edge the command ignores. Mouse and pen pick as before.
   */
  facePickOverEdges?: boolean;
  /** In-viewport sketch session; null when not sketching. */
  sketchMode: SketchModeState | null;
  /** Corner targets and the transient draft for an active Sketch Fillet. */
  sketchFillet?: SketchFilletHudState | null;
  /** An armed sketch modify tool's preview, and its answer to the pointer. */
  sketchEdit?: SketchEditOverlay | null;
  /**
   * Where the text card's outline sits on the plane (the baseline origin a
   * click there would place), written as the pointer moves. The card's Place
   * button reads it, so it places exactly what the outline shows.
   */
  sketchTextAnchorRef?: MutableRefObject<SketchPoint | null>;
  /**
   * A drawing gesture completed an entity. `hints` are the snaps its points
   * were placed on (S08), so the host can infer relations from them.
   */
  onSketchCommit(object: SketchObjectData, hints?: SketchSnapHint[]): void;
  /**
   * A rectangle or polygon gesture completed a composite: lines held by
   * relations and named as one object (S04).
   */
  onSketchCommitComposite(
    shape: CompositeShape,
    hints?: SketchSnapHint[]
  ): void;
  onEditSketchDimension(id: string, anchor: { x: number; y: number }): void;
  onMoveSketchDimension(
    identity: SketchDimensionIdentity,
    offset: { x: number; y: number }
  ): void;
  /** A relation glyph was clicked: select that relation. */
  onSelectSketchConstraint?(constraintId: string): void;
  /** The selected relation's glyph started or stopped being drawn. */
  onSketchConstraintSelectionShown?(constraintId: string, shown: boolean): void;
  /** Mirrors chain/drag liveness into the interaction machine. */
  onSketchDrawingChange(drawing: boolean): void;
  /**
   * The spline being placed, after each point and on a refused finish;
   * null once it is finished or dropped. While this is given, the label at
   * the pointer leaves out the spline's count and refusal: the host says
   * them where it shows status (the compact workspace, whose stage edge
   * clipped the label at 360 px and in landscape).
   */
  onSketchSplineProgress?(progress: SketchSplineProgress | null): void;
  onSketchSlotEntry?(entry: SketchSlotEntry | null): void;
  onSketchSlotStage?(stage: 'radius' | 'exact' | null): void;
  /**
   * Whether a press on the selected object's grab point may drag it: false
   * while a pick tool is armed or a solve or rebuild owns the sketch, so the
   * press keeps meaning what it meant before.
   */
  sketchMoveEnabled?: boolean;
  /** Mirrors a sketch object drag's lifecycle into the interaction machine. */
  onSketchMoveChange?(event: SketchMoveEvent): void;
  /**
   * A drag released: commit the dragged object's moved data through the
   * entity-edit path. The object is named rather than read from the
   * selection, so selecting something else before the edit answers does not
   * drop the move. Resolves false when the edit was refused, so the preview
   * can let go.
   */
  onSketchMoveCommit?(
    objectId: string,
    data: SketchObjectData,
    verb: 'Move' | 'Rotate',
    /**
     * S07: the relation the drag was released onto (coincident, midpoint or
     * point on curve), to add in the same edit; absent for a free drop.
     */
    relation?: SketchConstraintData
  ): Promise<boolean> | boolean;
  /**
   * S05: a multi-selection drag released: commit every member's moved data
   * as one edit, solved together. Resolves false when the edit was refused,
   * so the preview can let go and every member is drawn where it was.
   */
  onSketchSelectionMoveCommit?(
    updates: { objectId: string; data: SketchObjectData }[]
  ): Promise<boolean> | boolean;
  /**
   * Selects a committed entity for exact-value editing. Returns true when an
   * armed constraint or modify tool took the click, which then must not also
   * select the region under it.
   */
  onSketchSelectObject(
    objectId: string | null,
    /**
     * The named point under the cursor at click time, when the active snap
     * was one with constraint-schema identity (line/arc endpoints, centers).
     * Constraint picking consumes it; plain selection ignores it.
     */
    snapPoint: {
      objectId: string;
      point: 'start' | 'end' | 'center';
    } | null,
    /** Client-space click used to place a driving-dimension editor. */
    clickPoint: { x: number; y: number },
    /**
     * The click on the sketch plane, unsnapped: where along a curve the
     * click fell, which Trim needs and a snap would move to an end.
     */
    planePoint: { x: number; y: number } | null,
    /**
     * The active snap when it had no constraint-schema identity (a
     * parametric rectangle corner, a midpoint…), so a point-taking tool can
     * say why it refused it.
     */
    unreferencedSnap: UnreferencedSnap | null,
    /** Shift or Cmd/Ctrl was held: add or drop the entity, not replace. */
    toggle?: boolean
  ): boolean | void;
  /**
   * Sketch entities swept by a drag rectangle under Select; `additive` when
   * Shift or Cmd/Ctrl was held. Empty and not additive clears the selection.
   */
  onSketchBoxSelect?(objectIds: string[], additive: boolean): void;
  onSelectSketchProfile(sketchId: string): void;
  /**
   * S06: a double-click on a finished sketch's curves or regions. True when
   * the host re-opened the sketch; false keeps the double-click's meaning.
   */
  onEditSketch?(sketchId: string): boolean;
  /**
   * Whether a double-click may re-open a sketch now. Read at each press, so
   * a pair whose first click ended a pick (a section plane, the plane
   * prompt, a Move) is judged by the state it started in.
   */
  canEditSketch?(): boolean;
  onResizePrimitiveFace(commit: FaceResizeCommit): void;
  /**
   * Fired when a move-gizmo drag settles; values are already snapped. Not
   * fired per pointer move — the live stream goes through
   * `moveValuesSetterRef` so a drag does not re-render the workspace.
   */
  onMovePreviewChange(
    translation: MovePreview['translation'],
    rotationDeg: MovePreview['rotationDeg'],
    snap: MoveSnap,
    /** M10: the pivot a pivot-handle drag placed; omitted otherwise. */
    pivot?: MovePreview['translation']
  ): void;
  /**
   * Live sink for the values a move drag is producing, owned by the panel
   * that displays them. The scene is already updated imperatively by
   * `applyMovePreview`; this is the same arrangement for the numeric fields,
   * and it is why a drag can run without React work.
   */
  moveValuesSetterRef?: MutableRefObject<
    | ((
        translation: MovePreview['translation'],
        rotationDeg: MovePreview['rotationDeg'],
        snap: MoveSnap
      ) => void)
    | null
  >;
  /**
   * Installed while the scene lives: draws the current view offscreen at a
   * chosen size for image export, without presenting a frame.
   */
  viewportImageRef?: MutableRefObject<ViewportImageSource | null>;
  /**
   * Stationary right-click, a long press, Shift+F10 or the Menu key;
   * right-drag stays a pan. `options` says when more than one target is
   * stacked under the pointer, so the menu can lead with Select other.
   */
  onContextMenu(
    x: number,
    y: number,
    selection: TopologySelection | null,
    options?: ViewportContextMenuOptions
  ): void;
  /** A two-finger tap undoes and a three-finger tap redoes (L02). */
  onTouchHistory?(step: 'undo' | 'redo'): void;
  /**
   * On-screen stand-ins for modifier keys (L02): multi-select toggles what a
   * pick adds or removes, free values drops snapping and inference.
   */
  touchModifiers?: TouchModifiers;
  /**
   * After a pen is first used, a finger in a sketch drawing tool only
   * navigates; the pen draws (Settings › Viewport, L02).
   */
  pencilDrawsOnly?: boolean;
  /**
   * The Assemble workspace's view (AS02): component bodies drawn at their
   * solved poses, the rest dimmed, joint glyphs, and the primary button
   * taken over for dragging components and picking joint frames. Null (or
   * absent) is the ordinary Build viewport with every body as modelled.
   */
  assemblyView?: AssemblyViewModel | null;
}

/**
 * The imperative state bag shared by the viewport's interaction code. New
 * handle/gizmo modules receive this rather than reaching into React state.
 */
export interface SceneContext {
  scene: THREE.Scene;
  /*
   * Camera state is owned by the `CameraController` and read through here.
   * These are getters, not copies: the orbit controls are rebuilt on every
   * projection change, so a captured reference goes stale.
   */
  readonly camera: THREE.PerspectiveCamera;
  readonly orthographic: THREE.OrthographicCamera;
  readonly activeCamera: THREE.Camera;
  readonly projection: ProjectionMode;
  readonly controls: OrbitControls<THREE.Camera>;
  /**
   * Switches projection, rebinding controls and syncing camera poses. A
   * switch the user asked for counts as the user choosing the view.
   */
  applyProjection(
    mode: ProjectionMode,
    options?: { userInput?: boolean }
  ): void;
  /** Widens or narrows the perspective view, keeping the framing. */
  setFieldOfView(degrees: number): void;
  /** Mirrors the perspective pose onto the ortho camera and its frustum. */
  syncOrthographic(resetZoom: boolean): void;
  /** Re-applies navigation preferences onto the live orbit controls. */
  refreshNavigation(): void;
  /** Turns canvas rotation off (a sketch) or back on, across rebinds. */
  setRotationLocked(locked: boolean): void;
  /** Target-to-camera direction the view is settling on (a glide's end). */
  viewDirection(): THREE.Vector3;
  /** Whether the current glide still owns this completion callback. */
  hasTweenCompletion(onComplete: () => void): boolean;
  /** Starts a glide toward a new pose; user input cancels it. */
  startCameraTween(
    pose: CameraPose,
    onComplete?: () => void,
    glide?: CameraGlideStyle
  ): void;
  /** The durable pose to persist for this project. */
  captureView(): ViewportCameraState;
  /** Holds an exact durable pose, orthographic zoom included. */
  restoreView(state: ViewportCameraState, projection: ProjectionMode): void;
  /** Stops a running glide where it is. */
  cancelCameraTween(): void;
  /** Invalidates the viewport and schedules a render if it is idle. */
  requestRender(): void;
  renderer: THREE.WebGLRenderer;
  labelRenderer: CSS2DRenderer;
  bodyGroup: THREE.Group;
  sketchGroup: THREE.Group;
  overlayGroup: THREE.Group;
  gizmoGroup: THREE.Group;
  moveGizmoGroup: THREE.Group;
  moveCopyPreview: MoveCopyPreview;
  /** Applies pending Move/Rotate values to the target body and the gizmo. */
  applyMovePreview(
    translation: MovePreview['translation'],
    rotationDeg: MovePreview['rotationDeg']
  ): void;
  /** Returns selection callouts to the pose their bodies rest at. */
  restSelectionCallouts(): void;
  /**
   * Marks the frozen shadow map dirty for exactly one frame. The map is
   * camera-independent, so orbiting must never call this — that freeze is
   * where most of the render win lives — but anything that moves a caster
   * must, or its shadow stays where the caster used to be.
   */
  refreshShadowMap(): void;
  grid: THREE.Object3D;
  shadowCatcher: THREE.Object3D;
  keyLight: THREE.DirectionalLight;
  raycaster: THREE.Raycaster;
  objectsByBodyId: Map<string, THREE.Object3D>;
  edgeOverlaysByBodyId: Map<string, BodyEdgeOverlay>;
  /**
   * The body projection currently installed in `bodyGroup`, used to skip the
   * mesh rebuild on selection-only renders. It belongs to the context rather
   * than the component because it describes what this scene holds: a context
   * that is torn down and rebuilt (React Strict Mode's double mount, a dev
   * hot update) starts empty and must rebuild even though the props never
   * changed.
   */
  renderedBodies: readonly GeometryBodyRepresentation[] | null;
  hasFitCamera: boolean;
  /** Whether an orbit, pan or zoom is held on the camera. */
  cameraGestureHeld(): boolean;
  /** Whether a camera glide (a view, Fit, a clearance pan) is running. */
  cameraTweenActive(): boolean;
  /**
   * Counts the user taking the camera: a wheel or trackpad pan or zoom, a
   * held orbit, pan or pinch, or anything else that cuts a glide short.
   */
  cameraInputSerial(): number;
  /**
   * When `cameraInputSerial` last moved (`performance.now()`), or
   * `-Infinity`: automatic moves wanted at or before it yield to it
   * (`autoCameraMove`).
   */
  cameraInputAt(): number;
  /**
   * When the user last asked the app for a camera move of their own (Fit,
   * double-click Fit, a view, normal-to, the roll key), stamped as they
   * asked, not when its glide starts (`performance.now()`); automatic moves
   * wanted at or before it yield to it (`autoCameraMove`).
   */
  cameraRequestedAt: number;
  /** Viewport size in CSS pixels, the unit fat-line widths are given in. */
  fatLineResolution(): FatLineResolution;
  dimensionLabels: Set<DimensionLabelBinding>;
  /*
   * Hover and preselection are owned by the SelectionManager. The fields
   * below read through to it so existing call sites keep working.
   */
  readonly selection: SelectionManager;
  readonly hoveredBodyId: string | null;
  readonly hoveredEdge: Line2 | null;
  /** Visible film from the active one of SelectionManager's two hover slots. */
  readonly hoverFaceMesh: THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshLambertMaterial
  >;
  /**
   * Overlay materials on their way to their target opacity: they cut there
   * on the next frame unless `selection.easeOpacity` opted them into a fade.
   */
  readonly fadeIns: Set<THREE.Material>;
  /** Frame timing for the overlay eases; `update()` once per frame, then read. */
  timer: THREE.Timer;
}

interface DimensionLabelBinding {
  pill: HTMLDivElement;
  start: THREE.Vector3;
  end: THREE.Vector3;
  modelCenter: THREE.Vector3;
  modelWorldSize: number;
  angleDeg?: number;
}

/**
 * How far above a body its name callout hangs: an eighth of its height, and
 * never less than 5 mm so a flat part's chip clears it. The floor is in
 * millimetres, not document units: as a bare 5 it lifted an inch part's
 * chip five inches, off the top of the window and under the top bar.
 */
function calloutLift(box: THREE.Box3, units: string): number {
  const millimetresPerUnit = ownEntry(UNIT_TO_MM, units) ?? 1;
  return Math.max(
    box.getSize(new THREE.Vector3()).z * 0.12,
    5 / millimetresPerUnit
  );
}

/**
 * Keeps name callouts readable when their anchor sits at the viewport's
 * edge. CSS2DRenderer centres each label on its projected point and rewrites
 * the transform every frame, so the correction rides on the margins instead:
 * the label's unmargined box is recovered from the current margin, and a new
 * margin is computed from scratch — no feedback across frames. Dimension,
 * drag-value and measurement callouts are excluded; they have their own
 * placement schemes.
 */
function clampNameCallouts(container: HTMLElement) {
  const labels = container.querySelectorAll<HTMLElement>(
    `.selection-callout:not(.${SELECTION_CALLOUT_CHIP_CLASS}):not(.dimension-callout):not(.extrude-value-callout):not(.measurement-callout)`
  );
  if (labels.length === 0) {
    return;
  }
  const bounds = container.getBoundingClientRect();
  const pad = 4;
  // The top islands float over the viewport, so its top edge is not the
  // usable one: a chip clamped to it sat under the mode switch, and a click
  // on its Move landed on Tweak.
  const topbar = container.ownerDocument.querySelector('.app-shell > .topbar');
  const top = Math.max(
    bounds.top,
    topbar?.getBoundingClientRect().bottom ?? bounds.top
  );
  // Every rect is read before any margin is written. Interleaving them made
  // each write invalidate layout for the next read, so a frame with N
  // callouts forced N reflows instead of one.
  const measured = [...labels].map((label) => ({
    label,
    currentLeft: parseFloat(label.style.marginLeft) || 0,
    currentTop: parseFloat(label.style.marginTop) || 0,
    rect: label.getBoundingClientRect()
  }));
  for (const { label, currentLeft, currentTop, rect } of measured) {
    const baseLeft = rect.left - currentLeft;
    const baseRight = rect.right - currentLeft;
    const baseTop = rect.top - currentTop;
    const baseBottom = rect.bottom - currentTop;
    let marginLeft = 0;
    if (baseLeft < bounds.left + pad) {
      marginLeft = bounds.left + pad - baseLeft;
    } else if (baseRight > bounds.right - pad) {
      marginLeft = bounds.right - pad - baseRight;
    }
    let marginTop = 0;
    if (baseTop < top + pad) {
      marginTop = top + pad - baseTop;
    } else if (baseBottom > bounds.bottom - pad) {
      marginTop = bounds.bottom - pad - baseBottom;
    }
    if (marginLeft !== currentLeft) {
      label.style.marginLeft = marginLeft ? `${marginLeft}px` : '';
    }
    if (marginTop !== currentTop) {
      label.style.marginTop = marginTop ? `${marginTop}px` : '';
    }
  }
}

function updateDimensionLabels(
  context: SceneContext,
  viewportWidth: number,
  viewportHeight: number
) {
  for (const binding of context.dimensionLabels) {
    const start = binding.start.clone().project(context.activeCamera);
    const end = binding.end.clone().project(context.activeCamera);
    const layout = dimensionLabelLayout(
      {
        x: (start.x * 0.5 + 0.5) * viewportWidth,
        y: (-start.y * 0.5 + 0.5) * viewportHeight
      },
      {
        x: (end.x * 0.5 + 0.5) * viewportWidth,
        y: (-end.y * 0.5 + 0.5) * viewportHeight
      },
      projectedWorldSizePx(
        context.activeCamera,
        binding.modelCenter,
        binding.modelWorldSize,
        viewportHeight
      ),
      binding.angleDeg
    );
    binding.angleDeg = layout.angleDeg;
    binding.pill.style.setProperty(
      '--dimension-label-angle',
      `${layout.angleDeg.toFixed(1)}deg`
    );
    binding.pill.style.setProperty(
      '--dimension-label-scale',
      layout.scale.toFixed(3)
    );
  }
}

interface MeasurementCalloutBinding {
  element: HTMLDivElement;
  leader: HTMLDivElement;
  anchor: THREE.Vector3;
  kind: 'anchor' | 'span' | 'arms';
  spanStart?: THREE.Vector3;
  spanEnd?: THREE.Vector3;
  /** Corners of the measured face's or body's world box, when known. */
  extent?: THREE.Vector3[];
}

interface MeasurementSceneBounds {
  center: THREE.Vector3;
  radius: number;
}

/**
 * Keeps measurement callouts off the geometry they describe. CSS2DRenderer
 * centres each pill on its projected anchor, which for a face-area or
 * diameter measurement is the middle of the model; the layout in
 * `layoutMeasurementCallouts` moves the pill just outside the measured
 * face's projected box (or, when that is unknown, outside the model's
 * projected silhouette) instead, and this applies the result as margins
 * (rewritten from scratch every frame, like `clampNameCallouts`) plus a
 * leader line pointing back at the anchor.
 */
function updateMeasurementCallouts(
  bindings: readonly MeasurementCalloutBinding[],
  bounds: MeasurementSceneBounds | null,
  camera: THREE.Camera,
  viewportWidth: number,
  viewportHeight: number
) {
  if (bindings.length === 0) {
    return;
  }
  const center = bounds
    ? projectToScreen(bounds.center, camera, viewportWidth, viewportHeight)
    : null;
  const radius = bounds
    ? projectedWorldSizePx(camera, bounds.center, bounds.radius, viewportHeight)
    : 0;
  // Every read happens before any write so a frame with N callouts costs
  // one reflow, not N.
  const visible: {
    binding: MeasurementCalloutBinding;
    item: CalloutLayoutItem;
  }[] = [];
  for (const binding of bindings) {
    const anchor = projectToScreen(
      binding.anchor,
      camera,
      viewportWidth,
      viewportHeight
    );
    if (!anchor) {
      binding.element.style.marginLeft = '';
      binding.element.style.marginTop = '';
      binding.leader.style.display = 'none';
      continue;
    }
    let spanDir: { x: number; y: number } | undefined;
    if (binding.kind === 'span' && binding.spanStart && binding.spanEnd) {
      const start = projectToScreen(
        binding.spanStart,
        camera,
        viewportWidth,
        viewportHeight
      );
      const end = projectToScreen(
        binding.spanEnd,
        camera,
        viewportWidth,
        viewportHeight
      );
      if (start && end) {
        spanDir = { x: end.x - start.x, y: end.y - start.y };
      }
    }
    // The measured face's own screen box, so its label stands just outside
    // that face. A corner behind the camera leaves the box unknown and the
    // layout falls back to the model's silhouette.
    let bounds: CalloutBounds | undefined;
    if (binding.extent) {
      const corners = binding.extent.map((corner) =>
        projectToScreen(corner, camera, viewportWidth, viewportHeight)
      );
      if (
        corners.every(
          (corner): corner is { x: number; y: number } => corner !== null
        )
      ) {
        bounds = {
          minX: Math.min(...corners.map((corner) => corner.x)),
          minY: Math.min(...corners.map((corner) => corner.y)),
          maxX: Math.max(...corners.map((corner) => corner.x)),
          maxY: Math.max(...corners.map((corner) => corner.y))
        };
      }
    }
    visible.push({
      binding,
      item: {
        anchor,
        width: binding.element.offsetWidth || 1,
        height: binding.element.offsetHeight || 1,
        kind: binding.kind,
        spanDir,
        bounds
      }
    });
  }
  const placements = layoutMeasurementCallouts(
    visible.map((entry) => entry.item),
    { width: viewportWidth, height: viewportHeight, center, radius }
  );
  for (let index = 0; index < visible.length; index += 1) {
    const entry = visible[index];
    const placement = placements[index];
    if (!entry || !placement) {
      continue;
    }
    const { binding, item } = entry;
    const offsetX = placement.x - item.anchor.x;
    const offsetY = placement.y - item.anchor.y;
    binding.element.style.marginLeft = offsetX ? `${offsetX}px` : '';
    binding.element.style.marginTop = offsetY ? `${offsetY}px` : '';
    // The leader runs from the pill's border back to the anchor point. It
    // lives inside the pill, so its geometry is relative to the pill centre.
    const backX = item.anchor.x - placement.x;
    const backY = item.anchor.y - placement.y;
    const distance = Math.hypot(backX, backY);
    if (!placement.leader || distance < 1e-3) {
      binding.leader.style.display = 'none';
      continue;
    }
    const unitX = backX / distance;
    const unitY = backY / distance;
    const edge = Math.min(
      Math.abs(unitX) > 1e-6 ? item.width / 2 / Math.abs(unitX) : Infinity,
      Math.abs(unitY) > 1e-6 ? item.height / 2 / Math.abs(unitY) : Infinity
    );
    const length = distance - edge - 3;
    if (length < 6) {
      binding.leader.style.display = 'none';
      continue;
    }
    binding.leader.style.display = '';
    binding.leader.style.width = `${length.toFixed(1)}px`;
    binding.leader.style.transform = `rotate(${THREE.MathUtils.radToDeg(
      Math.atan2(backY, backX)
    ).toFixed(2)}deg) translateX(${edge.toFixed(1)}px)`;
  }
}

/** D07: one model PMI label in the viewport, for the card layout below. */
interface PmiCardBinding {
  /** The zero-size CSS2D element at the dot on the face. */
  element: HTMLDivElement;
  /** The card: the frame or datum symbol, up and right of the dot. */
  frame: HTMLDivElement;
  /** The line from the dot to a card raised off its usual place. */
  leader: HTMLDivElement;
  /** The label object, placed at `anchor`. */
  label: CSS2DObject;
  /**
   * The occurrence of the entry's body the label is drawn on, by the id the
   * viewer draws it under: in Assemble the body itself or a copy
   * (`assembly-instance:`), each posed apart.
   */
  bodyId: string;
  /** Where the dot sits on the body as modelled. */
  modelAnchor: THREE.Vector3;
  /** Where the dot is drawn: `modelAnchor` through the body's shown pose. */
  anchor: THREE.Vector3;
  /**
   * The card's size, CSS px, read once it is laid out. Its SVG carries a
   * fixed width and height, and a selection change builds new labels, so
   * the size never changes under a binding and the frame loop need not
   * force a layout to read it again.
   */
  size: { width: number; height: number } | null;
}

/**
 * #2263: the ids a body's PMI labels are drawn under in Assemble, one per
 * part that draws the body's own geometry: the body itself, or a copy's
 * `assembly-instance:` id. Model PMI resolves on that geometry alone, so a
 * part drawn from its own row (#2808) — another build, perhaps not built
 * yet or not drawn — carries none, and a body only such parts stand for
 * maps to no ids. A body no part stands for is absent and keeps one label.
 */
function pmiOccurrences(
  renderBodyByComponent: ReadonlyMap<string, string> | undefined,
  bodyByComponent: ReadonlyMap<string, string | null> | undefined,
  copiesByBody: ReadonlyMap<string, readonly string[]> | undefined
): ReadonlyMap<string, readonly string[]> | null {
  if (!renderBodyByComponent || !bodyByComponent) return null;
  const occurrences = new Map<string, string[]>();
  for (const [componentId, renderId] of renderBodyByComponent) {
    const bodyId = bodyByComponent.get(componentId);
    if (!bodyId) continue;
    const ids = occurrences.get(bodyId) ?? [];
    if (renderId === bodyId || copiesByBody?.get(bodyId)?.includes(renderId))
      ids.push(renderId);
    occurrences.set(bodyId, ids);
  }
  return occurrences;
}

/**
 * #2263: draws each model PMI label through its body's shown pose. Assemble
 * draws a component body by an object matrix (its solved joint pose, any
 * explode offset included) rather than rebuilding it, so a dot left at its
 * modelled anchor stays behind while the part moves. A body Assemble does
 * not pose — Build, or a body that is no component — keeps its anchor.
 */
function posePmiCards(
  bindings: readonly PmiCardBinding[],
  matrices: ReadonlyMap<string, readonly number[]> | undefined
) {
  const pose = new THREE.Matrix4();
  for (const binding of bindings) {
    const matrix = matrices?.get(binding.bodyId);
    binding.anchor.copy(binding.modelAnchor);
    if (matrix) binding.anchor.applyMatrix4(pose.fromArray(matrix));
    binding.label.position.copy(binding.anchor);
  }
}

/**
 * #2376: keeps model PMI cards from covering each other. Two frames on one
 * bore anchor a few pixels apart, so their cards (each a fixed step up and
 * right of its dot) landed on top of each other. `stackPmiCards` lays them
 * out against this frame's camera — a card that would overlap an earlier
 * one rises above it, or drops below where rising would leave the view —
 * and this applies the result as a translate on the card plus a leader
 * back to its dot. Rewritten from scratch every frame, like
 * `updateMeasurementCallouts`; a card's size is read once, before any
 * write.
 */
function updatePmiCards(
  bindings: readonly PmiCardBinding[],
  camera: THREE.Camera,
  viewportWidth: number,
  viewportHeight: number
) {
  if (bindings.length === 0) {
    return;
  }
  const visible: {
    binding: PmiCardBinding;
    anchor: { x: number; y: number };
    width: number;
    height: number;
  }[] = [];
  for (const binding of bindings) {
    const anchor =
      binding.element.style.display === 'none'
        ? null
        : projectToScreen(
            binding.anchor,
            camera,
            viewportWidth,
            viewportHeight
          );
    if (!anchor) {
      continue;
    }
    if (!binding.size?.width) {
      binding.size = {
        width: binding.frame.offsetWidth,
        height: binding.frame.offsetHeight
      };
    }
    visible.push({ binding, anchor, ...binding.size });
  }
  const placements = stackPmiCards(visible, viewportHeight);
  const placed = new Set<PmiCardBinding>();
  for (let index = 0; index < visible.length; index += 1) {
    const entry = visible[index];
    const placement = placements[index];
    if (!entry || !placement) {
      continue;
    }
    placed.add(entry.binding);
    const { frame, leader } = entry.binding;
    const transform = placement.offsetY
      ? `translateY(${placement.offsetY.toFixed(1)}px)`
      : '';
    if (frame.style.transform !== transform) {
      frame.style.transform = transform;
    }
    if (!placement.leader) {
      leader.style.display = 'none';
      continue;
    }
    // From the dot (the element's origin) to the card's nearest corner.
    const { x: toX, y: toY } = placement.leaderEnd;
    leader.style.display = '';
    leader.style.width = `${Math.hypot(toX, toY).toFixed(1)}px`;
    leader.style.transform = `rotate(${THREE.MathUtils.radToDeg(
      Math.atan2(toY, toX)
    ).toFixed(2)}deg)`;
  }
  // A card off screen or behind the camera starts from its usual place.
  for (const binding of bindings) {
    if (placed.has(binding)) {
      continue;
    }
    binding.frame.style.transform = '';
    binding.leader.style.display = 'none';
  }
}

interface FaceDragState {
  pointerId: number;
  selection: TopologySelection;
  /** Pick detail captured at drag start, forwarded on click-through. */
  detail: PickDetail;
  object: THREE.Object3D;
  axis: DirectEditAxis;
  side: -1 | 1;
  initialValue: number;
  latestValue: number;
  startX: number;
  startY: number;
  directionX: number;
  directionY: number;
  pixelsPerUnit: number;
  initialPosition: THREE.Vector3;
  initialScale: THREE.Vector3;
}

interface MoveDragState {
  pointerId: number;
  kind: 'axis' | 'ring' | 'center';
  axis: MoveAxis;
  /** Gizmo center at drag start (base center + translation). */
  pivot: THREE.Vector3;
  axisDirection: THREE.Vector3;
  startT: number;
  ringU: THREE.Vector3;
  ringV: THREE.Vector3;
  startAngle: number;
  startX: number;
  startY: number;
  cameraRight: THREE.Vector3;
  cameraUp: THREE.Vector3;
  worldPerPixel: number;
  startTranslation: MovePreview['translation'];
  startRotation: MovePreview['rotationDeg'];
  /** Moving thing's center with zero translation; snap math needs where it rests. */
  restingCenter: THREE.Vector3;
  snapMove: number;
  snapRotate: number;
  /**
   * Newest values this drag produced. The workspace is told once, when the
   * drag settles, so the value it commits is this rather than whatever the
   * last render happened to see.
   */
  pendingValues: {
    translation: MovePreview['translation'];
    rotation: MovePreview['rotationDeg'];
    /** M10: where a pivot-handle drag left the pivot. */
    pivot?: MovePreview['translation'];
  } | null;
  /**
   * M10: this drag places the pivot, not the body. Set for an arrow or the
   * centre handle while the Move's pivot mode is on; rings still turn.
   */
  pivotMode: boolean;
  /** The pivot (rotation centre) at drag start. */
  startPivot: THREE.Vector3;
}

// Selection colours live with hover's in the viewport's semantics table. They
// were declared here while hover was declared there, which is how one state's
// language drifted out of sight of the other's.
const SELECTION_EMISSIVE = SELECTION_SEMANTICS.selected.bodyEmissive;
const SELECTED_FACE_COLOR = SELECTION_SEMANTICS.selected.face;
const SELECTED_FACE_OPACITY = SELECTION_SEMANTICS.selected.faceOpacity;
const SELECTED_FACE_HIDDEN_OPACITY =
  SELECTION_SEMANTICS.selected.hiddenFaceOpacity;
/** Stable default, so an absent prop does not rerun the bodies pass. */
const NO_FOCUS_FACES: readonly TopologySelection[] = [];
/** M10: how long after a point pick a native double click still belongs to it. */
const POINT_PICK_DOUBLE_CLICK_MS = 800;
/**
 * Face opacity of a body Assemble shows only as context (not a component),
 * on top of its own opacity and X-ray.
 */
const ASSEMBLY_DIMMED_OPACITY = 0.25;
/**
 * Scratch vector for the snap projectors. They run once per candidate — every
 * edge endpoint and face centre of every other body — on each frame of a move
 * drag, and each call used to allocate.
 */
const SNAP_PROJECT_SCRATCH = new THREE.Vector3();

/**
 * Disarms a rig by fading it out rather than deleting it mid-frame.
 *
 * Rigs whose gesture is still running, or which cannot ease, are disposed as
 * before — a rig being torn down because its body was replaced has nothing
 * left to fade against.
 */
/**
 * How far a body reaches behind a face along its normal, from the rendered
 * mesh: the far end of the dimension an offset handle draws. Exact for the
 * mesh as drawn; null when nothing lies behind the face.
 */

/**
 * Whether two offset handles arm the same face the same way. Preview profiles
 * are rebuilt with every derivation, so only which kind is present counts.
 */
function sameOffsetHandleTarget(
  a: OffsetHandleTarget,
  b: OffsetHandleTarget
): boolean {
  const sameVector = (
    u: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number }
  ) => u.x === v.x && u.y === v.y && u.z === v.z;
  return (
    a.bodyId === b.bodyId &&
    a.topologyId === b.topologyId &&
    sameVector(a.point, b.point) &&
    sameVector(a.normal, b.normal) &&
    a.totalBaseline === b.totalBaseline &&
    a.totalSense === b.totalSense &&
    !a.linearProfilePreview === !b.linearProfilePreview &&
    !a.gearHeightProfilePreview === !b.gearHeightProfilePreview &&
    !a.stepProfilePreview === !b.stepProfilePreview &&
    !a.profilePreview === !b.profilePreview
  );
}

/** Whether two cylinder handles resize the same wall from the same pick. */
function sameCylinderHandleTarget(
  a: CylinderRadiusHandleTarget,
  b: CylinderRadiusHandleTarget
): boolean {
  const same = (
    u: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number }
  ) => u.x === v.x && u.y === v.y && u.z === v.z;
  return (
    a.bodyId === b.bodyId &&
    a.topologyId === b.topologyId &&
    a.originalRadius === b.originalRadius &&
    same(a.point, b.point) &&
    same(a.radialDirection, b.radialDirection) &&
    same(a.axisStart, b.axisStart) &&
    same(a.axisEnd, b.axisEnd)
  );
}

/**
 * Where the live edge rig stands and how it moves: `edgePullPlacement`'s
 * arrow `reach` for the armed operation, or a picked fillet's own. Absent,
 * the arrow moves a unit per unit of value.
 */
type EdgeRigPlacement = NonNullable<EdgeHandleTarget['placement']>;

/** Whether two edge handles round the same edge with the same tool. */
function sameEdgeHandleTarget(
  a: EdgeHandleTarget,
  b: EdgeHandleTarget
): boolean {
  return (
    a.bodyId === b.bodyId && a.topologyId === b.topologyId && a.op === b.op
  );
}

function sameEdgeRigPlacement(a: EdgeRigPlacement, b: EdgeRigPlacement) {
  const near = (
    u: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number }
  ) =>
    Math.abs(u.x - v.x) < 1e-9 &&
    Math.abs(u.y - v.y) < 1e-9 &&
    Math.abs(u.z - v.z) < 1e-9;
  return (
    near(a.origin, b.origin) &&
    near(a.direction, b.direction) &&
    Math.abs((a.reach ?? 1) - (b.reach ?? 1)) < 1e-9 &&
    Math.abs((a.baseValue ?? 0) - (b.baseValue ?? 0)) < 1e-9
  );
}

/** Screen gap between a pin's centre and its value chip. */
const PIN_CHIP_GAP_PX = 44;

/** Air kept between a push/pull's arrow or value and the side sheet. */
const SIDE_SHEET_HANDLE_MARGIN_PX = 16;

/** Air kept between a handle and the controls riding a phone's sheet. */
const FOOT_SHEET_HANDLE_MARGIN_PX = 12;

/** The stage's top band a lifted handle stays under: the status line. */
const FOOT_SHEET_STATUS_CLEAR_PX = 56;

/**
 * What a handle's value chip and its tag come out from under, besides the
 * right lane: the model panels, the tool column's rail at the stage's left
 * edge (a pick's face tools), and the modeling guide. The column itself
 * spans the stage's height without taking presses, so its children are what
 * stand there. Clamped to the stage's left edge at a phone width, the
 * offset pair sat under the face tools, which took the press meant for the
 * value, and below Objects it sat under the folded guide.
 */
const HANDLE_CHIP_OBSTACLES = `${MODEL_PANEL_OBSTACLES}, .workspace-column-float > *, .workspace-tour`;

/**
 * A pinned handle's grip and its arrow, whichever way it points. Less above
 * than below, so the pair has one nearest place: level, rounding picked the
 * other side every frame.
 */
const PIN_KEEP_OUT_PX = { beside: 12, above: 40, below: 52 } as const;

/**
 * How far inside the right lane's edge a pin's value chip may start before
 * it swaps to the pin's other side: room for the chip itself.
 */
const CHIP_LANE_CLEARANCE_PX = 72;
/** A dimension line shorter than this on screen cannot carry its label. */
const LINE_LABEL_MIN_PX = 150;
/** Air between the mode tag and the value pill along the line. */
const LINE_LABEL_GAP_PX = 6;
/** What a dragged edge label must not lie under, beyond the model panels. */
const EDGE_LABEL_OBSTACLES =
  '.workspace-column, .command-flyout, .selection-rail, .view-rail';
/** Below this the edge arrow is too head-on to lay its label along. */
const EDGE_LABEL_MIN_AXIS_PX = 8;
/** Room an edge label leaves before the right lane's edge. */
const CHIP_LANE_MARGIN_PX = 8;
const E2E_CANVAS_HOOKS_ENABLED =
  (
    import.meta.env as unknown as {
      VITE_E2E?: string;
    }
  ).VITE_E2E === '1';
/**
 * Counts the viewer's renders for an e2e probe that assigns an object to
 * `window.__ozRenderCounts` (a panel drag must not re-render it at all).
 * E2E builds only, and then a single property read per render.
 */
function noteE2ERender() {
  const counts = (window as { __ozRenderCounts?: Record<string, number> })
    .__ozRenderCounts;
  if (counts && typeof counts === 'object') {
    counts.ModelViewer = (counts.ModelViewer ?? 0) + 1;
  }
}
/**
 * How far inside the canvas edge a new body must sit to count as on screen,
 * in normalized device units per side: a body touching the edge reads as
 * cut off.
 */
const AUTO_FRAME_MARGIN_NDC = 0.04;
/**
 * The band a creation preview keeps clear inside the stage it is framed
 * into, as a share of the stage's half-size per side: room for the arrows
 * that stand off its faces and the value chips at their tips.
 */
const CREATION_FRAME_MARGIN = 0.16;
const SKETCH_SELECTED_COLOR = 0x9eb8ff;
const RIGHT_PAN_TARGET_EPSILON = 1e-9;
/**
 * How long after the last finger lifts a native dblclick is the browser's
 * echo of a double tap the touch layer already handled.
 */
const TOUCH_DBLCLICK_ECHO_MS = 700;
/**
 * How long after a pen lifts a new finger is still taken for the hand that
 * held it, rather than a gesture (L02 slice 6).
 */
const PALM_REJECT_AFTER_PEN_MS = 300;
/** Safari's non-standard pinch and rotate events, which zoom the page. */
const SAFARI_GESTURE_EVENTS = [
  'gesturestart',
  'gesturechange',
  'gestureend'
] as const;

/**
 * A control the keyboard is moving through (focus the browser would ring),
 * as opposed to a button that merely kept focus after a click. Tab belongs
 * to focus navigation there, not to the sketch's snap cycling.
 */
function keyboardFocusInUi(): boolean {
  const focused = document.activeElement;
  return (
    focused instanceof HTMLElement &&
    focused !== document.body &&
    focused.matches(':focus-visible')
  );
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches('input, textarea, select, [role="textbox"]'))
  );
}

/** Shift+F10 or the Menu key, the keyboard's right-click. */
function isContextMenuKey(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
}

/**
 * The menu key belongs to the viewport while focus is on it or nowhere in
 * particular. A focused History row, panel or button keeps its own menu.
 */
function viewportOwnsMenuKey(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target === document.body || target === document.documentElement) {
    return true;
  }
  return target.closest('.viewer-shell') !== null && !target.closest('button');
}

/**
 * Swallows the contextmenu event a browser sends after Shift+F10 or the Menu
 * key, once, so its own menu does not open over ours.
 */
function suppressNextNativeContextMenu() {
  const swallow = (event: Event) => {
    event.preventDefault();
    window.removeEventListener('contextmenu', swallow, true);
  };
  window.addEventListener('contextmenu', swallow, true);
  window.setTimeout(
    () => window.removeEventListener('contextmenu', swallow, true),
    600
  );
}

type ViewRequest = NonNullable<ModelViewerProps['viewRequest']>;

/**
 * What a 3D mouse turns the model about: the centre of the selected bodies,
 * else of every visible body. Null (an empty scene) turns about the orbit
 * target instead, as a drag does.
 */
function spaceMousePivot(
  context: Pick<SceneContext, 'bodyGroup' | 'objectsByBodyId'> | null,
  selectedBodyIds: readonly string[]
): THREE.Vector3 | null {
  if (!context) return null;
  const box = new THREE.Box3();
  for (const bodyId of selectedBodyIds) {
    const object = context.objectsByBodyId.get(bodyId);
    if (object?.visible) box.expandByObject(object);
  }
  if (box.isEmpty()) {
    for (const child of context.bodyGroup.children) {
      if (child.visible) box.expandByObject(child);
    }
  }
  return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
}

/**
 * Records the user's own request for a camera move, made at `requestedAt`
 * (`performance.now()` as they acted; now when not given), for
 * `autoCameraMove`. Never moves the stamp back.
 */
function noteCameraRequest(
  context: Pick<SceneContext, 'cameraRequestedAt'>,
  requestedAt = performance.now()
) {
  context.cameraRequestedAt = Math.max(context.cameraRequestedAt, requestedAt);
}

/**
 * Glides to a recorded view (a saved one, or the one a sheet gives back),
 * then holds it exactly: the tween moves position and target, and the
 * restore lands the orthographic zoom the glide does not carry.
 */
function glideToView(
  context: Pick<SceneContext, 'camera' | 'startCameraTween' | 'restoreView'>,
  view: ViewportCameraState,
  projection: ProjectionMode
) {
  // Glide onto the roll the view was saved holding (upside down, say), so
  // the closing restore lands where the glide already is instead of turning
  // the picture over at the end.
  const savedUp = view.up;
  context.startCameraTween(
    {
      position: new THREE.Vector3(...view.position),
      target: new THREE.Vector3(...view.target),
      near: context.camera.near,
      far: context.camera.far,
      ...(savedUp ? { up: new THREE.Vector3(...savedUp) } : {})
    },
    () => context.restoreView(view, projection),
    { ease: viewJumpEase }
  );
}

function boxCorners({ min, max }: THREE.Box3): THREE.Vector3[] {
  return Array.from(
    { length: 8 },
    (_, index) =>
      new THREE.Vector3(
        index & 1 ? max.x : min.x,
        index & 2 ? max.y : min.y,
        index & 4 ? max.z : min.z
      )
  );
}

/** A box's corners in normalized device coordinates through `camera`. */
function projectedCorners(
  box: THREE.Box3,
  camera: THREE.Camera
): THREE.Vector3[] {
  camera.updateMatrixWorld();
  return boxCorners(box).map((corner) => corner.project(camera));
}

/** The box around everything visible in `objects`. */
function visibleBox(objects: readonly THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const object of objects) if (object.visible) box.expandByObject(object);
  return box;
}

/** The roll the camera holds besides world up (a face view, a sketch). */
function heldRoll(camera: THREE.Camera): { up?: THREE.Vector3 } {
  return camera.up.z === 1 ? {} : { up: camera.up.clone() };
}

/** The whole canvas; a corner a hair past its edge still counts as on it. */
const WHOLE_CANVAS: NdcFrame = {
  minX: -1.02,
  maxX: 1.02,
  minY: -1.02,
  maxY: 1.02
};

type StageCameraRef = MutableRefObject<StageCamera>;

function cameraUse(
  context: Pick<SceneContext, 'cameraInputAt' | 'cameraRequestedAt'>
): CameraUse {
  return {
    inputAt: context.cameraInputAt(),
    requestedAt: context.cameraRequestedAt
  };
}

/** Records a fit the camera is about to make (`StageCamera.fit`). */
function noteFit(stage: StageCameraRef, canvas: HTMLElement) {
  const { width, height } = canvas.getBoundingClientRect();
  stage.current = {
    ...stage.current,
    fit: { at: performance.now(), width, height },
    resized: null
  };
}

/**
 * Records the fit a named view makes. Made beside a sheet standing over the
 * compact stage, it is owed the room that sheet leaves: Top, chosen on a
 * phone's Display page, stayed small in the top of the stage that page left.
 * Fit itself is owed nothing: the view it makes is the user's, and stays as
 * they put it when the sheet closes.
 */
function noteNamedFit(stage: StageCameraRef, canvas: HTMLElement) {
  noteFit(stage, canvas);
  if (!compactSheetCovers(canvas)) return;
  stage.current = {
    ...stage.current,
    held: { view: null, at: performance.now() }
  };
}

type HeldContext = Pick<
  SceneContext,
  | 'activeCamera'
  | 'bodyGroup'
  | 'cameraInputAt'
  | 'cameraRequestedAt'
  | 'captureView'
  | 'projection'
  | 'renderer'
>;

/**
 * Keeps the view on screen, to give back later (`lib/heldView.ts`).
 * `asItWas` gives it back however the window has changed meanwhile.
 */
function keepStageView(
  context: HeldContext,
  stage: StageCameraRef,
  asItWas = false
) {
  const { width, height } = context.renderer.domElement.getBoundingClientRect();
  const box = visibleBox(context.bodyGroup.children);
  stage.current = {
    ...stage.current,
    held: holdView(
      stage.current.held,
      {
        view: context.captureView(),
        projection: context.projection,
        at: performance.now(),
        width,
        height,
        model: boxKey(box),
        whole:
          !asItWas &&
          (box.isEmpty() ||
            cornersWithinFrame(
              projectedCorners(box, context.activeCamera),
              WHOLE_CANVAS
            )),
        fit: stage.current.fit
      },
      cameraUse(context)
    )
  };
}

/** Glides back to the view held from before a sheet, where there is one. */
function giveStageViewBack(
  context: HeldContext & Parameters<typeof glideToView>[0],
  stage: StageCameraRef
) {
  const back = viewBeforeSheet(
    stage.current.held,
    context.renderer.domElement.getBoundingClientRect(),
    cameraUse(context)
  );
  if (!back) return;
  stage.current = { ...CLEAR_STAGE_CAMERA, fit: back.fit };
  glideToView(context, back.view, back.projection);
}

/**
 * Keeps the compact stage's view before the app moves the camera for the
 * sheet standing over it, to give back once that has gone. With no sheet up
 * nothing would ask for it back, and it would wait for the next one to
 * close; the regular workspace's panels stay open, so it holds none.
 */
function holdStageView(context: HeldContext, stage: StageCameraRef) {
  if (compactSheetStands(context.renderer.domElement))
    keepStageView(context, stage);
}

/** Glides to where the model and all of `reach` stand in the clear stage. */
function frameReach(
  context: SceneContext,
  stage: StageCameraRef,
  reach: THREE.Box3
) {
  const canvas = context.renderer.domElement;
  const way = new THREE.Points(
    new THREE.BufferGeometry().setFromPoints(boxCorners(reach))
  );
  const fill = fitFill(canvas);
  const pose = computeFitPose(
    context.camera,
    [...context.bodyGroup.children.filter((child) => child.visible), way],
    context.viewDirection(),
    fill.margin,
    measureClearStageRequestFrame(canvas),
    fill
  );
  noteFit(stage, canvas);
  context.startCameraTween(
    pose,
    () => {
      if (context.projection === 'orthographic') context.syncOrthographic(true);
    },
    { ease: viewJumpEase }
  );
}

export function startRequestedView(
  context: Pick<
    SceneContext,
    | 'camera'
    | 'controls'
    | 'hasFitCamera'
    | 'startCameraTween'
    | 'restoreView'
    | 'cancelCameraTween'
    | 'requestRender'
    | 'cameraRequestedAt'
    | 'projection'
    | 'syncOrthographic'
  >,
  request: ViewRequest,
  handled: MutableRefObject<{ context: object; nonce: number } | null>,
  /** Where a named view lands instead, when it would lose the model. */
  framed?: (view: CameraPose, direction: THREE.Vector3) => CameraPose | null
) {
  if (
    handled.current?.context === context &&
    handled.current.nonce === request.nonce
  ) {
    return;
  }
  handled.current = { context, nonce: request.nonce };
  // An explicit view selection owns the camera even if it arrives before the
  // first body. Otherwise that body's automatic fit can cancel this glide.
  context.hasFitCamera = true;
  // Nor may a clearance asked for before it replace it (`autoCameraMove`).
  noteCameraRequest(context, request.requestedAt);
  const { camera, controls } = context;
  const target = request.view;
  if (typeof target === 'object' && 'pose' in target && target.instant) {
    context.cancelCameraTween();
    context.restoreView(target.pose, target.projection);
    context.requestRender();
    return;
  }
  if (typeof target === 'object' && 'pose' in target) {
    glideToView(context, target.pose, target.projection);
    return;
  }
  const distance = Math.max(camera.position.distanceTo(controls.target), 1);
  const direction = viewDirectionFor(target);
  const view: CameraPose = {
    position: controls.target.clone().addScaledVector(direction, distance),
    target: controls.target.clone(),
    near: camera.near,
    far: camera.far
  };
  const fit = framed?.(view, direction) ?? null;
  context.startCameraTween(
    fit ?? view,
    // A fit changes the zoom, which an orthographic view takes at its end.
    fit
      ? () => {
          if (context.projection === 'orthographic')
            context.syncOrthographic(true);
        }
      : undefined,
    { ease: viewJumpEase }
  );
}

/**
 * The compact stage's answer to a named view that turns the model out of it.
 * A view turns about the camera's target, which a fit beside a sheet or
 * above a tray slides off the model's middle: Top, tapped on a phone's cube
 * over a part fitted a moment before, cut a third of it off the screen. One
 * that was all in view is fitted from there, and so is any view of a part
 * nobody has moved since it was fitted (`wasFit`): Front stood it against
 * the left edge. A close look at part of it keeps its zoom, as everywhere.
 */
function stageNamedView(
  context: Pick<
    SceneContext,
    'activeCamera' | 'bodyGroup' | 'camera' | 'renderer'
  >,
  stage: StageCameraRef,
  view: CameraPose,
  direction: THREE.Vector3,
  wasFit: boolean
): CameraPose | null {
  const canvas = context.renderer.domElement;
  if (!canvas.closest('.app-shell[data-shell="compact"]')) return null;
  const targets = context.bodyGroup.children.filter((child) => child.visible);
  const box = visibleBox(targets);
  if (
    box.isEmpty() ||
    !cornersWithinFrame(
      projectedCorners(box, context.activeCamera),
      WHOLE_CANVAS
    )
  )
    return null;
  const camera = context.camera.clone();
  camera.position.copy(view.position);
  camera.quaternion.copy(tweenOrientationFor(direction));
  if (!wasFit && cornersClearOfStage(canvas, projectedCorners(box, camera)))
    return null;
  const fill = fitFill(canvas);
  noteNamedFit(stage, canvas);
  return computeFitPose(
    context.camera,
    targets,
    direction,
    fill.margin,
    measureClearStageRequestFrame(canvas),
    fill
  );
}

const NO_PMI_LABELS: readonly ViewerPmiLabel[] = [];
const NO_CLEAR_STAGE_REQUESTS: readonly ClearStageRequest[] = [];

export function ModelViewer({
  deferShaderWarmup = false,
  bodies: suppliedBodies,
  parameterVisualPreview = null,
  sketches,
  measurementAnnotations,
  pmiLabels = NO_PMI_LABELS,
  selectedBodyIds: incomingSelectedBodyIds,
  bodyPickRoles = null,
  bodyPickLabelsHidden = false,
  selectedTopology: incomingSelectedTopology,
  previewFaceHighlights: incomingPreviewFaceHighlights,
  focusFaces: incomingFocusFaces = NO_FOCUS_FACES,
  measureHighlights = NO_FOCUS_FACES,
  selectionCallout: incomingSelectionCallout = null,
  pickLabel: incomingPickLabel = true,
  focusGhostBodies: incomingFocusGhostBodies,
  selectedEdges: incomingSelectedEdges,
  pickListEnabled,
  settings,
  exactSection,
  fitSignal,
  fitRequestedAt,
  finishSketchCurveSignal = 0,
  autoFrame = null,
  creationFrame = null,
  clearStageRequests = NO_CLEAR_STAGE_REQUESTS,
  viewRequest,
  normalToFaceRequest,
  units,
  editableBodyIds,
  dragsHeldByCommand = false,
  movePreview,
  moveCommitHold,
  appearancePreview,
  projection,
  initialView,
  onViewChange,
  onViewSettled,
  onGeometryPresented,
  geometryTrace: incomingGeometryTrace,
  onBodiesDrawnElsewhere,
  onSectionOverlap,
  sectionMoving = false,
  analysisOverlay = null,
  onWheelDeviceLearned,
  orientationRef,
  orientationDragRef,
  normalToSketchRef,
  scaleIndicatorRef,
  sketchGridReadoutRef,
  frameStatsRef,
  onSelectTopology,
  topologyPicksHeld = false,
  onSelectEdgeChain,
  selectionFilter,
  onBoxSelect,
  onSketchBoxSelect,
  onBoxSelectTopology,
  fieldOfView = VIEWPORT_FIELD_OF_VIEW_BOUNDS.default,
  xrayOpacity = XRAY_OPACITY_BOUNDS.default / 100,
  tangentEdges = DEFAULT_TANGENT_EDGE_STYLE,
  offsetHandle: incomingOffsetHandle,
  offsetSetTicks = null,
  offsetDragTarget,
  onOffsetPreview,
  onOffsetProxyShown,
  onCylinderRadiusProxyShown,
  onOffsetCommit,
  onOffsetCancel,
  offsetPreviewInvalid,
  offsetPreviewLimit = null,
  offsetWallContact = false,
  previewDeferred,
  onOpenOffsetKeypad,
  onOffsetTotalOffered,
  keypadAnchorRef,
  offsetSetterRef,
  cylinderRadiusHandle: incomingCylinderRadiusHandle,
  cylinderDimensionMode,
  onCylinderDimensionModeChange,
  cylinderRadiusLabelSetterRef,
  onCylinderRadiusPreview,
  onCylinderRadiusCommit,
  onCylinderRadiusCancel,
  onRetakeLockedHandle,
  onOpenCylinderRadiusKeypad,
  cancelDirectManipulationRef,
  openExactEntryRef,
  edgeHandle: incomingEdgeHandle,
  onEdgeRadiusPreview,
  onEdgeCommit,
  onEdgeCancel,
  onOpenEdgeKeypad,
  onToggleEdgeOp,
  onDirectManipulationChange,
  sketchViews,
  selectedProfileIds,
  profileSelectionMode,
  onSelectRegion,
  onBoxSelectRegions,
  onHoverRegion,
  planePickerArmed,
  footprintPicker = null,
  onFootprint,
  datumPlanes,
  datumAxes,
  pickedEdgeLines,
  datumMarkers,
  referenceImages,
  loadReferenceImage,
  planePickerOffset,
  onPickPlane,
  axisPicker = null,
  onPickAxis,
  commandHandles = EMPTY_COMMAND_HANDLES,
  onCommandHandlePreview,
  onCommandHandleRelease,
  onOpenCommandKeypad,
  onToggleCommandInstance,
  commandSetterRef: commandSetterRefProp,
  keypadAnchorOwner,
  curvePicker = null,
  onPickCurve,
  onPickDatum,
  placementPlane = null,
  onPlacementClick,
  commentPins,
  onCommentPinClick,
  commentPlacing = false,
  onMeasurePreview,
  measureSnapKinds,
  onPointPick,
  regionHandle,
  modelPanelsHidden = false,
  facePickOnly = false,
  sectionPlanePick = false,
  facePickSurfaces = null,
  wholeBodyPick = false,
  faceSetPickBodyId = null,
  facePickOverEdges = false,
  sketchMode,
  sketchFillet,
  sketchEdit,
  sketchTextAnchorRef,
  onSketchCommit,
  onSketchCommitComposite,
  onEditSketchDimension,
  onMoveSketchDimension,
  onSelectSketchConstraint,
  onSketchConstraintSelectionShown,
  onSketchDrawingChange,
  onSketchSplineProgress,
  onSketchSlotEntry,
  onSketchSlotStage,
  sketchMoveEnabled = false,
  onSketchMoveChange,
  onSketchMoveCommit,
  onSketchSelectionMoveCommit,
  onSketchSelectObject,
  onSelectSketchProfile,
  onEditSketch,
  canEditSketch,
  onResizePrimitiveFace,
  onMovePreviewChange,
  moveValuesSetterRef,
  viewportImageRef,
  onContextMenu,
  onTouchHistory,
  touchModifiers = NO_TOUCH_MODIFIERS,
  pencilDrawsOnly = true,
  assemblyView = null
}: ModelViewerProps) {
  if (E2E_CANVAS_HOOKS_ENABLED) noteE2ERender();
  const drawingBodiesRef = useRef<
    readonly GeometryBodyRepresentation[] | undefined
  >(undefined);
  const renderBodies = useMemo(() => {
    const result = reuseRenderBodies(drawingBodiesRef.current, suppliedBodies);
    drawingBodiesRef.current = result;
    return result;
  }, [suppliedBodies]);
  const {
    bodies: preparedBodies,
    preparing,
    presentation,
    waiting: waitingBodies
  } = usePreparedBodies(
    renderBodies,
    {
      selectedBodyIds: incomingSelectedBodyIds,
      selectedTopology: incomingSelectedTopology,
      previewFaceHighlights: incomingPreviewFaceHighlights,
      focusFaces: incomingFocusFaces,
      selectionCallout: incomingSelectionCallout,
      pickLabel: incomingPickLabel,
      focusGhostBodies: incomingFocusGhostBodies,
      selectedEdges: incomingSelectedEdges,
      offsetHandle: incomingOffsetHandle,
      cylinderRadiusHandle: incomingCylinderRadiusHandle,
      edgeHandle: incomingEdgeHandle
    },
    sketchMode !== null
  );
  const assemblyCopies = assemblyView?.copiesByBody;
  // #2263: which parts each PMI-carrying body is drawn as. The part maps
  // keep their identity across playback frames, so labels are not rebuilt.
  const assemblyRenderBodyByComponent = assemblyView?.renderBodyByComponent;
  const assemblyBodyByComponent = assemblyView?.bodyByComponent;
  const pmiPartBodies = useMemo(
    () =>
      pmiOccurrences(
        assemblyRenderBodyByComponent,
        assemblyBodyByComponent,
        assemblyCopies
      ),
    [assemblyRenderBodyByComponent, assemblyBodyByComponent, assemblyCopies]
  );
  const bodies = useMemo(
    () => assemblyRenderBodies(preparedBodies, assemblyCopies),
    [preparedBodies, assemblyCopies]
  );
  // Selection and rigs describe the same projection as the bodies on screen,
  // including intermediate worker replies during rapid previews. Whether the
  // pick wears its chip rides with the chip's content: taken live while the
  // content waited for a dense body's preparation, a commit that dropped the
  // card lit the held frame's chip (verbs, "Validating") over the model.
  const {
    selectedBodyIds: modelBodyIds,
    selectedTopology: modelTopology,
    previewFaceHighlights,
    focusFaces: modelFocusFaces,
    selectionCallout,
    pickLabel,
    focusGhostBodies,
    selectedEdges: modelEdges,
    offsetHandle,
    cylinderRadiusHandle,
    edgeHandle
  } = presentation!;
  /** M11 (D2): whether a command holds edges drawn as picked lines. */
  const holdsPickedEdgeLines = (pickedEdgeLines?.length ?? 0) > 0;
  const geometryTrace = preparing ? undefined : incomingGeometryTrace;
  // Bodies shown as their preparation returns: the opening fit frames them too.
  const waitingBodiesRef = useRef(waitingBodies);
  waitingBodiesRef.current = waitingBodies;
  const deferShaderWarmupRef = useRef(deferShaderWarmup);
  deferShaderWarmupRef.current = deferShaderWarmup;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const contextRef = useRef<SceneContext | null>(null);
  /** The opening fit following the stage under the cover (see its use). */
  const openingFollowRef = useRef(0);
  useEffect(() => () => cancelAnimationFrame(openingFollowRef.current), []);
  /** An opening fit waiting for a hand to leave the viewport (#2768). */
  const openingFitWaitsRef = useRef(false);
  /**
   * Counts opening fits settled after such a wait: a clear-stage request
   * that met the unframed body is looked at again (review on #2924).
   */
  const [openingFitSettled, setOpeningFitSettled] = useState(0);
  /** The Assemble workspace's posing, glyphs and drags (AS02). */
  const assemblyViewportRef = useRef<AssemblyViewport | null>(null);
  /**
   * Bodies Assemble dims: the live bodies that are not components. A string
   * so the bodies pass re-runs when the set changes, not on every playback
   * frame that hands over a new view model.
   */
  const assemblyDimmedKey = assemblyView
    ? assemblyView.otherBodyIds.join('\n')
    : null;
  /** The saved pose View and Tweak draw: one object for as long as it holds. */
  const restPose = assemblyView?.atRest ? assemblyView : null;
  /** Every selected assembly part is highlighted, including an additive pair. */
  const assemblySelectedComponentIds = useAssemblyRuntime(
    (s) => s.selectedComponentIds
  );
  const assemblySelectedBodyKey = assemblySelectedComponentIds
    .flatMap((id) => {
      const bodyId = assemblyView?.renderBodyByComponent.get(id);
      return bodyId ? [bodyId] : [];
    })
    .join('\n');
  const assemblySelectedBodyIds = useMemo(
    () =>
      new Set(
        assemblySelectedBodyKey ? assemblySelectedBodyKey.split('\n') : []
      ),
    [assemblySelectedBodyKey]
  );
  const topologyPickListRef = useRef<TopologyPickList | null>(null);
  // At rest a part's further occurrences are drawn here alone: a pick on
  // one is on the body they share, and shows on the one that was picked.
  const [pickedCopies, setPickedCopies] = useState<PickedAssemblyCopies>(
    () => new Map()
  );
  const notePick = (drawn: BodyId | undefined, additive: boolean) =>
    setPickedCopies((picked) =>
      copiesAfterPick(assemblyView, picked, drawn, additive)
    );
  const onModel = (selection: TopologySelection): TopologySelection => {
    const bodyId = pickedAssemblyBody(assemblyView, selection.bodyId);
    return bodyId === selection.bodyId ? selection : { ...selection, bodyId };
  };
  const {
    selectedBodyIds,
    selectedTopology,
    selectedEdges,
    focusFaces,
    shownCopies
  } = useMemo(() => {
    const model = {
      selectedBodyIds: modelBodyIds,
      selectedTopology: modelTopology,
      selectedEdges: modelEdges,
      focusFaces: modelFocusFaces
    };
    // None while the parts stand as modelled: no copies are drawn then.
    const shownCopies = new Map(
      [...copiesStillPicked(pickedCopies, model)].filter(([source, copy]) =>
        assemblyCopies?.get(source as BodyId)?.includes(copy as BodyId)
      )
    );
    return { ...selectionOnCopies(model, shownCopies), shownCopies };
  }, [
    modelBodyIds,
    modelTopology,
    modelEdges,
    modelFocusFaces,
    pickedCopies,
    assemblyCopies
  ]);
  // Only as the selection moves on: a pick can be noted before it lands.
  useEffect(() => {
    setPickedCopies((picked) =>
      copiesStillPicked(picked, {
        selectedBodyIds: modelBodyIds,
        selectedTopology: modelTopology,
        selectedEdges: modelEdges
      })
    );
  }, [modelBodyIds, modelTopology, modelEdges]);
  const selectTopology: typeof onSelectTopology = (
    selection,
    additive,
    detail
  ) => {
    notePick(selection?.bodyId, additive);
    onSelectTopology(selection && onModel(selection), additive, detail);
  };
  const onSelectTopologyRef = useRef(selectTopology);
  onSelectTopologyRef.current = selectTopology;
  const facePickOnlyRef = useRef(facePickOnly);
  facePickOnlyRef.current = facePickOnly;
  const sectionPlanePickRef = useRef(sectionPlanePick);
  sectionPlanePickRef.current = sectionPlanePick;
  const facePickSurfacesRef = useRef(facePickSurfaces);
  facePickSurfacesRef.current = facePickSurfaces;
  const wholeBodyPickRef = useRef(wholeBodyPick);
  wholeBodyPickRef.current = wholeBodyPick;
  const faceSetPickBodyIdRef = useRef(faceSetPickBodyId);
  faceSetPickBodyIdRef.current = faceSetPickBodyId;
  const facePickOverEdgesRef = useRef(facePickOverEdges);
  facePickOverEdgesRef.current = facePickOverEdges;
  const topologyPicksHeldRef = useRef(topologyPicksHeld);
  topologyPicksHeldRef.current = topologyPicksHeld;
  const selectEdgeChain: typeof onSelectEdgeChain = (selections) => {
    notePick(selections[0]?.bodyId, false);
    onSelectEdgeChain(selections.map(onModel));
  };
  const onSelectEdgeChainRef = useRef(selectEdgeChain);
  onSelectEdgeChainRef.current = selectEdgeChain;
  // Read per pick rather than rebuilding the scene: changing the filter must
  // not dispose the drag rigs mid-gesture.
  const selectionFilterRef = useRef(selectionFilter);
  selectionFilterRef.current = selectionFilter;
  const pickListEnabledRef = useRef(pickListEnabled);
  pickListEnabledRef.current = pickListEnabled;
  const onBoxSelectRef = useRef(onBoxSelect);
  onBoxSelectRef.current = onBoxSelect;
  const onSketchBoxSelectRef = useRef(onSketchBoxSelect);
  onSketchBoxSelectRef.current = onSketchBoxSelect;
  const onBoxSelectTopologyRef = useRef(onBoxSelectTopology);
  onBoxSelectTopologyRef.current = onBoxSelectTopology;
  // X-ray is read per pick and per sweep, like the filter.
  const xrayRef = useRef(settings.xray === true);
  xrayRef.current = settings.xray === true;
  /** What every body's face opacity is multiplied by right now. */
  const xrayFactor = settings.xray === true ? xrayOpacity : 1;
  const xrayFactorRef = useRef(xrayFactor);
  xrayFactorRef.current = xrayFactor;
  // Read once, when the scene is built; the effect below follows changes.
  const fieldOfViewRef = useRef(fieldOfView);
  fieldOfViewRef.current = fieldOfView;
  const onResizePrimitiveFaceRef = useRef(onResizePrimitiveFace);
  onResizePrimitiveFaceRef.current = onResizePrimitiveFace;
  // Read by the bodies pass, which re-runs on every selection change. When
  // only the chip's content moves (a verb became available, the armed op
  // changed), the effect below refills the chip alone rather than rebuilding
  // every overlay and replaying their fades.
  const selectionCalloutRef = useRef(selectionCallout);
  selectionCalloutRef.current = selectionCallout;
  const pickLabelRef = useRef(pickLabel);
  pickLabelRef.current = pickLabel;
  const focusGhostBodiesRef = useRef(focusGhostBodies);
  focusGhostBodiesRef.current = focusGhostBodies;
  const selectionCalloutElementRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = selectionCalloutElementRef.current;
    if (element?.isConnected) {
      refreshSelectionCallout(element, selectionCallout);
      // A refilled chip changes size: one frame re-runs the clamp that
      // keeps it inside the viewport and out from under the panels.
      contextRef.current?.requestRender();
    }
  }, [selectionCallout]);
  /** Hover hysteresis; shared by the pointer frame and the body rebuild that clears hover. */
  const hoverDwellRef = useRef(new HoverDwell<PickCandidate>(hoverKeyOf));
  const onSelectSketchProfileRef = useRef(onSelectSketchProfile);
  onSelectSketchProfileRef.current = onSelectSketchProfile;
  const onEditSketchRef = useRef(onEditSketch);
  onEditSketchRef.current = onEditSketch;
  const canEditSketchRef = useRef(canEditSketch);
  canEditSketchRef.current = canEditSketch;
  const movePreviewRef = useRef(movePreview);
  movePreviewRef.current = movePreview;
  const moveCommitHoldRef = useRef(moveCommitHold);
  moveCommitHoldRef.current = moveCommitHold;
  const onMovePreviewChangeRef = useRef(onMovePreviewChange);
  onMovePreviewChangeRef.current = onMovePreviewChange;
  /** Base (untranslated) gizmo pivot: the target body's bbox center. */
  const moveCenterRef = useRef(new THREE.Vector3());
  const moveDragActiveRef = useRef(false);
  const moveGizmoHudRef = useRef<HTMLDivElement | null>(null);
  const sketchesRef = useRef(sketches);
  sketchesRef.current = sketches;
  const bodiesRef = useRef(bodies);
  bodiesRef.current = bodies;
  const cylinderRadiusHandleRef = useRef(cylinderRadiusHandle);
  cylinderRadiusHandleRef.current = cylinderRadiusHandle;
  const offsetHandleRef = useRef(offsetHandle);
  offsetHandleRef.current = offsetHandle;
  /** The selection as rendered: an exact preview may renumber the face. */
  const selectedTopologyRef = useRef(selectedTopology);
  selectedTopologyRef.current = selectedTopology;
  const selectedEdgesRef = useRef(selectedEdges);
  selectedEdgesRef.current = selectedEdges;
  const edgeHandleRef = useRef(edgeHandle);
  edgeHandleRef.current = edgeHandle;
  const cylinderDimensionModeRef = useRef(cylinderDimensionMode);
  cylinderDimensionModeRef.current = cylinderDimensionMode;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = (x, y, selection, options) =>
    onContextMenu(x, y, selection && onModel(selection), options);
  const onTouchHistoryRef = useRef(onTouchHistory);
  onTouchHistoryRef.current = onTouchHistory;
  const touchModifiersRef = useRef(touchModifiers);
  touchModifiersRef.current = touchModifiers;
  const pencilDrawsOnlyRef = useRef(pencilDrawsOnly);
  pencilDrawsOnlyRef.current = pencilDrawsOnly;
  const editableBodyIdsRef = useRef(new Set(editableBodyIds));
  editableBodyIdsRef.current = new Set(editableBodyIds);
  const dragsHeldByCommandRef = useRef(dragsHeldByCommand);
  dragsHeldByCommandRef.current = dragsHeldByCommand;
  const unitsRef = useRef(units);
  unitsRef.current = units;
  // What an overlay prints after a number: `inch` is the document's unit
  // name, `in` is what the dock and the Inspector call it on screen.
  const unitLabelRef = useRef(displayLengthName(units as UnitSystem));
  unitLabelRef.current = displayLengthName(units as UnitSystem);
  // I03: read-out chips print lengths in the display unit. `unitLabelRef`
  // stays the stored unit for what is typed and read back in it.
  const viewerShownUnits = useDisplayUnits(units as UnitSystem);
  const shownScale = convertLength(1, units as UnitSystem, viewerShownUnits);
  const shownScaleRef = useRef(shownScale);
  shownScaleRef.current = shownScale;
  const shownLabelRef = useRef(displayLengthName(viewerShownUnits));
  shownLabelRef.current = displayLengthName(viewerShownUnits);
  const displayModeRef = useRef(settings.displayMode);
  displayModeRef.current = settings.displayMode;
  const tangentEdgesRef = useRef(tangentEdges);
  tangentEdgesRef.current = tangentEdges;
  const sectionViewRef = useRef(settings.sectionView ?? null);
  sectionViewRef.current = settings.sectionView ?? null;
  const exactSectionRef = useRef(exactSection);
  exactSectionRef.current = exactSection;
  const showGridRef = useRef(settings.showGrid);
  showGridRef.current = settings.showGrid;
  const reducedMotionRef = useRef(settings.reducedMotion);
  reducedMotionRef.current = settings.reducedMotion;
  /** The body a drag-phase appearance preview is recolouring, if any. */
  const appearanceColorPreviewRef = useRef<string | null>(null);
  appearanceColorPreviewRef.current =
    appearancePreview?.color !== undefined ? appearancePreview.bodyId : null;
  /** Each body's place in the recede behind a selection, eased on and off. */
  const selectionRecedeRef = useRef<SelectionRecede | null>(null);
  selectionRecedeRef.current ??= new SelectionRecede();
  /** Whether the scene receded on the last bodies pass; null before one. */
  const sceneRecededRef = useRef<boolean | null>(null);
  const zoomToCursorRef = useRef(settings.zoomToCursor);
  zoomToCursorRef.current = settings.zoomToCursor;
  const middleDragRef = useRef(settings.middleDrag);
  middleDragRef.current = settings.middleDrag;
  const orbitModeRef = useRef(settings.orbitMode);
  orbitModeRef.current = settings.orbitMode;
  // A 3D mouse turns the model about the selection while there is one.
  const spaceMouseSelectionRef = useRef(selectedBodyIds);
  spaceMouseSelectionRef.current = selectedBodyIds;
  const pointerNavigationRef = useRef(settings.pointerNavigation);
  pointerNavigationRef.current = settings.pointerNavigation;
  const reportWorkspaceFrame = useWorkspaceFrameReady();
  const reportWorkspaceFrameRef = useRef(reportWorkspaceFrame);
  reportWorkspaceFrameRef.current = reportWorkspaceFrame;
  const initialViewRef = useRef(initialView);
  const viewRequestRef = useRef(viewRequest);
  viewRequestRef.current = viewRequest;
  const handledViewRequestRef = useRef<{
    context: object;
    nonce: number;
  } | null>(null);
  /**
   * The normal-to-face request whose glide has started. The request is never
   * cleared, so without this every later change of `bodies` (a selection, a
   * drag, a preview, a commit) glided the camera back to that face.
   */
  const handledNormalToFaceRef = useRef<{
    context: SceneContext;
    nonce: number;
  } | null>(null);
  /** The normal-to-face request last stamped as the user's own move. */
  const stampedNormalToFaceRef = useRef<{
    context: SceneContext;
    nonce: number;
  } | null>(null);
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const onGeometryPresentedRef = useRef(onGeometryPresented);
  onGeometryPresentedRef.current = onGeometryPresented;
  const geometryTraceRef = useRef(geometryTrace);
  geometryTraceRef.current = geometryTrace;
  const pendingEditFrameRef = useRef<typeof geometryTrace>(undefined);
  const pendingTracedFrameRef = useRef(false);
  const installedEditRevisionRef = useRef<typeof geometryTrace>(undefined);
  const onBodiesDrawnElsewhereRef = useRef(onBodiesDrawnElsewhere);
  onBodiesDrawnElsewhereRef.current = onBodiesDrawnElsewhere;
  const onSectionOverlapRef = useRef(onSectionOverlap);
  onSectionOverlapRef.current = onSectionOverlap;
  const sectionOverlapKeyRef = useRef('[]');
  /** The plane the section effect last cut at, as normal and constant. */
  const sectionOverlapPlaneRef = useRef('');
  const sectionMovingRef = useRef(sectionMoving);
  sectionMovingRef.current = sectionMoving;
  /**
   * The deferred overlap pass, while one is pending. Ambient occlusion waits
   * on it too, so the two settle passes land in separate frames rather than
   * stacking on one, and neither runs while the plane is still moving.
   */
  const sectionOverlapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const cancelSectionOverlap = () => {
    if (sectionOverlapTimerRef.current === null) return;
    clearTimeout(sectionOverlapTimerRef.current);
    sectionOverlapTimerRef.current = null;
  };
  const scheduleSectionOverlap = (delayMs: number) => {
    cancelSectionOverlap();
    sectionOverlapTimerRef.current = setTimeout(() => {
      sectionOverlapTimerRef.current = null;
      const live = contextRef.current;
      if (!live) return;
      const view = sectionViewRef.current;
      reportSectionOverlap(
        applySectionOverlaps(
          live.bodyGroup,
          view ? sectionClippingPlane(view) : null
        )
      );
      // Also wakes the occlusion that waited on this pass.
      live.requestRender();
    }, delayMs);
  };
  // Read by the section effects below, which run on the cut, not on every
  // render that made these.
  const sectionOverlapTimingRef = useRef({
    schedule: scheduleSectionOverlap,
    cancel: cancelSectionOverlap
  });
  sectionOverlapTimingRef.current = {
    schedule: scheduleSectionOverlap,
    cancel: cancelSectionOverlap
  };
  const analysisOverlayRef = useRef(analysisOverlay);
  analysisOverlayRef.current = analysisOverlay;
  // Null until the first analysis loads it; nothing to draw or clear before.
  const analysisOverlayModuleRef = useRef<AnalysisOverlayModule | null>(null);
  /** Reports the section pass's overlap pairs when they change. */
  const reportSectionOverlap = (pairs: SectionOverlapPair[]) => {
    // Areas are display figures: a few significant digits are all a label
    // shows, and reporting every float jitter would re-render each frame.
    const key = JSON.stringify(
      pairs.map((pair) => [pair.a, pair.b, Number(pair.area.toPrecision(4))])
    );
    if (key === sectionOverlapKeyRef.current) return;
    sectionOverlapKeyRef.current = key;
    onSectionOverlapRef.current?.(pairs);
  };
  const onViewSettledRef = useRef(onViewSettled);
  onViewSettledRef.current = onViewSettled;
  const onWheelDeviceLearnedRef = useRef(onWheelDeviceLearned);
  onWheelDeviceLearnedRef.current = onWheelDeviceLearned;
  const onOffsetCommitRef = useRef(onOffsetCommit);
  onOffsetCommitRef.current = onOffsetCommit;
  const onOffsetPreviewRef = useRef(onOffsetPreview);
  onOffsetPreviewRef.current = onOffsetPreview;
  const onOffsetProxyShownRef = useRef(onOffsetProxyShown);
  onOffsetProxyShownRef.current = onOffsetProxyShown;
  const onCylinderRadiusProxyShownRef = useRef(onCylinderRadiusProxyShown);
  onCylinderRadiusProxyShownRef.current = onCylinderRadiusProxyShown;
  const onOffsetCancelRef = useRef(onOffsetCancel);
  onOffsetCancelRef.current = onOffsetCancel;
  const offsetPreviewInvalidRef = useRef(offsetPreviewInvalid);
  offsetPreviewInvalidRef.current = offsetPreviewInvalid;
  const offsetWallContactRef = useRef(offsetWallContact);
  offsetWallContactRef.current = offsetWallContact;
  const offsetPreviewLimitRef = useRef(offsetPreviewLimit);
  offsetPreviewLimitRef.current = offsetPreviewLimit;
  const previewDeferredRef = useRef(previewDeferred);
  previewDeferredRef.current = previewDeferred;
  const onOpenOffsetKeypadRef = useRef(onOpenOffsetKeypad);
  onOpenOffsetKeypadRef.current = onOpenOffsetKeypad;
  const onOffsetTotalOfferedRef = useRef(onOffsetTotalOffered);
  onOffsetTotalOfferedRef.current = onOffsetTotalOffered;
  const onCylinderRadiusPreviewRef = useRef(onCylinderRadiusPreview);
  onCylinderRadiusPreviewRef.current = onCylinderRadiusPreview;
  const onCylinderRadiusCommitRef = useRef(onCylinderRadiusCommit);
  onCylinderRadiusCommitRef.current = onCylinderRadiusCommit;
  const onCylinderRadiusCancelRef = useRef(onCylinderRadiusCancel);
  onCylinderRadiusCancelRef.current = onCylinderRadiusCancel;
  const onRetakeLockedHandleRef = useRef(onRetakeLockedHandle);
  onRetakeLockedHandleRef.current = onRetakeLockedHandle;
  const onOpenCylinderRadiusKeypadRef = useRef(onOpenCylinderRadiusKeypad);
  onOpenCylinderRadiusKeypadRef.current = onOpenCylinderRadiusKeypad;
  const onCylinderDimensionModeChangeRef = useRef(
    onCylinderDimensionModeChange
  );
  onCylinderDimensionModeChangeRef.current = onCylinderDimensionModeChange;
  const onEdgeRadiusPreviewRef = useRef(onEdgeRadiusPreview);
  onEdgeRadiusPreviewRef.current = onEdgeRadiusPreview;
  const onEdgeCommitRef = useRef(onEdgeCommit);
  onEdgeCommitRef.current = onEdgeCommit;
  const onEdgeCancelRef = useRef(onEdgeCancel);
  onEdgeCancelRef.current = onEdgeCancel;
  const onOpenEdgeKeypadRef = useRef(onOpenEdgeKeypad);
  onOpenEdgeKeypadRef.current = onOpenEdgeKeypad;
  const onToggleEdgeOpRef = useRef(onToggleEdgeOp);
  onToggleEdgeOpRef.current = onToggleEdgeOp;
  const onDirectManipulationChangeRef = useRef(onDirectManipulationChange);
  onDirectManipulationChangeRef.current = onDirectManipulationChange;
  const edgeHandleOpRef = useRef<'fillet' | 'chamfer'>('fillet');
  /** The handle the live cylinder-radius rig was built for. */
  const cylinderRigBuiltRef = useRef<{
    handle: CylinderRadiusHandleTarget;
  } | null>(null);
  /** Live edge-radius rig; owned by the edgeHandle effect below. */
  const edgeRigRef = useRef<DragRig | null>(null);
  /** The handle and frame the live edge rig was built for. */
  const edgeRigBuiltRef = useRef<{
    handle: EdgeHandleTarget;
    placement: EdgeRigPlacement;
  } | null>(null);
  const edgeDragActiveRef = useRef(false);
  /**
   * Where the last edge click landed, so the fillet arrow stands where the
   * edge was picked rather than at an arbitrary sample — on a closed rim the
   * polyline's middle is often round the back of the part.
   */
  const lastEdgePickRef = useRef<{
    bodyId: string;
    topologyId: string;
    point: { x: number; y: number; z: number };
  } | null>(null);
  const stageCameraRef = useRef(CLEAR_STAGE_CAMERA);
  /** The view a creation preview was framed out of, for its command's cancel. */
  const creationReturnRef = useRef<{
    view: ViewportCameraState;
    projection: ProjectionMode;
    at: number;
  } | null>(null);
  const sketchModeRef = useRef(sketchMode);
  sketchModeRef.current = sketchMode;
  // I40: selecting sketch geometry opens its editor beside the rail, over
  // the canvas. When that card lands on the selection it edits, the view
  // pans the selection clear of it, once per selection, and again when a
  // dimension or a size entered there moves or grows it (`resized`).
  // Returns false while the editor has not laid out yet.
  const keepSketchSelectionClearRef = useRef<
    ((resized: boolean) => boolean) | null
  >(null);
  const selectedSketchObjectId = sketchMode?.selectedObjectId ?? null;
  // The list is made anew for every tool, snap or selection change; only an
  // edit gives an object new data.
  const sketchObjectsRef = useRef(sketchMode?.objects);
  if (!sameSketchObjects(sketchObjectsRef.current, sketchMode?.objects))
    sketchObjectsRef.current = sketchMode?.objects;
  const sketchObjects = sketchObjectsRef.current;
  const clearedSketchObjectRef = useRef<string | null>(null);
  /** A drag's own commit is on its way: the hand chose where the shape is. */
  const sketchPlacedByHandRef = useRef(false);
  useEffect(() => {
    const resized = clearedSketchObjectRef.current === selectedSketchObjectId;
    clearedSketchObjectRef.current = selectedSketchObjectId;
    const placed = sketchPlacedByHandRef.current;
    sketchPlacedByHandRef.current = false;
    if (!selectedSketchObjectId) return;
    if (resized && (placed || sketchModeRef.current?.drawing)) return;
    // The editor is loaded on demand, so the first selection can take some
    // frames to show it: look each frame, for about a second.
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      tries += 1;
      if (
        keepSketchSelectionClearRef.current?.(resized) !== false ||
        tries > 60
      ) {
        return;
      }
      frame = window.requestAnimationFrame(attempt);
    };
    frame = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(frame);
  }, [selectedSketchObjectId, sketchObjects]);
  const onSelectRegionRef = useRef(onSelectRegion);
  onSelectRegionRef.current = onSelectRegion;
  const onHoverRegionRef = useRef(onHoverRegion);
  onHoverRegionRef.current = onHoverRegion;
  const onMeasurePreviewRef = useRef(onMeasurePreview);
  onMeasurePreviewRef.current = onMeasurePreview;
  const measureSnapKindsRef = useRef(measureSnapKinds);
  measureSnapKindsRef.current = measureSnapKinds;
  const onPointPickRef = useRef(onPointPick);
  onPointPickRef.current = onPointPick;
  const onPickPlaneRef = useRef(onPickPlane);
  onPickPlaneRef.current = onPickPlane;
  const onPickDatumRef = useRef(onPickDatum);
  onPickDatumRef.current = onPickDatum;
  const placementPlaneRef = useRef(placementPlane);
  placementPlaneRef.current = placementPlane;
  const onPlacementClickRef = useRef(onPlacementClick);
  onPlacementClickRef.current = onPlacementClick;
  const onCommentPinClickRef = useRef(onCommentPinClick);
  onCommentPinClickRef.current = onCommentPinClick;
  const commentPlacingRef = useRef(commentPlacing);
  commentPlacingRef.current = commentPlacing;
  /** Places a comment under a press; set when the viewer mounts. */
  const placeCommentRef = useRef<((event: PointerEvent) => void) | null>(null);
  const updateCommentPinsRef = useRef<(() => void) | null>(null);
  /** Makes one comment pin on the HUD; set when the viewer mounts. */
  const commentPinFactoryRef = useRef<(() => HTMLDivElement) | null>(null);
  /** L08 comment pins, each placed at its point every frame. */
  const commentPinsRef = useRef<
    {
      id: string;
      element: HTMLDivElement;
      bodyId: string | undefined;
      origin: THREE.Vector3;
    }[]
  >([]);
  const planePickerOffsetRef = useRef(planePickerOffset);
  planePickerOffsetRef.current = planePickerOffset;
  const datumPlaneRigRef = useRef<DatumPlaneRig | null>(null);
  const datumAxisRigRef = useRef<DatumAxisRig | null>(null);
  const datumMarkerRigRef = useRef<DatumMarkerRig | null>(null);
  const planePickerRigRef = useRef<ReturnType<
    typeof buildPlanePickerRig
  > | null>(null);
  /** Makes one axis name tag on the HUD; set when the viewer mounts. */
  const axisLabelFactoryRef = useRef<(() => HTMLDivElement) | null>(null);
  /** The axis picker's name tags, each placed on its line every frame. */
  const axisLabelsRef = useRef<
    {
      id: string;
      element: HTMLDivElement;
      origin: THREE.Vector3;
      direction: THREE.Vector3;
      size?: { width: number; height: number };
      /** Where it stands, in canvas pixels, for the value chips to clear. */
      box?: ChipBounds;
    }[]
  >([]);
  const axisPickerRigRef = useRef<ReturnType<typeof buildAxisPickerRig> | null>(
    null
  );
  const onPickAxisRef = useRef(onPickAxis);
  onPickAxisRef.current = onPickAxis;
  /**
   * U09: the in-place command's handles by value id — a rig (none for a
   * chip-only value) and its chip — and the drag holding one of them.
   */
  const commandRigsRef = useRef(new Map<string, CommandRigEntry>());
  /** Whether a creation footprint is being dragged out. */
  const footprintDragActiveRef = useRef(false);
  const commandDragRef = useRef<{
    pointerId: number;
    valueId: string;
    startValue: number;
    /** The ray that took hold of it. The drag outlives a rebuilt rig. */
    grabRay: THREE.Ray;
  } | null>(null);
  /**
   * Ends a held command drag as pointer-up would, without a value: the rig
   * effect calls it when the command goes away under the pointer.
   */
  const retireCommandDragRef = useRef<(() => void) | null>(null);
  /**
   * Picks the sketch point under a command chip's click, as a click with no
   * chip over it would; false when there is none (#2123).
   */
  const pickPointUnderChipRef = useRef<((event: MouseEvent) => boolean) | null>(
    null
  );
  const commandHandlesRef = useRef(commandHandles);
  commandHandlesRef.current = commandHandles;
  /** Lets the handle effect create chips on the viewer's HUD layer. */
  const commandChipFactoryRef = useRef<(() => HTMLDivElement) | null>(null);
  /**
   * Gives a factory-made chip, tag or pin back to the HUD layer; set when the
   * viewer mounts. Removing one from the DOM alone left the layer holding
   * it, its listeners and the render scopes they close over, so every
   * command opened while a project stayed open kept a stale document alive.
   */
  const releaseHudElementRef = useRef<((element: HTMLElement) => void) | null>(
    null
  );
  const curvePickerRigRef = useRef<ReturnType<
    typeof buildCurvePickerRig
  > | null>(null);
  const footprintPickerRef = useRef(footprintPicker);
  footprintPickerRef.current = footprintPicker;
  const onFootprintRef = useRef(onFootprint);
  onFootprintRef.current = onFootprint;
  /** Drops a footprint drag in progress, as when its command goes away. */
  const retireFootprintRef = useRef<(() => void) | null>(null);
  const onPickCurveRef = useRef(onPickCurve);
  onPickCurveRef.current = onPickCurve;
  const onCommandHandlePreviewRef = useRef(onCommandHandlePreview);
  onCommandHandlePreviewRef.current = onCommandHandlePreview;
  const onCommandHandleReleaseRef = useRef(onCommandHandleRelease);
  onCommandHandleReleaseRef.current = onCommandHandleRelease;
  const onOpenCommandKeypadRef = useRef(onOpenCommandKeypad);
  onOpenCommandKeypadRef.current = onOpenCommandKeypad;
  const onToggleCommandInstanceRef = useRef(onToggleCommandInstance);
  onToggleCommandInstanceRef.current = onToggleCommandInstance;
  const keypadAnchorOwnerRef = useRef(keypadAnchorOwner);
  keypadAnchorOwnerRef.current = keypadAnchorOwner;
  const ownCommandSetterRef = useRef<
    ((valueId: string, value: number) => void) | null
  >(null);
  /** Lets the keypad drive the command handle without a React render. */
  const commandSetterRef = commandSetterRefProp ?? ownCommandSetterRef;
  const profileSelectionModeRef = useRef(profileSelectionMode);
  profileSelectionModeRef.current = profileSelectionMode;
  const onBoxSelectRegionsRef = useRef(onBoxSelectRegions);
  onBoxSelectRegionsRef.current = onBoxSelectRegions;
  const profilePickTargetsRef = useRef<ProfilePickTarget[]>([]);
  /** Group holding region-detected sketch rendering (curves + fills). */
  const regionGroupRef = useRef<THREE.Group | null>(null);
  const sketchDimensionsRef = useRef<ReturnType<
    typeof buildSketchDimensions
  > | null>(null);
  const editSketchDimensionRef = useRef(onEditSketchDimension);
  const focusedReferenceDimensionRef = useRef<string | null>(null);
  editSketchDimensionRef.current = onEditSketchDimension;
  const moveSketchDimensionRef = useRef(onMoveSketchDimension);
  moveSketchDimensionRef.current = onMoveSketchDimension;
  const selectSketchConstraintRef = useRef(onSelectSketchConstraint);
  selectSketchConstraintRef.current = onSelectSketchConstraint;
  const sketchConstraintSelectionShownRef = useRef(
    onSketchConstraintSelectionShown
  );
  sketchConstraintSelectionShownRef.current = onSketchConstraintSelectionShown;
  const sketchRelationsRef = useRef<ReturnType<
    typeof buildSketchRelationGlyphs
  > | null>(null);
  /** Separate from direct-edit overlays so body rebuilds do not erase it. */
  const measurementGroupRef = useRef<THREE.Group | null>(null);
  const pmiGroupRef = useRef<THREE.Group | null>(null);
  const pmiCardsRef = useRef<PmiCardBinding[]>([]);
  /**
   * Live dimension graphics with the world points they span.
   *
   * Held outside React because the animation loop resizes them every frame:
   * their arrowheads and witness ticks are pixel-sized, and the world size of
   * a pixel changes with a zoom that never touches the camera's orientation.
   */
  /**
   * Selection overlays that have been deselected and are fading out. They are
   * detached from the naming scheme first so a rebuild cannot find and reuse
   * them, then disposed once their materials reach zero.
   */
  const retiringOverlaysRef = useRef<RetiringOverlay[]>([]);
  /**
   * Rigs that have been disarmed and are fading out. They stay in the scene,
   * and stay stepped, until they report themselves gone.
   */
  const retiringRigsRef = useRef<DragRig[]>([]);
  /**
   * The region (extrude) rig, tracked apart from `offsetRigRef` so the effect
   * that owns it can find a leftover. Its cleanup is skipped while a drag is
   * running, and the live preview changes `sketchViews` on every drag frame,
   * so a rig installed before the drag has no cleanup left by the time the
   * handle goes away — the swept ghost then outlived cancel, undo and mode
   * switches until a reload.
   */
  const regionRigRef = useRef<DragRig | null>(null);
  /**
   * The arrows of the other selected regions in a multi-region extrude. They
   * only mirror `regionRigRef`'s value (once per frame); the drag, preview
   * and exact entry all run through that one rig.
   */
  const regionFollowerRigsRef = useRef<DragRig[]>([]);
  /** The follower arrow last grabbed: it carries the value chip. */
  const regionChipRigRef = useRef<DragRig | null>(null);
  const measurementDimensionsRef = useRef<
    {
      graphic: DimensionGraphic;
      start: THREE.Vector3;
      end: THREE.Vector3;
    }[]
  >([]);
  /**
   * Measurement pills plus their anchors, for the per-frame declutter pass.
   * Held outside React for the same reason as the dimension graphics: the
   * pass runs on every drawn frame because any camera change moves where the
   * model's silhouette projects.
   */
  const measurementCalloutsRef = useRef<MeasurementCalloutBinding[]>([]);
  /** World bounds of the rendered bodies, projected each frame to place callouts. */
  const measurementBoundsRef = useRef<MeasurementSceneBounds | null>(null);
  useEffect(() => {
    let box: THREE.Box3 | null = null;
    for (const body of bodies) {
      const bodyBox = new THREE.Box3(
        new THREE.Vector3(body.bbox.min.x, body.bbox.min.y, body.bbox.min.z),
        new THREE.Vector3(body.bbox.max.x, body.bbox.max.y, body.bbox.max.z)
      );
      if (box) {
        box.union(bodyBox);
      } else {
        box = bodyBox;
      }
    }
    measurementBoundsRef.current = box
      ? {
          center: box.getCenter(new THREE.Vector3()),
          radius: Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-6)
        }
      : null;
  }, [bodies]);
  const onSketchCommitRef = useRef(onSketchCommit);
  onSketchCommitRef.current = onSketchCommit;
  const onSketchCommitCompositeRef = useRef(onSketchCommitComposite);
  onSketchCommitCompositeRef.current = onSketchCommitComposite;
  const onSketchDrawingChangeRef = useRef(onSketchDrawingChange);
  onSketchDrawingChangeRef.current = onSketchDrawingChange;
  const onSketchSplineProgressRef = useRef(onSketchSplineProgress);
  onSketchSplineProgressRef.current = onSketchSplineProgress;
  const onSketchSlotEntryRef = useRef(onSketchSlotEntry);
  onSketchSlotEntryRef.current = onSketchSlotEntry;
  const onSketchSlotStageRef = useRef(onSketchSlotStage);
  onSketchSlotStageRef.current = onSketchSlotStage;
  const resetSketchSlotRef = useRef<(() => void) | null>(null);
  const finishSketchCurveRef = useRef<(() => void) | null>(null);
  const onSketchSelectObjectRef = useRef(onSketchSelectObject);
  onSketchSelectObjectRef.current = onSketchSelectObject;
  const sketchMoveEnabledRef = useRef(sketchMoveEnabled);
  sketchMoveEnabledRef.current = sketchMoveEnabled;
  const onSketchMoveChangeRef = useRef(onSketchMoveChange);
  onSketchMoveChangeRef.current = onSketchMoveChange;
  const onSketchMoveCommitRef = useRef(onSketchMoveCommit);
  onSketchMoveCommitRef.current = onSketchMoveCommit;
  const onSketchSelectionMoveCommitRef = useRef(onSketchSelectionMoveCommit);
  onSketchSelectionMoveCommitRef.current = onSketchSelectionMoveCommit;
  /**
   * The selected object's drag-move while the pointer holds it, and the
   * moved data a released drag is waiting to see committed. Both live at
   * component scope so the committed-objects effect, which re-runs on every
   * machine change, draws the preview rather than snapping back to the
   * stored position mid-gesture.
   */
  const sketchMoveRef = useRef<SketchMoveDrag | null>(null);
  const sketchMoveCommitPendingRef = useRef<SketchMovePending | null>(null);
  /** Drops a held sketch move, restoring the stored geometry. */
  const cancelSketchMoveRef = useRef<(() => boolean) | null>(null);
  /** Live sketch rig + local gesture state (imperative, no re-renders). */
  const sketchRigRef = useRef<SketchModeRig | null>(null);
  const sketchFilletHudRef = useRef<ReturnType<
    typeof buildSketchFilletHud
  > | null>(null);
  /** The text outline's origin; null until the pointer reaches the plane. */
  const textAnchorRef = useRef<SketchPoint | null>(null);
  const sketchTextAnchorSinkRef = useRef(sketchTextAnchorRef);
  sketchTextAnchorSinkRef.current = sketchTextAnchorRef;
  const sketchGestureRef = useRef<{
    chainAnchor: SketchPoint | null;
    dragStart: SketchPoint | null;
    arcCenter: SketchPoint | null;
    arcStart: SketchPoint | null;
    circleFirst: SketchPoint | null;
    circleSecond: SketchPoint | null;
    /**
     * The ellipse or spline tool's placed points (I01): an ellipse's centre,
     * axis end, second radius and arc ends in turn; a spline's points.
     */
    curvePoints: SketchPoint[];
    awaitingSecondPoint: boolean;
    pointerId: number | null;
    moved: boolean;
    /** Where a line-tool press landed, so a drag can draw press-to-release. */
    pressPoint: SketchPoint | null;
  }>({
    chainAnchor: null,
    dragStart: null,
    arcCenter: null,
    arcStart: null,
    circleFirst: null,
    circleSecond: null,
    curvePoints: [],
    awaitingSecondPoint: false,
    pointerId: null,
    moved: false,
    pressPoint: null
  });
  const sketchDimLabelRef = useRef<HTMLDivElement | null>(null);
  /** Entity-snap candidates from committed sketch objects + cursor marker. */
  const snapTargetsRef = useRef<SnapTarget[]>([]);
  const [sketchSnapRefusal, setSketchSnapRefusal] = useState<string | null>(
    null
  );
  const sketchSnapMarkerRef = useRef<HTMLDivElement | null>(null);
  const sketchCenterTargetRef = useRef<HTMLDivElement | null>(null);
  /** Camera pose + projection to restore when leaving sketch mode. */
  const sketchReturnRef = useRef<{
    position: THREE.Vector3;
    target: THREE.Vector3;
    up: THREE.Vector3;
    projection: ProjectionMode;
    /** Landed on exactly: a view a sheet had moved the camera from. */
    view: ViewportCameraState | null;
    /** The fit that made it, if it is still one. */
    fit: StageFit | null;
  } | null>(null);
  /** Live offset-handle rig; owned by the offsetHandle effect below. */
  const offsetRigRef = useRef<DragRig | null>(null);
  /** M07: the armed face set's direction ticks; see `offsetSetTicks`. */
  const offsetSetTicksRef = useRef<FaceSetTicks | null>(null);
  /** The handle the live offset rig was built from. */
  const offsetRigBuiltRef = useRef<{ handle: OffsetHandleTarget } | null>(null);
  const offsetDragActiveRef = useRef(false);
  const retireOffsetDragRef = useRef<(() => void) | null>(null);
  /** How far the body reaches behind the armed face, for the "Total" reading. */
  const offsetExtentRef = useRef<number | null>(null);
  /** Which number the offset chip shows: the drag delta, or the whole span. */
  const offsetChipModeRef = useRef<OffsetChipMode>('offset');
  /** The reading last chosen with the Total/Offset switch, for the face below. */
  const offsetChipChosenRef = useRef<OffsetChipMode>('offset');
  /** The face that switch was made on; null once a region took the chip. */
  const offsetChipFaceRef = useRef<OffsetFaceIdentity | null>(null);
  /** Cylindrical radius has its own non-translating affordance and lifecycle. */
  const cylinderRadiusRigRef = useRef<DragRig | null>(null);
  const cylinderRadiusDragActiveRef = useRef(false);
  const cylinderRadiusProxyControllerRef = useRef<VisualProxyController | null>(
    null
  );
  /** Reports the radius proxy's drawn box again (a section view change). */
  const cylinderRadiusProxyReportRef = useRef<(() => void) | null>(null);
  const resetBodyPickingRef = useRef<(() => void) | null>(null);
  /** Drops the pointer's hover highlight and the dwell waiting on one. */
  const clearPointerHoverRef = useRef<(() => void) | null>(null);
  /** Re-reads the reference hover at the resting pointer; see `replayReferenceHover`. */
  const replayReferenceHoverRef = useRef<(() => void) | null>(null);
  const offsetGhostClearRef = useRef<(() => void) | null>(null);
  /** Drops the fillet/chamfer drag's ghost; see `beginEdgeGhost`. */
  const edgeGhostClearRef = useRef<(() => void) | null>(null);
  const offsetGhostClipRef = useRef<
    ((plane: THREE.Plane | null) => void) | null
  >(null);
  const offsetBodyProxyControllerRef = useRef<VisualProxyController | null>(
    null
  );
  const offsetChipRef = useRef<HTMLDivElement | null>(null);

  // Scene, renderers, controls, and the render loop live for the component's
  // lifetime; only the body/sketch/overlay groups rebuild on data changes.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const viewerHost = host;
    const e2eCanvasHooksEnabled = E2E_CANVAS_HOOKS_ENABLED;

    mark('viewer.init:begin');
    let firstFrame = true;
    /**
     * Per-frame record of which bodies this viewer is drawing away from
     * their document pose. Owned by the scene's own lifetime: a viewer that
     * has been torn down draws nothing, and a remembered pose would outlive
     * both it and the section it silenced.
     */
    const drawnBodyReport = new DrawnBodyReport();
    let lastPerfFrameAt: number | null = null;
    const scene = new THREE.Scene();
    // Curved-surface outlines are picked per camera just before each render
    // of this scene, for the viewport camera and any capture alike.
    installSilhouetteUpdates(scene);
    // Solid clear colour stays behind the clip-space gradient as a safe first
    // frame/context-recovery fallback.
    scene.background = new THREE.Color(DARK_STAGE_PALETTE.backdropBottom);
    const gradientBackdrop = createGradientBackdrop();
    scene.add(gradientBackdrop);

    // E2E builds skip antialiasing, shadows and the environment map unless a
    // spec opts back in (viewer/renderProfile.ts).
    const profile = currentRenderProfile();
    // L02: a touch-first device renders within a tighter budget
    // (viewer/renderBudget.ts); desktop pointers keep the tuned renderer.
    const touchFirst =
      window.matchMedia?.('(pointer: coarse)').matches === true;
    const shadowMapSize = shadowMapSizeFor(touchFirst);
    // A high-DPI desktop renders without MSAA at a fixed 2× backing store
    // (viewer/renderBudget.ts); exports and thumbnails sample on their own.
    const sampling = viewportSampling(
      profile.antialias,
      window.devicePixelRatio,
      touchFirst
    );
    const renderer = timed(
      'viewer.renderer',
      () =>
        new THREE.WebGLRenderer({
          antialias: sampling.antialias,
          // Ground decorations use the opaque bodies' stencil coverage.
          stencil: true,
          powerPreference: 'high-performance'
        })
    );
    renderer.setSize(host.clientWidth, host.clientHeight);
    // The canvas fills the host and is sized only through `renderer.setSize`,
    // so its CSS size is the size last given there. Reading `clientWidth` in
    // a frame, after that frame's DOM writes, forced a synchronous layout of
    // the whole workspace each time it was asked.
    let canvasCssWidth = host.clientWidth;
    let canvasCssHeight = host.clientHeight;
    const canvasWidth = () => canvasCssWidth || renderer.domElement.clientWidth;
    const canvasHeight = () =>
      canvasCssHeight || renderer.domElement.clientHeight;
    const navigationResolution = new NavigationResolution();
    // This three.js renderer requires WebGL 2; its type also lists WebGL 1.
    const createStationaryTimer = () =>
      new StationaryDrawTimer(renderer.getContext() as WebGL2RenderingContext);
    let stationaryDraws = createStationaryTimer();
    let fullPixelRatio = viewportPixelRatio(sampling, window.devicePixelRatio);
    renderer.setPixelRatio(fullPixelRatio);
    const updateFullPixelRatio = (displayRatio: number) => {
      navigationResolution.reset();
      stationaryDraws.reset();
      fullPixelRatio = viewportPixelRatio(sampling, displayRatio);
      renderer.setPixelRatio(fullPixelRatio);
    };
    // Device pixel ratio is read once at construction, so dragging the window
    // to a display with a different ratio left the backing store at the old
    // one — permanently soft, or oversampled, with nothing to prompt a
    // resize. The media query re-arms itself because its own match changes.
    let pixelRatioQuery: MediaQueryList | null = null;
    const watchPixelRatio = () => {
      pixelRatioQuery?.removeEventListener('change', onPixelRatioChange);
      pixelRatioQuery = window.matchMedia(
        `(resolution: ${window.devicePixelRatio}dppx)`
      );
      pixelRatioQuery.addEventListener('change', onPixelRatioChange);
    };
    function onPixelRatioChange() {
      updateFullPixelRatio(window.devicePixelRatio);
      resizePending = true;
      requestRender();
      watchPixelRatio();
    }
    watchPixelRatio();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Material-level clipping for the section view; global clipping would
    // also cut the grid, backdrop, and gizmos.
    renderer.localClippingEnabled = true;
    // Neutral rather than ACES: ACES desaturated and hue-shifted the body
    // colours people choose, and compressed the highlights that model
    // curvature (U10).
    renderer.toneMapping = STUDIO_RIG.toneMapping;
    renderer.toneMappingExposure = STUDIO_RIG.toneMappingExposure;
    renderer.shadowMap.enabled = profile.shadows;
    renderer.shadowMap.autoUpdate = false;
    /**
     * The single place that thaws the frozen shadow map, counting refreshes on
     * the canvas so a test can assert both halves of the contract: orbiting
     * must not refresh it, moving a body must. Declared here rather than
     * beside its callers because the light rig calls it during setup, and a
     * `let` read before its declaration is a dead-zone throw that takes the
     * whole viewer down.
     */
    let shadowRefreshes = 0;
    function refreshShadowMap() {
      renderer.shadowMap.needsUpdate = true;
      shadowRefreshes += 1;
      renderer.domElement.dataset.e2eShadowRefreshes = String(shadowRefreshes);
      // The freeze itself, not just the thaws: a refresh count alone cannot
      // tell that three.js has gone back to updating the map every frame,
      // which is the regression that would quietly undo the render win.
      renderer.domElement.dataset.e2eShadowAutoUpdate = String(
        renderer.shadowMap.autoUpdate
      );
    }
    // PCF is the soft one now: three r185 deprecated PCFSoftShadowMap and
    // silently substitutes this, warning on every renderer. Its sampler spreads
    // five Vogel-disk taps over `light.shadow.radius`, tuned in
    // tuneShadowFrustum — which is what PCFSoft used to be needed for.
    // iOS and iPadOS WebKit fail that hardware depth comparison and painted
    // the frustum's footprint as a flat dark square; there the catcher runs
    // the same filter over a BasicShadowMap itself (groundShadowMapType).
    renderer.shadowMap.type = groundShadowMapType(isAppleTouchDevice());
    host.appendChild(renderer.domElement);

    // Studio rig (viewport/render/studio.ts): the gradient environment gives
    // each face orientation its value, the camera key separates walls.
    const environment = profile.environment
      ? timed('viewer.environment', () => createStudioEnvironment(renderer))
      : null;
    scene.environment = environment;
    scene.environmentIntensity = STUDIO_RIG.environmentIntensity;
    // Contact shading in concave corners, computed once the view has come
    // to rest and faded in; nothing while it moves (viewport
    // render/ambientOcclusion.ts). `requestRender` is hoisted below.
    const ambientOcclusion = ambientOcclusionEnabled(
      profile,
      AMBIENT_OCCLUSION.enabled,
      window as FullRenderScope
    )
      ? new SettledAmbientOcclusion(renderer, () => requestRender(), {
          // Perf builds wait for the GPU so the settle cost is measurable.
          measureGpu: import.meta.env.OZ_PERF === '1'
        })
      : null;
    let ambientOcclusionState: string | null = null;
    // A translucent body's own back and inner-wall edges draw faint, as if
    // behind its glass (#2018; viewport render/translucentEdges.ts). No
    // pass and no target while no body is translucent.
    const translucentEdges = new TranslucentEdgeDepth(renderer);
    // Reused every frame: the loop only re-points its camera and gate.
    const translucentEdgeFrame = {
      camera: null as unknown as THREE.Camera,
      overlays: new Map<string, BodyEdgeOverlay>(),
      enabled: false
    };
    const interactionShaderWarmup = new InteractionShaderWarmup(
      renderer,
      scene,
      () => deferShaderWarmupRef.current
    );

    const labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(host.clientWidth, host.clientHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.inset = '0';
    labelRenderer.domElement.style.pointerEvents = 'none';
    // Holds every label under the overlay cards (viewport-overlays.css).
    labelRenderer.domElement.classList.add('viewer-label-layer');
    host.appendChild(labelRenderer.domElement);

    // The camera rig owns both cameras, the orbit controls, the projection
    // mode, and view glides. `requestRender` is passed as a thunk because it
    // is a hoisted function declaration further down this effect.
    let viewChangedSinceFrame = false;
    let trackpadPanning = false;
    const cameraRig = new CameraController({
      host,
      domElement: renderer.domElement,
      // The viewer rail and orientation widget are siblings of this host.
      wheelElement: host.parentElement ?? host,
      requestRender: () => requestRender(),
      fieldOfView: fieldOfViewRef.current,
      onTrackpadPan: () => {
        trackpadPanning = true;
      },
      onViewChange: (view) => {
        viewChangedSinceFrame = true;
        onViewChangeRef.current(view);
      },
      onViewSettled: (view) => onViewSettledRef.current(view),
      reducedMotion: () => reducesMotion(reducedMotionRef.current),
      // Defaults on: zooming toward the pointer is what every modern CAD
      // tool does, and a saved view from before the preference existed
      // should get the current behaviour rather than the old one.
      zoomToCursor: () => zoomToCursorRef.current !== false,
      // Panning is what every other CAD tool puts on the middle drag; the
      // OrbitControls default of zoom is the odd one out.
      middleDrag: () => middleDragRef.current ?? 'pan',
      // Free orbiting tumbles over the poles; a saved view from before the
      // preference existed gets that, the current behaviour.
      orbitMode: () => orbitModeRef.current ?? 'free',
      pointerNavigation: () => pointerNavigationRef.current ?? 'auto',
      wheelDeviceMemory: {
        read: readWheelDeviceMemory,
        write: writeWheelDeviceMemory
      },
      onWheelDeviceLearned: (device) =>
        onWheelDeviceLearnedRef.current?.(device),
      sixDofPivot: () =>
        spaceMouse.rotateAbout === 'model'
          ? spaceMousePivot(contextRef.current, spaceMouseSelectionRef.current)
          : null
    });
    const camera = cameraRig.perspective;
    const orthographic = cameraRig.orthographic;
    const orientationDragControls: OrientationDragControls = {
      begin: () => cameraRig.beginOrbitDrag(),
      move: (deltaX, deltaY) => cameraRig.orbitByPixels(deltaX, deltaY),
      end: () => cameraRig.endOrbitDrag()
    };
    orientationDragRef.current = orientationDragControls;
    // A connected 3D mouse drives the camera directly; the rig keeps moving
    // at the held rate frame by frame until the cap comes back to rest.
    const stopSpaceMouseMotion = spaceMouse.subscribeMotion((axes) =>
      cameraRig.setSixDofInput(axes)
    );
    // Its roll key turns the camera itself; the workspace runs the rest.
    const stopSpaceMouseKeys = spaceMouse.subscribeButtons((event) => {
      const action = spaceMouseAction(event);
      if (action?.kind !== 'roll') return;
      // The user's own camera move (`autoCameraMove`).
      noteCameraRequest(context);
      cameraRig.rollView(action.direction);
    });

    // A dim sky/floor fill beside the environment; without an environment map
    // (E2E builds) it carries the ambient term on its own.
    const skyLight = createStudioHemisphereLight();
    if (!environment) {
      skyLight.intensity = STUDIO_RIG.hemisphereWithoutEnvironment;
    }
    scene.add(skyLight);
    // The key that turns with the camera, aimed before every frame.
    const cameraKey = createCameraKeyLight();
    scene.add(cameraKey);
    // Right, front, above — world-fixed, because it casts the grounding
    // shadow and the shadow map is frozen while orbiting. Dim: the camera key
    // does the modelling.
    const keyLight = new THREE.DirectionalLight(
      '#ffffff',
      STUDIO_RIG.shadowKeyIntensity
    );
    keyLight.position.set(90, -100, 140);
    keyLight.castShadow = true;
    tuneShadowFrustum(keyLight, 120, shadowMapSize);
    // Through the helper like every other site, so the refresh count on the
    // canvas starts from a known value rather than being absent until the
    // first thaw.
    refreshShadowMap();
    scene.add(keyLight);
    scene.add(keyLight.target);

    // Shader construction plane with distance fade, plus an invisible floor
    // that only receives the key light's soft shadow.
    const grid = createStudioGrid();
    scene.add(grid);
    const shadowCatcher = createShadowCatcher();
    scene.add(shadowCatcher);
    // The stage takes the theme's colours, and repaints when the Appearance
    // setting or (under 'system') the OS appearance changes.
    // The first paint draws no frame itself: requestRender reads frame state
    // declared further down this effect, and init requests the first frame.
    const paintStage = () =>
      applyStagePalette(
        { scene, backdrop: gradientBackdrop, grid, shadowCatcher },
        readStagePalette(host)
      );
    paintStage();
    // The view cube, drawn into this canvas over the widget's unpainted SVG
    // (viewer/orientationCubeOverlay.ts). Attached in the frame loop, since
    // the widget can mount, remount or go after this effect has run.
    const cubeOverlay = new OrientationCubeOverlay(readCubePalette(host));
    let cubeLink: OrientationLink | null = null;
    let releaseCubeLink: (() => void) | null = null;
    /** The camera's axes as the cube last saw them; pushed again on attach. */
    let cubeAxes: AxisProjection | null = null;
    let cubeProjection: CubeProjection | null = null;
    let cubeLinkFresh = false;
    /** Where the cube's box sat when this frame began, before any writes. */
    let cubeBox: CubeBox | null = null;
    // The labels are rasterised once; the web font arriving after that
    // would leave them in the fallback face.
    const onCubeFontsLoaded = () => {
      const element = cubeLink?.element;
      if (!element) return;
      cubeOverlay.setFonts(readCubeFonts(element));
      requestRender();
    };
    document.fonts?.addEventListener?.('loadingdone', onCubeFontsLoaded);
    const stopWatchingTheme = watchStageTheme(() => {
      paintStage();
      cubeOverlay.setPalette(readCubePalette(host));
      // Datum planes and axes take the theme's datum colour too.
      const datumColor = readDatumColor(host);
      datumPlaneRigRef.current?.setColor(datumColor);
      datumAxisRigRef.current?.setColor(datumColor);
      datumMarkerRigRef.current?.setColor(datumColor);
      planePickerRigRef.current?.setBackdrop(
        readStagePalette(host).backdropMiddle
      );
      requestRender();
    });

    // Stretched per frame by updateAxesGizmo so each axis runs past the
    // viewport edge — on screen they read as infinite. Fat lines keep a
    // constant screen-space width, so the triad stays one crisp stroke at
    // any zoom.
    const axes = createAxesGizmo({
      width: canvasWidth() || 1,
      height: canvasHeight() || 1
    });
    scene.add(axes);

    const bodyGroup = new THREE.Group();
    bodyGroup.name = 'bodies';
    scene.add(bodyGroup);

    const sketchGroup = new THREE.Group();
    sketchGroup.name = 'sketches';
    const regionGroup = new THREE.Group();
    regionGroup.name = 'sketch-views';
    scene.add(regionGroup);
    regionGroupRef.current = regionGroup;
    scene.add(sketchGroup);

    const overlayGroup = new THREE.Group();
    overlayGroup.name = 'overlays';
    scene.add(overlayGroup);

    const measurementGroup = new THREE.Group();
    measurementGroup.name = 'measurements';
    scene.add(measurementGroup);
    measurementGroupRef.current = measurementGroup;
    const pmiGroup = new THREE.Group();
    pmiGroup.name = 'pmi';
    scene.add(pmiGroup);
    pmiGroupRef.current = pmiGroup;

    const gizmoGroup = new THREE.Group();
    gizmoGroup.name = 'direct-modeling-gizmo';
    scene.add(gizmoGroup);

    const moveGizmoGroup = new THREE.Group();
    moveGizmoGroup.name = 'move-rotate-gizmo';
    scene.add(moveGizmoGroup);

    // Raycasting and topology resolution. The active camera is read per call
    // because the projection toggle swaps it.
    const objectsByBodyId = new Map<string, THREE.Object3D>();
    const edgeOverlaysByBodyId = new Map<string, BodyEdgeOverlay>();

    const selection = new SelectionManager({
      bodyGroup,
      objectsByBodyId,
      domElement: renderer.domElement,
      requestRender: () => requestRender(),
      bodies: () => bodiesRef.current,
      isEditableBody: (bodyId: string) => editableBodyIdsRef.current.has(bodyId)
    });

    // Pointer capture, orbit parking, drag cursor, and click-vs-drag for
    // every gesture below.
    const gestures = new GestureRouter({
      domElement: renderer.domElement,
      setControlsEnabled: (enabled) => {
        cameraRig.controls.enabled = enabled;
      }
    });
    retireCommandDragRef.current = () => {
      const drag = commandDragRef.current;
      if (!drag) return;
      commandDragRef.current = null;
      onDirectManipulationChangeRef.current(false);
      gestures.release(drag.pointerId, 'grab');
      requestRender();
    };

    /** Set only for the length of one sketch probe (see sketchUnder). */
    let probingSketches = false;
    const picker = new PickService({
      domElement: renderer.domElement,
      camera: () => cameraRig.activeCamera,
      regionGroup,
      sketchGroup,
      bodyGroup,
      // M10: a point pick reads faces and edges whatever the filter, so its
      // snaps can scope to the edge or face under the pointer.
      filter: () =>
        probingSketches
          ? 'sketch'
          : onPointPickRef.current
            ? 'any'
            : selectionFilterRef.current,
      selectThrough: () => xrayRef.current,
      clippingPlane: () =>
        sectionViewRef.current
          ? sectionClippingPlane(sectionViewRef.current)
          : null,
      profiles: () => profilePickTargetsRef.current,
      selectionContext: () =>
        profileSelectionModeRef.current
          ? 'profile-command'
          : sketchModeRef.current
            ? 'sketch-edit'
            : 'default'
    });

    /**
     * Poses the named body's selection callouts under the same rotate-then-
     * translate the mesh just took. A single selection has one name callout;
     * a multi-selection gives every body its own numbered one.
     */
    function poseSelectionCallout(
      bodyId: MovePreview['bodyId'],
      rotationDeg: MovePreview['rotationDeg'],
      final: { x: number; y: number; z: number }
    ) {
      for (const child of context.overlayGroup.children) {
        const resting = child.userData.calloutRestingPosition as
          THREE.Vector3 | undefined;
        if (child.userData.calloutBodyId !== bodyId || !resting) {
          continue;
        }
        const anchor = moveCalloutAnchor(resting, rotationDeg, final);
        child.position.set(anchor.x, anchor.y, anchor.z);
      }
    }

    /** Returns every selection callout to the pose its body rests at. */
    function restSelectionCallouts() {
      for (const child of context.overlayGroup.children) {
        const resting = child.userData.calloutRestingPosition as
          THREE.Vector3 | undefined;
        if (resting) {
          child.position.copy(resting);
        }
      }
    }

    const moveCopyPreview = new MoveCopyPreview();

    function applyMovePreview(
      translation: MovePreview['translation'],
      rotationDeg: MovePreview['rotationDeg']
    ) {
      const preview = movePreviewRef.current ?? moveCommitHoldRef.current;
      if (!preview) {
        return;
      }
      const center = moveCenterRef.current;
      if (preview.target === 'sketch') {
        // A sketch preview shifts its overlay children — curves, region
        // fills, boundaries, markers — as a rigid translation. No rotation:
        // the document cannot store one for most sketch object kinds.
        const overlay = regionGroupRef.current;
        if (overlay) {
          for (const child of overlay.children) {
            if (child.userData.sketchViewId === preview.bodyId) {
              child.position.set(translation.x, translation.y, translation.z);
            }
          }
        }
      } else {
        const object = context.objectsByBodyId.get(preview.bodyId);
        if (object) {
          const body = context.renderedBodies?.find(
            (candidate) => candidate.bodyId === preview.bodyId
          );
          const createCopy = () => {
            const resolution = context.fatLineResolution();
            const copy = new THREE.Group();
            const mesh = createObjectForBody(body!, resolution);
            const edges = createBodyEdgeOverlay(body!, resolution);
            edges.setDisplayMode(displayModeRef.current);
            edges.setTangentEdgeStyle(tangentEdgesRef.current);
            mesh.add(edges);
            copy.add(mesh);
            applyDisplayMode(copy, displayModeRef.current, xrayRef.current);
            return copy;
          };
          const target = moveCopyPreview.target(
            object,
            !!preview.copy && !!body,
            createCopy
          );
          const final = composeMoveTransform(center, translation, rotationDeg);
          target.rotation.copy(moveEuler(rotationDeg));
          target.position.set(final.x, final.y, final.z);
          // M10: a repeated copy shows every stamp, each the same move on.
          moveCopyPreview.poseStamps(
            preview.copy && body ? Math.max(0, (preview.stamps ?? 1) - 1) : 0,
            createCopy
          );
          moveCopyPreview.refreshAppearance(
            displayModeRef.current,
            xrayRef.current
          );
          // The mesh rotates about its own origin and then translates, so the
          // callout's anchor has to take the same two steps to stay over the
          // body — adding the translation alone would drift it off under any
          // rotation.
          if (preview.copy) restSelectionCallouts();
          else poseSelectionCallout(preview.bodyId, rotationDeg, final);
          // The shadow map is frozen (`autoUpdate = false`) so camera-only
          // frames reuse it — that is where most of the render win came from.
          // A body moving under the light is one of the few things that
          // genuinely invalidates it, and leaving it stale strands the body's
          // shadow on the ground where the body used to be. Bounded to the
          // drag: it re-freezes as soon as the preview ends.
          refreshShadowMap();
        }
      }
      moveGizmoGroup.position.set(
        center.x + translation.x,
        center.y + translation.y,
        center.z + translation.z
      );
      if (E2E_CANVAS_HOOKS_ENABLED) {
        renderer.domElement.dataset.e2eMoveCopyPreview = String(
          moveCopyPreview.active
        );
        renderer.domElement.dataset.e2eMoveCopyStamps = String(
          moveCopyPreview.active ? moveCopyPreview.stampCount + 1 : 0
        );
      }
    }

    let animationFrame: number | null = null;
    let pendingHoverEvent: PointerEvent | null = null;
    /**
     * I01: the last hover move of a reference step (Project), kept while the
     * pointer rests over the canvas so the hover can be read again when the
     * model or the step's rule changes under a still pointer.
     */
    let lastReferenceHoverEvent: PointerEvent | null = null;
    /** The next reference hover is a re-read: applied at once, no dwell. */
    let referenceHoverReplay = false;
    /**
     * Newest pointer event of an in-flight drag, applied once per frame.
     * A drag only ever needs the latest position — it is absolute, not
     * path-integrated — so processing every raw event just does the same
     * snap scans and HUD layout several times per painted frame.
     */
    let pendingDragEvent: PointerEvent | null = null;
    /**
     * Whether a drag move has already been applied since the last frame. The
     * first move after a frame runs immediately so a single move is never a
     * frame late; anything arriving before the frame that follows it is
     * collapsed into that frame. A burst therefore costs two applications
     * instead of one per event, and an unhurried hand sees no added latency.
     */
    let dragAppliedThisFrame = false;
    let resizePending = false;
    /**
     * Whether the next frame has to draw. Every `requestRender` sets it, so
     * anything that changes what is on screen and asks for a frame gets one
     * drawn, as it always has. Only a frame scheduled by `requestHoverFrame`
     * leaves it alone: that frame picks under the pointer and draws only if
     * the pick changed something and asked for a render while doing so.
     * Starts set, for the first frame.
     */
    let drawPending = true;
    let automaticFrame = false;

    function requestRender() {
      automaticFrame = false;
      drawPending = true;
      requestHoverFrame();
    }

    /**
     * Schedules a frame to apply `pendingHoverEvent` without promising a
     * draw. Sweeping the pointer over empty space, or along one face, changes
     * nothing on screen, yet drawing each of those frames cost as much as an
     * orbit. A hover that does change something — preselection, a plane or
     * handle lighting up — goes through `requestRender` where it changes it,
     * so it is drawn in the same frame, with no added latency.
     */
    function requestHoverFrame() {
      if (animationFrame === null) {
        animationFrame = window.requestAnimationFrame(animate);
      }
    }

    /**
     * Lights or dims a handle under the pointer, asking for a draw only when
     * that changes it. `setHot` is idempotent in every rig, so the last value
     * sent is the rig's state; a rig not seen yet counts as changed.
     */
    const rigHotness = new WeakMap<DragRig, boolean>();
    function setRigHot(rig: DragRig, hot: boolean) {
      if (!rig.setHot) return;
      rig.setHot(hot);
      if (rigHotness.get(rig) !== hot) {
        rigHotness.set(rig, hot);
        requestRender();
      }
    }

    // The camera fields delegate to the rig rather than mirroring it: the
    // orbit controls are replaced outright on every projection change, so a
    // copied reference would go stale the first time the user presses P.
    const context: SceneContext = {
      scene,
      get camera() {
        return cameraRig.perspective;
      },
      get orthographic() {
        return cameraRig.orthographic;
      },
      get activeCamera() {
        return cameraRig.activeCamera;
      },
      get projection() {
        return cameraRig.projection;
      },
      get controls() {
        return cameraRig.controls;
      },
      applyProjection: (mode, options) =>
        cameraRig.applyProjection(mode, options),
      setFieldOfView: (degrees) => cameraRig.setFieldOfView(degrees),
      syncOrthographic: (resetZoom) => cameraRig.syncOrthographic(resetZoom),
      refreshNavigation: () => cameraRig.refreshNavigationPreferences(),
      setRotationLocked: (locked) => cameraRig.setRotationLocked(locked),
      viewDirection: () => cameraRig.viewDirection(),
      hasTweenCompletion: (onComplete) =>
        cameraRig.hasTweenCompletion(onComplete),
      startCameraTween: (pose, onComplete, glide) =>
        cameraRig.startTween(pose, onComplete, glide),
      captureView: () => cameraRig.capture(),
      restoreView: (state, mode) => cameraRig.restore(state, mode),
      cancelCameraTween: () => cameraRig.cancelTween(),
      requestRender,
      renderer,
      labelRenderer,
      bodyGroup,
      sketchGroup,
      overlayGroup,
      gizmoGroup,
      moveGizmoGroup,
      moveCopyPreview,
      applyMovePreview,
      restSelectionCallouts,
      refreshShadowMap,
      grid,
      shadowCatcher,
      keyLight,
      raycaster: picker.raycaster,
      objectsByBodyId,
      edgeOverlaysByBodyId,
      renderedBodies: null,
      hasFitCamera: false,
      cameraGestureHeld: () => cameraRig.gestureHeld,
      cameraTweenActive: () => cameraRig.hasActiveTween,
      cameraInputSerial: () => cameraRig.inputSerial,
      cameraInputAt: () => cameraRig.inputAt,
      cameraRequestedAt: -Infinity,
      get hoveredBodyId() {
        return selection.hoveredBodyId;
      },
      get hoveredEdge() {
        return selection.hoveredEdge;
      },
      fatLineResolution: () => ({
        width: canvasWidth() || 1,
        height: canvasHeight() || 1
      }),
      dimensionLabels: new Set(),
      get hoverFaceMesh() {
        return selection.hoverFaceMesh;
      },
      get fadeIns() {
        return selection.fadeIns;
      },
      selection,
      timer: new THREE.Timer()
    };
    contextRef.current = context;
    const exportPixelRatio = () =>
      sampling.supersampled
        ? displayPixelRatio(window.devicePixelRatio)
        : fullPixelRatio;
    const captureView = (
      request: Parameters<ViewportImageSource['capture']>[0],
      camera = cameraRig.activeCamera
    ) => {
      // A supersampled view draws at 2× on any display; the picture's
      // screen-pixel styling follows the display, as it always has.
      const image = withReportedPixelRatio(renderer, exportPixelRatio(), () =>
        renderViewportImage(
          {
            renderer,
            scene,
            camera,
            backdrop: gradientBackdrop,
            grid: [grid, axes],
            content: [
              skyLight,
              cameraKey,
              keyLight,
              keyLight.target,
              shadowCatcher,
              bodyGroup,
              regionGroup,
              sketchGroup
            ],
            sketches: [regionGroup, sketchGroup],
            objectsByBodyId,
            refreshShadowMap,
            fitShadows: () =>
              fitShadowRig(
                keyLight,
                shadowCatcher,
                shadowCasterBounds(scene),
                keyLight.shadow.mapSize.x
              ),
            emphasizeBodyColors: () => {
              const restores: Array<() => void> = [];
              for (const body of context.renderedBodies ?? []) {
                const object = objectsByBodyId.get(body.bodyId);
                if (!object) continue;
                forEachMesh(object, (mesh) => {
                  const was = mesh.material.color.clone();
                  contextBodyColor(body.color, true, mesh.material.color);
                  restores.push(() => mesh.material.color.copy(was));
                });
              }
              return () => {
                for (const restore of restores) restore();
              };
            }
          },
          request
        )
      );
      requestRender();
      return image;
    };
    const viewportImage: ViewportImageSource = {
      capture: captureView,
      motionView: () => {
        const bodyByComponent =
          assemblyViewportRef.current?.visibleComponentBodies();
        if (!bodyByComponent) return null;
        const camera = cameraRig.activeCamera.clone();
        const showGrid = showGridRef.current;
        return {
          bodyByComponent,
          capture(request) {
            if (
              contextRef.current !== context ||
              renderer.getContext().isContextLost()
            )
              throw new Error('The assembly viewport is no longer available.');
            return captureView({ ...request, showGrid }, camera);
          }
        };
      },
      // The default export size is the view at the display's ratio, not the
      // supersampled backing store a 1× display would otherwise double.
      viewSize: () => ({
        width: Math.floor(canvasWidth() * exportPixelRatio()),
        height: Math.floor(canvasHeight() * exportPixelRatio())
      }),
      // Read when asked, not at mount: the export is rare, and the renderer
      // need not be fully initialised for the viewer to start.
      get maxSide() {
        return viewportImageMaxSide(renderer);
      }
    };
    if (viewportImageRef) viewportImageRef.current = viewportImage;

    const restoredView = initialViewRef.current;
    if (restoredView) {
      cameraRig.restore(restoredView, projection);
      context.hasFitCamera = true;
    }

    const observer = new ResizeObserver(() => {
      // setSize clears the WebGL drawing buffer. Keep that clear in the same
      // animation frame as the next scene draw so continuous panel resizing
      // cannot present an empty buffer between two frames.
      resizePending = true;
      requestRender();
    });
    observer.observe(host);

    // A handle's value chip and the selection callouts are placed when the
    // scene draws, clear of the model panels over the stage; a panel moving
    // over them (a window dragged or resized, a column docked) draws again
    // so they move too. The dock's layer comes and goes with the mode, so
    // the area is watched for it and the layer for its panels' moves.
    const viewerArea = host.closest('.viewer-area');
    let watchedLayer: Element | null = null;
    const panelObserver = new MutationObserver(() => {
      if (
        (offsetChipRef.current && !offsetChipRef.current.hidden) ||
        commandRigsRef.current.size > 0 ||
        host.querySelector(`.${SELECTION_CALLOUT_CHIP_CLASS}`)
      ) {
        requestRender();
      }
      // Relation glyphs keep out from under the panels: re-measure at once
      // rather than on the glyphs' timer, so a dragged panel pushes them
      // aside as it moves.
      if (
        sketchRelationsRef.current?.refreshObstacles(labelRenderer.domElement)
      ) {
        requestRender();
      }
    });
    const watchPanelLayer = () => {
      const layer =
        viewerArea?.querySelector(':scope > .panel-dock-layer') ?? null;
      if (layer === watchedLayer) return;
      panelObserver.disconnect();
      watchedLayer = layer;
      // Suspension can add/remove the whole layer without a later mutation
      // in it. Reposition command chips against the newly visible obstacles.
      requestRender();
      if (layer) {
        panelObserver.observe(layer, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['style', 'class']
        });
      }
    };
    // The compact palette is placed after a turn has drawn the frame for
    // the new size: drawn again, the chips come out from under it.
    const shellElement = host.closest('.app-shell');
    const onPalettePlaced = () => {
      if (
        (offsetChipRef.current && !offsetChipRef.current.hidden) ||
        commandRigsRef.current.size > 0
      ) {
        requestRender();
      }
    };
    shellElement?.addEventListener(
      INSPECT_PALETTE_PLACED_EVENT,
      onPalettePlaced
    );
    // A command's Options open over its value chips (`toggle` only captures).
    shellElement?.addEventListener('toggle', onPalettePlaced, true);
    // A notice comes, opens its Why? and goes over a model standing still.
    shellElement?.addEventListener(NOTICE_PLACED_EVENT, onPalettePlaced);
    const areaObserver = new MutationObserver(watchPanelLayer);
    if (viewerArea) areaObserver.observe(viewerArea, { childList: true });
    watchPanelLayer();

    // A file warning can arrive after the model stops drawing. Its lane is
    // outside the canvas, so its content changing must reposition value chips.
    const activityObserver = new MutationObserver(() => requestRender());
    const activityLane = viewerArea?.querySelector('.activity-lane');
    if (activityLane) {
      activityObserver.observe(activityLane, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['style', 'class']
      });
    }

    const rightClickGesture = new RightClickGestureTracker();
    /** Where "select other" has reached, for repeated clicks on one spot. */
    let depthCycle: DepthCycle | null = null;
    /**
     * The last two picks behind each kind of double click, oldest first:
     * finger taps (the touch recognizer's double tap) and mouse or pen
     * clicks (a native `dblclick`). Two quick picks on two different edges
     * add both to a held fillet, and are no double click.
     */
    let fingerPicks: PickPair = NO_PICKS;
    let clickPicks: PickPair = NO_PICKS;
    /** Each pointer's last pick, which times its next tap. */
    const lastPickBy = new Map<string, ViewerPick>();
    /** The touch recognizer's count for the release being handled. */
    let recognizerTapCount: 1 | 2 | null = null;
    /**
     * Whether each of the last two primary releases ended a gesture — a
     * handle, camera, sweep or sketch drag — rather than a selection click.
     * The browser counts a quick second press as a click however far it then
     * travels, so clicking a face and at once dragging its arrow ended in a
     * double-click that took the whole body: the handle, ghost and preview
     * dropped and the unedited part flashed lavender until the commit put
     * the face back. Only two clicks make a double-click.
     */
    let gestureReleases: [boolean, boolean] = [false, false];
    /** Last canvas pointer, used by the Alt+Down keyboard trigger. */
    let lastPickListPointer: PointerEvent | null = null;
    let rightPanStartTarget: THREE.Vector3 | null = null;
    /** Unmodified drag rubber band for selecting several bodies. */
    let boxSelect: {
      pointerId: number;
      startX: number;
      startY: number;
      /** Pressed on the armed offset face: travel drags it instead. */
      faceGrab?: boolean;
      /** Under a sketch's Select: the sweep takes sketch entities. */
      sketch?: boolean;
      /** Extrude was taking closed regions when the sweep started. */
      regions?: boolean;
    } | null = null;
    /**
     * A press on the offset handle while its release validates. Held to its
     * own release, which would otherwise fall through to a selection click
     * on the face beneath and re-arm the handle mid-validation.
     */
    let lockedHandlePointerId: number | null = null;
    /** Pointer whose Shift+left-drag is currently routed to camera orbit. */
    let shiftOrbitPointerId: number | null = null;
    let faceDrag: FaceDragState | null = null;
    let moveDrag: MoveDragState | null = null;

    /**
     * Hands the workspace the values a settled drag produced. During the drag
     * the panel is driven directly through `moveValuesSetterRef`, so this is
     * the one place the move becomes React state — and it must run on every
     * way a drag can end, or the committed value is the one from before it.
     */
    function publishMoveDragResult(drag: MoveDragState) {
      const values = drag.pendingValues;
      if (!values) {
        return;
      }
      onMovePreviewChangeRef.current(
        values.translation,
        values.rotation,
        {
          move: drag.snapMove,
          rotate: drag.snapRotate
        },
        values.pivot
      );
    }

    /**
     * Snap candidates for the body being moved, gathered once when the drag
     * starts. Only other bodies contribute — a body cannot be positioned
     * against its own corners — and rebuilding them per frame would walk
     * every edge of the model on every pointer move.
     */
    let moveSnaps: SnapCandidate[] = [];
    /** Face centers of the other bodies, for center-alignment snapping. */
    let moveCenterTargets: CenterAlignTarget[] = [];
    /** Screen-projected drag along the offset handle's normal. */
    let offsetDrag: {
      pointerId: number;
      startX: number;
      startY: number;
      directionX: number;
      directionY: number;
      pixelsPerUnit: number;
      initialOffset: number;
      /** This gesture's viewport deformation could not draw a closed veil. */
      exactPreviewOnly: boolean;
      /** Pressed while its release validated (`onRetakeLockedHandle`). */
      retaken: boolean;
    } | null = null;
    /** Immutable radius-edit snapshot captured when the handle engages. */
    let cylinderRadiusDrag: {
      pointerId: number;
      startX: number;
      startY: number;
      directionX: number;
      directionY: number;
      pixelsPerUnit: number;
      bodyId: string;
      topologyId: string;
      axisStart: THREE.Vector3;
      axisEnd: THREE.Vector3;
      initialHitPoint: THREE.Vector3;
      radialDirection: THREE.Vector3;
      originalRadius: number;
      initialRadius: number;
      /** Pressed while its release validated (`onRetakeLockedHandle`). */
      retaken: boolean;
      /**
       * Where the press named along the handle's radial line, less the radial
       * delta the handle stood at: the pointer's own position then places the
       * handle (`pointerAxisTravel`). Null where the line is too
       * foreshortened to read that way, and the screen mapping above answers
       * instead.
       */
      grabTravel: number | null;
      readsFromPointer: boolean;
    } | null = null;
    /**
     * Disposable visual-only projection for a recognized cylinder profile. Pointer
     * events only replace `pendingRadius`; the render loop applies the newest
     * value once per frame, so a fast drag cannot queue stale geometry work.
     */
    const reportCylinderRadiusProxyShown = drawnBoundsReporter((bounds) =>
      onCylinderRadiusProxyShownRef.current?.(bounds)
    );
    /**
     * What the radius proxy moved, read only while a section view is on:
     * that box is for the section note alone, and a whole-part proxy is
     * read vertex by vertex.
     */
    function shownCylinderRadiusProxyBounds(
      proxy: RadiusProxyBoundsState,
      radius: number
    ): DrawnBounds | null {
      if (!sectionViewRef.current) return null;
      return cylinderRadiusProxyBounds(proxy, radius);
    }
    /**
     * Reports the proxy as it is drawn again: a section view turned on or
     * moved while a drag holds the proxy still has nothing new to flush,
     * and the note must not wait for the next move.
     */
    cylinderRadiusProxyReportRef.current = () => {
      const proxy = cylinderRadiusProxy;
      if (!proxy || proxy.shownRadius === undefined) return;
      reportCylinderRadiusProxyShown(
        shownCylinderRadiusProxyBounds(proxy, proxy.shownRadius)
      );
    };
    let cylinderRadiusProxy: {
      object: THREE.Object3D;
      originalMatrix: THREE.Matrix4;
      originalMatrixAutoUpdate: boolean;
      axisStart: THREE.Vector3;
      axisEnd: THREE.Vector3;
      originalRadius: number;
      profile?: CylinderProfilePreview;
      pendingRadius: number | null;
      requestedAt: number;
      /** The radius the proxy draws now; unset until its first frame. */
      shownRadius?: number;
    } | null = null;

    /**
     * Shows the dragged value in the selection chip and the viewport callouts
     * while the document still holds the old one. Only the diameter node of a
     * segmented name is rewritten, so the wording around it — which branch of
     * `faceLabel` produced the name, and how that branch words it — cannot
     * affect whether the number keeps moving. `null` restores the document
     * value.
     */
    function updateCylinderRadiusLabels(radius: number | null) {
      cylinderRadiusLabelSetterRef.current?.(radius);
      setLiveDiameter(
        labelRenderer.domElement,
        radius === null ? null : radius * 2
      );
      // The workspace's bar names the pick outside the viewer.
      const readout =
        labelRenderer.domElement.ownerDocument.querySelector(
          '.selection-readout'
        );
      if (readout)
        setLiveDiameter(readout, radius === null ? null : radius * 2);
    }

    function restoreCylinderRadiusProxy() {
      const proxy = cylinderRadiusProxy;
      if (!proxy) {
        updateCylinderRadiusLabels(null);
        delete renderer.domElement.dataset.e2eCylinderProxyRadius;
        reportCylinderRadiusProxyShown(null);
        return;
      }
      proxy.profile?.restore();
      proxy.object.matrix.copy(proxy.originalMatrix);
      proxy.object.matrixAutoUpdate = proxy.originalMatrixAutoUpdate;
      proxy.object.matrixWorldNeedsUpdate = true;
      proxy.object.updateMatrixWorld(true);
      updateCylinderRadiusLabels(proxy.originalRadius);
      cylinderRadiusLabelSetterRef.current?.(null);
      delete renderer.domElement.dataset.e2eCylinderProxyRadius;
      cylinderRadiusProxy = null;
      reportCylinderRadiusProxyShown(null);
      refreshShadowMap();
      requestRender();
    }

    function discardCylinderRadiusProxy() {
      // Unchanged bodies can retain their installed attributes after a rebuild.
      restoreCylinderRadiusProxy();
    }

    function beginCylinderRadiusProxy(target: CylinderRadiusHandleTarget) {
      restoreCylinderRadiusProxy();
      if (
        !target.smoothPreview &&
        !target.profilePreview &&
        !target.boreProfilePreview
      ) {
        return;
      }
      const object = context.objectsByBodyId.get(target.bodyId);
      if (!object) {
        return;
      }
      const profile = target.smoothPreview
        ? null
        : target.profilePreview
          ? createCylinderProfilePreview(
              object,
              target.profilePreview,
              'radius'
            )
          : target.boreProfilePreview
            ? createBoreProfilePreview(object, target.boreProfilePreview)
            : null;
      if (!target.smoothPreview && !profile) return;
      object.updateMatrix();
      cylinderRadiusProxy = {
        ...(profile ? { profile } : {}),
        object,
        originalMatrix: object.matrix.clone(),
        originalMatrixAutoUpdate: object.matrixAutoUpdate,
        axisStart: new THREE.Vector3(
          target.axisStart.x,
          target.axisStart.y,
          target.axisStart.z
        ),
        axisEnd: new THREE.Vector3(
          target.axisEnd.x,
          target.axisEnd.y,
          target.axisEnd.z
        ),
        originalRadius: target.originalRadius,
        pendingRadius: null,
        requestedAt: performance.now()
      };
    }

    function queueCylinderRadiusProxy(
      radius: number,
      requestedAt = performance.now()
    ): boolean {
      if (!cylinderRadiusProxy) {
        // No viewport projection (a wall the exact preview owns): the
        // labels still follow the hand. Returning first left the bar's
        // "Ø24.5" beside the handle's live "Ø 22" for the whole drag.
        updateCylinderRadiusLabels(radius);
        return false;
      }
      cylinderRadiusProxy.pendingRadius = radius;
      cylinderRadiusProxy.requestedAt = requestedAt;
      updateCylinderRadiusLabels(radius);
      requestRender();
      return true;
    }

    function flushCylinderRadiusProxy(): {
      radius: number;
      requestedAt: number;
    } | null {
      const proxy = cylinderRadiusProxy;
      const radius = proxy?.pendingRadius;
      if (!proxy || radius == null) {
        return null;
      }
      if (proxy.profile) {
        proxy.pendingRadius = null;
        if (!proxy.profile.apply(radius - proxy.originalRadius)) {
          restoreCylinderRadiusProxy();
          onCylinderRadiusPreviewRef.current(radius, true);
          return null;
        }
        renderer.domElement.dataset.e2eCylinderProxyRadius = String(radius);
        proxy.shownRadius = radius;
        reportCylinderRadiusProxyShown(
          shownCylinderRadiusProxyBounds(proxy, radius)
        );
        return { radius, requestedAt: proxy.requestedAt };
      }
      const previewMatrix = cylinderRadiusPreviewMatrix(
        proxy.axisStart,
        proxy.axisEnd,
        radius / proxy.originalRadius
      );
      proxy.pendingRadius = null;
      if (!previewMatrix) {
        return null;
      }
      proxy.object.matrixAutoUpdate = false;
      proxy.object.matrix.copy(previewMatrix).multiply(proxy.originalMatrix);
      proxy.object.matrixWorldNeedsUpdate = true;
      proxy.object.updateMatrixWorld(true);
      renderer.domElement.dataset.e2eCylinderProxyRadius = String(radius);
      proxy.shownRadius = radius;
      reportCylinderRadiusProxyShown(
        shownCylinderRadiusProxyBounds(proxy, radius)
      );
      return { radius, requestedAt: proxy.requestedAt };
    }

    cylinderRadiusProxyControllerRef.current = {
      restore: restoreCylinderRadiusProxy,
      discard: discardCylinderRadiusProxy
    };
    /** Screen-projected drag growing the edge blend radius. */
    let edgeDrag: {
      pointerId: number;
      startX: number;
      startY: number;
      directionX: number;
      directionY: number;
      pixelsPerUnit: number;
      /** The snap step, in shown units; see `blendDragStep`. */
      step: number;
      initialValue: number;
    } | null = null;
    const hud = new HudLayer(host);
    const touchLoupe = new TouchLoupe(host);
    const dragHud = hud.create('direct-edit-hud');
    // Assemble (AS02) takes the primary button while its view is shown. Its
    // own picker ignores the selection filter: a joint frame needs the exact
    // face or edge under the pointer whatever the filter says, and sketches
    // and regions are never assembly picks.
    const assemblyViewport = new AssemblyViewport({
      host,
      canvas: renderer.domElement,
      scene,
      objectsByBodyId,
      picker: new PickService({
        domElement: renderer.domElement,
        camera: () => cameraRig.activeCamera,
        regionGroup: new THREE.Group(),
        sketchGroup: new THREE.Group(),
        bodyGroup,
        filter: () => 'any',
        selectThrough: () => xrayRef.current,
        clippingPlane: () =>
          sectionViewRef.current
            ? sectionClippingPlane(sectionViewRef.current)
            : null
      }),
      camera: () => cameraRig.activeCamera,
      bodies: () => bodiesRef.current,
      worldPerPixelAt: (point) => worldPerPixelAt(point),
      resolution: () => context.fatLineResolution(),
      requestRender,
      refreshShadowMap,
      clearHover: () => selection.applyHover(null),
      cancelCameraTween: () => cameraRig.cancelTween(),
      hud,
      follow: {
        mayMove: (since) =>
          autoCameraMove(
            {
              inputHeld: context.cameraGestureHeld(),
              tweenActive: context.cameraTweenActive(),
              cameraRequestedAt: context.cameraRequestedAt,
              cameraInputAt: context.cameraInputAt()
            },
            since
          ),
        viewStands: () =>
          fitStands(stageCameraRef.current.fit, cameraUse(context)),
        frame: (reach) => frameReach(context, stageCameraRef, reach)
      }
    });
    assemblyViewportRef.current = assemblyViewport;
    const reportOffsetProxyShown = drawnOffsetReporter((offset) =>
      onOffsetProxyShownRef.current?.(offset)
    );
    let offsetBodyProxy: {
      preview: CylinderProfilePreview;
      pending: number | null;
      requestedAt: number;
      /** The last offset the proxy showed; null while it shows the part. */
      shown: number | null;
    } | null = null;
    // While a face offset is dragged and then validated, the body shows the
    // part as it will be — the viewport proxy or the exact preview — and a
    // ghost of the part as it was shows what a cut removes, with the dragged
    // face at its old place. The rig's hatched band would say it twice.
    let offsetGhost: BodyGhost | null = null;
    function beginOffsetGhost() {
      if (offsetGhost) return;
      const target = offsetHandleRef.current;
      const object = target && context.objectsByBodyId.get(target.bodyId);
      if (!target || !(object instanceof THREE.Mesh)) return;
      const face = context.renderedBodies
        ?.find((body) => body.bodyId === target.bodyId)
        ?.topology?.faces.find(
          (candidate) => candidate.topologyId === target.topologyId
        );
      offsetGhost = createBodyGhost(object as THREE.Mesh, {
        ...(face ? { faceRange: face } : {}),
        resolution: context.fatLineResolution(),
        // The ghost stands outside the body group the section clips.
        clippingPlane: sectionViewRef.current
          ? sectionClippingPlane(sectionViewRef.current)
          : null
      });
      context.scene.add(offsetGhost.object);
      offsetRigRef.current?.setChangeShownByBody?.(true);
      if (E2E_CANVAS_HOOKS_ENABLED)
        renderer.domElement.dataset.e2eOffsetGhost = '1';
    }
    function clearOffsetGhost() {
      if (!offsetGhost) return;
      offsetGhost.dispose();
      offsetGhost = null;
      showHighlightsUnderGhost();
      offsetRigRef.current?.setChangeShownByBody?.(false);
      delete renderer.domElement.dataset.e2eOffsetGhost;
      requestRender();
    }
    // The moved face's selection fill lies under the ghost wherever a push
    // removes material, and seen through the ghost's differently lit top and
    // sides it reads as a misplaced blue panel standing off the part. The
    // handle marks the face meanwhile; the fill returns with the ghost gone.
    // Each one hidden keeps the visibility it had, to hand back.
    const highlightsUnderGhost = new Map<THREE.Object3D, boolean>();
    function hideHighlightsUnderGhost(live: THREE.Object3D | undefined) {
      live?.traverse((child) => {
        if (
          child.name !== 'body-face-selected' &&
          child.name !== 'body-face-selected-hidden'
        )
          return;
        if (!highlightsUnderGhost.has(child))
          highlightsUnderGhost.set(child, child.visible);
        child.visible = false;
      });
    }
    function showHighlightsUnderGhost() {
      for (const [highlight, visible] of highlightsUnderGhost)
        highlight.visible = visible;
      highlightsUnderGhost.clear();
    }
    // While the pointer holds the face, material the drag adds is still a
    // proposal and draws as ghost; letting go makes the part solid again.
    function syncOffsetVeil() {
      if (!offsetGhost) return true;
      const target = offsetHandleRef.current;
      const body = target ? context.objectsByBodyId.get(target.bodyId) : null;
      // Selection rebuilds its overlays with each preview body, so this
      // runs every frame the ghost is up.
      hideHighlightsUnderGhost(body ?? undefined);
      return offsetGhost.veilAddedMaterial(
        body instanceof THREE.Mesh ? body : null,
        context.renderedBodies?.length === 1 &&
          !offsetBodyProxy &&
          !xrayRef.current &&
          displayModeRef.current !== 'wireframe' &&
          !sectionViewRef.current,
        offsetDrag ? 'dragging' : 'released'
      );
    }
    offsetGhostClearRef.current = clearOffsetGhost;
    offsetGhostClipRef.current = (plane) => {
      offsetGhost?.setClippingPlane(plane);
      edgeGhost?.setClippingPlane(plane);
    };
    // A fillet or chamfer dragged on its arrow shows the part as it will be
    // in its own shading, over a ghost of the part as it was: the sharp
    // corner the blend cuts away stays in view as frosted material, the way
    // a face offset shows what a push removes. Taken when the drag starts,
    // before any preview replaces the body, and dropped with the drag or
    // once the bodies that follow it land.
    let edgeGhost: BodyGhost | null = null;
    function beginEdgeGhost() {
      if (edgeGhost) return;
      const target = edgeHandleRef.current;
      const object = target && context.objectsByBodyId.get(target.bodyId);
      if (!target || !(object instanceof THREE.Mesh)) return;
      edgeGhost = createBodyGhost(object as THREE.Mesh, {
        resolution: context.fatLineResolution(),
        clippingPlane: sectionViewRef.current
          ? sectionClippingPlane(sectionViewRef.current)
          : null
      });
      context.scene.add(edgeGhost.object);
      if (E2E_CANVAS_HOOKS_ENABLED)
        renderer.domElement.dataset.e2eEdgeGhost = '1';
    }
    function clearEdgeGhost() {
      if (!edgeGhost) return;
      edgeGhost.dispose();
      edgeGhost = null;
      delete renderer.domElement.dataset.e2eEdgeGhost;
      requestRender();
    }
    edgeGhostClearRef.current = clearEdgeGhost;
    function discardOffsetBodyProxy() {
      offsetBodyProxy?.preview.restore();
      offsetBodyProxy = null;
      delete renderer.domElement.dataset.e2eHeightProxyOffset;
      reportOffsetProxyShown(null);
    }
    function restoreOffsetBodyProxy() {
      const hadProxy = offsetBodyProxy !== null;
      discardOffsetBodyProxy();
      if (hadProxy) resetBodyPickingRef.current?.();
      refreshShadowMap();
      requestRender();
    }
    function beginOffsetBodyProxy() {
      if (offsetBodyProxy) return true;
      const target = offsetHandleRef.current;
      const profile = target?.profilePreview;
      const object = target && context.objectsByBodyId.get(target.bodyId);
      if (!target || !object) return false;
      const linearProfile = target.linearProfilePreview;
      const gearProfile = target.gearHeightProfilePreview;
      const preview = gearProfile
        ? (() => {
            // A proven spur gear is a whole straight extrusion. An affine
            // scene transform keeps its dense mesh and selection overlays
            // together without exceeding the profile buffer-cache budget
            // after a tall edit retessellates the tooth walls.
            const affine = createOffsetBodyPreview(
              object,
              [
                gearProfile.axisStart.x,
                gearProfile.axisStart.y,
                gearProfile.axisStart.z,
                gearProfile.axisEnd.x,
                gearProfile.axisEnd.y,
                gearProfile.axisEnd.z
              ],
              target.normal
            );
            return affine
              ? { ...affine, cachedBytes: 32 * Float64Array.BYTES_PER_ELEMENT }
              : null;
          })()
        : linearProfile
          ? createLinearProfilePreview(object, linearProfile)
          : profile
            ? (() => {
                const axis = new THREE.Vector3()
                  .copy(profile.axisEnd)
                  .sub(profile.axisStart);
                const oriented =
                  axis.dot(target.normal) >= 0
                    ? profile
                    : {
                        ...profile,
                        axisStart: profile.axisEnd,
                        axisEnd: profile.axisStart
                      };
                return createCylinderProfilePreview(object, oriented, 'height');
              })()
            : target.stepProfilePreview
              ? orientedStepPreview(
                  object,
                  target.stepProfilePreview,
                  target.normal
                )
              : null;
      // Generic offsets edit one face (or one constituent of an imported
      // compound), not the whole body's extent. An affine body stretch moves
      // unrelated geometry and snaps back as exact frames arrive. A step
      // profile moves only the face's own region, the way the exact move
      // does. Without any profile, keep the last exact body while the worker
      // streams the requested edit; the handle still follows the pointer.
      if (preview) {
        offsetBodyProxy = {
          preview,
          pending: null,
          requestedAt: performance.now(),
          shown: null
        };
        return true;
      }
      return false;
    }
    /**
     * An offset drag that committed nothing ends here. A retaken drag's
     * set-aside release may land instead (the host answers true): the handle
     * and the let-go preview then stay where that release was let go, as
     * after any release, rather than showing the face undone until it lands.
     */
    function endOffsetDragWithoutCommit(
      initialOffset: number,
      options: { atOriginal?: boolean; resetRig: boolean; clearGhost: boolean }
    ) {
      const rig = offsetRigRef.current;
      if (onOffsetCancelRef.current(options.atOriginal) === true) {
        rig?.setValue(initialOffset);
        queueOffsetBodyProxy(initialOffset);
        syncOffsetVeil();
        return;
      }
      if (options.resetRig) rig?.setValue(initialOffset);
      if (options.clearGhost) clearOffsetGhost();
      restoreOffsetBodyProxy();
    }
    /** The same for a radius drag; see `endOffsetDragWithoutCommit`. */
    function endCylinderRadiusDragWithoutCommit(
      completed: { originalRadius: number; initialRadius: number },
      options: { atOriginal?: boolean; resetRig: boolean }
    ) {
      const rig = cylinderRadiusRigRef.current;
      if (onCylinderRadiusCancelRef.current(options.atOriginal) === true) {
        rig?.setValue(completed.initialRadius);
        queueCylinderRadiusProxy(completed.initialRadius);
        return;
      }
      if (options.resetRig) rig?.setValue(completed.originalRadius);
      restoreCylinderRadiusProxy();
    }
    function queueOffsetBodyProxy(
      offset: number,
      requestedAt = performance.now()
    ) {
      if (!offsetBodyProxy && !beginOffsetBodyProxy()) return false;
      offsetBodyProxy!.pending = offset;
      offsetBodyProxy!.requestedAt = requestedAt;
      requestRender();
      return true;
    }
    function flushOffsetBodyProxy() {
      const proxy = offsetBodyProxy;
      if (!proxy || proxy.pending === null) return;
      const offset = proxy.pending;
      proxy.pending = null;
      const applied = proxy.preview.apply(offset);
      const drag = offsetDrag;
      const openVeil = applied && drag !== null && !syncOffsetVeil();
      if (!applied || openVeil) {
        // A deformed tessellation can have a branched cut contour even when
        // the exact shape is valid. Keep the last drawable frame until the
        // worker answers, and stream exact frames for the rest of the drag
        // so successful proxy frames cannot keep interrupting that handoff.
        if (openVeil) drag.exactPreviewOnly = true;
        if (proxy.shown === null || !proxy.preview.apply(proxy.shown)) {
          restoreOffsetBodyProxy();
        } else {
          refreshShadowMap();
        }
        onOffsetPreviewRef.current(offset, true);
        return;
      }
      proxy.shown = offset;
      renderer.domElement.dataset.e2eHeightProxyOffset = String(offset);
      reportOffsetProxyShown(offset);
      refreshShadowMap();
      return { offset, requestedAt: proxy.requestedAt };
    }
    offsetBodyProxyControllerRef.current = {
      restore: restoreOffsetBodyProxy,
      discard: discardOffsetBodyProxy
    };
    retireOffsetDragRef.current = () => {
      if (!offsetDrag) return;
      gestures.release(offsetDrag.pointerId, 'grab');
      offsetDrag = null;
      offsetDragActiveRef.current = false;
      clearOffsetGhost();
      restoreOffsetBodyProxy();
      onDirectManipulationChangeRef.current(false);
      onOffsetCancelRef.current();
    };

    /**
     * Set while a Select other list opened from a viewport menu is up: the
     * point that menu opened at and how many targets it listed. A pick from
     * that list reopens the menu for the chosen target there.
     */
    let pickListThenMenu: {
      clientX: number;
      clientY: number;
      count: number;
    } | null = null;
    const topologyPickList = new TopologyPickList({
      hud,
      onHover(candidate) {
        applyHover(candidate);
        if (!e2eCanvasHooksEnabled) {
          return;
        }
        const topologyId = candidate?.selection?.topologyId;
        if (topologyId) {
          renderer.domElement.dataset.e2ePickListHover = topologyId;
        } else {
          delete renderer.domElement.dataset.e2ePickListHover;
        }
      },
      onSelect(candidate) {
        const pickedSelection = candidate.selection;
        const thenMenu = pickListThenMenu;
        pickListThenMenu = null;
        if (!pickedSelection) {
          return;
        }
        cameraRig.pivotOn(candidate.hit.point);
        if (thenMenu) {
          // Opened from a menu's Select other: the chosen target gets its
          // own menu where the first one stood, which selects it as a
          // right-click on it would.
          onContextMenuRef.current(
            thenMenu.clientX,
            thenMenu.clientY,
            pickedSelection,
            {
              selectOther: {
                count: thenMenu.count,
                open: () => openSelectOtherFromMenu(thenMenu)
              }
            }
          );
          return;
        }
        onSelectTopologyRef.current(
          pickedSelection,
          false,
          pickDetail(candidate)
        );
      }
    });
    topologyPickListRef.current = topologyPickList;
    let activeSketchSnap: SnapTarget | null = null;
    /**
     * Pointers whose remaining events are ignored: those that pressed while
     * another pointer held a sketch drag, and those whose drag Escape or
     * Enter already ended (their release still arrives, and must not read
     * as a selection click). Each is retired only by its own release,
     * cancel or next press.
     */
    const sketchMovePointerGate = new SketchMovePointerGate();
    // L02: on a touch screen the selection card's toggles stand in for the
    // keys a finger does not have. Multi-select is Shift's additive pick,
    // and Ctrl/⌘'s toggle where one is read (sketch entities and profiles;
    // face, edge and body picks read Shift alone); Free values is Shift's
    // "no snaps, exact value".
    const addsToSelection = (event: MouseEvent) =>
      event.shiftKey || touchModifiersRef.current.multiSelect;
    const togglesSelection = (event: MouseEvent) =>
      event.ctrlKey || event.metaKey || touchModifiersRef.current.multiSelect;
    const freeValue = (event: MouseEvent) =>
      event.shiftKey || touchModifiersRef.current.freeValues;
    let sketchSnapCycle = 0;
    let latestSketchPointerEvent: PointerEvent | null = null;
    /** The pointer before the stroke in hand, where its preview stood. */
    let beforeSketchStroke: PointerEvent | null = null;
    /**
     * Whether the pointer is over the canvas now. Tab cycles snaps only then:
     * once it had crossed the canvas, Tab was taken for good, and the
     * keyboard could not reach Finish or any rail control.
     */
    let sketchPointerOnCanvas = false;
    let latestSketchPoint: SketchPoint | null = null;
    let sketchNumericRaw: string | null = null;
    let sketchNumericKind:
      'radius' | 'diameter' | 'circumradius' | 'length' | 'width' | 'height' =
      'length';
    /**
     * The rectangle's other side while you type this one. A rectangle is the
     * only shape here with two independent numbers, so Tab parks the value you
     * finished and swaps which side you are editing; whichever side you never
     * type keeps whatever the drag was showing.
     */
    let sketchNumericOther: string | null = null;
    cancelDirectManipulationRef.current = () => {
      let cancelled = false;
      if (cylinderRadiusDrag) {
        const completed = cylinderRadiusDrag;
        gestures.release(completed.pointerId, 'grab');
        cylinderRadiusDrag = null;
        cylinderRadiusDragActiveRef.current = false;
        endCylinderRadiusDragWithoutCommit(completed, { resetRig: true });
        cancelled = true;
      }
      if (offsetDrag) {
        const initialOffset = offsetDrag.initialOffset;
        gestures.release(offsetDrag.pointerId, 'grab');
        offsetDrag = null;
        offsetDragActiveRef.current = false;
        endOffsetDragWithoutCommit(initialOffset, {
          resetRig: true,
          clearGhost: false
        });
        cancelled = true;
      }
      if (edgeDrag) {
        const initialValue = edgeDrag.initialValue;
        gestures.release(edgeDrag.pointerId, 'grab');
        edgeDrag = null;
        edgeDragActiveRef.current = false;
        edgeRigRef.current?.setValue(initialValue);
        clearEdgeGhost();
        onEdgeCancelRef.current();
        cancelled = true;
      }
      let faceCancelled = false;
      if (faceDrag) {
        restoreFaceDrag();
        faceDrag = null;
        faceCancelled = true;
      }
      if (cancelled) {
        onDirectManipulationChangeRef.current(false);
      }
      // A face's resize reports its own end: App holds Pick on it alone.
      if (faceCancelled) {
        onDirectManipulationChangeRef.current(false, 'face');
        cancelled = true;
      }
      dragHud.hidden = true;
      renderer.domElement.style.cursor = 'default';
      requestRender();
      return cancelled;
    };
    clearPointerHoverRef.current = () => {
      pendingHoverEvent = null;
      lastReferenceHoverEvent = null;
      referenceHoverReplay = false;
      applyHover(null);
    };
    /**
     * I01: reads the reference hover again at the resting pointer, against
     * the geometry and rule as they stand now. A rebuild replaces the meshes
     * and a document change replaces the step's rule while the pointer stays
     * put; the highlight then follows what a click there would take now —
     * relit, moved, or dropped when the target is gone or refused — without
     * waiting for the pointer to move. It runs on the next frame, after the
     * scene holds the new bodies.
     */
    function replayReferenceHover(queued: PointerEvent | null = null) {
      const event = queued ?? pendingHoverEvent ?? lastReferenceHoverEvent;
      if (!event || !sketchToolTakesReference(sketchModeRef.current?.tool)) {
        return;
      }
      pendingHoverEvent = event;
      referenceHoverReplay = true;
      requestHoverFrame();
    }
    replayReferenceHoverRef.current = replayReferenceHover;
    resetBodyPickingRef.current = () => {
      // Candidates and dwell can hold hits from a mesh that a proxy deformed
      // or an exact frame replaced. Nothing from that projection may fade out.
      // A reference step's newest move, still waiting for its frame, is read
      // again against the new meshes (`replayReferenceHover`), never an
      // older resting position.
      const queuedHoverEvent = pendingHoverEvent;
      pendingHoverEvent = null;
      depthCycle = null;
      topologyPickList.hide();
      hoverDwellRef.current.reset();
      selection.resetForRebuild();
      syncE2eHoverState(null);
      replayReferenceHover(queuedHoverEvent);
      // A highlight retired just before this was fading on the set that
      // call cleared, so it would never reach zero or be disposed, and one
      // entry left in the list keeps the loop drawing a still scene at full
      // rate for the rest of the session. The body rebuild disposed them
      // here already; restoring a face-offset proxy did not, so Escape from
      // a typed offset left the viewport awake.
      disposeRetiringOverlays(retiringOverlaysRef.current);
    };
    keepSketchSelectionClearRef.current = (resized) => {
      const mode = sketchModeRef.current;
      const object = mode?.selectedObjectId
        ? mode.objects.find(({ id }) => id === mode.selectedObjectId)
        : undefined;
      if (!mode || !object) return true;
      const canvasRect = renderer.domElement.getBoundingClientRect();
      const cards = [
        ...document.querySelectorAll('.sketch-flyouts > .sketch-entity-dock')
      ]
        .map((card) => card.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      if (canvasRect.width <= 0) return true;
      if (cards.length === 0) return false;
      const cover = {
        left: Math.min(...cards.map((rect) => rect.left)) - canvasRect.left,
        right: Math.max(...cards.map((rect) => rect.right)) - canvasRect.left,
        top: Math.min(...cards.map((rect) => rect.top)) - canvasRect.top,
        bottom: Math.max(...cards.map((rect) => rect.bottom)) - canvasRect.top
      };
      const boundsOf = (objects: typeof mode.objects) => {
        const screen = sketchContentFramePoints(
          objects,
          sketchModeResolver(mode),
          mode.basis
        ).flatMap((point) => {
          const projected = projectToScreen(
            new THREE.Vector3(point.x, point.y, point.z),
            context.activeCamera,
            canvasWidth(),
            canvasHeight()
          );
          return projected ? [projected] : [];
        });
        return screen.length === 0
          ? null
          : {
              left: Math.min(...screen.map(({ x }) => x)),
              right: Math.max(...screen.map(({ x }) => x)),
              top: Math.min(...screen.map(({ y }) => y)),
              bottom: Math.max(...screen.map(({ y }) => y))
            };
      };
      const railRect = document
        .querySelector('[role="toolbar"][aria-label="Relations"]')
        ?.getBoundingClientRect();
      const rail =
        railRect && railRect.width > 0
          ? {
              left: railRect.left - canvasRect.left,
              right: railRect.right - canvasRect.left,
              top: railRect.top - canvasRect.top,
              bottom: railRect.bottom - canvasRect.top
            }
          : null;
      // One side of a rectangle or polygon is picked, and the card resizes
      // the whole shape: the shape is what has to stay in view, where the
      // room beside the card can hold it.
      const shape = mode.composites?.find(({ edgeIds }) =>
        edgeIds.some((id) => id === object.id)
      );
      const whole = shape
        ? mode.objects.filter(({ id }) =>
            shape.edgeIds.some((edgeId) => edgeId === id)
          )
        : [object];
      const moveFor = (objects: typeof mode.objects, moving = false) => {
        const bounds = boundsOf(objects);
        const move =
          bounds &&
          sketchClearMove(bounds, cover, rail, canvasRect.width, moving);
        return bounds && move ? { ...move, bounds } : null;
      };
      let move = moveFor(whole);
      if (move && move.scale < 1 && !resized) move = moveFor([object]);
      if (!move) return true;
      cameraRig.beginPinchDrag();
      if (resized && move.scale < 1) {
        // A size just entered that no slide can show whole: backed off until
        // the room beside the card holds it.
        const { left, right, top, bottom } = move.bounds;
        cameraRig.zoomByPinch(
          move.scale,
          canvasRect.left + (left + right) / 2,
          canvasRect.top + (top + bottom) / 2
        );
        context.activeCamera.updateMatrixWorld();
        move = moveFor(whole, true);
      }
      if (move) cameraRig.panByPixels(move.deltaX, 0);
      cameraRig.endOrbitDrag();
      return true;
    };
    const handleCapturedEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && topologyPickList.visible) {
        topologyPickList.hide();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        isContextMenuKey(event) &&
        !sketchModeRef.current &&
        !assemblyViewport.active &&
        !isTextEntryTarget(event.target) &&
        viewportOwnsMenuKey(event.target)
      ) {
        // Shift+F10 and the Menu key: the selection's menu, which a keyboard
        // could not reach before (I18). The browser follows the key with a
        // contextmenu event of its own; that one opens nothing.
        event.preventDefault();
        event.stopPropagation();
        suppressNextNativeContextMenu();
        const rect = renderer.domElement.getBoundingClientRect();
        onContextMenuRef.current(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
          selectedTopologyRef.current ?? null,
          { keyboard: true }
        );
        return;
      }
      if (
        event.altKey &&
        event.key === 'ArrowDown' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !sketchModeRef.current &&
        !isTextEntryTarget(event.target)
      ) {
        const rect = renderer.domElement.getBoundingClientRect();
        const pointer =
          lastPickListPointer ??
          new PointerEvent('pointermove', {
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2
          });
        if (showTopologyPickList(pointer, false, true)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (event.key === 'Enter' && controlOwnsEnter(event.target)) {
        // A control that owns its Enter (the compact workspace's More, a
        // sheet page's rows, the top bar's "Edit not applied") keeps it:
        // the press neither finishes a spline nor places a held drag or a
        // typed sketch value before the control's own click.
        return;
      }
      if (
        sketchMoveRef.current &&
        (event.key === 'Escape' || event.key === 'Enter')
      ) {
        // A held object drag owns both keys, as a held handle does: Escape
        // drops the drag and keeps the selection, Enter places it here.
        // Neither reaches the workspace, whose Escape would climb the
        // sketch ladder a rung further than the one press asked for.
        if (event.key === 'Escape') {
          cancelSketchMove();
        } else if (!commitSketchMove()) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        event.key === 'Enter' &&
        sketchModeRef.current?.tool === 'spline' &&
        sketchGestureRef.current.curvePoints.length > 0 &&
        !isTextEntryTarget(event.target)
      ) {
        // Enter finishes the spline, open, through the points placed so far,
        // even with focus still on the curve tile that armed it.
        finishSketchSpline(false);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (handleSlotPlacementKey(event) || handleSketchNumericKey(event)) {
        return;
      }
      if (
        event.key === 'Tab' &&
        sketchModeRef.current &&
        latestSketchPointerEvent &&
        sketchPointerOnCanvas &&
        !keyboardFocusInUi()
      ) {
        activeSketchSnap = null;
        sketchSnapCycle += 1;
        updateSketchInProgress(latestSketchPointerEvent);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        event.key === 'Escape' &&
        cancelDirectManipulationRef.current?.() === true
      ) {
        // The viewport owns an active captured pointer. Retiring it is the
        // one Escape rung a held drag keeps outside a sketch: the cancel
        // callbacks put the command back to a clean armed state (preview,
        // handle value and any refusal dropped), and the workspace must not
        // also read this press as "return to nothing selected".
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('keydown', handleCapturedEscape, true);
    const selectionBand = hud.create('selection-band', { ariaHidden: true });
    const snapGlyph = hud.create('snap-glyph', { ariaHidden: true });

    /**
     * Marks the point a drag has locked onto, and names the kind.
     *
     * Naming it matters more than marking it: a glyph alone says something
     * happened, and "Endpoint" says the position is now exact rather than
     * merely close.
     */
    function showSnapGlyph(resolved: SnapResolution) {
      setElementText(snapGlyph, SNAP_LABELS[resolved.candidate.kind]);
      snapGlyph.dataset.kind = resolved.candidate.kind;
      // `resolved.screen` is already host-local: it was projected against the
      // canvas size, which is what the overlay is positioned within.
      hud.showAt(snapGlyph, resolved.screen.x, resolved.screen.y);
    }

    /**
     * The snap point a measuring pointer is asking for, or null.
     *
     * Scoped by `measureSnapEdges` before anything is projected. A move drag
     * collects snaps body-wide, which it can afford because it does so once at
     * drag start; this runs on every hover frame, and handing `resolveSnap` a
     * whole imported assembly would be six figures of matrix work per frame.
     */
    function resolveMeasureSnap(
      event: PointerEvent,
      candidate: PickCandidate
    ): SnapResolution | null {
      const bodyId = candidate.selection?.bodyId;
      const body = bodiesRef.current.find(
        (entry) => entry.bodyId === bodyId && !entry.consumed
      );
      const edges = body?.topology?.edges;
      if (!edges) {
        return null;
      }
      const selection = candidate.selection;
      const hoveredEdge =
        selection?.kind === 'edge'
          ? (edges.find((entry) => entry.hash === selection.hash) ?? null)
          : null;
      const scoped = measureSnapEdges(edges, {
        edge: hoveredEdge,
        faceHash: selection?.kind === 'face' ? (selection.hash ?? null) : null
      });
      if (scoped.length === 0) {
        return null;
      }
      const local = hud.toLocal(event.clientX, event.clientY);
      if (!local) {
        return null;
      }
      const kinds = measureSnapKindsRef.current;
      const candidates = snapsFromEdges(scoped, { label: body?.name });
      // A pick that asks for a kind offers only the points it records
      // exactly: never a spline's sampled midpoint its click would refuse.
      const byId = kinds
        ? new Map(scoped.map((edge) => [edge.topologyId, edge]))
        : null;
      return resolveSnap(
        kinds
          ? candidates.filter((snap) => {
              const edge = snap.source
                ? byId!.get(snap.source.edgeTopologyId)
                : undefined;
              return (
                kinds.includes(snap.kind) &&
                !!edge &&
                snapRecordsExactly(snap.kind, edge)
              );
            })
          : candidates,
        local,
        (point) =>
          projectToScreen(
            SNAP_PROJECT_SCRATCH.set(point.x, point.y, point.z),
            context.activeCamera,
            canvasWidth(),
            canvasHeight()
          ),
        SNAP_RADIUS_PX * pointerSlack(event)
      );
    }

    /** Snap candidates from every body except the one being moved. */
    function collectMoveSnaps(movingBodyId: string | null): SnapCandidate[] {
      return bodiesRef.current
        .filter((body) => !body.consumed && body.bodyId !== movingBodyId)
        .flatMap((body) =>
          body.topology
            ? snapsFromEdges(body.topology.edges, { label: body.name })
            : []
        );
    }

    /**
     * M10: the moving body's own snap points, carried to where the Move
     * preview shows the body, so a pivot lands on the corner on screen.
     */
    function collectPosedBodySnaps(
      bodyId: string,
      move: MovePreview
    ): SnapCandidate[] {
      const body = bodiesRef.current.find(
        (candidate) => candidate.bodyId === bodyId && !candidate.consumed
      );
      if (!body?.topology) return [];
      const final = composeMoveTransform(
        moveCenterRef.current,
        move.translation,
        move.rotationDeg
      );
      const euler = moveEuler(move.rotationDeg);
      const scratch = new THREE.Vector3();
      return snapsFromEdges(body.topology.edges, { label: body.name }).map(
        (snap) => {
          scratch
            .set(snap.point.x, snap.point.y, snap.point.z)
            .applyEuler(euler);
          return {
            ...snap,
            point: {
              x: scratch.x + final.x,
              y: scratch.y + final.y,
              z: scratch.z + final.z
            }
          };
        }
      );
    }

    /**
     * Centers to align the moving thing with: every face center of every
     * other body. Point snapping answers "is the handle on that corner";
     * these answer "is what I am moving centred on that face" — per axis,
     * so latching one axis or both are the same rule.
     */
    function collectCenterAlignTargets(
      movingBodyId: string | null
    ): CenterAlignTarget[] {
      return bodiesRef.current
        .filter((body) => !body.consumed && body.bodyId !== movingBodyId)
        .flatMap((body) =>
          (body.topology?.faces ?? []).flatMap((face) =>
            face.geometry?.center
              ? [{ point: face.geometry.center, label: body.name }]
              : []
          )
        );
    }

    /** Glyph + readout for a latched center alignment. */
    function showCenterAlignGlyph(matches: CenterAlignMatch[]): void {
      const target = matches[0]?.target;
      if (!target) {
        hud.hide(snapGlyph);
        return;
      }
      const host = renderer.domElement;
      const screen = projectToScreen(
        new THREE.Vector3(target.point.x, target.point.y, target.point.z),
        context.activeCamera,
        host.clientWidth,
        host.clientHeight
      );
      if (!screen) {
        hud.hide(snapGlyph);
        return;
      }
      setElementText(snapGlyph, `◎ ${centerAlignLabel(matches)}`);
      snapGlyph.dataset.kind = 'center';
      hud.showAt(snapGlyph, screen.x, screen.y);
    }

    /**
     * Draws the rubber band, and dresses it by drag direction so the rule in
     * force is visible while it is still being chosen rather than explained
     * afterwards by what got selected.
     */
    function drawSelectionBand(
      startX: number,
      startY: number,
      event: PointerEvent
    ) {
      const from = hud.toLocal(startX, startY);
      const to = hud.toLocal(event.clientX, event.clientY);
      if (!from || !to) {
        return;
      }
      const rect = rectFromDrag(from.x, from.y, to.x, to.y);
      selectionBand.classList.toggle(
        'crossing',
        boxSelectMode(startX, event.clientX) === 'crossing'
      );
      selectionBand.style.width = `${rect.right - rect.left}px`;
      selectionBand.style.height = `${rect.bottom - rect.top}px`;
      hud.showAt(selectionBand, rect.left, rect.top);
    }

    function beginBoxSelect(event: PointerEvent) {
      boxSelect = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        regions: onBoxSelectRegionsRef.current !== undefined
      };
      gestures.capture(event, 'crosshair');
    }

    /**
     * Starts an offset drag on the armed rig, from the arrow (or a selected
     * region's follower arrow) or from the armed face itself. `press` is where
     * the gesture began; `event` is the pointer event that claims it.
     */
    function beginOffsetDrag(
      armedRig: DragRig,
      follower: DragRig | null,
      press: { pointerId: number; clientX: number; clientY: number },
      event: PointerEvent,
      retaken = false
    ) {
      regionChipRigRef.current = follower;
      const grabbed = follower ?? armedRig;
      const screen = screenDirectionFor(
        grabbed.origin
          .clone()
          .addScaledVector(grabbed.direction, grabbed.value()),
        grabbed.direction
      );
      offsetDrag = {
        pointerId: press.pointerId,
        startX: press.clientX,
        startY: press.clientY,
        directionX: screen.directionX,
        directionY: screen.directionY,
        pixelsPerUnit: screen.pixelsPerUnit,
        initialOffset: armedRig.value(),
        exactPreviewOnly: false,
        retaken
      };
      // The ghost copies the body before the proxy deforms it.
      beginOffsetGhost();
      beginOffsetBodyProxy();
      offsetDragActiveRef.current = true;
      onDirectManipulationChangeRef.current(true);
      gestures.capture(event);
    }

    // Value chip for the offset handle: tracks the arrow tip every frame.
    // Tapping it opens exact numeric entry, per the drag-or-type contract.
    /**
     * The value a click would record, shown while the pointer is still over
     * the target. Hidden from assistive technology: the dock's live region
     * already announces what was measured, and narrating every hover would
     * bury that under a stream of numbers nobody asked for.
     */
    const measurePreviewChip = hud.create('measure-preview-chip', {
      ariaHidden: true
    });
    const offsetChip = hud.create('handle-value-chip');
    offsetChip.dataset.testid = 'direct-manipulation-value';
    // The value is its own button rather than the chip: the chip also holds
    // the radius/diameter switch, and a button may not contain another. A
    // click on it reaches the chip's handler below like any other.
    const offsetEntry = createChipEntryButton();
    offsetChip.append(offsetEntry);
    const dimensionPrefix = document.createElement('button');
    dimensionPrefix.type = 'button';
    dimensionPrefix.className = 'handle-dimension-prefix';
    const toggleCylinderDimensionMode = (event: Event) => {
      event.stopPropagation();
      const next =
        cylinderDimensionModeRef.current === 'diameter' ? 'radius' : 'diameter';
      cylinderDimensionModeRef.current = next;
      onCylinderDimensionModeChangeRef.current(next);
      requestRender();
    };
    dimensionPrefix.addEventListener('click', toggleCylinderDimensionMode);
    const openExactEntry = () => {
      const cylinderRig = cylinderRadiusRigRef.current;
      // A handle held through validation shows its value but takes no entry.
      if (cylinderRig && cylinderRadiusHandleRef.current?.locked) return true;
      if (
        cylinderRig &&
        onOpenCylinderRadiusKeypadRef.current(
          cylinderRig.value(),
          cylinderDimensionModeRef.current
        )
      ) {
        return true;
      }
      const offsetRig = offsetRigRef.current;
      // A handle held through validation shows its value but takes no entry.
      if (offsetRig && offsetHandleRef.current?.locked) return true;
      if (offsetRig) {
        // Exact entry edits whatever the chip is showing: the whole span
        // (a primitive's height, or the span to the face opposite it) in
        // Total mode, the plain offset otherwise.
        const span =
          offsetHandleRef.current?.totalBaseline ?? offsetExtentRef.current;
        const total =
          offsetChipModeRef.current === 'total' && span !== null
            ? span
            : undefined;
        if (
          onOpenOffsetKeypadRef.current(
            offsetHandleRef.current?.inputValue ?? offsetRig.value(),
            total,
            total === undefined
              ? undefined
              : (offsetHandleRef.current?.totalSense ?? 1)
          )
        ) {
          return true;
        }
      }
      const edgeRig = edgeRigRef.current;
      if (edgeRig && onOpenEdgeKeypadRef.current(edgeRig.value())) {
        return true;
      }
      return false;
    };
    openExactEntryRef.current = openExactEntry;
    const handleChipClick = () => {
      openExactEntry();
    };
    offsetChip.addEventListener('click', handleChipClick);
    offsetChipRef.current = offsetChip;

    // U09: the in-place command's value chips. Tapping one opens the keypad,
    // exactly as the offset chip does for a face or region drag.
    commandChipFactoryRef.current = () => {
      const chip = hud.create('handle-value-chip');
      chip.hidden = true;
      return chip;
    };
    axisLabelFactoryRef.current = () => hud.create('axis-pick-label');
    commentPinFactoryRef.current = () => hud.create('comment-pin');
    releaseHudElementRef.current = (element) => hud.release(element);
    /** Sets each comment pin on its point; hides one behind the camera. */
    function updateCommentPins() {
      const pins = commentPinsRef.current;
      if (pins.length === 0) return;
      const camera = context.activeCamera;
      const width = canvasWidth();
      const height = canvasHeight();
      for (const pin of pins) {
        const pose = pin.bodyId && assemblyViewport.poseOf(pin.bodyId);
        const point = pin.origin.clone();
        if (pose) point.applyMatrix4(new THREE.Matrix4().fromArray(pose));
        if (isBehindCamera(point, camera)) {
          pin.element.hidden = true;
          continue;
        }
        const ndc = point.project(camera);
        const x = ((ndc.x + 1) / 2) * width;
        const y = ((1 - ndc.y) / 2) * height;
        if (x < 0 || y < 0 || x > width || y > height) {
          pin.element.hidden = true;
          continue;
        }
        hud.showAt(pin.element, x, y);
      }
    }
    updateCommentPinsRef.current = updateCommentPins;
    /**
     * Sets each axis name tag a little way along its own line from the
     * line's origin, on whichever side stays on the canvas; hides it behind
     * the camera. Two lines through one point (a sketch's two axes) part
     * along their own directions, so their tags never stack.
     */
    function updateAxisLabels() {
      const labels = axisLabelsRef.current;
      if (labels.length === 0) return;
      const camera = context.activeCamera;
      const width = canvasWidth();
      const height = canvasHeight();
      const toScreen = (point: THREE.Vector3) => {
        const ndc = point.clone().project(camera);
        return {
          x: ((ndc.x + 1) / 2) * width,
          y: ((1 - ndc.y) / 2) * height
        };
      };
      const inside = (at: { x: number; y: number }) =>
        at.x > AXIS_LABEL_MARGIN_PX &&
        at.x < width - AXIS_LABEL_MARGIN_PX &&
        at.y > AXIS_LABEL_MARGIN_PX &&
        at.y < height - AXIS_LABEL_MARGIN_PX;
      for (const label of labels) {
        if (isBehindCamera(label.origin, camera)) {
          label.element.hidden = true;
          continue;
        }
        const base = toScreen(label.origin);
        const ahead = toScreen(
          label.origin
            .clone()
            .addScaledVector(label.direction, worldPerPixelAt(label.origin))
        );
        const length = Math.hypot(ahead.x - base.x, ahead.y - base.y);
        // A line seen end-on has no side to sit along: the tag sits on it.
        const along =
          length > 1e-6
            ? { x: (ahead.x - base.x) / length, y: (ahead.y - base.y) / length }
            : { x: 0, y: 0 };
        const forward = {
          x: base.x + along.x * AXIS_LABEL_OFFSET_PX,
          y: base.y + along.y * AXIS_LABEL_OFFSET_PX
        };
        const backward = {
          x: base.x - along.x * AXIS_LABEL_OFFSET_PX,
          y: base.y - along.y * AXIS_LABEL_OFFSET_PX
        };
        const at = inside(forward)
          ? forward
          : inside(backward)
            ? backward
            : inside(base)
              ? base
              : null;
        if (!at) {
          label.element.hidden = true;
          continue;
        }
        hud.showAt(label.element, at.x, at.y);
        // Its name never changes, so its size is read once, as first shown.
        label.size ??= {
          width: label.element.offsetWidth,
          height: label.element.offsetHeight
        };
        const { width: across, height: tall } = label.size;
        label.box = {
          left: at.x - across / 2,
          right: at.x + across / 2,
          top: at.y - tall / 2,
          bottom: at.y + tall / 2
        };
      }
    }
    /** Where the camera draws `world`, in canvas pixels. */
    function canvasPoint(world: THREE.Vector3) {
      const ndc = world.clone().project(context.activeCamera);
      return {
        x: ((ndc.x + 1) / 2) * canvasCssWidth,
        y: ((1 - ndc.y) / 2) * canvasCssHeight
      };
    }
    /**
     * The region's or face's arrows as drawn, in canvas pixels, for the
     * command chips to stand clear of: a short drag leaves an extrude's
     * arrow right under the wall its Draft chip hangs from.
     */
    function offsetArrowBoxes() {
      const rig = offsetRigRef.current;
      if (!rig) return [];
      const camera = context.activeCamera;
      return [rig, ...regionFollowerRigsRef.current].flatMap(
        ({ group, direction }) => {
          if (isBehindCamera(group.position, camera)) return [];
          const reach =
            ((group.userData.gizmoScale as number | undefined) ?? 1) *
            OFFSET_ARROW_REACH;
          const ends = [reach, -reach].map((along) =>
            canvasPoint(
              group.position.clone().addScaledVector(direction, along)
            )
          );
          const [tip, tail] = ends as [(typeof ends)[0], (typeof ends)[0]];
          return [
            {
              left: Math.min(tip.x, tail.x) - OFFSET_ARROW_HALF_WIDTH_PX,
              right: Math.max(tip.x, tail.x) + OFFSET_ARROW_HALF_WIDTH_PX,
              top: Math.min(tip.y, tail.y) - OFFSET_ARROW_HALF_WIDTH_PX,
              bottom: Math.max(tip.y, tail.y) + OFFSET_ARROW_HALF_WIDTH_PX
            }
          ];
        }
      );
    }
    /**
     * The measured line behind that arrow, as spots along it: a chip that
     * has to move off the arrow does not land across what it measures.
     */
    function offsetSpanSpots() {
      const line = offsetRigRef.current?.chipLine?.();
      if (
        !line ||
        isBehindCamera(line.start, context.activeCamera) ||
        isBehindCamera(line.end, context.activeCamera)
      )
        return [];
      const from = canvasPoint(line.start);
      const to = canvasPoint(line.end);
      const steps = Math.ceil(
        Math.hypot(to.x - from.x, to.y - from.y) /
          (COMMAND_CHIP_GRIP_CLEARANCE_PX * 2)
      );
      return Array.from({ length: steps + 1 }, (_, step) => ({
        x: from.x + ((to.x - from.x) * step) / Math.max(steps, 1),
        y: from.y + ((to.y - from.y) * step) / Math.max(steps, 1)
      }));
    }
    /** Places each command chip at its handle; hides any off screen. */
    function updateCommandChips() {
      const rigs = commandRigsRef.current;
      if (rigs.size === 0) {
        if (E2E_CANVAS_HOOKS_ENABLED) {
          delete renderer.domElement.dataset.e2eCommandHandles;
        }
        return;
      }
      const owner = keypadAnchorOwnerRef.current;
      // A keypad another chip owns (or none does) is never moved from here.
      const activeId =
        owner === undefined
          ? (commandDragRef.current?.valueId ??
            (rigs.size > 0 ? [...rigs.keys()][0]! : null))
          : typeof owner === 'object'
            ? owner.command
            : null;
      let anchored = false;
      const e2eHandles: Record<
        string,
        {
          x: number;
          y: number;
          value: number;
          /** A linear arrow's way on screen, a unit step in page pixels. */
          axis?: { x: number; y: number };
          /** What its chip reads. */
          text?: string;
        }
      > = {};
      // Reads before the writes below, as `updateOffsetChip` does: the chips
      // keep out from under the right lane (the docked panels, the viewer
      // bar), where a value cannot be tapped.
      const laneLeft = rigs.size > 0 ? rightLaneLeft(true) : null;
      // And above the bottom lane (the guidance and the search bar, where
      // the command's Done stands): a chip held on the canvas there sat
      // under the bar and could not be tapped.
      const footTop = rigs.size > 0 ? bottomLaneTop() : null;
      const stageRect = renderer.domElement.getBoundingClientRect();
      // On a phone Done stands in the sheet's row, across the foot or, held
      // landscape, in one half of it: the foot of the chips over it alone.
      const inCanvas = ({ left, right, top, bottom }: DOMRect) => ({
        left: left - stageRect.left,
        right: right - stageRect.left,
        top: top - stageRect.top,
        bottom: bottom - stageRect.top
      });
      const rowRect = compactFootSheetRect(renderer.domElement);
      const row = rowRect && inCanvas(rowRect);
      const offsetRect = offsetChip.hidden
        ? null
        : offsetChip.getBoundingClientRect();
      const keepOuts = commandChipKeepOuts(renderer.domElement).map(inCanvas);
      const chipStage = {
        left: stageRect.left,
        right: stageRect.right,
        top: stageRect.top,
        bottom:
          footTop === null
            ? stageRect.bottom
            : Math.min(
                stageRect.bottom,
                stageRect.top + footTop - COMMAND_CHIP_MARGIN_PX
              )
      };
      const otherPanels = [
        ...(renderer.domElement
          .closest('.viewer-area')
          ?.querySelectorAll<HTMLElement>(
            `${MODEL_PANEL_OBSTACLES}, .workspace-column, .command-flyout`
          ) ?? [])
      ]
        .filter((element) => !element.matches(RIGHT_LANE_MODEL_PANELS))
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .concat(
          compactStageObstacleRects(renderer.domElement),
          rowRect ?? [],
          openCommandOptionsRects(renderer.domElement)
        );
      const topbarBottom =
        renderer.domElement.ownerDocument
          .querySelector('.app-shell > .topbar')
          ?.getBoundingClientRect().bottom ?? null;
      // A chip first shown this frame is still hidden, and a hidden chip
      // measures 0×0: placed and separated at that size, a hole's chips
      // opened on top of each other and stayed there until the next frame
      // the on-demand loop happened to draw. Reveal each with its text before
      // measuring; nothing paints before the loop below places it or hides
      // it again behind the camera.
      for (const [valueId, entry] of rigs) {
        if (!entry.chip.hidden) continue;
        const view = commandHandlesRef.current.find(
          (handle) => handle.valueId === valueId
        );
        if (!view) continue;
        const shownValue = commandChipValue(
          entry,
          view,
          commandDragRef.current?.valueId === valueId
        )!;
        const text = `${view.warning ? '⚠ ' : ''}${view.format(shownValue)}`;
        renderChipText(entry.chip, text);
        nameCommandChip(entry.chip, view.describe?.(shownValue));
        entry.chip.hidden = false;
      }
      const chipWidths = new Map(
        [...rigs].map(([valueId, entry]) => [valueId, entry.chip.offsetWidth])
      );
      const chipHeights = new Map(
        [...rigs].map(([valueId, entry]) => [valueId, entry.chip.offsetHeight])
      );
      const shown: {
        valueId: string;
        entry: CommandRigEntry;
        x: number;
        y: number;
        order: number;
      }[] = [];
      for (const [valueId, entry] of rigs) {
        const view = commandHandlesRef.current.find(
          (handle) => handle.valueId === valueId
        );
        if (!view) continue;
        const value = commandChipValue(
          entry,
          view,
          commandDragRef.current?.valueId === valueId
        )!;
        const scale =
          (entry.rig?.group.userData.gizmoScale as number | undefined) ?? 1;
        // A chip-only value's anchor is read live: it may follow another
        // value (a hole step's rim), which rebuilds no rig.
        const anchor = entry.rig
          ? entry.rig.chipAnchor(scale)
          : view.kind === 'chip' || view.kind === 'instance'
            ? new THREE.Vector3(
                view.params.anchor.x,
                view.params.anchor.y,
                view.params.anchor.z
              )
            : (entry.anchor ?? new THREE.Vector3());
        // Hidden only behind the camera. A point past the far plane (a
        // value typed far beyond the model) still projects where it lies,
        // and its chip is kept on the canvas so it can be tapped to fix it.
        // A handle drawn out past the camera (a large value along a direction
        // that faces the viewer) puts its chip at the handle's base instead.
        // Behind is nearer than the near plane, in either projection: an
        // orthographic view draws nothing there either, whatever it projects.
        const camera = context.activeCamera;
        const behind = (point: THREE.Vector3) => isBehindCamera(point, camera);
        const placed =
          behind(anchor) && entry.rig ? entry.rig.group.position : anchor;
        if (behind(placed)) {
          entry.chip.hidden = true;
          continue;
        }
        const ndc = placed.clone().project(camera);
        // Kept on the canvas: a value typed far past the model (a radius
        // the kernel then refuses) must leave its chip where it can be
        // tapped again to fix it.
        const halfWidth = (chipWidths.get(valueId) ?? 0) / 2;
        const x = Math.min(
          Math.max(
            edgeChipCenterX(
              ((ndc.x + 1) / 2) * canvasCssWidth,
              laneLeft,
              chipWidths.get(valueId) ?? 0
            ),
            COMMAND_CHIP_MARGIN_PX + halfWidth
          ),
          Math.max(
            COMMAND_CHIP_MARGIN_PX + halfWidth,
            canvasCssWidth - COMMAND_CHIP_MARGIN_PX - halfWidth
          )
        );
        const halfHeight = (chipHeights.get(valueId) ?? 0) / 2;
        const top = COMMAND_CHIP_MARGIN_PX * 2;
        const foot =
          row &&
          x + halfWidth > row.left - COMMAND_CHIP_MARGIN_PX &&
          x - halfWidth < row.right + COMMAND_CHIP_MARGIN_PX
            ? Math.min(row.top, footTop ?? Infinity)
            : footTop;
        // Never over a coil's end or a length arrow's head: a coil's anchor
        // is set off outward from the coil, which seen along that line
        // projects back onto the ball, and an arrow pointing down the screen
        // (a thread's end, run down a boss) has its chip lifted back over
        // the head; either way the chip would take the press. A coil's chip
        // steps just above the ball, or below it where there is no room
        // above; an arrow's hangs just below its head, past it as the arrow
        // points (above it is the line, and often the chip of an arrow from
        // the same base), or above where there is no room below. (A coil
        // rig's position is the ball, a length rig's its arrow's head; other
        // rigs' positions are a base or a centre.)
        let pointY = ((1 - ndc.y) / 2) * canvasCssHeight;
        if (
          entry.rig?.kind === COIL_RIG_KIND ||
          entry.rig?.kind === LINEAR_RIG_KIND
        ) {
          const grip = entry.rig.group.position.clone().project(camera);
          const gripX = ((grip.x + 1) / 2) * canvasCssWidth;
          const gripY = ((1 - grip.y) / 2) * canvasCssHeight;
          const chipHeight = chipHeights.get(valueId) ?? 0;
          const clear = COMMAND_CHIP_GRIP_CLEARANCE_PX;
          // The box spans y − 1.3h to y − 0.3h (translate -50%, -130%).
          const boxTop = pointY - chipHeight * (COMMAND_CHIP_LIFT + 0.5);
          const boxBottom = pointY - chipHeight * (COMMAND_CHIP_LIFT - 0.5);
          if (
            chipHeight > 0 &&
            Math.abs(gripX - x) < halfWidth + clear &&
            gripY > boxTop - clear &&
            gripY < boxBottom + clear
          ) {
            const above =
              gripY - clear + chipHeight * (COMMAND_CHIP_LIFT - 0.5);
            const below =
              gripY + clear + chipHeight * (COMMAND_CHIP_LIFT + 0.5);
            const fitsAbove =
              above - chipHeight * (COMMAND_CHIP_LIFT + 0.5) >= top;
            const lowest =
              foot === null
                ? canvasCssHeight - COMMAND_CHIP_MARGIN_PX * 2
                : Math.min(
                    canvasCssHeight - COMMAND_CHIP_MARGIN_PX * 2,
                    foot - COMMAND_CHIP_MARGIN_PX - halfHeight
                  );
            pointY =
              entry.rig.kind === LINEAR_RIG_KIND
                ? below <= lowest || !fitsAbove
                  ? below
                  : above
                : fitsAbove
                  ? above
                  : below;
          }
        }
        const y = Math.min(
          Math.max(pointY, top),
          Math.max(
            top,
            foot === null
              ? canvasCssHeight - COMMAND_CHIP_MARGIN_PX * 2
              : Math.min(
                  canvasCssHeight - COMMAND_CHIP_MARGIN_PX * 2,
                  foot - COMMAND_CHIP_MARGIN_PX - halfHeight
                )
          )
        );
        // A restored floating window or left dock is outside rightLaneLeft.
        // Dodge it from the projected position, so repeated frames never
        // accumulate a shift, and the keypad follows the displayed chip.
        const dodge =
          otherPanels.length > 0
            ? chipPanelDodge(
                {
                  left: stageRect.left + x - halfWidth,
                  right: stageRect.left + x + halfWidth,
                  top:
                    stageRect.top +
                    y -
                    halfHeight -
                    (chipHeights.get(valueId) ?? 0) *
                      commandChipLift(entry.chip),
                  bottom:
                    stageRect.top +
                    y +
                    halfHeight -
                    (chipHeights.get(valueId) ?? 0) *
                      commandChipLift(entry.chip)
                },
                otherPanels,
                chipStage,
                laneLeft === null ? null : laneLeft + stageRect.left,
                topbarBottom
              )
            : { dx: 0, dy: 0 };
        const warning = view.warning === true;
        const text = `${warning ? '⚠ ' : ''}${view.format(value)}`;
        renderChipText(entry.chip, text);
        nameCommandChip(entry.chip, view.describe?.(value));
        markCommandChipWarning(entry, warning);
        shown.push({
          valueId,
          entry,
          x: x + dodge.dx,
          y: y + dodge.dy,
          order: commandHandlesRef.current.indexOf(view)
        });
        if (E2E_CANVAS_HOOKS_ENABLED) {
          // Each handle in page pixels, for specs that drag it the way a
          // hand would rather than reaching into the command.
          const grip = (entry.rig ? entry.rig.group.position : anchor)
            .clone()
            .project(context.activeCamera);
          const rect = stageRect;
          const page = (point: { x: number; y: number }) => ({
            x: rect.left + ((point.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - point.y) / 2) * rect.height
          });
          const at = page(grip);
          let axis: { x: number; y: number } | undefined;
          if (view.kind === 'linear' && entry.rig) {
            const ahead = page(
              entry.rig.group.position
                .clone()
                .add(
                  new THREE.Vector3(
                    view.params.direction.x,
                    view.params.direction.y,
                    view.params.direction.z
                  )
                )
                .project(context.activeCamera)
            );
            const length = Math.hypot(ahead.x - at.x, ahead.y - at.y);
            if (length > 1e-9)
              axis = {
                x: (ahead.x - at.x) / length,
                y: (ahead.y - at.y) / length
              };
          }
          e2eHandles[valueId] = {
            ...at,
            // Where the rig stands, which a refused value is not.
            value: entry.rig ? entry.rig.value() : value,
            ...(axis ? { axis } : {}),
            text: entry.chip.textContent ?? ''
          };
        }
      }
      // Chips whose handles project close together (a hole's bore and step
      // rims on a small face) are pulled apart, in the command's value
      // order, each moved one with a leader back to its handle (F005). The
      // chip's box stands above its point (translate -50%, -130%), so its
      // centre is 0.8 of its height above it.
      shown.sort((a, b) => a.order - b.order);
      const separated = separateChips(
        [
          ...shown.map(({ valueId, entry, x, y }) => ({
            id: valueId,
            x,
            y:
              y - (chipHeights.get(valueId) ?? 0) * commandChipLift(entry.chip),
            width: chipWidths.get(valueId) ?? 0,
            height: chipHeights.get(valueId) ?? 0
          }))
        ],
        {
          left: COMMAND_CHIP_MARGIN_PX,
          // One that moves goes under the top bar, not between its islands.
          top: Math.max(0, (topbarBottom ?? 0) - stageRect.top),
          right:
            laneLeft === null
              ? canvasCssWidth - COMMAND_CHIP_MARGIN_PX
              : Math.min(
                  canvasCssWidth - COMMAND_CHIP_MARGIN_PX,
                  laneLeft - COMMAND_CHIP_MARGIN_PX
                ),
          bottom:
            footTop === null
              ? canvasCssHeight - COMMAND_CHIP_MARGIN_PX
              : Math.min(
                  canvasCssHeight - COMMAND_CHIP_MARGIN_PX,
                  footTop - COMMAND_CHIP_MARGIN_PX
                )
        },
        [
          ...shown.flatMap(({ entry }) =>
            entry.rig ? [canvasPoint(entry.rig.group.position)] : []
          ),
          ...offsetSpanSpots()
        ],
        [
          // The arrow's own value first, then the arrow, and any axis name.
          ...(offsetRect ? [inCanvas(offsetRect)] : []),
          ...(row ? [row] : []),
          ...offsetArrowBoxes(),
          ...axisLabelsRef.current.flatMap(({ element, box }) =>
            box && !element.hidden ? [box] : []
          ),
          ...keepOuts
        ]
      );
      for (const { valueId, entry, x, y } of shown) {
        const { dx, dy } = separated.get(valueId) ?? { dx: 0, dy: 0 };
        const chipX = x + dx;
        const chipY = y + dy;
        hud.showAt(entry.chip, chipX, chipY);
        const width = chipWidths.get(valueId) ?? 0;
        const height = chipHeights.get(valueId) ?? 0;
        const leaderTo = (target: { x: number; y: number }) =>
          chipLeader(
            { x: chipX, y: chipY - height * commandChipLift(entry.chip) },
            target,
            width,
            height
          );
        let leader = Math.hypot(dx, dy) > 1 ? leaderTo({ x, y }) : null;
        // To the arrow's own head where it has one. The chip's point stands
        // off from that, which a chip moved off the view cube left over the
        // cube.
        if (leader && entry.rig?.kind === LINEAR_RIG_KIND)
          leader = leaderTo(canvasPoint(entry.rig.group.position));
        if (leader) {
          entry.chip.dataset.leader = '';
          entry.chip.style.setProperty('--leader-x', `${leader.x}px`);
          entry.chip.style.setProperty('--leader-y', `${leader.y}px`);
          entry.chip.style.setProperty('--leader-len', `${leader.length}px`);
          entry.chip.style.setProperty(
            '--leader-angle',
            `${leader.angleDeg}deg`
          );
        } else if (entry.chip.dataset.leader !== undefined) {
          delete entry.chip.dataset.leader;
        }
        // The keypad rides the chip it was opened from: the one dragged
        // last, else the first.
        if (valueId === activeId) {
          keypadAnchorRef.current?.({ x: chipX, y: chipY });
          anchored = true;
        }
      }
      if (
        rigs.size > 0 &&
        !anchored &&
        (owner === undefined || typeof owner === 'object')
      ) {
        keypadAnchorRef.current?.(null);
      }
      if (E2E_CANVAS_HOOKS_ENABLED) {
        if (rigs.size > 0) {
          renderer.domElement.dataset.e2eCommandHandles =
            JSON.stringify(e2eHandles);
        } else {
          delete renderer.domElement.dataset.e2eCommandHandles;
        }
      }
    }

    // Companion "Radius" label pill for the cylinder dimension line, sitting
    // just ahead of the value chip like a drawing callout's name tag. Tapping
    // either pill opens the same exact-entry keypad.
    const radiusLabelChip = hud.create('handle-label-chip');
    // Keep the edge operation and its changing value in one browser layout.
    // Measured widths are one frame old while dragging; using them to place
    // two separate pills let a wider number slide under the operation tag.
    const edgeChipPair = hud.create('handle-chip-pair');
    edgeChipPair.hidden = false;
    edgeChipPair.append(radiusLabelChip, offsetChip);
    radiusLabelChip.dataset.testid = 'direct-manipulation-mode';
    radiusLabelChip.textContent = 'Diameter';
    radiusLabelChip.addEventListener('click', (event) => {
      // On an offset line the tag is the Total/Offset switch; on a radius
      // line it names the dimension and opens exact entry like the value.
      // On an edge it is the Fillet/Chamfer switch, which a face-backed
      // edit (labelled, and only ever a fillet) does not offer.
      if (
        edgeRigRef.current &&
        !offsetRigRef.current &&
        !cylinderRadiusRigRef.current &&
        !edgeHandleRef.current?.label &&
        onToggleEdgeOpRef.current
      ) {
        event.stopPropagation();
        // A drag in flight owns the value; the switch waits for release.
        if (!edgeDragActiveRef.current) onToggleEdgeOpRef.current();
        return;
      }
      const offsetRig = offsetRigRef.current;
      if (offsetRig && !cylinderRadiusRigRef.current) {
        event.stopPropagation();
        const span =
          offsetHandleRef.current?.totalBaseline ?? offsetExtentRef.current;
        if (span === null || span === undefined) {
          // A face with no Total names its mode without a switch; like the
          // radius line's name, the tag then opens exact entry.
          handleChipClick();
          return;
        }
        offsetChipModeRef.current =
          offsetChipModeRef.current === 'total' ? 'offset' : 'total';
        // The switch belongs to the face it was made on.
        const handle = offsetHandleRef.current;
        offsetChipChosenRef.current = offsetChipModeRef.current;
        offsetChipFaceRef.current = handle;
        // Open exact entry edits what the chip shows, so it switches with
        // it: left alone it kept the other mode's label and prefill, and
        // its Apply read the number in that mode.
        if (keypadAnchorRef.current) openExactEntry();
        requestRender();
        return;
      }
      handleChipClick();
    });
    // The Total/Offset switch decides what exact entry edits, so it has to
    // be reachable without a pointer: a button in all but element.
    radiusLabelChip.setAttribute('role', 'button');
    radiusLabelChip.tabIndex = 0;
    radiusLabelChip.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') {
        return;
      }
      // The workspace reads Space and Enter as shortcuts of its own.
      event.preventDefault();
      event.stopPropagation();
      radiusLabelChip.click();
    });

    // Cursor-following dimension readout for in-viewport sketching.
    const sketchDimLabel = hud.create('sketch-dim-label');
    sketchDimLabelRef.current = sketchDimLabel;

    const slotChips = hud.create('handle-chip-pair');
    slotChips.dataset.paired = '';
    const slotChip = (field: SlotDimension) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'handle-value-chip';
      button.style.minHeight = '36px';
      prepareCommandChip(button, () => openSlotEntry(field));
      slotChips.append(button);
      return button;
    };
    const slotSpacingChip = slotChip('centerSpacing');
    const slotRadiusChip = slotChip('radius');

    const sketchGridIndicator = hud.create('sketch-grid-indicator', {
      ariaHidden: true
    });

    // Entity-snap glyph pinned to the cursor: endpoint □, midpoint △, center ◎.
    const sketchSnapMarker = hud.create('sketch-snap-marker', {
      ariaHidden: true
    });
    sketchSnapMarkerRef.current = sketchSnapMarker;

    // Exact center beacon: appears before the snap engages so the cursor has
    // a visible destination instead of asking users to discover it by chance.
    const sketchCenterTarget = hud.create('sketch-center-target', {
      ariaHidden: true
    });
    for (const axis of ['horizontal', 'vertical'] as const) {
      const line = document.createElement('span');
      line.className = `sketch-center-axis ${axis}`;
      sketchCenterTarget.appendChild(line);
    }
    sketchCenterTargetRef.current = sketchCenterTarget;

    // The selected object's drag handles: a grab dot on the point a press
    // moves it by, and for text a ring that turns it. Positioned from the
    // render loop, so they track the camera and the drag preview alike.
    const sketchGrabHandle = hud.create('sketch-grab-handle', {
      ariaHidden: true
    });
    const sketchRotateRing = hud.create('sketch-rotate-ring', {
      ariaHidden: true
    });
    // Where those handles are this frame, for the relation glyphs to keep
    // off; rewritten in place each frame.
    const sketchHandleSpot = { shown: false, x: 0, y: 0, ring: false };

    // Exact entry drives the same preview the drag does.
    offsetSetterRef.current = (value: number) => {
      if (cylinderRadiusRigRef.current) {
        cylinderRadiusRigRef.current.setValue(value);
      } else if (offsetRigRef.current) {
        // A typed value previews like a drag: solid over the old part's
        // ghost, taken before the proxy deforms the body.
        // Back at zero there is no change to show: drop the ghost (typed
        // entry keeps it across exact frames, so nothing else would), and
        // take it again for the next nonzero value.
        if (Math.abs(value) > 1e-9) beginOffsetGhost();
        else clearOffsetGhost();
        offsetRigRef.current.setValue(value);
        queueOffsetBodyProxy(value);
      } else {
        edgeRigRef.current?.setValue(value);
      }
      requestRender();
    };
    const moveGizmoHud = hud.create('move-gizmo-hud', { ariaHidden: true });
    moveGizmoHudRef.current = moveGizmoHud;

    function pick(event: PointerEvent | MouseEvent) {
      return picker.pick(event);
    }

    /**
     * The faces under the pointer a running command takes, nearest first,
     * when it takes only some surfaces (Thread a cylinder): what it wants,
     * picked through the host in front. Null when it takes any pick, or
     * nothing it takes is under the pointer.
     */
    function acceptedFacesUnder(
      event: PointerEvent | MouseEvent
    ): PickCandidate[] | null {
      const surfaces = facePickSurfacesRef.current;
      // A comment being placed takes the surface in front, hover and click.
      if (!surfaces || commentPlacingRef.current) return null;
      const stack = picker.pickAll(event);
      // Only through a body: a sketch region or curve in front is a pick of
      // its own (Wrap takes a sketch as well as the cylinder behind it).
      if (!stack[0]?.selection) return null;
      const accepted = stack.filter((candidate) => {
        const picked = candidate.selection;
        if (picked?.kind !== 'face') return false;
        const face = bodiesRef.current
          .find((body) => body.bodyId === picked.bodyId && !body.consumed)
          ?.topology?.faces.find((entry) =>
            picked.topologyId !== undefined
              ? entry.topologyId === picked.topologyId
              : entry.hash === picked.hash
          );
        const surface = face?.geometry?.surfaceType.toLowerCase();
        return surface !== undefined && surfaces.includes(surface);
      });
      return accepted.length > 0 ? accepted : null;
    }

    /**
     * Everything under the pointer, with a held face set's face ahead of its
     * edge when this pick adds to the set, or the face under a leading edge
     * while the command takes faces and no edges; otherwise `pickAll` as it
     * is.
     */
    function shiftPickStack(event: PointerEvent | MouseEvent) {
      const stack = picker.pickAll(event);
      if (addsToSelection(event)) {
        return facesAheadOfEdges(stack, faceSetPickBodyIdRef.current);
      }
      return facePickOverEdgesRef.current
        ? faceAheadOfLeadEdge(
            stack,
            'pointerType' in event ? event.pointerType : undefined
          )
        : stack;
    }

    /**
     * The ghost plane the pointer means (see preferredGhostHit), or null.
     * The callers weigh it against the model pick with ghostPlaneTakesPick:
     * it wins through faces, but not over edges, vertices, regions or a face
     * in its own plane.
     */
    function pickGhostPlane(
      event: PointerEvent | MouseEvent
    ): { plane: PlaneId; distance: number; point: Vector3 } | null {
      const rig = planePickerRigRef.current;
      if (!rig) {
        return null;
      }
      picker.setRayFromEvent(event);
      const hit = preferredGhostHit(picker.intersect(rig.targets(), false));
      const plane = hit?.object.userData.pickPlane as PlaneId | undefined;
      return plane
        ? {
            plane,
            distance: hit!.distance,
            point: { x: hit!.point.x, y: hit!.point.y, z: hit!.point.z }
          }
        : null;
    }

    /**
     * Production builds contain no canvas-selection shortcut. The e2e build
     * can request a measured cylinder wall/cap selection so browser tests use
     * exact topology metadata instead of guessing a screen coordinate.
     */
    /**
     * Selects a planar face by its outward normal, the way a click on it
     * would. Face-attached sketch coverage needs this because which face is
     * under a given canvas pixel depends on the camera the test happens to
     * have, and the point of that coverage is the face's lineage, not where
     * it appears on screen.
     */
    const handleE2EPlanarFaceSelection = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          bodyId?: string;
          normal: { x: number; y: number; z: number };
          lineageName?: string;
          select?: boolean;
          /** Where on the face the click lands; the face's centroid if absent. */
          point?: { x: number; y: number; z: number };
          /** Of the matching faces, the one whose centre is nearest this. */
          near?: { x: number; y: number; z: number };
          /** A Shift pick: adds the face to a held face set. */
          additive?: boolean;
          resolve?: (
            face: {
              hasReference: boolean;
              lineageName?: string;
              center: { x: number; y: number; z: number };
            } | null
          ) => void;
        }>
      ).detail;
      const wanted = detail?.normal
        ? new THREE.Vector3(detail.normal.x, detail.normal.y, detail.normal.z)
        : null;
      if (!wanted || wanted.lengthSq() < 1e-12) {
        detail?.resolve?.(null);
        return;
      }
      wanted.normalize();
      const body = bodiesRef.current.find(
        (candidate) =>
          !candidate.consumed &&
          (!detail?.bodyId || candidate.bodyId === detail.bodyId)
      );
      const matches =
        body?.topology?.faces.filter((candidate) => {
          const normal = candidate.geometry?.normal;
          return (
            candidate.geometry?.surfaceType === 'plane' &&
            normal !== undefined &&
            (detail.lineageName === undefined ||
              candidate.reference?.lineageName === detail.lineageName) &&
            new THREE.Vector3(normal.x, normal.y, normal.z)
              .normalize()
              .distanceTo(wanted) < 1e-6
          );
        }) ?? [];
      const near = detail.near;
      const face = near
        ? matches
            .map((candidate) => ({
              candidate,
              distance: Math.hypot(
                candidate.geometry!.center.x - near.x,
                candidate.geometry!.center.y - near.y,
                candidate.geometry!.center.z - near.z
              )
            }))
            .sort((a, b) => a.distance - b.distance)[0]?.candidate
        : matches[0];
      if (!body || !face?.geometry?.normal) {
        detail?.resolve?.(null);
        return;
      }
      // A held pick still reaches the host, which refuses it ("The model is
      // still updating"); it reports no selection so the caller retries.
      const held = detail?.select !== false && topologyPicksHeldRef.current;
      if (detail?.select !== false) {
        const anchor =
          detail?.point ?? face.geometry.centroid ?? face.geometry.center;
        onSelectTopologyRef.current(
          {
            bodyId: body.bodyId,
            kind: 'face',
            topologyId: face.topologyId,
            hash: face.hash
          },
          detail?.additive === true,
          {
            point: { x: anchor.x, y: anchor.y, z: anchor.z },
            normal: {
              x: face.geometry.normal.x,
              y: face.geometry.normal.y,
              z: face.geometry.normal.z
            }
          }
        );
      }
      if (held) {
        detail?.resolve?.(null);
        return;
      }
      const { center } = face.geometry;
      detail?.resolve?.({
        center: { x: center.x, y: center.y, z: center.z },
        hasReference:
          face.reference !== undefined &&
          face.reference.currentHash === face.hash,
        ...(face.reference ? { lineageName: face.reference.lineageName } : {})
      });
    };

    const handleE2ECylinderSelection = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          bodyId?: string;
          surface?: 'wall' | 'cap' | 'top-cap' | 'bottom-cap';
          radius?: number;
          select?: boolean;
          resolve?: (
            geometry: Pick<
              FaceGeometry,
              | 'radius'
              | 'diameter'
              | 'surfaceType'
              | 'featureType'
              | 'axisStart'
              | 'axisEnd'
            > | null
          ) => void;
        }>
      ).detail;
      const body = bodiesRef.current.find(
        (candidate) =>
          !candidate.consumed &&
          (!detail?.bodyId || candidate.bodyId === detail.bodyId)
      );
      const faces = (body?.topology?.faces ?? []).filter(
        (face) =>
          detail?.radius === undefined ||
          Math.abs((face.geometry?.radius ?? Infinity) - detail.radius) < 1e-8
      );
      const face =
        detail?.surface === 'top-cap' || detail?.surface === 'bottom-cap'
          ? faces.find((candidate) =>
              candidate.reference?.lineageName.endsWith(
                detail?.surface === 'bottom-cap'
                  ? '.face.cap.start'
                  : '.face.cap.end'
              )
            )
          : detail?.surface === 'cap'
            ? faces.find(
                (candidate) =>
                  candidate.geometry?.surfaceType === 'plane' &&
                  candidate.geometry.normal !== undefined
              )
            : faces.find(
                (candidate) =>
                  candidate.geometry?.surfaceType === 'cylinder' &&
                  candidate.geometry.axisStart !== undefined &&
                  candidate.geometry.axisEnd !== undefined &&
                  candidate.geometry.radius !== undefined
              );
      if (!body || !face?.geometry) {
        detail?.resolve?.(null);
        return;
      }
      const geometry = face.geometry;
      let point = new THREE.Vector3(
        geometry.center.x,
        geometry.center.y,
        geometry.center.z
      );
      let normal = geometry.normal
        ? new THREE.Vector3(
            geometry.normal.x,
            geometry.normal.y,
            geometry.normal.z
          ).normalize()
        : null;
      if (
        geometry.surfaceType === 'cylinder' &&
        geometry.axisStart &&
        geometry.axisEnd &&
        geometry.radius !== undefined
      ) {
        const start = new THREE.Vector3(
          geometry.axisStart.x,
          geometry.axisStart.y,
          geometry.axisStart.z
        );
        const end = new THREE.Vector3(
          geometry.axisEnd.x,
          geometry.axisEnd.y,
          geometry.axisEnd.z
        );
        const axis = end.clone().sub(start).normalize();
        // Anchor on the screen-left silhouette. That keeps the real WebGL
        // handle outside the inspector/tool overlays at every tested size.
        const radial = new THREE.Vector3(1, 0, 0)
          .applyQuaternion(context.activeCamera.quaternion)
          .addScaledVector(
            axis,
            -new THREE.Vector3(1, 0, 0)
              .applyQuaternion(context.activeCamera.quaternion)
              .dot(axis)
          )
          .normalize()
          .negate();
        if (radial.lengthSq() < 1e-9) {
          const basis =
            Math.abs(axis.z) < 0.9
              ? new THREE.Vector3(0, 0, 1)
              : new THREE.Vector3(1, 0, 0);
          radial.crossVectors(axis, basis).normalize();
        }
        point = start
          .clone()
          .lerp(end, 0.5)
          .addScaledVector(radial, geometry.radius);
        normal =
          geometry.featureType === 'through-hole'
            ? radial.clone().negate()
            : radial;
      }
      if (!normal) {
        detail?.resolve?.(null);
        return;
      }
      // A held pick still reaches the host, which refuses it ("The model is
      // still updating"); it reports no selection so the caller retries.
      const held = detail?.select !== false && topologyPicksHeldRef.current;
      if (detail?.select !== false) {
        onSelectTopologyRef.current(
          {
            bodyId: body.bodyId,
            kind: 'face',
            topologyId: face.topologyId,
            hash: face.hash
          },
          false,
          {
            point: { x: point.x, y: point.y, z: point.z },
            normal: { x: normal.x, y: normal.y, z: normal.z }
          }
        );
      }
      if (held) {
        detail?.resolve?.(null);
        return;
      }
      detail?.resolve?.({
        surfaceType: geometry.surfaceType,
        ...(geometry.featureType ? { featureType: geometry.featureType } : {}),
        ...(geometry.radius !== undefined ? { radius: geometry.radius } : {}),
        ...(geometry.diameter !== undefined
          ? { diameter: geometry.diameter }
          : {}),
        ...(geometry.axisStart ? { axisStart: geometry.axisStart } : {}),
        ...(geometry.axisEnd ? { axisEnd: geometry.axisEnd } : {})
      });
    };
    const handleE2EEdgeSelection = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          curve?: 'circle' | 'any';
          role?: 'outer-circle' | 'topmost';
          select?: boolean;
          resolve?: (
            selection:
              | (TopologySelection & {
                  curveType?: string;
                  circleRadius?: number;
                  pointCount: number;
                  closureGap: number;
                  closed: boolean;
                })
              | null
          ) => void;
        }>
      ).detail;
      const candidate = bodiesRef.current
        .filter((body) => !body.consumed)
        .flatMap((body) =>
          (body.topology?.edges ?? [])
            .filter(
              (edge) =>
                edge.displayRole !== 'seam' &&
                (detail?.curve !== 'circle' || edge.curve?.type === 'CIRCLE')
            )
            .map((edge) => ({ body, edge }))
        )
        .sort((left, right) => {
          if (detail?.role === 'topmost') {
            const screenHeight = (points: readonly number[]) => {
              const center = new THREE.Vector3();
              for (let index = 0; index < points.length; index += 3) {
                center.x += points[index]!;
                center.y += points[index + 1]!;
                center.z += points[index + 2]!;
              }
              return center
                .multiplyScalar(3 / points.length)
                .project(context.activeCamera).y;
            };
            return (
              screenHeight(right.edge.points) - screenHeight(left.edge.points)
            );
          }
          if (detail?.role !== 'outer-circle') {
            return 0;
          }
          const radiusOrder =
            (right.edge.curve?.circle?.radius ?? -Infinity) -
            (left.edge.curve?.circle?.radius ?? -Infinity);
          return radiusOrder !== 0
            ? radiusOrder
            : (right.edge.curve?.circle?.center.z ?? -Infinity) -
                (left.edge.curve?.circle?.center.z ?? -Infinity);
        })[0];
      const body = candidate?.body;
      const edge = candidate?.edge;
      if (!body || !edge) {
        detail?.resolve?.(null);
        return;
      }
      const selection: TopologySelection = {
        bodyId: body.bodyId,
        kind: 'edge',
        topologyId: edge.topologyId,
        hash: edge.hash,
        ...(edge.reference ? { reference: edge.reference } : {})
      };
      // A held pick still reaches the host, which refuses it ("The model is
      // still updating"); it reports no selection so the caller retries.
      const held = detail?.select !== false && topologyPicksHeldRef.current;
      if (detail?.select !== false) {
        onSelectTopologyRef.current(selection, false);
      }
      if (held) {
        detail?.resolve?.(null);
        return;
      }
      const first = new THREE.Vector3().fromArray(edge.points, 0);
      const last = new THREE.Vector3().fromArray(
        edge.points,
        Math.max(edge.points.length - 3, 0)
      );
      detail?.resolve?.({
        ...selection,
        ...(edge.curve?.type ? { curveType: edge.curve.type } : {}),
        ...(edge.curve?.circle?.radius !== undefined
          ? { circleRadius: edge.curve.circle.radius }
          : {}),
        pointCount: edge.points.length / 3,
        closureGap: first.distanceTo(last),
        closed:
          edge.vertexIds?.[0] === edge.vertexIds?.[1] && edge.points.length >= 6
      });
    };
    const handleE2EBlendSelection = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          select?: boolean;
          inspectOnly?: boolean;
          blendRadius?: number;
          resolve?: (
            value: {
              topologyId: string;
              blendRadius: number;
              producingFeatureId?: string;
              lineageName?: string;
              point?: { x: number; y: number; z: number };
              x?: number;
              y?: number;
            } | null
          ) => void;
        }>
      ).detail;
      const candidate = bodiesRef.current
        .filter((body) => !body.consumed)
        .flatMap((body) =>
          (body.topology?.faces ?? [])
            .filter(
              (face) =>
                face.geometry?.featureType === 'blend' &&
                face.geometry.blendRadius !== undefined &&
                (detail?.blendRadius === undefined ||
                  Math.abs(face.geometry.blendRadius - detail.blendRadius) <=
                    1e-6)
            )
            .map((face) => ({ body, face }))
        )[0];
      const body = candidate?.body;
      const face = candidate?.face;
      if (!body || !face?.geometry || face.geometry.blendRadius === undefined) {
        detail?.resolve?.(null);
        return;
      }
      const metadata = {
        topologyId: face.topologyId,
        blendRadius: face.geometry.blendRadius,
        ...(face.reference?.producingFeatureId
          ? { producingFeatureId: String(face.reference.producingFeatureId) }
          : {}),
        ...(face.reference?.lineageName
          ? { lineageName: face.reference.lineageName }
          : {})
      };
      // Radius polling reads the displayed topology. Finding a clickable
      // pixel raycasts the whole body for each candidate triangle and is
      // reserved for selection and screenshot probes that need that pixel.
      if (detail?.inspectOnly) {
        detail.resolve?.(metadata);
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      let point: THREE.Vector3 | null = null;
      let normal: THREE.Vector3 | null = null;
      let screen: { x: number; y: number } | null = null;
      for (let offset = 0; offset < face.triangleCount; offset += 1) {
        const triangle = face.triangleStart + offset;
        const first = triangle * 3;
        const points = Array.from(
          body.mesh.indices.subarray(first, first + 3),
          (index) =>
            new THREE.Vector3().fromArray(body.mesh.vertices, index * 3)
        );
        const candidateNormal = normalForTriangle(body, triangle);
        if (points.length !== 3 || !candidateNormal) {
          continue;
        }
        const candidatePoint = points
          .reduce((sum, current) => sum.add(current), new THREE.Vector3())
          .multiplyScalar(1 / 3);
        const candidateScreen = projectToScreen(
          candidatePoint,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        if (!candidateScreen) {
          continue;
        }
        const clientX = rect.left + candidateScreen.x;
        const clientY = rect.top + candidateScreen.y;
        // A screenshot probe must see the surface itself, rather than a
        // keypad or flyout drawn over the same projected point.
        if (
          document.elementFromPoint(clientX, clientY) !== renderer.domElement
        ) {
          continue;
        }
        const stack = picker.pickAll(
          new MouseEvent('mousemove', { clientX, clientY })
        );
        if (
          !stack.some(
            (entry) => entry.selection?.topologyId === face.topologyId
          )
        ) {
          continue;
        }
        point = candidatePoint;
        normal = candidateNormal;
        screen = candidateScreen;
        break;
      }
      if (!point || !normal) {
        detail?.resolve?.(null);
        return;
      }
      // A held pick still reaches the host, which refuses it ("The model is
      // still updating"); it reports no selection so the caller retries.
      const held = detail?.select !== false && topologyPicksHeldRef.current;
      if (detail?.select !== false) {
        onSelectTopologyRef.current(
          {
            bodyId: body.bodyId,
            kind: 'face',
            topologyId: face.topologyId,
            hash: face.hash,
            ...(face.reference ? { reference: face.reference } : {})
          },
          false,
          {
            point: { x: point.x, y: point.y, z: point.z },
            normal: { x: normal.x, y: normal.y, z: normal.z }
          }
        );
      }
      if (held) {
        detail?.resolve?.(null);
        return;
      }
      detail?.resolve?.({
        ...metadata,
        point: { x: point.x, y: point.y, z: point.z },
        ...(screen ? { x: screen.x, y: screen.y } : {})
      });
    };
    /** Exact boss/bore selection plus a pixel known to lie on the far wall. */
    const handleE2EVisualSelectionProbe = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          surface?: 'bore' | 'annulus' | 'outer-wall';
          interaction?: 'select' | 'hover' | 'inspect' | 'clear';
          includePickList?: boolean;
          resolve?: (
            value: {
              x: number;
              y: number;
              bodyId: string;
              topologyId: string;
              geometry: Pick<
                FaceGeometry,
                | 'surfaceType'
                | 'featureType'
                | 'radius'
                | 'diameter'
                | 'axisStart'
                | 'axisEnd'
              >;
              pickList?: {
                x: number;
                y: number;
                labels: string[];
                topologyIds: string[];
                kinds: ('face' | 'edge')[];
              };
            } | null
          ) => void;
        }>
      ).detail;
      if (!detail?.surface || !detail.resolve) {
        return;
      }
      const boreCandidate = bodiesRef.current
        .flatMap((body) =>
          (body.topology?.faces ?? [])
            .filter(
              (face) =>
                face.geometry?.featureType === 'through-hole' &&
                face.geometry.radius !== undefined
            )
            .map((face) => ({ body, face }))
        )
        .sort(
          (left, right) =>
            (right.face.geometry?.radius ?? 0) -
            (left.face.geometry?.radius ?? 0)
        )[0];
      const body = boreCandidate?.body;
      const bore = boreCandidate?.face;
      const boreGeometry = bore?.geometry;
      if (
        !body?.topology ||
        !bore ||
        !boreGeometry?.axisStart ||
        !boreGeometry.axisEnd ||
        boreGeometry.radius === undefined
      ) {
        detail.resolve(null);
        return;
      }
      const boreRadius = boreGeometry.radius;
      const adjacentPlaneHashes = new Set(
        body.topology.edges
          .filter((edge) => edge.adjacentFaceHashes?.includes(bore.hash))
          .flatMap((edge) => edge.adjacentFaceHashes ?? [])
          .filter((hash) => hash !== bore.hash)
      );
      const annulus = body.topology.faces.find(
        (face) =>
          adjacentPlaneHashes.has(face.hash) &&
          face.geometry?.surfaceType === 'plane' &&
          face.geometry.normal !== undefined
      );
      const start = new THREE.Vector3(
        boreGeometry.axisStart.x,
        boreGeometry.axisStart.y,
        boreGeometry.axisStart.z
      );
      const end = new THREE.Vector3(
        boreGeometry.axisEnd.x,
        boreGeometry.axisEnd.y,
        boreGeometry.axisEnd.z
      );
      const axis = end.clone().sub(start).normalize();
      const center = start.clone().lerp(end, 0.5);
      const outerWallCandidate = body.topology.faces
        .filter((face) => {
          const geometry = face.geometry;
          if (
            geometry?.surfaceType !== 'cylinder' ||
            geometry.radius === undefined ||
            geometry.radius <= boreRadius ||
            !geometry.axisStart ||
            !geometry.axisEnd
          ) {
            return false;
          }
          const outerStart = new THREE.Vector3(
            geometry.axisStart.x,
            geometry.axisStart.y,
            geometry.axisStart.z
          );
          const outerEnd = new THREE.Vector3(
            geometry.axisEnd.x,
            geometry.axisEnd.y,
            geometry.axisEnd.z
          );
          const outerAxis = outerEnd.clone().sub(outerStart).normalize();
          const lineOffset = outerStart.clone().sub(start).cross(axis).length();
          return (
            Math.abs(outerAxis.dot(axis)) >= 1 - 1e-6 && lineOffset <= 1e-5
          );
        })
        .sort(
          (left, right) =>
            (left.geometry?.radius ?? Infinity) -
            (right.geometry?.radius ?? Infinity)
        )[0];
      const target =
        detail.surface === 'bore'
          ? bore
          : detail.surface === 'annulus'
            ? annulus
            : outerWallCandidate;
      if (!target?.geometry) {
        detail.resolve(null);
        return;
      }
      const reference =
        Math.abs(axis.z) < 0.9
          ? new THREE.Vector3(0, 0, 1)
          : new THREE.Vector3(1, 0, 0);
      const radialU = new THREE.Vector3()
        .crossVectors(axis, reference)
        .normalize();
      const radialV = new THREE.Vector3()
        .crossVectors(axis, radialU)
        .normalize();
      const object = context.objectsByBodyId.get(body.bodyId);
      let bodyMesh: THREE.Mesh | null = null;
      if (object) {
        forEachMesh(object, (mesh) => {
          bodyMesh ??= mesh;
        });
      }
      let farWall: THREE.Vector3 | null = null;
      let largestDepthGap = -Infinity;
      if (bodyMesh) {
        for (let step = 0; step < 48; step += 1) {
          const angle = (step / 48) * Math.PI * 2;
          const candidate = center
            .clone()
            .addScaledVector(radialU, Math.cos(angle) * boreRadius)
            .addScaledVector(radialV, Math.sin(angle) * boreRadius);
          const ndc = candidate.clone().project(context.activeCamera);
          context.raycaster.setFromCamera(
            new THREE.Vector2(ndc.x, ndc.y),
            context.activeCamera
          );
          const firstHit = context.raycaster.intersectObject(
            bodyMesh,
            false
          )[0];
          const firstFaceIndex = firstHit?.faceIndex;
          const visibleFace = body.topology.faces.find(
            (face) =>
              firstFaceIndex !== undefined &&
              firstFaceIndex !== null &&
              firstFaceIndex >= face.triangleStart &&
              firstFaceIndex < face.triangleStart + face.triangleCount
          );
          const depthGap = firstHit
            ? context.raycaster.ray.origin.distanceTo(candidate) -
              firstHit.distance
            : -Infinity;
          if (
            visibleFace?.geometry?.surfaceType === 'cylinder' &&
            (visibleFace.geometry.radius ?? 0) > boreRadius &&
            depthGap > largestDepthGap
          ) {
            farWall = candidate;
            largestDepthGap = depthGap;
          }
        }
      }
      const projectedCenter = center.clone().project(context.activeCamera);
      const centerRayHitsBody = bodyMesh
        ? (() => {
            context.raycaster.setFromCamera(
              new THREE.Vector2(projectedCenter.x, projectedCenter.y),
              context.activeCamera
            );
            return (
              context.raycaster.intersectObject(bodyMesh, false).length > 0
            );
          })()
        : false;
      const fallbackWall = center
        .clone()
        .addScaledVector(radialU, boreRadius * Math.cos(Math.PI / 4))
        .addScaledVector(radialV, boreRadius * Math.sin(Math.PI / 4));
      const probePoint = farWall ?? (centerRayHitsBody ? fallbackWall : null);
      if (!probePoint) {
        detail.resolve(null);
        return;
      }

      let pickList:
        | {
            x: number;
            y: number;
            labels: string[];
            topologyIds: string[];
            kinds: ('face' | 'edge')[];
          }
        | undefined;
      if (detail.includePickList && annulus) {
        const rect = renderer.domElement.getBoundingClientRect();
        const boreAndAnnulus = new Set([bore.topologyId, annulus.topologyId]);
        const projected = new THREE.Vector3();
        search: for (const mouthCenter of [start, end]) {
          for (let step = 0; step < 64; step += 1) {
            const angle = (step / 64) * Math.PI * 2;
            projected
              .copy(mouthCenter)
              .addScaledVector(radialU, Math.cos(angle) * boreRadius)
              .addScaledVector(radialV, Math.sin(angle) * boreRadius)
              .project(context.activeCamera);
            const projectedX = rect.left + ((projected.x + 1) / 2) * rect.width;
            const projectedY = rect.top + ((1 - projected.y) / 2) * rect.height;
            for (let dx = -3; dx <= 3; dx += 1) {
              for (let dy = -3; dy <= 3; dy += 1) {
                const clientX = Math.round(projectedX + dx);
                const clientY = Math.round(projectedY + dy);
                if (
                  clientX <= rect.left ||
                  clientX >= rect.right ||
                  clientY <= rect.top ||
                  clientY >= rect.bottom ||
                  document.elementFromPoint(clientX, clientY) !==
                    renderer.domElement
                ) {
                  continue;
                }
                const stack = picker
                  .pickAll(new MouseEvent('mousemove', { clientX, clientY }))
                  .filter(
                    (
                      candidate
                    ): candidate is PickCandidate & {
                      kind: 'face' | 'edge';
                      selection: TopologySelection;
                    } =>
                      (candidate.kind === 'face' ||
                        candidate.kind === 'edge') &&
                      candidate.selection !== null &&
                      Boolean(candidate.selection.topologyId)
                  );
                const stackIds = new Set(
                  stack.map((candidate) => candidate.selection.topologyId)
                );
                if (
                  [...boreAndAnnulus].some(
                    (topologyId) => !stackIds.has(topologyId)
                  )
                ) {
                  continue;
                }
                const labels = stack.flatMap((candidate) => {
                  const owner = bodiesRef.current.find(
                    (entry) => entry.bodyId === candidate.selection.bodyId
                  );
                  return owner
                    ? [topologySelectionLabel(owner, candidate.selection)]
                    : [];
                });
                if (labels.length !== stack.length) {
                  continue;
                }
                pickList = {
                  x: clientX,
                  y: clientY,
                  labels,
                  topologyIds: stack.map(
                    (candidate) => candidate.selection.topologyId ?? ''
                  ),
                  kinds: stack.map((candidate) => candidate.kind)
                };
                break search;
              }
            }
          }
        }
      }

      const outerRadial = context.activeCamera.position
        .clone()
        .sub(center)
        .addScaledVector(
          axis,
          -context.activeCamera.position.clone().sub(center).dot(axis)
        )
        .normalize();
      const point =
        detail.surface === 'bore'
          ? probePoint.clone()
          : detail.surface === 'outer-wall' &&
              target.geometry.radius !== undefined
            ? center
                .clone()
                .addScaledVector(outerRadial, target.geometry.radius)
            : new THREE.Vector3(
                target.geometry.center.x,
                target.geometry.center.y,
                target.geometry.center.z
              );
      const normal =
        detail.surface === 'bore'
          ? center.clone().sub(point).normalize()
          : detail.surface === 'outer-wall'
            ? outerRadial
            : new THREE.Vector3(
                target.geometry.normal!.x,
                target.geometry.normal!.y,
                target.geometry.normal!.z
              );
      const topologySelection: TopologySelection = {
        bodyId: body.bodyId,
        kind: 'face',
        topologyId: target.topologyId,
        hash: target.hash
      };
      if (detail.interaction === 'clear') {
        applyHover(null);
        delete renderer.domElement.dataset.e2eHoveredFace;
        onSelectTopologyRef.current(null, false);
      } else if (detail.interaction === 'hover') {
        applyHover({
          kind: 'face',
          distance: 0,
          hit: {
            distance: 0,
            point,
            object: bodyMesh ?? object ?? bodyGroup
          },
          selection: topologySelection,
          faceNormal: normal
        });
        renderer.domElement.dataset.e2eHoveredFace = target.topologyId;
      } else if (detail.interaction !== 'inspect') {
        delete renderer.domElement.dataset.e2eHoveredFace;
        onSelectTopologyRef.current(topologySelection, false, {
          point: { x: point.x, y: point.y, z: point.z },
          normal: { x: normal.x, y: normal.y, z: normal.z }
        });
      }

      const ndc = probePoint.clone().project(context.activeCamera);
      const rect = renderer.domElement.getBoundingClientRect();
      detail.resolve({
        x: ((ndc.x + 1) / 2) * rect.width,
        y: ((1 - ndc.y) / 2) * rect.height,
        bodyId: body.bodyId,
        topologyId: target.topologyId,
        ...(pickList ? { pickList } : {}),
        geometry: {
          surfaceType: target.geometry.surfaceType,
          ...(target.geometry.featureType
            ? { featureType: target.geometry.featureType }
            : {}),
          ...(target.geometry.radius !== undefined
            ? { radius: target.geometry.radius }
            : {}),
          ...(target.geometry.diameter !== undefined
            ? { diameter: target.geometry.diameter }
            : {}),
          ...(target.geometry.axisStart
            ? { axisStart: target.geometry.axisStart }
            : {}),
          ...(target.geometry.axisEnd
            ? { axisEnd: target.geometry.axisEnd }
            : {})
        }
      });
    };
    /**
     * Where on screen a pickable exact edge currently is.
     *
     * Browser regressions that click an edge have to aim at a line a couple of
     * pixels wide, and scanning a lattice of screen points hoping to land on
     * one is both slow and dependent on the fit pose. This projects the exact
     * display polyline through the active camera and then confirms the
     * candidate with the real PickService, so the reported point is one the
     * application itself resolves to that edge. Occluded samples fail that
     * confirmation, so only a visible edge is ever reported.
     */
    const handleE2ELocateEdge = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          bodyId?: string;
          /** Edges already taken, so a second call finds a different one. */
          excludeTopologyIds?: string[];
          /** Interior fraction; endpoint repair needs an intentional end choice. */
          fraction?: number;
          /**
           * Only a point a face stands in front of: an edge a click can take
           * through the face (X-ray select-through) and not otherwise.
           */
          occluded?: boolean;
          resolve?: (
            value: { x: number; y: number; topologyId: string } | null
          ) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const body = bodiesRef.current.find(
        (candidate) =>
          !candidate.consumed &&
          (!detail.bodyId || candidate.bodyId === detail.bodyId)
      );
      const edges = (body?.topology?.edges ?? []).filter(
        (edge) =>
          edge.displayRole !== 'seam' &&
          !detail.excludeTopologyIds?.includes(edge.topologyId)
      );
      const rect = renderer.domElement.getBoundingClientRect();
      const sample = new THREE.Vector3();
      const fraction = detail.fraction ?? 0.5;
      if (!Number.isFinite(fraction) || fraction <= 0 || fraction >= 1) {
        detail.resolve(null);
        return;
      }
      for (const edge of edges) {
        for (let index = 0; index + 5 < edge.points.length; index += 3) {
          // Interior points avoid a vertex's two-edge tie. Tests may choose
          // an interior point nearer an end to name that vertex explicitly.
          sample
            .set(
              edge.points[index]! +
                (edge.points[index + 3]! - edge.points[index]!) * fraction,
              edge.points[index + 1]! +
                (edge.points[index + 4]! - edge.points[index + 1]!) * fraction,
              edge.points[index + 2]! +
                (edge.points[index + 5]! - edge.points[index + 2]!) * fraction
            )
            .project(context.activeCamera);
          // Client coordinates are integers, so round before confirming: the
          // caller must click the exact point that was proven pickable.
          const clientX = Math.round(
            rect.left + ((sample.x + 1) / 2) * rect.width
          );
          const clientY = Math.round(
            rect.top + ((1 - sample.y) / 2) * rect.height
          );
          if (
            sample.z > 1 ||
            clientX <= rect.left ||
            clientX >= rect.right ||
            clientY <= rect.top ||
            clientY >= rect.bottom
          ) {
            continue;
          }
          // Selection chips, callouts, and the floating inspector are DOM
          // overlays on top of the canvas. A point one of them covers is
          // pickable in the scene but unreachable by a pointer, so it is not
          // an answer to "where can this edge be clicked".
          if (
            document.elementFromPoint(clientX, clientY) !== renderer.domElement
          ) {
            continue;
          }
          const picked = picker.pick(
            new MouseEvent('mousemove', { clientX, clientY })
          );
          if (
            detail.occluded &&
            !(
              picked &&
              picker
                .intersect(context.bodyGroup.children)
                .some(
                  (hit) =>
                    isViewerMesh(hit.object) &&
                    hit.distance < picked.distance * (1 - 1e-3)
                )
            )
          ) {
            continue;
          }
          if (
            picked?.selection?.kind === 'edge' &&
            picked.selection.topologyId === edge.topologyId
          ) {
            detail.resolve({
              x: clientX,
              y: clientY,
              topologyId: edge.topologyId
            });
            return;
          }
        }
      }
      detail.resolve(null);
    };
    /**
     * Select a detected profile by stable index in browser regressions. The
     * picker itself has focused unit coverage; this avoids racing the camera
     * tween while exercising the full application selection lifecycle.
     */
    const handleE2EProfileSelection = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          index?: number;
          /** Counts `index` within this sketch's regions only. */
          sketchId?: string;
          additive?: boolean;
          toggle?: boolean;
        }>
      ).detail;
      const targets = detail?.sketchId
        ? profilePickTargetsRef.current.filter(
            (target) => target.pick.sketchId === detail.sketchId
          )
        : profilePickTargetsRef.current;
      const profile = targets[detail?.index ?? 0]?.pick ?? null;
      if (!profile) {
        return;
      }
      onSelectRegionRef.current(profile, {
        additive: detail?.additive ?? false,
        toggle: detail?.toggle ?? false
      });
    };
    /**
     * The regression suite builds real overlapping sketch/body geometry, then
     * reads this compact scene snapshot to prove the live renderer is using
     * the same depth-aware hierarchy covered by unit tests.
     */
    const handleE2ERenderPolicy = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          includeBodies?: boolean;
          /** Also report `upHeights`. */
          includeUpHeights?: boolean;
          resolve?: (value: {
            bodies?: readonly GeometryBodyRepresentation[];
            /**
             * The distinct heights (4 decimals) of the drawn +z-facing
             * triangles: which flat tops a preview frame shows where.
             */
            upHeights?: number[];
            offsetWorldObjects: string[];
            offsetVeilVisible: boolean;
            sectionCaps: {
              triangles: number;
              bounds: { min: number[]; max: number[] };
            }[];
            exactSections: {
              triangles: number;
              curves: number;
              bounds: { min: number[]; max: number[] };
            }[];
            /** M09 display overlap overlays, one per overlapping pair. */
            sectionOverlaps: { pair: string[]; triangles: number }[];
            /** M09 analysis overlays, one per analysed body on screen. */
            analysisOverlays: { bodyId: string; vertices: number }[];
            bodyFaces: {
              visible: boolean;
              opacity: number;
              emissive: number;
              triangles: number;
              depthTest: boolean;
              depthWrite: boolean;
              polygonOffset: boolean;
              polygonOffsetFactor: number;
              polygonOffsetUnits: number;
              renderOrder: number;
              bounds?: { min: number[]; max: number[] };
              worldBounds?: { min: number[]; max: number[] };
            }[];
            bodyEdges: {
              depthTest: boolean;
              depthWrite: boolean;
              name: string;
              renderOrder: number;
              visible: boolean;
            }[];
            sketchLines: {
              depthTest: boolean;
              depthWrite: boolean;
              name: string;
              renderOrder: number;
              visible: boolean;
              worldBounds?: { min: number[]; max: number[] };
            }[];
          }) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const bodyFaces: {
        visible: boolean;
        opacity: number;
        emissive: number;
        triangles: number;
        bounds?: { min: number[]; max: number[] };
        worldBounds?: { min: number[]; max: number[] };
        depthTest: boolean;
        depthWrite: boolean;
        polygonOffset: boolean;
        polygonOffsetFactor: number;
        polygonOffsetUnits: number;
        renderOrder: number;
      }[] = [];
      const upHeights = new Set<number>();
      const corner = [0, 1, 2].map(() => new THREE.Vector3());
      const facing = new THREE.Vector3();
      forEachMesh(bodyGroup, (mesh) => {
        mesh.updateWorldMatrix(true, false);
        const position = mesh.geometry.getAttribute('position');
        const index = mesh.geometry.index;
        const count = index?.count ?? position?.count ?? 0;
        for (
          let start = 0;
          detail.includeUpHeights && position && start + 2 < count;
          start += 3
        ) {
          corner.forEach((point, k) =>
            point
              .fromBufferAttribute(
                position,
                index ? index.getX(start + k) : start + k
              )
              .applyMatrix4(mesh.matrixWorld)
          );
          facing
            .subVectors(corner[1]!, corner[0]!)
            .cross(new THREE.Vector3().subVectors(corner[2]!, corner[0]!))
            .normalize();
          if (facing.z > 0.999) {
            upHeights.add(Math.round(corner[0]!.z * 1e4) / 1e4);
          }
        }
        const worldBounds = mesh.geometry.boundingBox
          ?.clone()
          .applyMatrix4(mesh.matrixWorld);
        bodyFaces.push({
          visible: mesh.visible && mesh.material.visible,
          opacity: mesh.material.opacity,
          emissive: mesh.material.emissive.getHex(),
          triangles: Math.floor(
            (mesh.geometry.index?.count ??
              mesh.geometry.getAttribute('position')?.count ??
              0) / 3
          ),
          depthTest: mesh.material.depthTest,
          depthWrite: mesh.material.depthWrite,
          polygonOffset: mesh.material.polygonOffset,
          polygonOffsetFactor: mesh.material.polygonOffsetFactor,
          polygonOffsetUnits: mesh.material.polygonOffsetUnits,
          ...(mesh.geometry.boundingBox
            ? {
                bounds: {
                  min: mesh.geometry.boundingBox.min.toArray(),
                  max: mesh.geometry.boundingBox.max.toArray()
                }
              }
            : {}),
          ...(worldBounds
            ? {
                worldBounds: {
                  min: worldBounds.min.toArray(),
                  max: worldBounds.max.toArray()
                }
              }
            : {}),
          renderOrder: mesh.renderOrder
        });
      });
      const lineStates = (root: THREE.Object3D) => {
        const states: {
          depthTest: boolean;
          depthWrite: boolean;
          name: string;
          renderOrder: number;
          visible: boolean;
          materialVisible: boolean;
          opacity: number;
          /** Where the line is drawn, so a test can tell which sizes. */
          worldBounds?: { min: number[]; max: number[] };
        }[] = [];
        root.traverse((child) => {
          if (child instanceof LineSegments2) {
            child.updateWorldMatrix(true, false);
            child.geometry.computeBoundingBox();
            const worldBounds = child.geometry.boundingBox
              ?.clone()
              .applyMatrix4(child.matrixWorld);
            states.push({
              depthTest: child.material.depthTest,
              depthWrite: child.material.depthWrite,
              name: child.name,
              renderOrder: child.renderOrder,
              visible: child.visible,
              materialVisible: child.material.visible,
              opacity: child.material.opacity,
              ...(worldBounds && !worldBounds.isEmpty()
                ? {
                    worldBounds: {
                      min: worldBounds.min.toArray(),
                      max: worldBounds.max.toArray()
                    }
                  }
                : {})
            });
          }
        });
        return states;
      };
      const sectionCaps: {
        triangles: number;
        bounds: { min: number[]; max: number[] };
      }[] = [];
      bodyGroup.traverse((child) => {
        if (
          child.userData.sectionCap !== true ||
          !(child instanceof THREE.Mesh)
        )
          return;
        const geometry = child.geometry as THREE.BufferGeometry;
        geometry.computeBoundingBox();
        const bounds = geometry.boundingBox!;
        sectionCaps.push({
          triangles: geometry.getAttribute('position').count / 3,
          bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() }
        });
      });
      // Kernel section geometry, which replaces the cap on a body it covers.
      // Counted per region by the viewport itself, so each entry reports its
      // own boundary curves rather than the group's total.
      const exactSections = exactSectionSnapshot(bodyGroup);
      const sectionOverlaps: { pair: string[]; triangles: number }[] = [];
      bodyGroup.traverse((child) => {
        if (
          child.userData.sectionOverlap !== true ||
          !(child instanceof THREE.Mesh)
        )
          return;
        const geometry = child.geometry as THREE.BufferGeometry;
        sectionOverlaps.push({
          pair: [...(child.userData.sectionOverlapPair as string[])],
          triangles: geometry.getAttribute('position').count / 3
        });
      });
      const analysisOverlays: { bodyId: string; vertices: number }[] = [];
      bodyGroup.traverse((child) => {
        if (
          child.userData.analysisOverlay !== true ||
          !(child instanceof THREE.Mesh)
        )
          return;
        analysisOverlays.push({
          bodyId: child.userData.analysisBodyId as string,
          vertices: (child.geometry as THREE.BufferGeometry).getAttribute(
            'position'
          ).count
        });
      });
      const offsetWorldObjects: string[] = [];
      scene.traverse((object) => {
        if (object.name === 'offset-face-handle-world') {
          object.traverse((part) => offsetWorldObjects.push(part.name));
        }
      });
      detail.resolve({
        ...(detail.includeUpHeights
          ? { upHeights: [...upHeights].sort((a, b) => a - b) }
          : {}),
        offsetWorldObjects,
        offsetVeilVisible: Boolean(
          offsetGhost?.object.getObjectByName('offset-body-ghost-veil-fill')
        ),
        sectionCaps,
        exactSections,
        sectionOverlaps,
        analysisOverlays,
        ...(detail.includeBodies
          ? { bodies: context.renderedBodies ?? [] }
          : {}),
        bodyFaces,
        bodyEdges: lineStates(bodyGroup),
        sketchLines: lineStates(regionGroup)
      });
    };
    /** Live camera state for bundled-WKWebView input smoke tests. */
    const handleE2EInputState = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          resolve?: (value: {
            camera: ViewportCameraState;
            controlsEnabled: boolean;
            controlState: number | null;
            mouseButtons: OrbitControls<THREE.Camera>['mouseButtons'];
            tweenActive: boolean;
          }) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const controls = cameraRig.controls as OrbitControls<THREE.Camera> & {
        state?: number;
      };
      detail.resolve({
        camera: cameraRig.capture(),
        controlsEnabled: controls.enabled,
        controlState: controls.state ?? null,
        mouseButtons: { ...controls.mouseButtons },
        tweenActive: cameraRig.hasActiveTween
      });
    };
    /** Force a high-DPI backing store when a hosted Mac exposes a 1x display. */
    const handleE2EPixelRatio = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const value = (event as CustomEvent<{ value?: number }>).detail?.value;
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return;
      }
      // A supersampled context stays at 2×, as it would in production.
      updateFullPixelRatio(value);
      requestRender();
    };
    /**
     * Whether every drawn body is wholly on screen through the live camera,
     * and where that camera stands, so a spec can tell a reframe from none.
     */
    /**
     * The first live body's world box and where world points land in client
     * pixels, so a browser test can sweep a rectangle over known geometry
     * wherever the camera framed it.
     */
    const handleE2EProjectPoints = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          points?: [number, number, number][];
          resolve?: (value: {
            box: { min: number[]; max: number[] } | null;
            /** Page pixels, and `z` the point's depth in clip space (−1…1). */
            points: { x: number; y: number; z: number }[];
            /** A world point on each ghost plane no other one covers. */
            ghostPlanePoints: Record<string, number[] | null> | null;
          }) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const ghostRig = planePickerRigRef.current;
      const object = bodiesRef.current
        .filter((body) => !body.consumed)
        .map((body) => context.objectsByBodyId.get(body.bodyId))
        .find((candidate) => candidate !== undefined);
      const box = object ? new THREE.Box3().setFromObject(object) : null;
      const rect = renderer.domElement.getBoundingClientRect();
      detail.resolve({
        box:
          box && !box.isEmpty()
            ? { min: box.min.toArray(), max: box.max.toArray() }
            : null,
        ghostPlanePoints: ghostRig
          ? Object.fromEntries(
              (['XY', 'XZ', 'YZ'] as const).map((plane) => [
                plane,
                // The first point a real click there would give this plane:
                // not covered by another panel, nor near a model edge, nor
                // under the page's own chrome (a rail or a floating panel).
                ghostRig
                  .exposedPoints(plane, context.activeCamera)
                  .find((point) => {
                    const projected = point
                      .clone()
                      .project(context.activeCamera);
                    const probe = new MouseEvent('mousemove', {
                      clientX: rect.left + ((projected.x + 1) / 2) * rect.width,
                      clientY: rect.top + ((1 - projected.y) / 2) * rect.height
                    });
                    const ghost = pickGhostPlane(probe);
                    return (
                      document.elementFromPoint(
                        probe.clientX,
                        probe.clientY
                      ) === renderer.domElement &&
                      ghost?.plane === plane &&
                      ghostPlaneTakesPick(ghost.distance, pick(probe))
                    );
                  })
                  ?.toArray() ?? null
              ])
            )
          : null,
        points: (detail.points ?? []).map((point) => {
          const projected = new THREE.Vector3(...point).project(
            context.activeCamera
          );
          return {
            x: rect.left + ((projected.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - projected.y) / 2) * rect.height,
            z: projected.z
          };
        })
      });
    };
    const handleE2EBodiesInView = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const box = new THREE.Box3();
      for (const object of context.bodyGroup.children) {
        if (object.visible) box.expandByObject(object);
      }
      // Where the bodies' box lands on the page, for a spec that asks
      // whether chrome stands over the model rather than only whether the
      // model is on the canvas.
      let screen: {
        left: number;
        top: number;
        right: number;
        bottom: number;
      } | null = null;
      if (!box.isEmpty()) {
        const bounds = renderer.domElement.getBoundingClientRect();
        const corner = new THREE.Vector3();
        screen = {
          left: Infinity,
          top: Infinity,
          right: -Infinity,
          bottom: -Infinity
        };
        for (let index = 0; index < 8; index += 1) {
          corner
            .set(
              index & 1 ? box.max.x : box.min.x,
              index & 2 ? box.max.y : box.min.y,
              index & 4 ? box.max.z : box.min.z
            )
            .project(context.activeCamera);
          const x = bounds.left + ((corner.x + 1) / 2) * bounds.width;
          const y = bounds.top + ((1 - corner.y) / 2) * bounds.height;
          screen.left = Math.min(screen.left, x);
          screen.right = Math.max(screen.right, x);
          screen.top = Math.min(screen.top, y);
          screen.bottom = Math.max(screen.bottom, y);
        }
      }
      (
        event as CustomEvent<{
          resolve?: (value: {
            inView: boolean;
            camera: number[];
            screen: typeof screen;
          }) => void;
        }>
      ).detail?.resolve?.({
        inView: !box.isEmpty() && boxFullyInView(box, context.activeCamera),
        camera: context.activeCamera.position.toArray(),
        screen
      });
    };
    /**
     * Route a synthetic macOS pointer packet through OrbitControls itself.
     * The embedded WebDriver's W3C action endpoint emits MouseEvents, so it
     * cannot reach Three's PointerEvent-only control listener on WKWebView.
     */
    const handleE2EControlPointer = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          type?: 'pointerdown' | 'pointermove' | 'pointerup';
          init?: PointerEventInit;
          resolve?: (value: {
            camera: ViewportCameraState;
            controlsEnabled: boolean;
            controlState: number | null;
            mouseButtons: OrbitControls<THREE.Camera>['mouseButtons'];
            pointer: {
              button: number;
              clientX: number;
              clientY: number;
              shiftKey: boolean;
            };
          }) => void;
        }>
      ).detail;
      if (!detail?.type || !detail.resolve) {
        return;
      }
      const pointerEvent = new PointerEvent(detail.type, {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        isPrimary: true,
        ...detail.init
      });
      const controls = cameraRig.controls as OrbitControls<THREE.Camera> & {
        _onMouseDown(event: PointerEvent): void;
        _onMouseMove(event: PointerEvent): void;
        _onPointerUp(event: PointerEvent): void;
      };
      if (detail.type === 'pointerdown') {
        // Match the production viewport pointerdown path so a startup/fit
        // tween cannot overwrite the synthetic gesture on fast cached builds.
        cameraRig.cancelTween();
        if (pointerEvent.shiftKey) {
          cameraRig.setShiftOrbitActive(true);
        }
      }
      if (detail.type === 'pointerdown') {
        controls._onMouseDown(pointerEvent);
      } else if (detail.type === 'pointermove') {
        controls._onMouseMove(pointerEvent);
      } else {
        // No native pointer owns capture for this synthetic packet. Suppress
        // only that release call so OrbitControls can run its normal end/state
        // cleanup; the real canvas method is restored immediately afterward.
        const releasePointerCapture = renderer.domElement.releasePointerCapture;
        renderer.domElement.releasePointerCapture = () => undefined;
        try {
          controls._onPointerUp(pointerEvent);
        } finally {
          renderer.domElement.releasePointerCapture = releasePointerCapture;
          cameraRig.setShiftOrbitActive(false);
        }
      }
      detail.resolve({
        camera: cameraRig.capture(),
        controlsEnabled: controls.enabled,
        controlState:
          (controls as OrbitControls<THREE.Camera> & { state?: number })
            .state ?? null,
        mouseButtons: { ...controls.mouseButtons },
        pointer: {
          button: pointerEvent.button,
          clientX: pointerEvent.clientX,
          clientY: pointerEvent.clientY,
          shiftKey: pointerEvent.shiftKey
        }
      });
    };
    /** Locate a real canvas point with two or more deduplicated topology hits. */
    const handleE2ELocatePickStack = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          resolve?: (
            value: {
              x: number;
              y: number;
              labels: string[];
              topologyIds: string[];
              kinds: ('face' | 'edge')[];
            } | null
          ) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      for (let row = 2; row <= 10; row += 1) {
        for (let column = 2; column <= 14; column += 1) {
          const clientX = Math.round(rect.left + (rect.width * column) / 16);
          const clientY = Math.round(rect.top + (rect.height * row) / 12);
          if (
            document.elementFromPoint(clientX, clientY) !== renderer.domElement
          ) {
            continue;
          }
          const stack = picker
            .pickAll(new MouseEvent('mousemove', { clientX, clientY }))
            .filter(
              (
                candidate
              ): candidate is PickCandidate & {
                kind: 'face' | 'edge';
                selection: TopologySelection;
              } =>
                (candidate.kind === 'face' || candidate.kind === 'edge') &&
                candidate.selection !== null &&
                Boolean(candidate.selection.topologyId)
            );
          if (stack.length < 2) {
            continue;
          }
          const labels = stack.flatMap((candidate) => {
            const body = bodiesRef.current.find(
              (entry) => entry.bodyId === candidate.selection.bodyId
            );
            return body
              ? [topologySelectionLabel(body, candidate.selection)]
              : [];
          });
          if (labels.length !== stack.length) {
            continue;
          }
          detail.resolve({
            x: clientX,
            y: clientY,
            labels,
            topologyIds: stack.map(
              (candidate) => candidate.selection.topologyId ?? ''
            ),
            kinds: stack.map((candidate) => candidate.kind)
          });
          return;
        }
      }
      detail.resolve(null);
    };
    /** Read the hover films that are still attached to rendered bodies. */
    const handleE2EHoverFaceState = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          resolve?: (value: {
            settling: boolean;
            slots: {
              slot: number;
              topologyKey: string;
              visible: boolean;
              opacity: number;
              triangleCount: number;
            }[];
          }) => void;
        }>
      ).detail;
      if (!detail?.resolve) {
        return;
      }
      const slots: {
        slot: number;
        topologyKey: string;
        visible: boolean;
        opacity: number;
        triangleCount: number;
      }[] = [];
      bodyGroup.traverse((child) => {
        if (
          !(child instanceof THREE.Mesh) ||
          child.userData.hoverFaceLayer !== 'visible'
        ) {
          return;
        }
        const geometry = child.geometry as THREE.BufferGeometry;
        slots.push({
          slot: Number(child.userData.hoverFaceSlot),
          topologyKey: String(child.userData.hoverFaceKey ?? ''),
          visible: child.visible,
          opacity: (child.material as THREE.Material).opacity,
          triangleCount: (geometry.index?.count ?? 0) / 3
        });
      });
      slots.sort((left, right) => left.slot - right.slot);
      detail.resolve({ settling: selection.isSettling, slots });
    };
    /**
     * e2e build only: runs the body-rebuild picking reset now, as an exact
     * frame landing would, so a spec can land one between a pointer move and
     * the frame that applies it. Cancelling the event acknowledges it, so a
     * spec can tell the hook ran from a build that has none.
     */
    const handleE2EResetBodyPicking = (event: Event) => {
      event.preventDefault();
      resetBodyPickingRef.current?.();
    };
    /** Read the document-backed sketch objects currently owned by the rig. */
    const handleE2ESketchState = (event: Event) => {
      if (!e2eCanvasHooksEnabled) {
        return;
      }
      const detail = (
        event as CustomEvent<{
          /** Plane points to report in client pixels, for picking by hand. */
          project?: SketchPoint[];
          resolve?: (
            value: {
              objects: SketchModeState['objects'];
              textPreview: { loops: number; origin: SketchPoint } | null;
              screen: SketchPoint[];
              target: [number, number, number];
              projection: ProjectionMode;
            } | null
          ) => void;
        }>
      ).detail;
      const mode = sketchModeRef.current;
      const bounds = renderer.domElement.getBoundingClientRect();
      const screen = (detail?.project ?? []).map((point) => {
        const { basis } = mode ?? {};
        if (!basis) {
          return { x: Number.NaN, y: Number.NaN };
        }
        const ndc = new THREE.Vector3(
          basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
          basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
          basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
        ).project(context.activeCamera);
        return {
          x: bounds.left + ((ndc.x + 1) / 2) * bounds.width,
          y: bounds.top + ((1 - ndc.y) / 2) * bounds.height
        };
      });
      detail?.resolve?.(
        mode
          ? {
              objects: mode.objects,
              textPreview: sketchRigRef.current?.textPreviewState() ?? null,
              screen,
              target: context.controls.target.toArray(),
              projection: context.projection
            }
          : null
      );
    };
    const handleE2EEdgeOverlayGrowth = E2E_CANVAS_HOOKS_ENABLED
      ? (event: Event) => {
          if (!e2eCanvasHooksEnabled) return;
          const detail = (
            event as CustomEvent<{
              resolve: (value: unknown) => void;
              reject: (reason: string) => void;
            }>
          ).detail;
          void import('./viewer/edgeOverlayGrowthProbe')
            .then(({ probeEdgeOverlayGrowth }) => {
              detail.resolve(probeEdgeOverlayGrowth(renderer));
              context.requestRender();
            })
            .catch((error: unknown) => detail.reject(String(error)));
        }
      : () => undefined;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      renderer.domElement.addEventListener(
        'openzcad:e2e-edge-overlay-growth',
        handleE2EEdgeOverlayGrowth
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-select-cylinder',
        handleE2ECylinderSelection
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-select-planar-face',
        handleE2EPlanarFaceSelection
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-select-edge',
        handleE2EEdgeSelection
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-select-blend',
        handleE2EBlendSelection
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-visual-selection-probe',
        handleE2EVisualSelectionProbe
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-render-policy',
        handleE2ERenderPolicy
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-select-profile',
        handleE2EProfileSelection
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-locate-edge',
        handleE2ELocateEdge
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-input-state',
        handleE2EInputState
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-pixel-ratio',
        handleE2EPixelRatio
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-bodies-in-view',
        handleE2EBodiesInView
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-project-points',
        handleE2EProjectPoints
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-control-pointer',
        handleE2EControlPointer
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-locate-pick-stack',
        handleE2ELocatePickStack
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-hover-face-state',
        handleE2EHoverFaceState
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-sketch-state',
        handleE2ESketchState
      );
      renderer.domElement.addEventListener(
        'openzcad:e2e-reset-body-picking',
        handleE2EResetBodyPicking
      );
    }

    /**
     * L08: places a comment on the nearest body surface among `stack`
     * (`commentPlacementTarget`), reported through `onSelectTopology`;
     * nothing else under the press acts.
     */
    function placeComment(stack: ReturnType<typeof picker.pickAll>) {
      const surface = commentPlacementTarget(stack);
      if (!surface) return;
      onSelectTopologyRef.current(
        surface.selection,
        false,
        pickDetail(surface)
      );
    }
    placeCommentRef.current = (event) => placeComment(picker.pickAll(event));

    /** M10: when the last point pick landed, so its double click is ignored. */
    let lastPointPickAt: number | null = null;
    /** S06: whether the last two presses could re-open a sketch. */
    let sketchReentryPresses: [boolean, boolean] = [false, false];

    function selectAtPointer(event: PointerEvent) {
      // The release that got here was a click, not the end of a gesture.
      gestureReleases[1] = false;
      const facesOnly = facePickOnlyRef.current;
      const stack =
        acceptedFacesUnder(event) ??
        (facesOnly
          ? picker
              .pickAll(event)
              .filter((candidate) => candidate.selection?.kind === 'face')
          : shiftPickStack(event));
      // A tap or click that adds or drops a fillet's edge, or the second
      // tap of a double tap, takes the nearest thing under it rather than
      // stepping to the one behind (see pickRestartsDepthCycle).
      const byFinger = event.pointerType === 'touch';
      const nearest = stack[0]?.selection;
      const restart = pickRestartsDepthCycle({
        pointerType: event.pointerType,
        secondOfPair: secondTapOfPair({
          pointerType: event.pointerType,
          recognizerCount: recognizerTapCount,
          previous: lastPickBy.get(event.pointerType) ?? null,
          at: event.timeStamp
        }),
        blendArmed: edgeHandleRef.current != null,
        measuring: Boolean(onMeasurePreviewRef.current),
        nearestIsHeldEdge:
          nearest?.kind === 'edge' &&
          selectedEdgesRef.current.some(
            (edge) => edge.topologyId === nearest.topologyId
          )
      });
      const stepped = cycleDepthPick(
        stack,
        restart ? null : depthCycle,
        event.clientX,
        event.clientY
      );
      depthCycle = stepped.cycle;
      const result = stepped.candidate;
      const selectsOther = pickSelectsOther(
        event.pointerType,
        stepped.repeat,
        stack.length
      );
      if (isPickPointer(event.pointerType)) {
        const pick: ViewerPick = {
          pointerType: event.pointerType,
          edgeId:
            result?.selection?.kind === 'edge'
              ? (result.selection.topologyId ?? null)
              : null,
          at: event.timeStamp,
          // Measure records both releases as its targets, so a double click
          // there stays split even when its second click stepped behind.
          selectsOther: selectsOther && !onMeasurePreviewRef.current
        };
        lastPickBy.set(event.pointerType, pick);
        if (byFinger) fingerPicks = recordPick(fingerPicks, pick);
        else clickPicks = recordPick(clickPicks, pick);
      }
      // L08: placing a comment takes the nearest body surface under the
      // press and nothing else: no sketch profile, region, ghost plane,
      // datum or placement plane may act on it.
      if (commentPlacingRef.current) {
        placeComment(stack);
        return;
      }
      // M10: a point pick takes the snapped model point and selects nothing.
      const pointPick = onPointPickRef.current;
      if (pointPick) {
        // Always the nearest thing under the pointer: a second click at the
        // same spot is the next pick, not a request for the one behind.
        depthCycle = null;
        lastPointPickAt = event.timeStamp;
        const top = stack[0] ?? null;
        if (!top) return;
        const snapped = resolveMeasureSnap(event, top)?.candidate ?? null;
        // An edge hit reports where the ray passed near the edge; the point
        // on the edge itself is what a pick means.
        const onGeometry =
          top.selection?.kind === 'edge'
            ? ((top.hit as { pointOnLine?: THREE.Vector3 }).pointOnLine ??
              top.hit.point)
            : top.hit.point;
        pointPick({
          point: snapped
            ? { ...snapped.point }
            : { x: onGeometry.x, y: onGeometry.y, z: onGeometry.z },
          kind: snapped?.kind ?? null
        });
        return;
      }
      if (sectionPlanePickRef.current) {
        pickSectionPlane(event, result);
        return;
      }
      // A ghost plane starts the sketch instead, even through a face in
      // front of it: it is armed precisely to be clicked, and it sits where
      // a part at the origin usually is (see ghostPlaneTakesPick).
      const ghost = facesOnly ? null : pickGhostPlane(event);
      if (ghost && ghostPlaneTakesPick(ghost.distance, result)) {
        if (planePickerRigRef.current?.setHover(null)) requestRender();
        onPickPlaneRef.current(ghost.plane, ghost.point);
        return;
      }
      // A picture being placed takes every click on its own plane, even
      // over the model: its quad is not pickable, so the face under it
      // would otherwise take a click meant for the picture.
      const placing = placementPlaneRef.current;
      if (placing && onPlacementClickRef.current) {
        picker.setRayFromEvent(event);
        const at = new THREE.Vector3();
        const hit = picker.raycaster.ray.intersectPlane(
          new THREE.Plane().setFromNormalAndCoplanarPoint(
            new THREE.Vector3(
              placing.normal.x,
              placing.normal.y,
              placing.normal.z
            ),
            new THREE.Vector3(
              placing.origin.x,
              placing.origin.y,
              placing.origin.z
            )
          ),
          at
        );
        if (hit) {
          onPlacementClickRef.current({ x: at.x, y: at.y, z: at.z });
          return;
        }
      }
      // A datum plane is chosen only where nothing in the model is under
      // the pointer: its quad is translucent and often passes through the
      // part, so it must never steal a click meant for a face behind it.
      if (!result && !facesOnly && onPickDatumRef.current) {
        const datum = datumPlaneRigRef.current;
        if (datum) {
          picker.setRayFromEvent(event);
          const hit = picker.intersect(datum.targets(), false)[0];
          const featureId = hit?.object.userData.datumFeatureId as
            string | undefined;
          if (featureId) {
            onPickDatumRef.current(featureId, {
              x: hit!.point.x,
              y: hit!.point.y,
              z: hit!.point.z
            });
            return;
          }
        }
      }
      if (result?.region) {
        onSelectRegionRef.current(result.region, {
          additive: event.shiftKey,
          toggle: togglesSelection(event)
        });
        return;
      }
      if (result?.sketchId) {
        onSelectSketchProfileRef.current(result.sketchId);
        return;
      }
      // Recompute from THIS click's candidate and coordinates. Reusing the last
      // rAF-coalesced hover result can record a point from the previous pointer
      // position when a move and click arrive before the next animation frame.
      // Confined to measuring: a modelling pick still wants the point the
      // pointer was actually on.
      const snapped =
        result && onMeasurePreviewRef.current
          ? (resolveMeasureSnap(event, result)?.candidate ?? null)
          : null;
      const detail: PickDetail | undefined = result
        ? {
            ...pickDetail(result),
            // The point the glyph named, by identity, so the measure pick
            // records that point rather than one derived from the selection.
            ...(snapped
              ? {
                  point: snapped.point,
                  snap: {
                    kind: snapped.kind,
                    ...(snapped.source ? { source: snapped.source } : {})
                  }
                }
              : {}),
            ...(event.pointerType ? { pointerType: event.pointerType } : {}),
            ...(selectsOther ? { selectsOther: true } : {})
          }
        : undefined;
      // Orbiting should turn about whatever was just clicked, not the model
      // origin — otherwise a detail you have zoomed into leaves the frame.
      if (result) {
        cameraRig.pivotOn(result.hit.point);
      }
      if (
        result?.selection?.kind === 'edge' &&
        result.selection.topologyId &&
        detail
      ) {
        lastEdgePickRef.current = {
          bodyId: assemblyViewport.modelBodyOf(result.selection.bodyId),
          topologyId: result.selection.topologyId,
          point: detail.point
        };
      }
      onSelectTopologyRef.current(
        result?.selection ?? null,
        addsToSelection(event),
        detail
      );
    }

    /**
     * The sketch profile or outline under the pointer, nearest first, read
     * past the selection filter: a section pick keeps hover on faces, yet a
     * sketch's plane is one of the planes it can cut on.
     */
    function sketchUnder(event: PointerEvent): PickCandidate | null {
      probingSketches = true;
      try {
        return (
          picker
            .pickAll(event)
            .find(
              (candidate) =>
                candidate.kind === 'region' || candidate.kind === 'sketch'
            ) ?? null
        );
      } finally {
        probingSketches = false;
      }
    }

    /**
     * An armed section pick's click (see `sectionPlanePick`): the plane
     * nearest the pointer, reported to the callback that names its kind.
     * `face` is the nearest face, from the faces-only stack.
     */
    function pickSectionPlane(event: PointerEvent, face: PickCandidate | null) {
      const ghost = pickGhostPlane(event);
      const sketch = sketchUnder(event);
      let datum: { featureId: string; hit: THREE.Intersection } | null = null;
      const datumRig = datumPlaneRigRef.current;
      if (datumRig && onPickDatumRef.current) {
        picker.setRayFromEvent(event);
        const hit = picker.intersect(datumRig.targets(), false)[0];
        const featureId = hit?.object.userData.datumFeatureId as
          string | undefined;
        if (hit && featureId) datum = { featureId, hit };
      }
      const target = sectionPickTarget({
        ghost: ghost?.distance ?? null,
        face,
        sketch: sketch?.distance ?? null,
        datum: datum?.hit.distance ?? null
      });
      if (target === 'ghost' && ghost) {
        if (planePickerRigRef.current?.setHover(null)) requestRender();
        onPickPlaneRef.current(ghost.plane, ghost.point);
        return;
      }
      if (target === 'datum' && datum) {
        onPickDatumRef.current?.(datum.featureId, {
          x: datum.hit.point.x,
          y: datum.hit.point.y,
          z: datum.hit.point.z
        });
        return;
      }
      if (target === 'sketch' && sketch) {
        if (sketch.region) {
          onSelectRegionRef.current(sketch.region, {
            additive: false,
            toggle: false
          });
        } else if (sketch.sketchId) {
          onSelectSketchProfileRef.current(sketch.sketchId);
        }
        return;
      }
      onSelectTopologyRef.current(face?.selection ?? null, false);
    }

    /** Six screen pixels at the orbit target, in world units. */
    function curvePickThreshold(event: PointerEvent | MouseEvent): number {
      return (
        worldPerPixelAt(cameraRig.controls.target) *
        6 *
        pointerSlack(event as { pointerType?: string })
      );
    }
    // #2123: a value chip drawn over a sketch point the command can pick
    // (a hole's counterbore chip over the next point to drill) hands the
    // click to the point. Only a point's small mark: a chip over a long
    // curve would otherwise never open its keypad.
    pickPointUnderChipRef.current = (event) => {
      const rig = curvePickerRigRef.current;
      if (!rig) return false;
      setRayFromEvent(event);
      const id = rig.pick(
        context.raycaster.ray,
        curvePickThreshold(event),
        true
      );
      if (!id) return false;
      onPickCurveRef.current?.(id, addsToSelection(event));
      requestRender();
      return true;
    };

    function setRayFromEvent(event: PointerEvent | MouseEvent) {
      picker.setRayFromEvent(event);
    }

    const scaleBarForward = new THREE.Vector3();
    const scaleBarModelCenter = new THREE.Vector3();
    const scaleBarModelBounds = new THREE.Box3();
    const clippingBounds = new THREE.Box3();
    /** World units spanned by one screen pixel at the given point. */
    function worldPerPixelAt(point: THREE.Vector3): number {
      const height = Math.max(canvasHeight(), 1);
      if (context.projection === 'orthographic') {
        return (
          (orthographic.top - orthographic.bottom) /
          Math.max(orthographic.zoom, 0.0001) /
          height
        );
      }
      const distance = Math.max(camera.position.distanceTo(point), 0.001);
      return (
        (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) /
        height
      );
    }

    const depthForward = new THREE.Vector3();
    const depthOffset = new THREE.Vector3();
    /**
     * World units per screen pixel at `point`, measured from its depth along
     * the camera's forward axis: what perspective projection actually scales
     * by. Euclidean distance overstates it off-axis, so a plane at the edge of
     * the view drew larger than one at its centre.
     */
    function worldPerPixelAtDepth(point: THREE.Vector3): number {
      if (context.projection === 'orthographic') return worldPerPixelAt(point);
      const height = Math.max(canvasHeight(), 1);
      camera.getWorldDirection(depthForward);
      const depth = Math.max(
        depthOffset.subVectors(point, camera.position).dot(depthForward),
        0.001
      );
      return (
        (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) /
        height
      );
    }

    function pickMoveGizmo(event: PointerEvent) {
      // M10: while Move by two points picks, the gizmo is hidden and the
      // model under it takes the click.
      if (!movePreviewRef.current || movePreviewRef.current.pointPick) {
        return null;
      }
      setRayFromEvent(event);
      return (
        context.raycaster
          .intersectObjects(moveGizmoGroup.children, true)
          .find((hit) => hit.object.userData.moveHandle) ?? null
      );
    }

    function moveGizmoFocusFromHit(
      hit: THREE.Intersection<THREE.Object3D> | null
    ): MoveGizmoFocus | null {
      if (!hit) {
        return null;
      }
      const data = hit.object.userData as {
        kind?: MoveHandleKind;
        axis?: MoveAxis;
      };
      if (!data.kind) {
        return null;
      }
      return { kind: data.kind, axis: data.axis ?? 'x' };
    }

    function updateMoveGizmoFocus(focus: MoveGizmoFocus | null) {
      const previous =
        (moveGizmoGroup.userData.focus as MoveGizmoFocus | undefined) ?? null;
      if (!isSameMoveGizmoFocus(previous, focus)) {
        applyMoveGizmoFocus(moveGizmoGroup, focus);
        requestRender();
      }
    }

    /**
     * How far the move already goes along a handle's axis, or about it; none
     * while it has not. Let go, the handle said only its name again, and
     * the distance just dragged was gone.
     */
    function heldMoveAmount(
      focus: MoveGizmoFocus,
      held: {
        translation: MovePreview['translation'];
        rotation: MovePreview['rotationDeg'];
      } | null = null
    ): number | undefined {
      const preview = movePreviewRef.current;
      if (focus.kind === 'center' || preview?.pivotMode) return undefined;
      const amount =
        focus.kind === 'ring'
          ? (held?.rotation ?? preview?.rotationDeg)?.[focus.axis]
          : (held?.translation ?? preview?.translation)?.[focus.axis];
      return amount || undefined;
    }

    function positionMoveGizmoHud(
      event: PointerEvent,
      focus: MoveGizmoFocus,
      active = false,
      value?: number
    ) {
      const axisColor =
        focus.kind === 'center' ? 0xe8f3ff : MOVE_AXIS_COLORS[focus.axis];
      const baseLabel = moveGizmoHandleLabel(focus.kind, focus.axis);
      const suffix =
        value === undefined
          ? ''
          : focus.kind === 'ring'
            ? ` ${Math.round(value * 10) / 10}°`
            : ` ${Math.round(value * 100) / 100} ${unitLabelRef.current}`;
      renderChipText(moveGizmoHud, `${baseLabel}${suffix}`);
      moveGizmoHud.dataset.kind = focus.kind;
      moveGizmoHud.dataset.axis = focus.kind === 'center' ? 'free' : focus.axis;
      moveGizmoHud.style.setProperty(
        '--gizmo-axis-color',
        `#${axisColor.toString(16).padStart(6, '0')}`
      );
      moveGizmoHud.classList.toggle('is-active', active);
      hud.showAtPointer(moveGizmoHud, event, 16, -16);
    }

    function clearMoveGizmoHover() {
      updateMoveGizmoFocus(null);
      moveGizmoHud.hidden = true;
      moveGizmoHud.classList.remove('is-active');
    }

    /** In-plane basis for a rotation ring about `axis`. */
    function ringBasis(axis: MoveAxis): { u: THREE.Vector3; v: THREE.Vector3 } {
      const normal = MOVE_AXIS_VECTORS[axis];
      const seed =
        axis === 'x' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      const u = seed
        .clone()
        .sub(normal.clone().multiplyScalar(seed.dot(normal)))
        .normalize();
      const v = new THREE.Vector3().crossVectors(normal, u);
      return { u, v };
    }

    function ringAngleAt(
      pivot: THREE.Vector3,
      axis: MoveAxis,
      u: THREE.Vector3,
      v: THREE.Vector3
    ): number | null {
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        MOVE_AXIS_VECTORS[axis],
        pivot
      );
      const point = new THREE.Vector3();
      if (!context.raycaster.ray.intersectPlane(plane, point)) {
        return null;
      }
      const offset = point.sub(pivot);
      return Math.atan2(offset.dot(v), offset.dot(u));
    }

    let hoveredProfileId: string | null = null;
    /** e2e build only: stamps what the hover lit on the canvas. */
    function syncE2eHoverState(result: PickCandidate | null) {
      if (!e2eCanvasHooksEnabled) return;
      const hovered = result?.selection;
      if (hovered) {
        renderer.domElement.dataset.e2eHoverTarget = `${hovered.kind}:${hovered.topologyId ?? ''}`;
      } else {
        delete renderer.domElement.dataset.e2eHoverTarget;
      }
      // What the edge overlay actually lights, not what was asked for.
      const lit = selection.hoveredEdgeTopologyIds();
      if (lit.length > 0) {
        renderer.domElement.dataset.e2eHoverEdges = lit.join(',');
      } else {
        delete renderer.domElement.dataset.e2eHoverEdges;
      }
    }

    /** Applies a hover now and tells the dwell that is what is on screen. */
    function applyHover(under: PickCandidate | null) {
      hoverDwellRef.current.reset(under);
      const result: PickCandidate | null =
        wholeBodyPickRef.current && under?.selection
          ? {
              ...under,
              selection: { bodyId: under.selection.bodyId, kind: 'body' }
            }
          : under;
      // I01: Project takes the one edge under the pointer, never the rest
      // of the curve it was cut from, so its hover lights that edge alone.
      selection.applyHover(result, {
        wholeEdge: !sketchToolTakesReference(sketchModeRef.current?.tool)
      });
      syncE2eHoverState(result);
      const nextProfileId = result?.region?.profileId ?? null;
      if (nextProfileId !== hoveredProfileId) {
        hoveredProfileId = nextProfileId;
        onHoverRegionRef.current(result?.region ?? null);
      }
    }

    /**
     * Where a pick landed, as the model has it. View and Tweak draw an
     * assembly's parts posed; Build, and every command and leader that
     * starts at this point, has the part where it was modelled.
     */
    function pickDetail({
      hit,
      selection,
      faceNormal
    }: Pick<PickCandidate, 'hit' | 'selection' | 'faceNormal'>): PickDetail {
      const point = hit.point.clone();
      const normal = faceNormal?.clone();
      const pose = selection && assemblyViewport.poseOf(selection.bodyId);
      if (pose) {
        const toModel = new THREE.Matrix4().fromArray(pose).invert();
        point.applyMatrix4(toModel);
        normal?.transformDirection(toModel);
      }
      return {
        point: { x: point.x, y: point.y, z: point.z },
        normal: normal && { x: normal.x, y: normal.y, z: normal.z }
      };
    }

    /**
     * Opens from PickService's ordered stack without consulting or replacing
     * depthCycle. Repeated clicks therefore resume exactly where the last
     * canvas click left them.
     */
    function showTopologyPickList(
      event: PointerEvent | MouseEvent,
      requireDisambiguation: boolean,
      focusFirst = false
    ): boolean {
      pickListThenMenu = null;
      if (!pickListEnabledRef.current) {
        return false;
      }
      const entries = stackedPickEntries(event);
      if (
        entries.length === 0 ||
        (requireDisambiguation && entries.length < 2)
      ) {
        return false;
      }
      hud.hide(measurePreviewChip);
      hud.hide(snapGlyph);
      return topologyPickList.show(entries, event, focusFirst);
    }

    /**
     * The viewport's action menu for whatever is under the pointer (I18).
     * With two or more targets stacked there it opens for the top one and
     * leads with Select other, rather than opening only the list.
     */
    function openViewportContextMenu(
      event: PointerEvent | MouseEvent,
      offerSelectOther: boolean
    ) {
      const count =
        offerSelectOther && pickListEnabledRef.current
          ? stackedPickEntries(event).length
          : 0;
      const point = { clientX: event.clientX, clientY: event.clientY, count };
      const candidate = pick(event);
      const faceHit =
        candidate?.kind === 'face' ? pickDetail(candidate) : undefined;
      onContextMenuRef.current(
        event.clientX,
        event.clientY,
        candidate?.selection ?? null,
        count >= 2 || faceHit
          ? {
              ...(count >= 2
                ? {
                    selectOther: {
                      count,
                      open: () => openSelectOtherFromMenu(point)
                    }
                  }
                : {}),
              ...(faceHit ? { faceHit } : {})
            }
          : undefined
      );
    }

    /**
     * A menu's Select other: the list of what was under the pointer when the
     * menu opened (the camera cannot move while a menu is up). Focus is
     * parked on the viewport first, since the menu item that held it is
     * closing, and Escape from the list must have somewhere to return to.
     */
    function openSelectOtherFromMenu(point: {
      clientX: number;
      clientY: number;
      count: number;
    }) {
      renderer.domElement
        .closest<HTMLElement>('.viewer-shell')
        ?.focus({ preventScroll: true });
      const pointer = new PointerEvent('pointermove', {
        clientX: point.clientX,
        clientY: point.clientY
      });
      if (showTopologyPickList(pointer, true, true)) {
        pickListThenMenu = point;
      }
    }

    /** The targets under the pointer that a pick could take, nearest first. */
    function stackedPickEntries(
      event: PointerEvent | MouseEvent
    ): TopologyPickListEntry[] {
      return picker.pickAll(event).flatMap((candidate) => {
        const pickedSelection = candidate.selection;
        if (!pickedSelection) {
          return [];
        }
        const body = bodiesRef.current.find(
          (entry) => entry.bodyId === pickedSelection.bodyId && !entry.consumed
        );
        if (!body) {
          return [];
        }
        return [
          {
            candidate,
            label: topologySelectionLabel(body, pickedSelection)
          }
        ];
      });
    }

    /**
     * Tells an armed drag rig whether the pointer is over its handle, so it
     * can say it is grabbable before anyone presses. Uses the same hit target
     * the press itself uses, or the two would disagree about where the handle
     * is.
     */
    function updateRigHover(event: PointerEvent): boolean {
      const rig =
        offsetRigRef.current ??
        cylinderRadiusRigRef.current ??
        edgeRigRef.current;
      if (!rig?.setHot) {
        return false;
      }
      setRayFromEvent(event);
      const hot = context.raycaster
        .intersectObjects(rig.group.children, true)
        .some((hit) => hit.object.userData.directHandle === true);
      setRigHot(rig, hot);
      const follower = hot ? null : regionFollowerUnderRay();
      for (const candidate of regionFollowerRigsRef.current) {
        setRigHot(candidate, candidate === follower);
      }
      return hot || follower !== null;
    }

    /**
     * The follower arrow of a multi-region extrude under the raycaster's
     * current ray, or null. Uses the same hit volume as the armed rig.
     */
    function regionFollowerUnderRay(): DragRig | null {
      if (offsetRigRef.current !== regionRigRef.current) {
        return null;
      }
      let nearest: { rig: DragRig; distance: number } | null = null;
      for (const rig of regionFollowerRigsRef.current) {
        const hit = context.raycaster
          .intersectObjects(rig.group.children, true)
          .find((candidate) => candidate.object.userData.directHandle === true);
        if (hit && (!nearest || hit.distance < nearest.distance)) {
          nearest = { rig, distance: hit.distance };
        }
      }
      return nearest?.rig ?? null;
    }

    /**
     * An armed sketch modify tool answers the pointer itself: the entity its
     * click would take, or the span Trim would cut. The profile under it is
     * not on offer then, so it does not light. Null clears the pointer's
     * part, as it leaves the canvas.
     */
    function updateSketchEditHover(event: PointerEvent | null): boolean {
      const edit = sketchEditRef.current;
      const mode = sketchModeRef.current;
      const rig = sketchRigRef.current;
      if (!edit || !mode || !rig) return false;
      applyHover(null);
      if (!edit.hover) return true;
      let objectId: string | null = null;
      let at: { x: number; y: number } | null = null;
      if (event) {
        setRayFromEvent(event);
        const { origin } = mode.basis;
        objectId = rig.pickObject(
          context.raycaster,
          worldPerPixelAt(new THREE.Vector3(origin.x, origin.y, origin.z)) * 8
        );
        const { ray } = context.raycaster;
        at = screenRayToPlanePoint(ray.origin, ray.direction, mode.basis);
      }
      rig.setEditPreview(edit.hover(objectId, at));
      renderer.domElement.style.cursor = objectId ? 'pointer' : '';
      return true;
    }

    function applyHoverAt(event: PointerEvent) {
      // I01: a sketch step that takes a model reference lights only what its
      // click would take — the same stack, read the same way — so geometry
      // it would refuse gets no highlight. Touch has no hover to show.
      if (sketchToolTakesReference(sketchModeRef.current?.tool)) {
        const mode = sketchModeRef.current;
        const applies = sketchReferenceHoverApplies(
          mode?.tool,
          event.pointerType
        );
        lastReferenceHoverEvent = applies ? event : null;
        const stack = applies ? picker.pickAll(event) : [];
        // A linked pick needs the body's verified identities; ask for them
        // as the click would, so the hover can light what it then takes.
        const front = sketchReferencePick(stack)?.selection;
        if (front) mode?.referenceDemand?.(front);
        const reference = sketchReferenceHover(stack, mode?.referenceAccepts);
        if (referenceHoverReplay) {
          // A re-read after the model or rule changed under a still pointer:
          // what is on screen is stale, so it is replaced at once.
          referenceHoverReplay = false;
          applyHover(reference);
          return;
        }
        const verdict = hoverDwellRef.current.propose(
          reference,
          performance.now()
        );
        if (verdict.commit) {
          applyHover(verdict.candidate);
        } else if (verdict.pending) {
          pendingHoverEvent = event;
          requestHoverFrame();
        }
        return;
      }
      if (updateSketchEditHover(event)) return;
      const moveFocus = moveGizmoFocusFromHit(pickMoveGizmo(event));
      if (movePreviewRef.current && moveFocus) {
        updateMoveGizmoFocus(moveFocus);
        positionMoveGizmoHud(
          event,
          moveFocus,
          false,
          heldMoveAmount(moveFocus)
        );
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      clearMoveGizmoHover();
      if (updateRigHover(event)) {
        // The handle owns the pointer: highlighting whatever face lies behind
        // it would say the click will select, when it will drag.
        //
        // Dropping the hover first, then claiming the cursor. `applyHover`
        // writes the cursor for whatever it is now hovering — nothing — so
        // claiming it first only to have that write land on top of it is how
        // the handle's own cursor used to come and go.
        applyHover(null);
        renderer.domElement.style.cursor = 'grab';
        updateMeasurePreview(event);
        return;
      }
      if (
        cylinderRadiusHandleRef.current?.locked ||
        offsetHandleRef.current?.locked
      ) {
        // A released radius or face drag is being checked: the body on
        // screen is its let-go preview, not geometry a click can pick, so
        // nothing on it lights. Lighting it tinted the waiting preview as
        // the pointer crossed the part (user recording, 2026-12). The
        // locked handle above still answers its own hover.
        applyHover(null);
        return;
      }
      // A ghost plane under the cursor owns the hover wherever its click
      // would win (see ghostPlaneTakesPick): the click will start a sketch
      // on it, not select the face.
      const ghost = pickGhostPlane(event);
      // Shift over a held face set's body shows the face the click will add.
      // A command taking only some faces shows the one its click would take,
      // drawn through the host by the hover's x-ray pass.
      const solid =
        addsToSelection(event) && faceSetPickBodyIdRef.current
          ? (shiftPickStack(event)[0] ?? null)
          : (acceptedFacesUnder(event)?.[0] ?? pick(event));
      if (ghost && ghostPlaneTakesPick(ghost.distance, solid)) {
        if (planePickerRigRef.current?.setHover(ghost.plane)) requestRender();
        applyHover(null);
        renderer.domElement.style.cursor = 'pointer';
        updateMeasurePreview(event);
        return;
      }
      if (planePickerRigRef.current?.setHover(null)) requestRender();
      // `applyHover` owns the cursor here, including clearing it over empty
      // space, now that it no longer skips a write on a stale cache. A change
      // of target waits out the dwell first; while it waits, the same event
      // is re-queued so a pointer that has stopped moving still settles. The
      // frames it waits through show nothing new, so they ask for no draw;
      // the commit that ends the wait asks for its own through the selection.
      const verdict = hoverDwellRef.current.propose(solid, performance.now());
      if (verdict.commit) {
        applyHover(verdict.candidate);
      } else if (verdict.pending) {
        pendingHoverEvent = event;
        requestHoverFrame();
      }
      updateMeasurePreview(event);
    }

    /**
     * Shows what the next click would measure, beside the pointer.
     *
     * The candidate comes from the same `pickAll` + depth cycle the click uses,
     * so the preview cannot name one thing while the click takes another —
     * but the returned cycle is DISCARDED rather than stored. `cycleDepthPick`
     * treats a second call within a few pixels as a request for the next
     * candidate down, so remembering it here would make hovering and then
     * clicking the same spot select the second thing in the stack. Depth
     * cycling belongs to clicks.
     */
    function updateMeasurePreview(event: PointerEvent) {
      const preview = onMeasurePreviewRef.current;
      if (!preview && onPointPickRef.current) {
        // M10: a point pick shows the glyph its click will take, no chip.
        hud.hide(measurePreviewChip);
        const candidate = cycleDepthPick(
          picker.pickAll(event),
          depthCycle,
          event.clientX,
          event.clientY
        ).candidate;
        const snapped = candidate ? resolveMeasureSnap(event, candidate) : null;
        if (snapped) showSnapGlyph(snapped);
        else hud.hide(snapGlyph);
        return;
      }
      if (!preview) {
        hud.hide(measurePreviewChip);
        hud.hide(snapGlyph);
        return;
      }
      const stack = picker.pickAll(event);
      const wouldPick = cycleDepthPick(
        stack,
        depthCycle,
        event.clientX,
        event.clientY
      ).candidate;
      const selection = wouldPick?.selection;
      if (!selection) {
        hud.hide(measurePreviewChip);
        hud.hide(snapGlyph);
        return;
      }
      const snapped = resolveMeasureSnap(event, wouldPick);
      if (snapped) {
        showSnapGlyph(snapped);
      } else {
        hud.hide(snapGlyph);
      }
      const label = preview(
        selection,
        // The snapped position when there is one, so the preview reports the
        // number the click will actually record rather than the one under the
        // raw cursor.
        snapped?.candidate.point ?? {
          x: wouldPick.hit.point.x,
          y: wouldPick.hit.point.y,
          z: wouldPick.hit.point.z
        },
        snapped
          ? {
              kind: snapped.candidate.kind,
              ...(snapped.candidate.source
                ? { source: snapped.candidate.source }
                : {})
            }
          : undefined
      );
      if (!label) {
        hud.hide(measurePreviewChip);
        return;
      }
      setElementText(measurePreviewChip, label);
      hud.showAtPointer(measurePreviewChip, event, 16, -28);
    }

    /**
     * Projects a world direction at a world point into screen space: the unit
     * screen direction a drag should follow and how many pixels one world
     * unit spans. Falls back to screen-vertical when the direction is nearly
     * head-on (same recipe as the box face drag).
     */
    function screenDirectionFor(
      point: THREE.Vector3,
      direction: THREE.Vector3
    ): ScreenDragAxis {
      const rect = renderer.domElement.getBoundingClientRect();
      return screenDragAxis(
        point,
        direction,
        context.activeCamera,
        rect,
        headOnPixelsPerUnit(context.activeCamera, point, rect.height)
      );
    }

    /**
     * Brings every follower arrow of a multi-region extrude to the armed
     * region rig's value and warning, at its own screen-constant scale.
     * Returns true while one is still easing.
     */
    function stepRegionFollowers(dtMs: number): boolean {
      const followers = regionFollowerRigsRef.current;
      const leader =
        regionRigRef.current && regionRigRef.current === offsetRigRef.current
          ? regionRigRef.current
          : null;
      if (!leader && followers.length === 0) {
        if (E2E_CANVAS_HOOKS_ENABLED) {
          delete renderer.domElement.dataset.e2eRegionHandles;
        }
        return false;
      }
      const value = leader?.value() ?? 0;
      const warned = leader?.group.userData.previewWarning === true;
      let animating = false;
      for (const follower of followers) {
        const rigScale =
          moveGizmoWorldScale(worldPerPixelAt(follower.group.position)) * 0.55;
        if (follower.step?.(dtMs)) {
          animating = true;
        }
        follower.group.scale.setScalar(rigScale);
        follower.group.userData.gizmoScale = rigScale;
        follower.orient?.(context.activeCamera);
        if ((follower.group.userData.previewWarning === true) !== warned) {
          follower.setWarning?.(warned);
        }
        follower.setValue(value);
      }
      if (E2E_CANVAS_HOOKS_ENABLED) {
        // Every arrow's grab point, the armed rig's first, in the same
        // recipe the single-handle hook uses.
        const handles = (leader ? [leader, ...followers] : followers).flatMap(
          (rig) => {
            const scale =
              (rig.group.userData.gizmoScale as number | undefined) ?? 1;
            const hit = projectToScreen(
              rig.group.position
                .clone()
                .addScaledVector(rig.direction, -0.4 * scale),
              context.activeCamera,
              canvasWidth(),
              canvasHeight()
            );
            if (!hit) {
              return [];
            }
            const axis = screenDirectionFor(rig.group.position, rig.direction);
            return [
              {
                x: hit.x,
                y: hit.y,
                dx: axis.directionX,
                dy: axis.directionY,
                pixelsPerUnit: axis.pixelsPerUnit,
                value: rig.value()
              }
            ];
          }
        );
        renderer.domElement.dataset.e2eRegionHandles = JSON.stringify(handles);
      }
      return animating;
    }

    /** What the chip showed when last placed; see `updateOffsetChip`. */
    let chipLayoutKey: string | null = null;
    /** The move that keeps the chip out from under a floating or left panel. */
    let chipDodge = { dx: 0, dy: 0 };
    /**
     * The right lane's inner edge, in canvas pixels: the leftmost of the
     * command card, the inspector and every model panel drawn on the right
     * (not the left dock, nor a window floating over the model). Null when
     * nothing is drawn there. `withRail` counts the viewer's instrument rail
     * too, which is all that is left of the lane once a narrow window has
     * folded the panels away, and a sketch's relations beside it.
     */
    function rightLaneLeft(withRail = false): number | null {
      const canvasRect = renderer.domElement.getBoundingClientRect();
      const laneEdges = [
        ...(renderer.domElement
          .closest('.viewer-area')
          ?.querySelectorAll<HTMLElement>(
            `.stage-right > *, ${RIGHT_LANE_MODEL_PANELS}${
              withRail ? ', .instrument-rail, .sketch-relations' : ''
            }`
          ) ?? [])
      ]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0)
        .map((rect) => rect.left);
      // The compact workspace's sheet held landscape (U12) stands at the
      // stage's right, over the canvas, outside the viewer: a value chip
      // placed under it (a push/pull's) could be neither read nor tapped.
      const sideSheet = compactSideSheetRect(renderer.domElement);
      if (sideSheet) laneEdges.push(sideSheet.left);
      return laneEdges.length > 0
        ? Math.min(...laneEdges) - canvasRect.left
        : null;
    }

    /**
     * The top of the stage's bottom lane (the guidance line and the search
     * bar, a running command's bar, and file activity), from the canvas's top.
     * Null when nothing is drawn there.
     */
    function bottomLaneTop(): number | null {
      const lanes = [
        ...(renderer.domElement
          .closest('.workspace')
          ?.querySelectorAll<HTMLElement>(
            '.command-bar-lane, .activity-lane > *'
          ) ?? [])
      ]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      return lanes.length > 0
        ? Math.min(...lanes.map((rect) => rect.top)) -
            renderer.domElement.getBoundingClientRect().top
        : null;
    }

    /** Whether the arrow's chip places the open keypad (see the prop). */
    function offsetOwnsKeypad() {
      const owner = keypadAnchorOwnerRef.current;
      return owner === undefined || owner === 'offset';
    }
    /** The edge value pill's last shown size; see `updateOffsetChip`. */
    const edgeLabelSize = { width: 64, height: 20 };
    /** What `onOffsetTotalOffered` last heard; undefined before the first. */
    let reportedOffsetTotal: boolean | null | undefined;
    function updateOffsetChip() {
      const chip = offsetChipRef.current;
      if (!chip) {
        return;
      }
      // Either rig answers the same two questions; only the label differs.
      // In a multi-region extrude the chip rides the arrow last grabbed.
      const regionChipRig =
        offsetRigRef.current && offsetRigRef.current === regionRigRef.current
          ? regionChipRigRef.current
          : null;
      const rig =
        cylinderRadiusRigRef.current ??
        regionChipRig ??
        offsetRigRef.current ??
        edgeRigRef.current;
      // The prompt names the modes this face's tag offers: Total only once
      // a span is known to switch to, as the tag gains its caret.
      const offsetTotalOffered =
        rig !== null &&
        rig === offsetRigRef.current &&
        rig.kind === 'offset-face' &&
        regionChipRig === null
          ? (offsetHandleRef.current?.totalBaseline ??
              offsetExtentRef.current) != null
          : null;
      if (offsetTotalOffered !== reportedOffsetTotal) {
        reportedOffsetTotal = offsetTotalOffered;
        onOffsetTotalOfferedRef.current?.(offsetTotalOffered);
      }
      let anchor: THREE.Vector3 | null = null;
      let text = '';
      if (rig) {
        const scale =
          (rig.group.userData.gizmoScale as number | undefined) ?? 1;
        anchor = rig.chipAnchor(scale);
        const rawValue =
          rig === offsetRigRef.current && !offsetDragActiveRef.current
            ? (offsetHandleRef.current?.inputValue ?? rig.value())
            : rig.value();
        const value = Math.round(rawValue * 100) / 100;
        if (rig.kind === 'cylinder-radius') {
          const mode = cylinderDimensionModeRef.current;
          const displayValue = mode === 'diameter' ? rawValue * 2 : rawValue;
          text = `${mode === 'diameter' ? 'Ø' : 'R'} ${formatNumber(displayValue * shownScaleRef.current)} ${shownLabelRef.current}`;
        } else if (rig.kind === 'edge-radius') {
          // Named as the keypad it opens names it.
          const prefix =
            edgeHandleOpRef.current === 'fillet' ? 'Radius' : 'Distance';
          const shownValue =
            shownScaleRef.current === 1
              ? value
              : roundShownLength(rawValue * shownScaleRef.current);
          text = `${prefix} ${shownValue} ${shownLabelRef.current}`;
        } else {
          // "Total" reads the whole span this face sets: a primitive's own
          // height when it has one, else the span to the flat face opposite it.
          const totalBaseline = offsetHandleRef.current?.totalBaseline;
          const totalSense = offsetHandleRef.current?.totalSense ?? 1;
          const spanShown = totalBaseline ?? offsetExtentRef.current;
          text = offsetChipText({
            rawValue: rawValue * shownScaleRef.current,
            mode: offsetChipModeRef.current,
            span:
              spanShown === null || spanShown === undefined
                ? spanShown
                : spanShown * shownScaleRef.current,
            sense: totalSense,
            units: shownLabelRef.current,
            precise: shownScaleRef.current !== 1
          });
          if (offsetPreviewInvalidRef.current) {
            text = `⚠ ${text}`;
            const limit = offsetPreviewLimitRef.current;
            if (limit !== null && limit !== undefined) {
              text = `${text} · ${offsetLimitChipText({
                limit: limit * shownScaleRef.current,
                wallContact: offsetWallContactRef.current,
                mode: offsetChipModeRef.current,
                span:
                  spanShown === null || spanShown === undefined
                    ? spanShown
                    : spanShown * shownScaleRef.current,
                sense: totalSense,
                units: shownLabelRef.current,
                precise: shownScaleRef.current !== 1,
                // The limit reads as the keypad's refusal says it.
                scale: shownScaleRef.current
              })}`;
            }
          }
        }
      }
      if (!anchor) {
        chipLayoutKey = null;
        if (!chip.hidden) chip.hidden = true;
        if (!radiusLabelChip.hidden) radiusLabelChip.hidden = true;
        if (offsetOwnsKeypad()) keypadAnchorRef.current?.(null);
        if (E2E_CANVAS_HOOKS_ENABLED) {
          delete renderer.domElement.dataset.e2eHandleX;
          delete renderer.domElement.dataset.e2eHandleY;
          delete renderer.domElement.dataset.e2eHandleDx;
          delete renderer.domElement.dataset.e2eHandleDy;
          delete renderer.domElement.dataset.e2eHandlePixelsPerUnit;
          delete renderer.domElement.dataset.e2eOffsetChangeVisible;
          delete renderer.domElement.dataset.e2eChipAnchorX;
          delete renderer.domElement.dataset.e2eChipAnchorY;
          delete renderer.domElement.dataset.e2eChipAnchorWorldX;
          delete renderer.domElement.dataset.e2eChipAnchorWorldY;
          delete renderer.domElement.dataset.e2eChipAnchorWorldZ;
          delete renderer.domElement.dataset.e2eChipAnchorRig;
          delete renderer.domElement.dataset.e2eChipPinX;
          delete renderer.domElement.dataset.e2eChipPinY;
        }
        return;
      }
      // Layout reads come before this function's writes. A read after a
      // write forces a synchronous layout of the whole workspace, and a
      // dragged chip used to force several every frame. The pills' widths
      // are therefore the last frame's; a frame that changes what they show
      // renders once more, so the next one measures and places them again.
      const chipWidth = chip.offsetWidth;
      const chipHeight = chip.offsetHeight;
      const labelWidth = radiusLabelChip.offsetWidth;
      const pairWidth = edgeChipPair.offsetWidth;
      const pairHeight = edgeChipPair.offsetHeight;
      // The tool drawers and rails a dragged edge label keeps clear of, read
      // here with the other sizes before anything is written this frame.
      const drawerRects =
        edgeDragActiveRef.current && edgeRigRef.current
          ? [
              ...((
                renderer.domElement.closest('.workspace') ??
                renderer.domElement.closest('.viewer-area')
              )?.querySelectorAll<HTMLElement>(EDGE_LABEL_OBSTACLES) ?? [])
            ]
              .map((element) => element.getBoundingClientRect())
              .filter((rect) => rect.width > 0 && rect.height > 0)
          : [];
      const laneLeft = rightLaneLeft(true);
      // Above the bottom lane, where a command's bar stands (the in-place
      // Extrude's, under the region arrow it extrudes): a chip held there
      // sat under the bar and could not be tapped.
      const footTop = bottomLaneTop();
      const footLimit = (element: HTMLElement) =>
        footTop === null
          ? Infinity
          : footTop - COMMAND_CHIP_MARGIN_PX - element.offsetHeight / 2;
      const chipFloor = footLimit(chip);
      const labelFloor = footLimit(radiusLabelChip);
      // Every other panel over the stage — a floating window, the left dock —
      // the value chip and its tag come out from under as one, measured
      // where they showed last frame less the move made then.
      const stageRect = renderer.domElement.getBoundingClientRect();
      const otherPanels = [
        ...(renderer.domElement
          .closest('.viewer-area')
          ?.querySelectorAll<HTMLElement>(HANDLE_CHIP_OBSTACLES) ?? [])
      ]
        .filter((element) => !element.closest('[inert]'))
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
        .filter(
          ({ element, rect }) =>
            !element.matches(RIGHT_LANE_MODEL_PANELS) ||
            rect.left < stageRect.left + stageRect.width / 2
        )
        .map(({ rect }) => rect)
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .concat(
          compactStageObstacleRects(renderer.domElement),
          compactFootSheetRect(renderer.domElement) ?? [],
          openCommandOptionsRects(renderer.domElement)
        );
      // The open Tools drawer hangs outside its column's box. Beside it the
      // stage can be too narrow for the pair on either side of its handle:
      // the handle is something to come out from over as well, so the pair
      // goes above it rather than onto it.
      const drawer = renderer.domElement
        .closest('.viewer-area')
        ?.querySelector('.command-flyout')
        ?.getBoundingClientRect();
      if (drawer?.width && chip.dataset.variant !== 'line') {
        otherPanels.push(drawer);
        const pin = projectToScreen(
          anchor,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        if (pin)
          otherPanels.push(
            new DOMRect(
              stageRect.left + pin.x - PIN_KEEP_OUT_PX.beside,
              stageRect.top + pin.y - PIN_KEEP_OUT_PX.above,
              PIN_KEEP_OUT_PX.beside * 2,
              PIN_KEEP_OUT_PX.above + PIN_KEEP_OUT_PX.below
            )
          );
      }
      const pills = [chip, radiusLabelChip]
        .filter((element) => !element.hidden)
        .map((element) => element.getBoundingClientRect());
      chipDodge = settledDodge(
        chipDodge,
        pills.length > 0 && otherPanels.length > 0
          ? chipPanelDodge(
              {
                left:
                  Math.min(...pills.map((rect) => rect.left)) - chipDodge.dx,
                right:
                  Math.max(...pills.map((rect) => rect.right)) - chipDodge.dx,
                top: Math.min(...pills.map((rect) => rect.top)) - chipDodge.dy,
                bottom:
                  Math.max(...pills.map((rect) => rect.bottom)) - chipDodge.dy
              },
              otherPanels,
              stageRect,
              laneLeft === null ? null : laneLeft + stageRect.left,
              renderer.domElement.ownerDocument
                .querySelector('.app-shell > .topbar')
                ?.getBoundingClientRect().bottom ?? null,
              // No lower than `place` lets a pill stand: a dodge below the
              // floor was clamped back, so the next frame measured the pair
              // from the wrong start and swung it above Objects and back
              // every frame.
              footTop === null
                ? null
                : stageRect.top + footTop - COMMAND_CHIP_MARGIN_PX
            )
          : { dx: 0, dy: 0 }
      );
      const place = (element: HTMLElement, x: number, y: number) =>
        hud.showAt(
          element,
          x + chipDodge.dx,
          Math.min(y + chipDodge.dy, element === chip ? chipFloor : labelFloor)
        );
      let screen = projectToScreen(
        anchor,
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );
      if (!screen) {
        chipLayoutKey = null;
        chip.hidden = true;
        radiusLabelChip.hidden = true;
        if (offsetOwnsKeypad()) keypadAnchorRef.current?.(null);
        if (E2E_CANVAS_HOOKS_ENABLED) {
          delete renderer.domElement.dataset.e2eChipAnchorX;
          delete renderer.domElement.dataset.e2eChipAnchorY;
          delete renderer.domElement.dataset.e2eChipAnchorWorldX;
          delete renderer.domElement.dataset.e2eChipAnchorWorldY;
          delete renderer.domElement.dataset.e2eChipAnchorWorldZ;
          delete renderer.domElement.dataset.e2eChipAnchorRig;
          delete renderer.domElement.dataset.e2eChipPinX;
          delete renderer.domElement.dataset.e2eChipPinY;
        }
        return;
      }
      // The cylinder label always hangs beside its pin, as the offset
      // label does when it has no line to ride. It used to ride the radius
      // line once that was 150 px on screen and fall back beside the pin
      // below it, so a hole growing under the hand swapped between dark
      // chips over the handle and white tags laid along the bore mid-drag.
      // One layout, placed clear of the pin, keeps the grab target bare.
      // The edge arrow's label hangs beside it the same way: centred on the
      // arrow it covered the very thing the hand was reaching for.
      const dimensionChipBesidePin =
        rig?.kind === 'cylinder-radius' || rig?.kind === 'edge-radius';
      if (rig?.kind === 'cylinder-radius') {
        rig.setSpanMode?.(cylinderDimensionModeRef.current);
      }
      // Face and region-extrude controls keep one horizontal layout throughout
      // gesture. Switching onto a long projected line rotated the value
      // vertically and changed both its colour and position under the hand.
      let lineAngle: number | null = null;
      const line =
        rig &&
        !dimensionChipBesidePin &&
        rig.kind !== 'offset-face' &&
        rig.kind !== 'edge-radius'
          ? (rig.chipLine?.() ?? null)
          : null;
      if (line) {
        const start = projectToScreen(
          line.start,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const end = projectToScreen(
          line.end,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        if (start && end) {
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          if (Math.hypot(dx, dy) >= LINE_LABEL_MIN_PX) {
            lineAngle = Math.atan2(dy, dx);
            // Text reads left to right: flip a line that runs leftward.
            if (lineAngle > Math.PI / 2) {
              lineAngle -= Math.PI;
            } else if (lineAngle < -Math.PI / 2) {
              lineAngle += Math.PI;
            }
          }
        }
      }
      // While the hand is on the edge arrow its value rides the leader
      // instead, tilted to read along it, with the Fillet/Chamfer tag out of
      // the way. It sits just past the arrow's outer head, in line with the
      // leader, so it neither covers the grab target nor swaps between
      // places as the blend grows on screen. At rest there is no leader to
      // read along, and the upright pair beside the arrow keeps the switch
      // and the keypad (which opens in place of the value) where they were.
      let edgeLabelLine: {
        pinX: number;
        pinY: number;
        alongX: number;
        alongY: number;
        /** Where the tilted pill stands (`edgeLabelPlacement`). */
        x: number;
        y: number;
      } | null = null;
      if (rig?.kind === 'edge-radius' && edgeDragActiveRef.current) {
        const edgeLine = rig.chipLine?.() ?? null;
        const pin = projectToScreen(
          rig.group.position,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const tip =
          edgeLine &&
          projectToScreen(
            edgeLine.end,
            context.activeCamera,
            canvasWidth(),
            canvasHeight()
          );
        if (pin && tip) {
          const dx = tip.x - pin.x;
          const dy = tip.y - pin.y;
          const reach = Math.hypot(dx, dy);
          // Seen head-on the arrow has no direction to read along; the
          // label then hangs beside it as before.
          // The pill's size as last measured shown: a frame that just
          // revealed it measures 0×0, and laid out at no length it reached
          // back over the arrow.
          if (chipWidth > 0) {
            edgeLabelSize.width = chipWidth;
            edgeLabelSize.height = chipHeight;
          }
          // Out past the arrow along the leader, or back along it where that
          // has no room. Where neither side has room (a corner, a panel
          // across the arrow) it stays upright beside the arrow, where the
          // pair's own dodges and clamps keep it readable: a tilted pill
          // held into the stage there left the leader, or slid under a rail.
          const placed =
            reach >= EDGE_LABEL_MIN_AXIS_PX
              ? edgeLabelPlacement({
                  pin,
                  along: { x: dx / reach, y: dy / reach },
                  reach,
                  size: edgeLabelSize,
                  gap: LINE_LABEL_GAP_PX,
                  margin: CHIP_LANE_MARGIN_PX,
                  right: (laneLeft ?? stageRect.width) - CHIP_LANE_MARGIN_PX,
                  bottom:
                    (footTop ?? stageRect.height) - COMMAND_CHIP_MARGIN_PX,
                  obstacles: [...otherPanels, ...drawerRects].map((panel) => ({
                    left: panel.left - stageRect.left,
                    top: panel.top - stageRect.top,
                    right: panel.right - stageRect.left,
                    bottom: panel.bottom - stageRect.top
                  }))
                })
              : null;
          if (placed) {
            edgeLabelLine = {
              pinX: pin.x,
              pinY: pin.y,
              alongX: dx / reach,
              alongY: dy / reach,
              x: placed.x,
              y: placed.y
            };
            lineAngle = Math.atan2(dy, dx);
            if (lineAngle > Math.PI / 2) {
              lineAngle -= Math.PI;
            } else if (lineAngle < -Math.PI / 2) {
              lineAngle += Math.PI;
            }
          }
        }
      }
      // Where the pin itself projects, when the label hangs beside it.
      let pinScreenAt: { x: number; y: number } | null = null;
      if (
        rig &&
        lineAngle === null &&
        (rig.kind === 'offset-face' || dimensionChipBesidePin)
      ) {
        // The chip hangs beside the pin, perpendicular to the drag axis on
        // screen and always to the right, at a fixed pixel gap: it stays
        // clear of both arrow heads however the face is foreshortened.
        const axis = screenDirectionFor(rig.group.position, rig.direction);
        let sideX = -axis.directionY;
        let sideY = axis.directionX;
        if (sideX < 0 || (sideX === 0 && sideY > 0)) {
          sideX = -sideX;
          sideY = -sideY;
        }
        const pinScreen = screen;
        pinScreenAt = pinScreen;
        screen = {
          ...screen,
          x: screen.x + sideX * PIN_CHIP_GAP_PX,
          y: screen.y + sideY * PIN_CHIP_GAP_PX
        };
        // The right lane's first panel (the command card, the inspector, or
        // the model drawer alone) shares the lane's left edge with whatever
        // is under it.
        // Not where the lane spans a phone's stage: there no side of the
        // pin is clear of it, and the clamp put the chip off the left edge.
        if (
          laneLeft !== null &&
          laneLeavesRoom(laneLeft, CHIP_LANE_CLEARANCE_PX)
        ) {
          const inspectorLeft = laneLeft;
          // A cap or region anchor can project underneath its floating
          // editor. Rather than clamp the chip back onto the pin, swap it to
          // the pin's other side; only if that is under the editor too does
          // it clamp, so exact entry remains reachable.
          if (screen.x > inspectorLeft - CHIP_LANE_CLEARANCE_PX) {
            screen = {
              x: pinScreen.x - sideX * PIN_CHIP_GAP_PX,
              y: pinScreen.y - sideY * PIN_CHIP_GAP_PX
            };
          }
          screen = {
            ...screen,
            x: Math.min(screen.x, inspectorLeft - CHIP_LANE_CLEARANCE_PX)
          };
        }
      }
      if (e2eCanvasHooksEnabled && rig) {
        renderer.domElement.dataset.e2eChipAnchorX = String(screen.x);
        renderer.domElement.dataset.e2eChipAnchorY = String(screen.y);
        renderer.domElement.dataset.e2eChipAnchorWorldX = String(anchor.x);
        renderer.domElement.dataset.e2eChipAnchorWorldY = String(anchor.y);
        renderer.domElement.dataset.e2eChipAnchorWorldZ = String(anchor.z);
        renderer.domElement.dataset.e2eChipAnchorRig = rig.kind;
        // Where the pin the label hangs beside projects (the arrow's foot),
        // as distinct from `e2eHandle*`, a grab point on the arrow's shaft.
        if (pinScreenAt) {
          renderer.domElement.dataset.e2eChipPinX = String(pinScreenAt.x);
          renderer.domElement.dataset.e2eChipPinY = String(pinScreenAt.y);
        } else {
          delete renderer.domElement.dataset.e2eChipPinX;
          delete renderer.domElement.dataset.e2eChipPinY;
        }
      }
      if (e2eCanvasHooksEnabled && rig?.kind === 'cylinder-radius') {
        const scale =
          (rig.group.userData.gizmoScale as number | undefined) ?? 1;
        const hitCenter = rig.group.position
          .clone()
          .addScaledVector(rig.direction, 0.4 * scale);
        const hitScreen = projectToScreen(
          hitCenter,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const dragDirection = screenDirectionFor(
          rig.group.position,
          rig.direction
        );
        if (hitScreen) {
          renderer.domElement.dataset.e2eHandleX = String(hitScreen.x);
          renderer.domElement.dataset.e2eHandleY = String(hitScreen.y);
          renderer.domElement.dataset.e2eHandleDx = String(
            dragDirection.directionX
          );
          renderer.domElement.dataset.e2eHandleDy = String(
            dragDirection.directionY
          );
          renderer.domElement.dataset.e2eHandlePixelsPerUnit = String(
            dragDirection.pixelsPerUnit
          );
        }
      } else if (e2eCanvasHooksEnabled && rig?.kind === 'offset-face') {
        const scale =
          (rig.group.userData.gizmoScale as number | undefined) ?? 1;
        // On the shaft just below the grip, well inside the glyph's grab
        // disc; anything past the arrow tip misses it.
        const hitCenter = rig.group.position
          .clone()
          .addScaledVector(rig.direction, -0.4 * scale);
        const hitScreen = projectToScreen(
          hitCenter,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const dragDirection = screenDirectionFor(
          rig.group.position,
          rig.direction
        );
        if (hitScreen) {
          renderer.domElement.dataset.e2eHandleX = String(hitScreen.x);
          renderer.domElement.dataset.e2eHandleY = String(hitScreen.y);
          renderer.domElement.dataset.e2eHandleDx = String(
            dragDirection.directionX
          );
          renderer.domElement.dataset.e2eHandleDy = String(
            dragDirection.directionY
          );
          renderer.domElement.dataset.e2eHandlePixelsPerUnit = String(
            dragDirection.pixelsPerUnit
          );
        }
        renderer.domElement.dataset.e2eOffsetChangeVisible = String(
          rig.worldGroup.getObjectByName('offset-change-arrow')?.visible ===
            true
        );
      } else if (e2eCanvasHooksEnabled && rig?.kind === 'edge-radius') {
        // The glyph lies flat in the screen round its centre.
        const hitScreen = projectToScreen(
          rig.group.position,
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const dragDirection = screenDirectionFor(
          rig.group.position,
          rig.direction
        );
        if (hitScreen) {
          renderer.domElement.dataset.e2eHandleX = String(hitScreen.x);
          renderer.domElement.dataset.e2eHandleY = String(hitScreen.y);
          renderer.domElement.dataset.e2eHandleDx = String(
            dragDirection.directionX
          );
          renderer.domElement.dataset.e2eHandleDy = String(
            dragDirection.directionY
          );
          renderer.domElement.dataset.e2eHandlePixelsPerUnit = String(
            dragDirection.pixelsPerUnit *
              (edgeRigBuiltRef.current?.placement.reach ?? 1)
          );
        }
      }
      if (rig?.kind === 'cylinder-radius') {
        // Drawing-annotation typography: the units render small after the
        // number, so the chip reads "R 35ₘₘ" rather than uniform text.
        const mode = cylinderDimensionModeRef.current;
        const displayValue =
          mode === 'diameter' ? rig.value() * 2 : rig.value();
        setElementText(dimensionPrefix, mode === 'diameter' ? 'Ø' : 'R');
        dimensionPrefix.setAttribute(
          'aria-label',
          mode === 'diameter'
            ? 'Switch to radius entry'
            : 'Switch to diameter entry'
        );
        const valueText = ` ${formatNumber(displayValue * shownScaleRef.current)}\u00a0`;
        const [shownValue, shownUnits] = offsetEntry.childNodes;
        if (
          offsetEntry.childNodes.length === 2 &&
          shownValue?.nodeType === Node.TEXT_NODE &&
          shownUnits?.nodeName === 'SMALL'
        ) {
          // Update in place: replacing nodes every frame restyles the
          // workspace through its :has() rules (see setElementText).
          if ((shownValue as Text).data !== valueText)
            (shownValue as Text).data = valueText;
          setElementText(shownUnits as Element, shownLabelRef.current);
        } else {
          const units = document.createElement('small');
          units.textContent = shownLabelRef.current;
          offsetEntry.replaceChildren(valueText, units);
        }
        nameCommandChip(
          offsetEntry,
          `${mode === 'diameter' ? 'Diameter' : 'Radius'} ${formatNumber(displayValue * shownScaleRef.current)} ${shownLabelRef.current}`
        );
        // Only when the layout changes: re-inserting a focused button on
        // every frame would drop its focus.
        if (
          chip.firstChild !== dimensionPrefix ||
          chip.lastChild !== offsetEntry ||
          chip.childNodes.length !== 2
        )
          chip.replaceChildren(dimensionPrefix, offsetEntry);
      } else {
        renderChipText(offsetEntry, text);
        nameCommandChip(offsetEntry, spokenChipText(text));
        if (chip.firstChild !== offsetEntry || chip.childNodes.length !== 1)
          chip.replaceChildren(offsetEntry);
      }
      chip.dataset.variant =
        lineAngle !== null
          ? 'line'
          : rig?.kind === 'offset-face' || dimensionChipBesidePin
            ? 'pin'
            : 'default';
      // The fillet/chamfer value is a light tag beside its glyph at rest as
      // well as on the line, so the number reads as the same label throughout.
      const chipRig = rig?.kind ?? '';
      if (chip.dataset.rig !== chipRig) chip.dataset.rig = chipRig;
      const pairedEdge =
        rig?.kind === 'edge-radius' &&
        !edgeHandleRef.current?.label &&
        lineAngle === null;
      edgeChipPair.toggleAttribute('data-paired', pairedEdge);
      // A chip at its starting value, with no hand on it, is a tap target
      // for exact entry and nothing more: it recedes until something moves.
      const engaged =
        offsetDragActiveRef.current ||
        cylinderRadiusDragActiveRef.current ||
        edgeDragActiveRef.current ||
        (rig !== null &&
          rig.kind !== 'cylinder-radius' &&
          Math.abs(rig.value()) > 1e-9);
      chip.dataset.engaged = String(engaged);
      // Any armed rig can hold a refused value: the flag is the operation's
      // failed phase, whichever handle is driving it.
      const offsetWarning = offsetPreviewInvalidRef.current;
      // A refused value outranks a deferred one: both are true while a slow
      // gesture drifts out of range, and the refusal is the actionable half.
      chip.dataset.state = offsetWarning
        ? 'warning'
        : previewDeferredRef.current
          ? 'deferred'
          : 'ready';
      chip.title = previewDeferredRef.current
        ? 'Preview is catching up — the shape follows as fast as the kernel can rebuild it.'
        : '';
      chip.setAttribute(
        'aria-busy',
        String(previewDeferredRef.current && !offsetWarning)
      );
      chip.setAttribute('aria-invalid', String(offsetWarning));
      // What the tag beside the value says, when there is a line to name:
      // the radius line's Diameter/Radius, or the offset line's Total/Offset
      // switch (only a switch when a span is known to switch to; otherwise
      // it still names Offset). A sketch region's arrow shares the face rig
      // but reads only the signed distance, so it names no mode.
      const offsetSpan =
        offsetHandleRef.current?.totalBaseline ?? offsetExtentRef.current;
      const faceOffsetTag =
        rig?.kind === 'offset-face' &&
        !(offsetRigRef.current && offsetRigRef.current === regionRigRef.current)
          ? offsetChipTag(
              offsetChipModeRef.current,
              offsetSpan !== null && offsetSpan !== undefined
            )
          : null;
      let tagText: string | null = null;
      if (rig?.kind === 'cylinder-radius') {
        tagText =
          cylinderDimensionModeRef.current === 'diameter'
            ? 'Diameter'
            : 'Radius';
      } else if (faceOffsetTag && lineAngle !== null) {
        tagText = faceOffsetTag.text;
      }
      // The tag decides what a typed number means, so it says so on hover
      // rather than flipping between Total and Offset unexplained.
      const tagTitle = faceOffsetTag?.title ?? '';
      if (radiusLabelChip.title !== tagTitle) radiusLabelChip.title = tagTitle;
      if (lineAngle !== null) {
        // Both pills ride the line, rotated to read along it: the tag first,
        // then the value, each pushed half its own width out from the anchor
        // so they sit end to end with a little air between.
        const degrees = (lineAngle * 180) / Math.PI;
        chip.style.setProperty('--chip-rotate', `${degrees}deg`);
        radiusLabelChip.style.setProperty('--chip-rotate', `${degrees}deg`);
        radiusLabelChip.dataset.variant = 'line';
        const alongX = Math.cos(lineAngle);
        const alongY = Math.sin(lineAngle);
        const half = LINE_LABEL_GAP_PX / 2;
        const valueReach = chipWidth / 2 + half;
        if (edgeLabelLine) {
          // Shown directly, not through `place`: the panel dodge was measured
          // on last frame's layout (the upright pair, at the drag's start),
          // and the placement already keeps the pill out from under panels.
          const { pinX, pinY, alongX: outX, alongY: outY } = edgeLabelLine;
          hud.showAt(chip, edgeLabelLine.x, edgeLabelLine.y);
          // Exact entry opens where it always has, beside the arrow on its
          // right, clear of the right lane: laid out from the tilted pill it
          // could open under a tool drawer or the command bar.
          let sideX = -outY;
          let sideY = outX;
          if (sideX < 0 || (sideX === 0 && sideY > 0)) {
            sideX = -sideX;
            sideY = -sideY;
          }
          screen = {
            x: pinX + sideX * PIN_CHIP_GAP_PX,
            y: pinY + sideY * PIN_CHIP_GAP_PX
          };
          if (
            laneLeft !== null &&
            screen.x > laneLeft - CHIP_LANE_CLEARANCE_PX
          ) {
            screen = {
              x: pinX - sideX * PIN_CHIP_GAP_PX,
              y: pinY - sideY * PIN_CHIP_GAP_PX
            };
          }
          if (laneLeft !== null) {
            screen = {
              ...screen,
              x: Math.min(screen.x, laneLeft - CHIP_LANE_CLEARANCE_PX)
            };
          }
        } else {
          place(
            chip,
            screen.x + alongX * valueReach,
            screen.y + alongY * valueReach
          );
        }
        if (tagText !== null) {
          setElementText(radiusLabelChip, tagText);
          const tagReach = labelWidth / 2 + half;
          place(
            radiusLabelChip,
            screen.x - alongX * tagReach,
            screen.y - alongY * tagReach
          );
        } else {
          radiusLabelChip.hidden = true;
        }
      } else {
        chip.style.removeProperty('--chip-rotate');
        radiusLabelChip.style.removeProperty('--chip-rotate');
        delete radiusLabelChip.dataset.variant;
        // An edge's chip stays clear of the right lane too (the pin variants
        // dodge it above): past the dock and the inspector the lane reaches
        // well into the stage, and a value under it cannot be tapped.
        place(
          chip,
          chip.dataset.variant === 'default'
            ? edgeChipCenterX(screen.x, laneLeft, chipWidth)
            : screen.x,
          screen.y
        );
        const edgeTag =
          rig?.kind === 'edge-radius' && !edgeHandleRef.current?.label
            ? edgeHandleOpRef.current === 'fillet'
              ? 'Fillet ▾'
              : 'Chamfer ▾'
            : null;
        if (
          rig?.kind === 'cylinder-radius' ||
          edgeTag !== null ||
          faceOffsetTag !== null
        ) {
          // Beside the pin the tag stays reachable — the Total/Offset or
          // Fillet/Chamfer switch, or the Diameter/Radius name that also
          // opens exact entry — flush against the value chip's left edge.
          setElementText(
            radiusLabelChip,
            rig?.kind === 'cylinder-radius'
              ? (tagText ?? '')
              : edgeTag !== null
                ? edgeTag
                : (faceOffsetTag?.text ?? '')
          );
          if (pinScreenAt) {
            // The pair reads tag then value and stays clear of the pin: on
            // the pin's right it starts just past the pin, on its left it
            // ends there. Centred on the anchor instead, the tag reached
            // back over the pin whenever the axis pointed at the camera.
            const clearance = PIN_CHIP_GAP_PX / 2;
            const tagWidth = labelWidth;
            const valueWidth = chipWidth;
            const width = pairedEdge ? pairWidth : tagWidth + 2 + valueWidth;
            // The whole pair keeps out from under the right lane (the anchor
            // dodge above only reserves a centred value's width): one that
            // would reach it goes to the pin's other side, and clamps only
            // when that side is under the lane too.
            // At a phone width the lane spans the stage, and the lane rule
            // put the face pair off the stage's left edge: the lane counts
            // only while it leaves room, and the pair stays on the stage.
            const limit = Math.min(
              stageRect.width - 8,
              laneLeft !== null && laneLeavesRoom(laneLeft, width)
                ? laneLeft - 8
                : Number.POSITIVE_INFINITY
            );
            const start = pinChipPairStart({
              anchorX: screen.x,
              pinX: pinScreenAt.x,
              width,
              clearance,
              laneLeft,
              stageWidth: stageRect.width
            });
            if (pairedEdge) {
              // Clamp and dodge the whole group. Flex owns the gap, including
              // the first frame after the value gains or loses a digit.
              const x = Math.max(
                8,
                Math.min(start + chipDodge.dx, limit - width)
              );
              const y = Math.min(
                screen.y + chipDodge.dy,
                footTop === null
                  ? Infinity
                  : footTop - COMMAND_CHIP_MARGIN_PX - pairHeight / 2
              );
              hud.showAt(edgeChipPair, x, y);
              chip.hidden = false;
              radiusLabelChip.hidden = false;
              screen = { x: x + width - valueWidth / 2, y };
            } else {
              // The dodge was measured on last frame's pills; after a resize
              // the pair's start moves under it. The pair, dodged, stays on
              // the stage, and the dodge kept is the move made, so the next
              // frame measures from where the pair really stands.
              const dodged = Math.max(
                EDGE_CHIP_MARGIN_PX,
                Math.min(
                  start + chipDodge.dx,
                  stageRect.width - EDGE_CHIP_MARGIN_PX - width
                )
              );
              chipDodge = { ...chipDodge, dx: dodged - start };
              place(chip, start + tagWidth + 2 + valueWidth / 2, screen.y);
              place(radiusLabelChip, start + tagWidth, screen.y);
            }
          } else {
            place(radiusLabelChip, screen.x - chipWidth / 2 - 2, screen.y);
          }
        } else {
          radiusLabelChip.hidden = true;
        }
      }
      const layoutKey = [
        chip.hidden,
        chip.textContent,
        chip.dataset.variant,
        radiusLabelChip.hidden,
        radiusLabelChip.textContent,
        pairWidth,
        // A new dodge places the chip again once it has moved.
        chipDodge.dx,
        chipDodge.dy
      ].join('|');
      if (layoutKey !== chipLayoutKey) requestRender();
      chipLayoutKey = layoutKey;
      if (offsetOwnsKeypad()) keypadAnchorRef.current?.(screen);
    }

    function positionDragHud(
      event: PointerEvent,
      value: number,
      axis: DirectEditAxis
    ) {
      const label = axisDimensionLabel(axis);
      // I03: in the display unit, as the dimension callout reads.
      setElementText(
        dragHud,
        `${label} ${
          shownScaleRef.current === 1
            ? Math.round(value * 100) / 100
            : roundShownLength(value * shownScaleRef.current)
        } ${shownLabelRef.current}`
      );
      hud.showAtPointer(dragHud, event, 14, -36);
    }

    function restoreFaceDrag() {
      if (!faceDrag) {
        return;
      }
      faceDrag.object.position.copy(faceDrag.initialPosition);
      faceDrag.object.scale.copy(faceDrag.initialScale);
      gestures.release(faceDrag.pointerId, 'grab');
      dragHud.hidden = true;
    }

    /** Sketch-local point under the cursor: entity snap, then grid snap. */
    function sketchPointAt(
      event: PointerEvent,
      targets: readonly SnapTarget[] = snapTargetsRef.current
    ): SketchPoint | null {
      const mode = sketchModeRef.current;
      if (!mode) {
        return null;
      }
      setRayFromEvent(event);
      const point = screenRayToPlanePoint(
        context.raycaster.ray.origin,
        context.raycaster.ray.direction,
        mode.basis
      );
      if (!point) {
        return null;
      }
      latestSketchPointerEvent = event;
      sketchPointerOnCanvas = true;
      if (freeValue(event)) {
        activeSketchSnap = null;
        activeSketchGuide = null;
        sketchSnapCycle = 0;
        hideSketchSnapMarker();
        latestSketchPoint = point;
        return point;
      }
      activeSketchGuide = null;
      if (mode.geometrySnapEnabled) {
        const tolerance =
          mode.snapTolerancePx *
          pointerSlack(event) *
          sketchWorldPerPixel(mode.basis.origin);
        const resolved = resolveSketchSnap(
          point,
          targets === snapTargetsRef.current
            ? [...targets, ...sketchGuideTargets(mode, point, tolerance)]
            : targets,
          tolerance,
          {
            lockedId: activeSketchSnap?.id,
            cycle: sketchSnapCycle
          }
        );
        if (resolved) {
          activeSketchSnap = resolved.target;
          activeSketchGuide =
            (resolved.target as SketchGuideTarget).guide ?? null;
          positionSketchSnapMarker(
            event,
            resolved.target.kind,
            resolved.target.label
          );
          latestSketchPoint = {
            x: resolved.target.x,
            y: resolved.target.y
          };
          return latestSketchPoint;
        }
      }
      activeSketchSnap = null;
      sketchSnapCycle = 0;
      hideSketchSnapMarker();
      if (mode.snapStep) {
        const snapped = snapSketchPoint(point, mode.snapStep);
        positionSketchSnapMarker(event, 'grid');
        latestSketchPoint = snapped;
        return snapped;
      }
      latestSketchPoint = point;
      return point;
    }

    /**
     * S08 guidelines and guidepoints offered beside the sketch's own snaps:
     * model points on the plane (and, while the view looks straight down
     * its normal, those behind or in front of it), line extensions near the
     * pointer, and the tangent points of circles and arcs from the end of
     * the line being drawn.
     */
    let activeSketchGuide: SketchGuideTarget['guide'] | null = null;
    let modelGuideCache: {
      bodies: unknown;
      points: ModelGuidepoint[];
    } | null = null;
    function modelGuidepoints(): ModelGuidepoint[] {
      const bodies = bodiesRef.current;
      if (modelGuideCache?.bodies === bodies) return modelGuideCache.points;
      const points: ModelGuidepoint[] = [];
      for (const body of bodies) {
        if (body.consumed || !body.topology) continue;
        for (const snap of snapsFromEdges(body.topology.edges, {
          kinds: ['endpoint', 'midpoint', 'center']
        })) {
          if (
            snap.kind === 'endpoint' ||
            snap.kind === 'midpoint' ||
            snap.kind === 'center'
          ) {
            points.push({ kind: snap.kind, point: snap.point });
          }
        }
        for (const face of body.topology.faces) {
          const centroid = face.geometry?.centroid;
          if (centroid) {
            points.push({
              kind: 'center',
              point: centroid,
              role: 'face-center'
            });
          }
        }
      }
      modelGuideCache = { bodies, points };
      return points;
    }
    function sketchGuideTargets(
      mode: SketchModeState,
      point: SketchPoint,
      tolerance: number
    ): SnapTarget[] {
      const view = context.activeCamera.getWorldDirection(new THREE.Vector3());
      const targets: SnapTarget[] = modelGuideTargets(
        modelGuidepoints(),
        mode.basis,
        {
          orthogonal: viewIsOrthogonal(view, mode.basis.normal),
          planeTolerance: 1e-4
        }
      );
      if (
        mode.inferenceEnabled &&
        mode.tool !== 'select' &&
        mode.tool !== 'project'
      ) {
        const resolve = sketchModeResolver(mode);
        targets.push(
          ...extensionTargets(point, mode.objects, resolve, tolerance)
        );
        const anchor = sketchGestureRef.current.chainAnchor;
        if (mode.tool === 'line' && anchor) {
          targets.push(...tangentTargets(anchor, mode.objects, resolve));
        }
      }
      return targets;
    }

    /** Approximate world units per CSS pixel at the sketch plane. */
    function sketchWorldPerPixel(origin: {
      x: number;
      y: number;
      z: number;
    }): number {
      const rect = renderer.domElement.getBoundingClientRect();
      const height = Math.max(rect.height, 1);
      const camera = context.activeCamera;
      if (camera instanceof THREE.OrthographicCamera) {
        return Math.max(
          (camera.top - camera.bottom) / camera.zoom / height,
          1e-6
        );
      }
      const perspective = camera as THREE.PerspectiveCamera;
      const distance = context.camera.position.distanceTo(
        new THREE.Vector3(origin.x, origin.y, origin.z)
      );
      return (
        (2 *
          distance *
          Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2))) /
        height
      );
    }

    function positionSketchSnapMarker(
      event: PointerEvent,
      kind: SnapTargetKind,
      label = SKETCH_SNAP_LABELS[kind],
      /** S07: the relation a drag released here adds, marked on the glyph. */
      relation?: string
    ) {
      sketchSnapMarker.dataset.kind = kind;
      if (relation) {
        sketchSnapMarker.dataset.relation = relation;
      } else {
        delete sketchSnapMarker.dataset.relation;
      }
      // S08: the text hint naming the snap is optional; the glyph stays.
      if (kind === 'grid' || sketchModeRef.current?.snapHints === false) {
        delete sketchSnapMarker.dataset.label;
      } else {
        sketchSnapMarker.dataset.label = label;
      }
      setElementText(sketchSnapMarker, SKETCH_SNAP_GLYPHS[kind]);
      sketchSnapMarker.title = label;
      hud.showAtPointer(sketchSnapMarker, event);
    }

    function hideSketchSnapMarker() {
      const marker = sketchSnapMarkerRef.current;
      if (marker) {
        marker.hidden = true;
      }
    }

    /**
     * S08: what each placed point snapped to. A commit hands these to the
     * host, which proposes relations only for snaps the user aimed at (an
     * intersection, the origin) rather than for any point that happens to
     * line up.
     */
    let placedSnapHints: SketchSnapHint[] = [];
    function rememberPlacedSnap(point: SketchPoint | null) {
      const snap = activeSketchSnap;
      if (!point || !snap || snap.x !== point.x || snap.y !== point.y) return;
      placedSnapHints = [
        ...placedSnapHints
          .filter((hint) => hint.x !== snap.x || hint.y !== snap.y)
          .slice(-15),
        {
          x: snap.x,
          y: snap.y,
          kind: snap.kind,
          ...(snap.sourceId ? { sourceId: snap.sourceId } : {}),
          ...(snap.sourceIds ? { sourceIds: snap.sourceIds } : {})
        }
      ];
    }
    function commitSketchObject(object: SketchObjectData) {
      onSketchCommitRef.current(object, [...placedSnapHints]);
    }
    function commitSketchComposite(shape: CompositeShape) {
      onSketchCommitCompositeRef.current(shape, [...placedSnapHints]);
    }

    /**
     * The end of a line from `anchor`: an exact snap wins; otherwise, with
     * inferencing on, the pointer locks to the axes, the perpendicular of a
     * line ending at the anchor or the tangent of an arc ending there.
     */
    function lockSketchLine(
      event: PointerEvent,
      anchor: SketchPoint,
      point: SketchPoint
    ): ReturnType<typeof lineDirectionLock> {
      const mode = sketchModeRef.current;
      if (
        !mode ||
        !mode.inferenceEnabled ||
        freeValue(event) ||
        (activeSketchSnap &&
          activeSketchSnap.x === point.x &&
          activeSketchSnap.y === point.y)
      ) {
        return { point, lock: null };
      }
      return lineDirectionLock(
        anchor,
        point,
        mode.objects,
        sketchModeResolver(mode)
      );
    }

    /** The arc tool's centre, slid onto a line's normal for a tangent start. */
    function tangentSketchArcCenter(
      event: PointerEvent | null,
      center: SketchPoint,
      start: SketchPoint
    ): SketchPoint {
      const mode = sketchModeRef.current;
      if (!mode || !mode.inferenceEnabled || (event && freeValue(event))) {
        return center;
      }
      return tangentArcCenter(
        center,
        [start],
        mode.objects,
        sketchModeResolver(mode),
        placedSnapHints
      ).center;
    }

    function positionSketchCenterTarget(target: SnapTarget, engaged: boolean) {
      const mode = sketchModeRef.current;
      if (!mode) {
        sketchCenterTarget.hidden = true;
        return;
      }
      const basis = mode.basis;
      const world = new THREE.Vector3(
        basis.origin.x + basis.u.x * target.x + basis.v.x * target.y,
        basis.origin.y + basis.u.y * target.x + basis.v.y * target.y,
        basis.origin.z + basis.u.z * target.x + basis.v.z * target.y
      );
      const screen = projectToScreen(
        world,
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );
      if (!screen) {
        sketchCenterTarget.hidden = true;
        return;
      }
      sketchCenterTarget.dataset.engaged = String(engaged);
      hud.showAt(sketchCenterTarget, screen.x, screen.y);
    }

    function positionSketchDimLabel(
      event: PointerEvent,
      text: string,
      appendUnits = true
    ) {
      if (sketchNumericRaw !== null) {
        renderSketchNumericHud(event);
        return;
      }
      setElementText(
        sketchDimLabel,
        appendUnits ? `${text} ${unitLabelRef.current}` : text
      );
      showSketchReadout(event);
    }

    // The clear stage's right edge, read at most every quarter second: the
    // readout follows every pointer move, and the panels rarely move.
    let readoutStageRight = Infinity;
    let readoutStageReadAt = -Infinity;
    /**
     * Beside the pointer, on its right unless that runs past the clear
     * stage: drawing toward the Relations rail clipped "40 × 31 mm" and its
     * snap hint under the rail (I7), so near it the readout takes the
     * pointer's left instead. On the pointer's far side from where the shape
     * started, above or below, so either way it stands outside the shape
     * rather than on it. A finger covers what is under it: always above.
     */
    function showSketchReadout(event: PointerEvent) {
      const { dragStart, chainAnchor } = sketchGestureRef.current;
      const start = dragStart ?? chainAnchor;
      const basis = sketchModeRef.current?.basis;
      const from =
        start && basis && event.pointerType !== 'touch'
          ? projectToScreen(
              new THREE.Vector3(
                basis.origin.x + basis.u.x * start.x + basis.v.x * start.y,
                basis.origin.y + basis.u.y * start.x + basis.v.y * start.y,
                basis.origin.z + basis.u.z * start.x + basis.v.z * start.y
              ),
              context.activeCamera,
              canvasWidth(),
              canvasHeight()
            )
          : null;
      const pointer = from && hud.toLocal(event.clientX, event.clientY);
      const below = Boolean(from && pointer && pointer.y > from.y);
      if (!hud.showAtPointer(sketchDimLabel, event, 16, -28)) return;
      const height = sketchDimLabel.offsetHeight;
      const lift = below ? 20 : -height - 10;
      hud.showAtPointer(sketchDimLabel, event, 16, lift);
      const now = performance.now();
      if (now - readoutStageReadAt > 250) {
        readoutStageReadAt = now;
        // The relations stand left of the lane the clear stage ends at.
        readoutStageRight = Math.min(
          measureClearStage(renderer.domElement)?.rect.right ?? Infinity,
          document.querySelector('.sketch-relations')?.getBoundingClientRect()
            .left ?? Infinity
        );
      }
      const width = sketchDimLabel.offsetWidth;
      if (event.clientX + 16 + width > readoutStageRight) {
        hud.showAtPointer(sketchDimLabel, event, -16 - width, lift);
      }
    }

    function hideSketchDimLabel() {
      const label = sketchDimLabelRef.current;
      if (label) {
        label.hidden = true;
      }
    }

    let slotDraft: {
      first: SketchPoint;
      second: SketchPoint;
      pointerRadius: number;
      centerSpacing?: number;
    } | null = null;
    let slotKeys: {
      field: SlotDimension;
      text: Partial<Record<SlotDimension, string>>;
    } | null = null;
    let slotEntry: SketchSlotEntry | null = null;
    let slotEntryValue: number | null = null;

    function resetSlotPlacement() {
      if (!slotDraft) return;
      slotDraft = null;
      slotKeys = null;
      if (slotEntry) onSketchSlotEntryRef.current?.(null);
      slotEntry = null;
      slotEntryValue = null;
      hud.hide(slotChips);
      onSketchSlotStageRef.current?.(null);
    }
    resetSketchSlotRef.current = resetSlotPlacement;
    // The tray's ✓: the spline as Enter would finish it.
    finishSketchCurveRef.current = () => {
      if (
        sketchModeRef.current?.tool === 'spline' &&
        sketchGestureRef.current.curvePoints.length > 0
      ) {
        finishSketchSpline(false);
      }
    };

    function slotValue(field: SlotDimension): number | undefined {
      if (slotEntry?.field === field && slotEntryValue !== null) {
        return slotEntryValue;
      }
      const typed = slotKeys?.text[field];
      if (typed) return Number(typed);
      return slotDraft?.[
        field === 'radius' ? 'pointerRadius' : 'centerSpacing'
      ];
    }

    function renderSlotPlacement(): CompositeShape | null {
      if (!slotDraft) return null;
      const { first, second, pointerRadius } = slotDraft;
      const spacing = slotValue('centerSpacing');
      const radius = slotValue('radius') ?? pointerRadius;
      const shape = slotShape(first, second, radius, spacing);
      const lineEnd =
        spacing !== undefined &&
        spacing >= MIN_COMPOSITE_SIZE &&
        Number.isFinite(spacing)
          ? pointAtDistanceAlongDirection(first, second, spacing)
          : second;
      sketchRigRef.current?.setInProgress(
        shape ? slotPreviewPoints(shape) : [first, lineEnd],
        shape !== null
      );
      const shownSpacing =
        spacing ?? Math.hypot(second.x - first.x, second.y - first.y);
      function showValue(
        chip: HTMLElement,
        field: SlotDimension,
        value: string
      ) {
        const typed =
          slotEntry?.field === field && slotEntryValue !== null
            ? undefined
            : slotKeys?.text[field];
        setElementText(
          chip,
          `${SLOT_DIMENSIONS[field].label} ${typed === undefined ? value : typed || '…'} ${unitLabelRef.current}`
        );
      }
      showValue(
        slotSpacingChip,
        'centerSpacing',
        spacing === undefined
          ? formatNumber(shownSpacing)
          : String(shownSpacing)
      );
      showValue(
        slotRadiusChip,
        'radius',
        slotEntry?.field === 'radius' && slotEntryValue !== null
          ? String(radius)
          : formatNumber(radius)
      );
      requestRender();
      return shape;
    }

    function showSlotChips(event: PointerEvent) {
      slotChips.hidden = false;
      const stage = measureClearStage(renderer.domElement)?.rect;
      const width = slotChips.offsetWidth;
      const offsetX =
        stage && event.clientX + 20 + width > stage.right ? -20 - width : 20;
      const offsetY = stage && event.clientY + 54 > stage.bottom ? -36 : 36;
      hud.showAtPointerClamped(slotChips, event, offsetX, offsetY);
    }

    function placeSlot(shape: CompositeShape) {
      // Slot placement keeps its construction relations and the same undo
      // transaction regardless of how its provisional sizes were set.
      onSketchCommitCompositeRef.current(shape);
      resetSlotPlacement();
      sketchGestureRef.current.circleFirst = null;
      sketchRigRef.current?.setInProgress(null, false);
      hideSketchDimLabel();
      onSketchDrawingChangeRef.current(false);
      requestRender();
    }

    function openSlotEntry(field: SlotDimension) {
      const draft = slotDraft;
      const open = onSketchSlotEntryRef.current;
      if (!draft || !open) return;
      if (slotEntry?.field === field) {
        slotEntry.cancel();
        return;
      }
      slotEntryValue = null;
      hideSketchDimLabel();
      const chip = field === 'centerSpacing' ? slotSpacingChip : slotRadiusChip;
      const rect = chip.getBoundingClientRect();
      const error = (invalidField = field) => {
        const dimension = SLOT_DIMENSIONS[invalidField];
        return `${dimension.label} must be at least ${dimension.minimum} ${unitLabelRef.current}.`;
      };
      const request: SketchSlotEntry = {
        field,
        label: SLOT_DIMENSIONS[field].label,
        anchor: { x: rect.left + rect.width / 2, y: rect.bottom },
        preview(value) {
          if (slotEntry !== request) return null;
          slotEntryValue = value;
          renderSlotPlacement();
          return value >= SLOT_DIMENSIONS[field].minimum ? null : error();
        },
        apply(value) {
          if (slotEntry !== request) return null;
          if (value < SLOT_DIMENSIONS[field].minimum) return error();
          if (field === 'radius') {
            const spacing = slotValue('centerSpacing');
            if (
              spacing !== undefined &&
              (!Number.isFinite(spacing) ||
                spacing < SLOT_DIMENSIONS.centerSpacing.minimum)
            )
              return error('centerSpacing');
            slotEntryValue = value;
            const shape = renderSlotPlacement();
            if (!shape) return error();
            placeSlot(shape);
          } else {
            draft.centerSpacing = value;
            if (slotKeys) {
              delete slotKeys.text.centerSpacing;
              if (!slotKeys.text.radius) slotKeys = null;
            }
            request.cancel();
          }
          return null;
        },
        cancel() {
          if (slotEntry !== request) return;
          slotEntry = null;
          slotEntryValue = null;
          open(null);
          onSketchSlotStageRef.current?.(slotKeys ? 'exact' : 'radius');
          renderSlotPlacement();
        }
      };
      slotEntry = request;
      open(request);
      onSketchSlotStageRef.current?.('exact');
      renderSlotPlacement();
    }

    function handleSlotPlacementKey(event: KeyboardEvent): boolean {
      if (!slotDraft || sketchModeRef.current?.tool !== 'slot') return false;
      const target = event.target;
      if (
        target instanceof Element &&
        !slotChips.contains(target) &&
        target.closest(
          'dialog, [role="dialog"], [aria-modal="true"], button, [role="button"], a[href], summary'
        )
      )
        return false;
      const handled = () => {
        event.preventDefault();
        event.stopPropagation();
        return true;
      };
      if (slotEntry) {
        if (event.key !== 'Escape' || isTextEntryTarget(target)) return false;
        slotEntry.cancel();
        return handled();
      }
      if (
        isTextEntryTarget(event.target) ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return false;
      if (event.key === 'Escape' && slotKeys) {
        slotKeys = null;
        hideSketchDimLabel();
        onSketchSlotStageRef.current?.('radius');
      } else if (event.key === 'Tab' && slotKeys) {
        slotKeys.field =
          slotKeys.field === 'centerSpacing' ? 'radius' : 'centerSpacing';
        hideSketchDimLabel();
      } else if (event.key === 'Enter' && slotKeys) {
        const shape = renderSlotPlacement();
        if (shape) {
          placeSlot(shape);
        } else if (latestSketchPointerEvent) {
          showSlotSizeRefusal(latestSketchPointerEvent);
        }
        return handled();
      } else if (event.key === 'Backspace' && slotKeys) {
        slotKeys.text[slotKeys.field] =
          slotKeys.text[slotKeys.field]?.slice(0, -1) ?? '';
        hideSketchDimLabel();
      } else if (/^[0-9.]$/.test(event.key)) {
        if (!slotKeys) {
          slotKeys = {
            field:
              event.target === slotRadiusChip ||
              (event.target !== slotSpacingChip &&
                slotDraft.centerSpacing !== undefined)
                ? 'radius'
                : 'centerSpacing',
            text: {}
          };
          onSketchSlotStageRef.current?.('exact');
        }
        const previous = slotKeys.text[slotKeys.field] ?? '';
        if (event.key !== '.' || !previous.includes('.')) {
          slotKeys.text[slotKeys.field] = previous + event.key;
        }
        hideSketchDimLabel();
      } else {
        return false;
      }
      if (slotKeys) {
        const chip =
          slotKeys.field === 'centerSpacing' ? slotSpacingChip : slotRadiusChip;
        chip.focus({ preventScroll: true });
      }
      renderSlotPlacement();
      return handled();
    }

    function showSlotSizeRefusal(event: PointerEvent) {
      const units = unitLabelRef.current;
      positionSketchDimLabel(
        event,
        slotKeys
          ? `Center spacing ≥ ${MIN_COMPOSITE_SIZE} ${units} · Radius ≥ ${SLOT_DIMENSIONS.radius.minimum} ${units}`
          : 'Move off the center line to set the radius',
        false
      );
    }

    const SKETCH_NUMERIC_LABELS = {
      radius: 'Radius',
      diameter: 'Diameter',
      circumradius: 'Circumradius',
      length: 'Length',
      width: 'Width',
      height: 'Height'
    } as const;
    type SketchNumericKind = keyof typeof SKETCH_NUMERIC_LABELS;

    function renderSketchNumericHud(event: PointerEvent) {
      const units = unitLabelRef.current;
      const part = (kind: SketchNumericKind, raw: string | null) => {
        const span = document.createElement('span');
        const active = kind === sketchNumericKind;
        span.textContent = `${SKETCH_NUMERIC_LABELS[kind]} ${
          raw ? `${raw} ${units}` : active ? '…' : 'drag'
        }`;
        // The one the keys go to is marked; neither changes its place.
        if (active) span.className = 'is-active';
        return span;
      };
      // A rectangle shows both sides at once, so it is clear which one Tab is
      // about to take you to and what the other already holds.
      const pair =
        sketchNumericKind === 'width' || sketchNumericKind === 'height';
      const [width, height] =
        sketchNumericKind === 'height'
          ? [sketchNumericOther, sketchNumericRaw]
          : [sketchNumericRaw, sketchNumericOther];
      sketchDimLabel.replaceChildren(
        ...(pair
          ? [part('width', width), ' × ', part('height', height)]
          : [part(sketchNumericKind, sketchNumericRaw)])
      );
      sketchDimLabel.dataset.editing = 'true';
      // Tab swaps a rectangle's sides, or a circle's radius and diameter.
      sketchDimLabel.toggleAttribute(
        'data-tabs',
        pair ||
          sketchNumericKind === 'radius' ||
          sketchNumericKind === 'diameter'
      );
      drawTypedSketchShape();
      showSketchReadout(event);
    }

    function finishSketchNumericEntry() {
      sketchNumericRaw = null;
      sketchNumericOther = null;
      sketchDimLabel.dataset.editing = 'false';
      hideSketchDimLabel();
    }

    /**
     * What the typed numbers make of the gesture in hand, or null while they
     * make nothing. Drawn as they are typed and written by Enter, so the
     * shape on screen is the one that lands.
     */
    function typedSketchShape():
      | { object: SketchObjectData; chainEnd?: SketchPoint }
      | { composite: CompositeShape }
      | null {
      const mode = sketchModeRef.current;
      const gesture = sketchGestureRef.current;
      const value = Number(sketchNumericRaw);
      if (!mode || !Number.isFinite(value) || value <= 0) {
        return null;
      }
      if (
        mode.tool === 'circle' &&
        mode.circleMode !== 'three-point' &&
        gesture.dragStart
      ) {
        const radius = sketchNumericKind === 'diameter' ? value / 2 : value;
        if (mode.circleMode === 'center-radius') {
          return {
            object: {
              objectKind: 'circle',
              centerX: gesture.dragStart.x,
              centerY: gesture.dragStart.y,
              radius
            }
          };
        }
        const direction = latestSketchPoint ?? {
          x: gesture.dragStart.x + 1,
          y: gesture.dragStart.y
        };
        const second = pointAtDistanceAlongDirection(
          gesture.dragStart,
          direction,
          radius * 2
        );
        return {
          object: {
            objectKind: 'circle',
            centerX: (gesture.dragStart.x + second.x) / 2,
            centerY: (gesture.dragStart.y + second.y) / 2,
            radius
          }
        };
      }
      if (mode.tool === 'rectangle' && gesture.dragStart) {
        // Whichever side was not typed keeps the size the drag is showing, so
        // typing one number pins that side and leaves the other under the
        // pointer rather than refusing the whole entry.
        const live = latestSketchPoint ?? gesture.dragStart;
        const typedOther = Number(sketchNumericOther);
        const otherValue =
          sketchNumericOther !== null &&
          sketchNumericOther !== '' &&
          Number.isFinite(typedOther) &&
          typedOther > 0
            ? typedOther
            : null;
        const composite = typedRectangleShape(
          mode.rectangleMode === 'center' ? 'center' : 'corner',
          gesture.dragStart,
          live,
          {
            width: sketchNumericKind === 'width' ? value : otherValue,
            height: sketchNumericKind === 'height' ? value : otherValue
          }
        );
        return composite && { composite };
      }
      if (mode.tool === 'polygon' && gesture.dragStart) {
        // The typed value is the circumradius; the pointer keeps the
        // rotation, as it does for a typed line length.
        const vertex = pointAtDistanceAlongDirection(
          gesture.dragStart,
          latestSketchPoint ?? {
            x: gesture.dragStart.x,
            y: gesture.dragStart.y + 1
          },
          value
        );
        const composite = inscribedPolygonShape(
          gesture.dragStart,
          vertex,
          mode.polygonSides
        );
        return composite && { composite };
      }
      if (mode.tool === 'line' && gesture.chainAnchor) {
        const chainEnd = pointAtDistanceAlongDirection(
          gesture.chainAnchor,
          latestSketchPoint ?? gesture.chainAnchor,
          value
        );
        const object = lineObjectFromPoints(gesture.chainAnchor, chainEnd);
        return object && { object, chainEnd };
      }
      return null;
    }

    function drawTypedSketchShape() {
      const typed = typedSketchShape();
      const rig = sketchRigRef.current;
      if (!typed || !rig) return;
      if ('composite' in typed) {
        rig.setInProgress(typed.composite.corners, true);
      } else if (typed.object.objectKind === 'circle') {
        rig.setInProgress(circlePreviewPoints(typed.object), true);
      } else if (typed.chainEnd) {
        const { chainAnchor } = sketchGestureRef.current;
        if (chainAnchor)
          rig.setInProgress([chainAnchor, typed.chainEnd], false);
      }
      requestRender();
    }

    function commitSketchNumericEntry(): boolean {
      const typed = typedSketchShape();
      if (!typed) {
        return false;
      }
      const gesture = sketchGestureRef.current;
      if ('composite' in typed) commitSketchComposite(typed.composite);
      else commitSketchObject(typed.object);
      if ('chainEnd' in typed && typed.chainEnd) {
        gesture.chainAnchor = typed.chainEnd;
      } else {
        gesture.dragStart = null;
        gesture.awaitingSecondPoint = false;
        sketchRigRef.current?.setInProgress(null, false);
        onSketchDrawingChangeRef.current(false);
      }
      finishSketchNumericEntry();
      requestRender();
      return true;
    }

    /** Ends the curve tool's gesture after a commit or a refusal-free reset. */
    function resetSketchCurve() {
      sketchGestureRef.current.curvePoints = [];
      sketchRigRef.current?.setInProgress(null, false);
      sketchRigRef.current?.setInference(null);
      hideSketchDimLabel();
      onSketchSplineProgressRef.current?.(null);
      onSketchDrawingChangeRef.current(false);
    }

    /** The spline's fit or control method, as its curve type sets it. */
    function sketchSplineMethod(mode: SketchModeState): 'fit' | 'control' {
      return sketchCurveModeFor('spline', mode.curveMode) === 'control-spline'
        ? 'control'
        : 'fit';
    }

    /** Tells a host that shows the spline's progress its points so far. */
    function reportSketchSplineProgress() {
      const report = onSketchSplineProgressRef.current;
      const mode = sketchModeRef.current;
      if (!report || mode?.tool !== 'spline') return;
      const points = sketchGestureRef.current.curvePoints;
      report(
        points.length === 0
          ? null
          : {
              points: points.length,
              canFinish:
                splineObjectFromPoints(
                  sketchSplineMethod(mode),
                  points,
                  false
                ) !== null
            }
      );
    }

    /**
     * Commits the spline through the placed points; false (with the reason
     * on the cursor label) when they cannot make one yet.
     */
    function finishSketchSpline(closed: boolean): boolean {
      const mode = sketchModeRef.current;
      if (!mode) {
        return false;
      }
      const spline = splineObjectFromPoints(
        sketchSplineMethod(mode),
        sketchGestureRef.current.curvePoints,
        closed
      );
      if (!spline) {
        const points = sketchGestureRef.current.curvePoints;
        const refused = splineFinishRefusal(
          sketchSplineMethod(mode),
          points,
          closed
        );
        const report = onSketchSplineProgressRef.current;
        if (report) {
          report({ points: points.length, ...refused });
        } else if (latestSketchPointerEvent) {
          positionSketchDimLabel(
            latestSketchPointerEvent,
            refused.refusal,
            false
          );
        }
        return false;
      }
      commitSketchObject(spline);
      resetSketchCurve();
      requestRender();
      return true;
    }

    /**
     * One click of the ellipse or spline tool (I01). An ellipse takes its
     * centre, an axis end and the other radius, then for an elliptical arc
     * its start and end. A spline takes points until Enter, a click on its
     * last point again, or a click on its first point, which closes it.
     */
    function placeSketchCurvePoint(event: PointerEvent, point: SketchPoint) {
      const mode = sketchModeRef.current;
      if (!mode) {
        return;
      }
      const points = sketchGestureRef.current.curvePoints;
      const curveMode = sketchCurveModeFor(
        mode.tool === 'spline' ? 'spline' : 'ellipse',
        mode.curveMode
      );
      if (points.length === 0) {
        finishSketchNumericEntry();
        points.push(point);
        onSketchDrawingChangeRef.current(true);
        reportSketchSplineProgress();
        return;
      }
      if (mode.tool === 'spline') {
        const reach = Math.max(
          0.5,
          sketchWorldPerPixel(mode.basis.origin) *
            mode.snapTolerancePx *
            pointerSlack(event)
        );
        const action = splineClickAction(points, point, reach);
        if (action === 'close') {
          finishSketchSpline(true);
        } else if (action === 'finish') {
          finishSketchSpline(false);
        } else {
          points.push(point);
          if (action === 'append-and-finish') {
            finishSketchSpline(false);
          } else {
            reportSketchSplineProgress();
          }
        }
        return;
      }
      const [center, axisEnd, radiusPoint, arcStart] = points;
      if (!axisEnd) {
        if (Math.hypot(point.x - center!.x, point.y - center!.y) >= 0.5) {
          points.push(point);
        }
        return;
      }
      const ellipse = ellipseObjectFromPoints(
        center!,
        axisEnd,
        radiusPoint ?? point
      );
      if (!ellipse) {
        positionSketchDimLabel(
          event,
          'Move away from the axis to set the other radius',
          false
        );
        return;
      }
      if (!radiusPoint) {
        if (curveMode === 'ellipse') {
          commitSketchObject(ellipse);
          resetSketchCurve();
        } else {
          points.push(point);
        }
        return;
      }
      if (!arcStart) {
        points.push(point);
        return;
      }
      const arc = ellipticalArcObject(ellipse, arcStart, point);
      if (arc) {
        commitSketchObject(arc);
        resetSketchCurve();
      }
    }

    /** The in-progress curve under the pointer, with its measure. */
    function previewSketchCurve(event: PointerEvent, point: SketchPoint) {
      const mode = sketchModeRef.current;
      const rig = sketchRigRef.current;
      if (!mode || !rig) {
        return;
      }
      const points = sketchGestureRef.current.curvePoints;
      const round = (value: number) => Math.round(value * 1000) / 1000;
      if (mode.tool === 'spline') {
        const control =
          sketchCurveModeFor('spline', mode.curveMode) === 'control-spline';
        const candidate = [...points, point];
        const spline = splineObjectFromPoints(
          control ? 'control' : 'fit',
          candidate,
          false
        );
        rig.setInProgress(
          spline ? curvePreviewPoints(spline).points : candidate,
          false
        );
        // A control spline's polygon is the handle it is drawn with.
        rig.setInference(
          control
            ? candidate
                .slice(1)
                .map((next, index) => [candidate[index]!, next] as const)
            : null
        );
        // A finger or a pen has no Enter to press: it taps the last point
        // again, or the tray's ✓ in the compact workspace, whose status
        // line counts the points instead (the label at the pointer ran off
        // its stage's edge).
        if (onSketchSplineProgressRef.current) {
          hideSketchDimLabel();
          return;
        }
        positionSketchDimLabel(
          event,
          event.pointerType === 'mouse'
            ? `${candidate.length} points · Enter finishes`
            : `${candidate.length} points · tap the last point again to finish`,
          false
        );
        return;
      }
      const [center, axisEnd, radiusPoint, arcStart] = points;
      if (!axisEnd) {
        rig.setInProgress([center!, point], false);
        positionSketchDimLabel(
          event,
          `R ${round(Math.hypot(point.x - center!.x, point.y - center!.y))} ${unitLabelRef.current}`,
          false
        );
        return;
      }
      const ellipse = ellipseObjectFromPoints(
        center!,
        axisEnd,
        radiusPoint ?? point
      );
      if (!ellipse) {
        rig.setInProgress([center!, axisEnd], false);
        return;
      }
      if (!radiusPoint || !arcStart) {
        rig.setInProgress(curvePreviewPoints(ellipse).points, true);
        rig.setInference(radiusPoint ? [[center!, point]] : null);
        positionSketchDimLabel(
          event,
          radiusPoint
            ? 'Place the arc start'
            : `R ${round(Number(ellipse.radiusX))} × ${round(Number(ellipse.radiusY))} ${unitLabelRef.current}`,
          false
        );
        return;
      }
      const arc = ellipticalArcObject(ellipse, arcStart, point);
      if (arc) {
        rig.setInProgress(curvePreviewPoints(arc).points, false);
        positionSketchDimLabel(
          event,
          `${round(Number(arc.endParamDeg) - Number(arc.startParamDeg))}°`,
          false
        );
      }
    }

    function handleSketchNumericKey(event: KeyboardEvent): boolean {
      const mode = sketchModeRef.current;
      const gesture = sketchGestureRef.current;
      const supported =
        mode &&
        ((mode.tool === 'circle' &&
          mode.circleMode !== 'three-point' &&
          gesture.dragStart !== null) ||
          ((mode.tool === 'rectangle' || mode.tool === 'polygon') &&
            gesture.dragStart !== null) ||
          (mode.tool === 'line' && gesture.chainAnchor !== null));
      if (!supported) {
        return false;
      }
      if (event.key === 'Escape' && sketchNumericRaw !== null) {
        finishSketchNumericEntry();
        // Back to the size under the pointer, not the one given up.
        if (latestSketchPointerEvent)
          updateSketchInProgress(latestSketchPointerEvent);
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      if (event.key === 'Tab' && sketchNumericRaw !== null) {
        if (mode.tool === 'circle') {
          const numeric = Number(sketchNumericRaw);
          sketchNumericKind =
            sketchNumericKind === 'radius' ? 'diameter' : 'radius';
          if (Number.isFinite(numeric)) {
            sketchNumericRaw = String(
              sketchNumericKind === 'diameter' ? numeric * 2 : numeric / 2
            );
          }
          if (latestSketchPointerEvent) {
            renderSketchNumericHud(latestSketchPointerEvent);
          }
        }
        if (mode.tool === 'rectangle') {
          // Park this side and edit the other. Tab is a swap, not a
          // conversion: a rectangle's two sides are independent, unlike a
          // circle's radius and diameter.
          const parked = sketchNumericRaw;
          sketchNumericRaw = sketchNumericOther ?? '';
          sketchNumericOther = parked;
          sketchNumericKind =
            sketchNumericKind === 'width' ? 'height' : 'width';
          if (latestSketchPointerEvent) {
            renderSketchNumericHud(latestSketchPointerEvent);
          }
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      if (event.key === 'Enter' && sketchNumericRaw !== null) {
        if (!commitSketchNumericEntry() && latestSketchPointerEvent) {
          sketchDimLabel.textContent = 'Enter a positive exact value';
          showSketchReadout(latestSketchPointerEvent);
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      if (event.key === 'Backspace' && sketchNumericRaw !== null) {
        sketchNumericRaw = sketchNumericRaw.slice(0, -1);
      } else if (/^[0-9.]$/.test(event.key)) {
        if (sketchNumericRaw === null) {
          sketchNumericKind =
            mode.tool === 'circle'
              ? mode.circleMode === 'two-point-diameter'
                ? 'diameter'
                : 'radius'
              : mode.tool === 'rectangle'
                ? 'width'
                : mode.tool === 'polygon'
                  ? 'circumradius'
                  : 'length';
          sketchNumericRaw = '';
          sketchNumericOther = null;
        }
        if (event.key !== '.' || !sketchNumericRaw.includes('.')) {
          sketchNumericRaw += event.key;
        }
      } else {
        return false;
      }
      if (latestSketchPointerEvent) {
        renderSketchNumericHud(latestSketchPointerEvent);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    /**
     * Center discovery guides: the dashed axes through the nearest exact
     * centre and its beacon, shown before the snap engages. Shared by the
     * drawing tools and the object drag, so a moved centre finds its
     * destination the same way a new one does.
     */
    function showSketchCenterInference(
      point: SketchPoint,
      targets: readonly SnapTarget[]
    ) {
      const mode = sketchModeRef.current;
      const rig = sketchRigRef.current;
      if (!mode || !rig) {
        return;
      }
      const worldPerPixel = sketchWorldPerPixel(mode.basis.origin);
      const discoveryRadiusPx = Math.max(mode.snapTolerancePx * 6, 48);
      const centerTarget = nearestCenterGuideTarget(
        point,
        targets,
        discoveryRadiusPx * worldPerPixel
      );
      if (centerTarget) {
        const halfSpan =
          worldPerPixel * Math.max(canvasWidth(), canvasHeight()) * 0.65;
        rig.setInference(centerInferenceSegments(centerTarget, halfSpan));
        positionSketchCenterTarget(
          centerTarget,
          activeSketchSnap?.id === centerTarget.id
        );
      }
    }

    function updateSketchInProgress(event: PointerEvent) {
      const mode = sketchModeRef.current;
      const rig = sketchRigRef.current;
      const gesture = sketchGestureRef.current;
      if (!mode || !rig) {
        return;
      }
      const point = sketchPointAt(event);
      if (!point) {
        return;
      }
      rig.setInference(activeSketchGuide ? [activeSketchGuide] : null);
      sketchCenterTarget.hidden = true;
      if (
        mode.tool !== 'select' &&
        mode.tool !== 'project' &&
        mode.inferenceEnabled &&
        !freeValue(event)
      ) {
        showSketchCenterInference(point, snapTargetsRef.current);
      }
      if (mode.tool === 'slot' && gesture.circleFirst) {
        if (!slotDraft) {
          rig.setInProgress([gesture.circleFirst, point], false);
          positionSketchDimLabel(
            event,
            `${Math.round(Math.hypot(point.x - gesture.circleFirst.x, point.y - gesture.circleFirst.y) * 1000) / 1000} ${unitLabelRef.current} · center 2 of 2`,
            false
          );
          requestRender();
        } else {
          slotDraft.pointerRadius = slotRadiusAt(
            slotDraft.first,
            slotDraft.second,
            point
          );
          renderSlotPlacement();
        }
        return;
      }
      if (
        mode.tool === 'rectangle' &&
        mode.rectangleMode === 'three-point' &&
        gesture.circleFirst
      ) {
        if (!gesture.circleSecond) {
          rig.setInProgress([gesture.circleFirst, point], false);
          positionSketchDimLabel(
            event,
            `${Math.round(Math.hypot(point.x - gesture.circleFirst.x, point.y - gesture.circleFirst.y) * 1000) / 1000} ${unitLabelRef.current} · point 2 of 3`,
            false
          );
        } else {
          const shape = threePointRectangleShape(
            gesture.circleFirst,
            gesture.circleSecond,
            point
          );
          if (isCompositeShape(shape)) {
            rig.setInProgress(shape.corners, true);
            positionSketchDimLabel(event, compositeSizeLabel(shape), false);
          } else {
            rig.setInProgress(
              [gesture.circleFirst, gesture.circleSecond],
              false
            );
            positionSketchDimLabel(event, shape.refusal, false);
          }
        }
        requestRender();
        return;
      }
      if (
        mode.tool === 'circle' &&
        mode.circleMode === 'three-point' &&
        gesture.circleFirst
      ) {
        if (!gesture.circleSecond) {
          rig.setInProgress([gesture.circleFirst, point], false);
          positionSketchDimLabel(event, 'Point 2 of 3', false);
        } else {
          const circle = circleObjectFromThreePoints(
            gesture.circleFirst,
            gesture.circleSecond,
            point
          );
          if (circle && circle.objectKind === 'circle') {
            rig.setInProgress(circlePreviewPoints(circle), true);
            positionSketchDimLabel(
              event,
              `R ${Math.round(Number(circle.radius) * 1000) / 1000} ${unitLabelRef.current} · Ø ${Math.round(Number(circle.radius) * 2000) / 1000} ${unitLabelRef.current}`,
              false
            );
          } else {
            rig.setInProgress(
              [gesture.circleFirst, gesture.circleSecond, point],
              false
            );
            positionSketchDimLabel(
              event,
              'Points cannot define a stable circle',
              false
            );
          }
        }
        requestRender();
        return;
      }
      if (
        gesture.dragStart &&
        (mode.tool === 'rectangle' || mode.tool === 'polygon')
      ) {
        const shape = dragCompositeShape(
          mode.tool,
          mode.rectangleMode,
          mode.polygonSides,
          gesture.dragStart,
          point
        );
        if (shape) {
          rig.setInProgress(shape.corners, true);
          positionSketchDimLabel(event, compositeSizeLabel(shape));
        } else {
          rig.setInProgress([gesture.dragStart, point], false);
        }
        requestRender();
        return;
      }
      if (gesture.dragStart && mode.tool === 'circle') {
        if (mode.tool === 'circle') {
          const circle =
            mode.circleMode === 'two-point-diameter'
              ? circleObjectFromDiameter(gesture.dragStart, point)
              : sketchObjectFromDrag('circle', gesture.dragStart, point);
          if (circle && circle.objectKind === 'circle') {
            rig.setInProgress(circlePreviewPoints(circle), true);
          }
        } else {
          rig.setInProgress(
            [
              gesture.dragStart,
              { x: point.x, y: gesture.dragStart.y },
              point,
              { x: gesture.dragStart.x, y: point.y }
            ],
            true
          );
        }
        if (mode.tool === 'circle') {
          const distance = Math.hypot(
            point.x - gesture.dragStart.x,
            point.y - gesture.dragStart.y
          );
          const radius =
            mode.circleMode === 'two-point-diameter' ? distance / 2 : distance;
          positionSketchDimLabel(
            event,
            `R ${Math.round(radius * 1000) / 1000} ${unitLabelRef.current} · Ø ${Math.round(radius * 2000) / 1000} ${unitLabelRef.current}`,
            false
          );
        } else {
          positionSketchDimLabel(
            event,
            dimensionForInProgress(mode.tool, gesture.dragStart, point)
          );
        }
        requestRender();
        return;
      }
      if (mode.tool === 'line' && gesture.chainAnchor) {
        const locked = lockSketchLine(event, gesture.chainAnchor, point);
        rig.setInProgress([gesture.chainAnchor, locked.point], false);
        if (locked.lock) {
          rig.setInference([[gesture.chainAnchor, locked.point]]);
          positionSketchSnapMarker(event, locked.lock);
        }
        positionSketchDimLabel(
          event,
          `${dimensionForInProgress('line', gesture.chainAnchor, locked.point)} ${unitLabelRef.current} · ${angleForInProgress(gesture.chainAnchor, locked.point)}°`,
          false
        );
        requestRender();
        return;
      }
      if (mode.tool === 'arc' && gesture.arcCenter) {
        if (!gesture.arcStart) {
          rig.setInProgress([gesture.arcCenter, point], false);
          positionSketchDimLabel(
            event,
            `R ${
              Math.round(
                Math.hypot(
                  point.x - gesture.arcCenter.x,
                  point.y - gesture.arcCenter.y
                ) * 10
              ) / 10
            }`
          );
        } else {
          const center = tangentSketchArcCenter(
            event,
            gesture.arcCenter,
            gesture.arcStart
          );
          rig.setInProgress(
            arcPreviewPoints(center, gesture.arcStart, point),
            false
          );
          if (center !== gesture.arcCenter && !activeSketchSnap) {
            positionSketchSnapMarker(event, 'tangent');
          }
          const dimension = arcDimension(center, gesture.arcStart, point);
          positionSketchDimLabel(
            event,
            `R ${Math.round(dimension.radius * 10) / 10} ${unitLabelRef.current} · ${Math.round(dimension.sweepDeg * 10) / 10}°`,
            false
          );
        }
        requestRender();
        return;
      }
      if (
        (mode.tool === 'ellipse' || mode.tool === 'spline') &&
        gesture.curvePoints.length > 0
      ) {
        previewSketchCurve(event, point);
        requestRender();
        return;
      }
      // A text started from a face pick stays where the face was picked: the
      // pointer crossing the plane on its way to the card must not take it.
      if (mode.tool === 'text' && !mode.textDraft?.anchor) {
        // The outline follows the pointer: a pure slide in the plane, laid
        // out again only when the draft changes.
        textAnchorRef.current = point;
        const sink = sketchTextAnchorSinkRef.current;
        if (sink) {
          sink.current = point;
        }
        rig.moveTextPreview(point);
        requestRender();
      }
    }

    /** Plane point under the pointer with no snapping at all. */
    function rawSketchPointAt(event: PointerEvent): SketchPoint | null {
      const mode = sketchModeRef.current;
      if (!mode) {
        return null;
      }
      setRayFromEvent(event);
      return screenRayToPlanePoint(
        context.raycaster.ray.origin,
        context.raycaster.ray.direction,
        mode.basis
      );
    }

    /** The selected object, when a press on it may start a drag-move. */
    function movableSketchSelection(): {
      mode: SketchModeState;
      id: string;
      data: SketchObjectData;
    } | null {
      const mode = sketchModeRef.current;
      if (
        !mode ||
        !sketchMoveEnabledRef.current ||
        mode.tool !== 'select' ||
        mode.drawing ||
        !mode.selectedObjectId
      ) {
        return null;
      }
      const object = mode.objects.find(
        (candidate) => candidate.id === mode.selectedObjectId
      );
      if (!object || !sketchObjectMovable(object.data)) {
        return null;
      }
      return { mode, id: object.id, data: object.data };
    }

    /**
     * A press on the selected object's grab point (or its text ring, or
     * anywhere along a selected line or arc) arms a drag-move. The drag only
     * starts once the press travels: a press that stays put is still the
     * click it always was.
     */
    function beginSketchMove(event: PointerEvent): boolean {
      if (sketchMoveRef.current) {
        return false;
      }
      const several = sketchModeRef.current?.selectedObjectIds;
      if (several && several.length > 1) {
        // S05: with several entities selected a press on any of them moves
        // them all; the primary alone is never torn away from the rest.
        return beginSketchGroupMove(event, several);
      }
      const selection = movableSketchSelection();
      const press = rawSketchPointAt(event);
      if (!selection || !press) {
        return false;
      }
      const { mode, id, data } = selection;
      const resolve = sketchModeResolver(mode);
      const perPixel = sketchWorldPerPixel(mode.basis.origin);
      const grabPoint = sketchObjectGrabPoint(data, resolve);
      let handle: SketchMoveHandle | null = null;
      let grab: SketchPoint | null = null;
      let anchored = false;
      let grabRef: SketchDragGrab | null = null;
      if (grabPoint) {
        // Hit-test where the dot and ring are drawn, in screen pixels.
        const basis = mode.basis;
        const grabScreen = projectToScreen(
          new THREE.Vector3(
            basis.origin.x + basis.u.x * grabPoint.x + basis.v.x * grabPoint.y,
            basis.origin.y + basis.u.y * grabPoint.x + basis.v.y * grabPoint.y,
            basis.origin.z + basis.u.z * grabPoint.x + basis.v.z * grabPoint.y
          ),
          context.activeCamera,
          canvasWidth(),
          canvasHeight()
        );
        const pointer = hud.toLocal(event.clientX, event.clientY);
        const hit =
          grabScreen && pointer
            ? sketchHandleAtScreen(
                pointer,
                grabScreen,
                sketchObjectRotatable(data),
                pointerSlack(event)
              )
            : null;
        if (hit === 'translate') {
          handle = 'translate';
          grab = grabPoint;
          anchored = true;
          // A circle, ellipse or point is held by its centre, which relates.
          grabRef = sketchDragGrab(
            data,
            snapTargetsForObject(data, resolve, id).find(
              (target) =>
                target.pointRef === 'center' &&
                target.x === grabPoint.x &&
                target.y === grabPoint.y
            )
          );
        } else if (hit === 'rotate') {
          handle = 'rotate';
          grab = press;
        }
      } else if (sketchObjectGrabbedAlongCurve(data)) {
        setRayFromEvent(event);
        const hitId = sketchRigRef.current?.pickObject(
          context.raycaster,
          worldPerPixelAt(
            new THREE.Vector3(
              mode.basis.origin.x,
              mode.basis.origin.y,
              mode.basis.origin.z
            )
          ) * 8
        );
        if (hitId === id) {
          // Grabbed along the curve. A press near one of its own points
          // takes that point exactly, so an endpoint dragged onto another
          // snap lands on it rather than a few pixels off.
          const own = resolveSketchSnap(
            press,
            snapTargetsForObject(data, resolve, id),
            mode.snapTolerancePx * pointerSlack(event) * perPixel
          );
          handle = 'translate';
          grab = own ? { x: own.target.x, y: own.target.y } : press;
          grabRef = sketchDragGrab(data, own?.target);
        }
      }
      if (!handle || !grab) {
        return false;
      }
      let targets: SnapTarget[];
      let curveSnap = true;
      try {
        targets = collectSketchSnapTargets(
          mode.objects.filter((object) => object.id !== id),
          resolve,
          mode.composites,
          requiredValueResolver(mode.parameterScope, mode.units ?? 'mm')
        );
      } catch {
        targets = [{ id: 'sketch-origin', x: 0, y: 0, kind: 'origin' }];
        curveSnap = false;
      }
      sketchMoveRef.current = {
        pointerId: event.pointerId,
        objectId: id,
        handle,
        original: data,
        grab,
        anchored,
        origin: grabPoint ?? grab,
        startRotation:
          data.objectKind === 'text' ? resolve(data.rotation ?? 0) : 0,
        targets,
        preview: null,
        group: [],
        grabRef,
        relation: null,
        curveSnap,
        active: false
      };
      gestures.capture(event, 'grabbing');
      event.preventDefault();
      return true;
    }

    /**
     * S05: a press on any member of a multi-selection (along its curve, or
     * on a centre or point it is dragged by) arms one rigid drag of every
     * member. Each must be movable as a single drag would be; when one is
     * not (a linked projection, a position written as an expression), no
     * drag is offered and the press keeps meaning what it meant before.
     */
    function beginSketchGroupMove(
      event: PointerEvent,
      selectedIds: readonly string[]
    ): boolean {
      const mode = sketchModeRef.current;
      if (
        !mode ||
        !sketchMoveEnabledRef.current ||
        mode.tool !== 'select' ||
        mode.drawing ||
        !mode.selectedObjectId
      ) {
        return false;
      }
      const press = rawSketchPointAt(event);
      if (!press) {
        return false;
      }
      const members = selectedIds.map((id) =>
        mode.objects.find((object) => object.id === id)
      );
      if (
        members.some((member) => !member || !sketchObjectMovable(member.data))
      ) {
        return false;
      }
      const selected = members as { id: string; data: SketchObjectData }[];
      const primary = selected.find(
        (member) => member.id === mode.selectedObjectId
      );
      if (!primary) {
        return false;
      }
      const resolve = sketchModeResolver(mode);
      const basis = mode.basis;
      const pointer = hud.toLocal(event.clientX, event.clientY);
      // A centre or lone point is pressed on its grab dot, in screen pixels.
      let pressed = pointer
        ? selected.find((member) => {
            const grab = sketchObjectGrabPoint(member.data, resolve);
            if (!grab) return false;
            const screen = projectToScreen(
              new THREE.Vector3(
                basis.origin.x + basis.u.x * grab.x + basis.v.x * grab.y,
                basis.origin.y + basis.u.y * grab.x + basis.v.y * grab.y,
                basis.origin.z + basis.u.z * grab.x + basis.v.z * grab.y
              ),
              context.activeCamera,
              canvasWidth(),
              canvasHeight()
            );
            return (
              screen !== null &&
              sketchHandleAtScreen(
                pointer,
                screen,
                false,
                pointerSlack(event)
              ) === 'translate'
            );
          })
        : undefined;
      if (!pressed) {
        setRayFromEvent(event);
        const hitId = sketchRigRef.current?.pickObject(
          context.raycaster,
          worldPerPixelAt(
            new THREE.Vector3(basis.origin.x, basis.origin.y, basis.origin.z)
          ) * 8
        );
        pressed = selected.find((member) => member.id === hitId);
      }
      if (!pressed) {
        return false;
      }
      // A press near one of the pressed member's own points takes that
      // point exactly, so it lands on a snap rather than a few pixels off.
      const own = resolveSketchSnap(
        press,
        snapTargetsForObject(pressed.data, resolve, pressed.id),
        mode.snapTolerancePx *
          pointerSlack(event) *
          sketchWorldPerPixel(basis.origin)
      );
      const grab = own ? { x: own.target.x, y: own.target.y } : press;
      const memberIds = new Set(selected.map((member) => member.id));
      let targets: SnapTarget[];
      try {
        targets = collectSketchSnapTargets(
          mode.objects.filter((object) => !memberIds.has(object.id)),
          resolve,
          mode.composites,
          requiredValueResolver(mode.parameterScope, mode.units ?? 'mm')
        );
      } catch {
        targets = [{ id: 'sketch-origin', x: 0, y: 0, kind: 'origin' }];
      }
      sketchMoveRef.current = {
        pointerId: event.pointerId,
        objectId: primary.id,
        handle: 'translate',
        original: primary.data,
        grab,
        anchored: false,
        origin: grab,
        startRotation: 0,
        targets,
        preview: null,
        group: selected
          .filter((member) => member !== primary)
          .map((member) => ({
            objectId: member.id,
            original: member.data,
            preview: null
          })),
        // A multi-selection relates nothing: its snap only places the move.
        grabRef: null,
        relation: null,
        curveSnap: false,
        active: false
      };
      gestures.capture(event, 'grabbing');
      event.preventDefault();
      return true;
    }

    function updateSketchMove(event: PointerEvent) {
      const drag = sketchMoveRef.current;
      const mode = sketchModeRef.current;
      const rig = sketchRigRef.current;
      if (!drag || !mode || !rig) {
        return;
      }
      if (!drag.active) {
        if (!gestures.hasMoved(event)) {
          return;
        }
        drag.active = true;
        rig.setProfiles([], false);
        onSketchMoveChangeRef.current?.({
          type: 'sketch-move-start',
          objectId: drag.objectId,
          handle: drag.handle
        });
      }
      const resolve = sketchModeResolver(mode);
      rig.setInference(null);
      sketchCenterTarget.hidden = true;
      if (drag.handle === 'rotate') {
        const to = rawSketchPointAt(event);
        if (!to) {
          return;
        }
        const rotation = textRotationFromRingDrag(
          drag.origin,
          drag.grab,
          to,
          drag.startRotation,
          freeValue(event)
        );
        drag.preview = rotateTextObject(drag.original, rotation);
        positionSketchDimLabel(event, `${formatNumber(rotation)}°`, false);
      } else {
        const snapped = sketchPointAt(event, drag.targets);
        if (!snapped) {
          return;
        }
        let point = snapped;
        const raw = rawSketchPointAt(event);
        // S07: a point the drag holds lands on a curve near it when no
        // point snap took it, so it can be released onto the curve.
        if (
          drag.grabRef &&
          drag.grabRef !== 'midpoint' &&
          drag.curveSnap &&
          !activeSketchSnap &&
          mode.geometrySnapEnabled &&
          !freeValue(event) &&
          raw
        ) {
          const onCurve = nearestSketchCurveSnap(
            raw,
            mode.objects,
            resolve,
            mode.snapTolerancePx *
              pointerSlack(event) *
              sketchWorldPerPixel(mode.basis.origin),
            new Set([drag.objectId])
          );
          if (onCurve) {
            activeSketchSnap = onCurve;
            point = { x: onCurve.x, y: onCurve.y };
          }
        }
        // S07: what a release here relates, named beside the snap glyph.
        drag.relation = sketchDragRelation(
          drag.objectId,
          drag.grabRef,
          activeSketchSnap,
          mode.objects
        );
        if (activeSketchSnap) {
          const label =
            activeSketchSnap.label ?? SKETCH_SNAP_LABELS[activeSketchSnap.kind];
          positionSketchSnapMarker(
            event,
            activeSketchSnap.kind,
            drag.relation
              ? `${label} · ${SKETCH_DRAG_RELATION_NAMES[drag.relation.kind]}`
              : label,
            drag.relation?.kind
          );
        }
        if (
          !drag.anchored &&
          !activeSketchSnap &&
          mode.snapStep &&
          !freeValue(event) &&
          raw
        ) {
          // A curve grabbed between its points has no point of its own on
          // the grid, so the grid steps its travel instead: a line that was
          // on the grid stays on it.
          const step = mode.snapStep;
          point = {
            x: drag.grab.x + Math.round((raw.x - drag.grab.x) / step) * step,
            y: drag.grab.y + Math.round((raw.y - drag.grab.y) / step) * step
          };
        }
        if (mode.inferenceEnabled && !freeValue(event)) {
          // An exact snap wins; without one the move infers horizontal or
          // vertical travel from where the drag began, as a line does from
          // its anchor.
          if (!activeSketchSnap) {
            const locked = axisLockPoint(drag.grab, point);
            point = locked.point;
            if (locked.lockedAxis) {
              rig.setInference([[drag.grab, point]]);
              positionSketchSnapMarker(event, locked.lockedAxis);
            }
          }
          showSketchCenterInference(point, drag.targets);
        }
        const dx = point.x - drag.grab.x;
        const dy = point.y - drag.grab.y;
        const translated = (data: SketchObjectData) =>
          translateSketchObject(data, dx, dy, resolve);
        drag.preview = drag.anchored
          ? placeSketchObjectGrabPoint(drag.original, point)
          : translated(drag.original);
        for (const member of drag.group) {
          member.preview = translated(member.original);
        }
        const readout = drag.anchored
          ? `X ${formatNumber(point.x)} · Y ${formatNumber(point.y)}`
          : `ΔX ${formatNumber(point.x - drag.grab.x)} · ΔY ${formatNumber(point.y - drag.grab.y)}`;
        positionSketchDimLabel(
          event,
          `${readout} ${unitLabelRef.current}`,
          false
        );
      }
      // Only the dragged objects are rebuilt; everything else keeps its lines.
      if (drag.preview) {
        rig.setPreviewObjects(
          sketchMoveOverrides(drag, null).map(({ objectId, data }) => ({
            id: objectId,
            data
          }))
        );
      }
      requestRender();
    }

    /**
     * Ends a sketch move. A commit hands the moved data to the entity-edit
     * path and keeps drawing it until that edit answers; a cancel, an
     * unchanged drop or a refused edit draws the stored geometry again.
     */
    function finishSketchMove(drag: SketchMoveDrag, commit: boolean) {
      if (sketchMoveRef.current === drag) {
        sketchMoveRef.current = null;
      }
      hideSketchDimLabel();
      hideSketchSnapMarker();
      sketchCenterTarget.hidden = true;
      sketchRigRef.current?.setInference(null);
      activeSketchSnap = null;
      const preview = drag.preview;
      const mode = sketchModeRef.current;
      const changed =
        preview !== null &&
        mode !== null &&
        (sketchMoveChanged(drag.original, preview, sketchModeResolver(mode)) ||
          drag.group.some(
            (member) =>
              member.preview !== null &&
              sketchMoveChanged(
                member.original,
                member.preview,
                sketchModeResolver(mode)
              )
          ));
      if (drag.active) {
        onSketchMoveChangeRef.current?.({
          type: commit && changed ? 'sketch-move-commit' : 'sketch-move-cancel'
        });
      }
      const redraw = () => {
        const mode = sketchModeRef.current;
        const rig = sketchRigRef.current;
        if (mode && rig) {
          drawSketchModeObjects(rig, mode);
          rig.setProfiles(mode.profiles, true);
        }
        requestRender();
      };
      if (!commit || !changed || !drag.active || !preview) {
        redraw();
        return;
      }
      // Another tab or a collaborator may have edited the object while it
      // was held: replay the drag onto the object as it is now, so the move
      // lands without discarding their change. A multi-selection replays
      // every member, or none: one member that cannot take the move drops
      // the whole drag rather than tearing the selection apart.
      const rebaseMember = (
        objectId: string,
        original: SketchObjectData,
        moved: SketchObjectData | null
      ) => {
        const current = sketchModeRef.current?.objects.find(
          (object) => object.id === objectId
        )?.data;
        const rebased =
          current && moved && mode
            ? rebaseSketchMove(
                original,
                moved,
                current,
                sketchModeResolver(mode)
              )
            : null;
        return current && rebased
          ? { objectId, data: rebased, original: current }
          : null;
      };
      const primary = rebaseMember(drag.objectId, drag.original, preview);
      const group = drag.group.map((member) =>
        rebaseMember(member.objectId, member.original, member.preview)
      );
      if (!primary || group.some((member) => member === null)) {
        redraw();
        return;
      }
      const pending: SketchMovePending = {
        ...primary,
        group: group as SketchMovePending['group']
      };
      const rebased = primary.data;
      sketchMoveCommitPendingRef.current = pending;
      sketchPlacedByHandRef.current = true;
      const settle = (accepted: boolean) => {
        if (sketchMoveCommitPendingRef.current !== pending) {
          return;
        }
        sketchMoveCommitPendingRef.current = null;
        // An accepted edit changes the document, and the objects effect
        // draws the result when it lands; redrawing here would flash the
        // old position for a frame first.
        if (!accepted) {
          sketchPlacedByHandRef.current = false;
          redraw();
        }
      };
      try {
        // The edit path writes the selected object; one that changed under
        // the drag is refused here rather than written to the wrong entity.
        // A multi-selection names every member it moves.
        const result =
          sketchModeRef.current?.selectedObjectId !== drag.objectId
            ? false
            : pending.group.length
              ? (onSketchSelectionMoveCommitRef.current?.([
                  { objectId: pending.objectId, data: pending.data },
                  ...pending.group.map(({ objectId, data }) => ({
                    objectId,
                    data
                  }))
                ]) ?? false)
              : onSketchMoveCommitRef.current?.(
                  drag.objectId,
                  rebased,
                  drag.handle === 'rotate' ? 'Rotate' : 'Move',
                  drag.relation?.data
                );
        if (result instanceof Promise) {
          result.then(settle, () => settle(false));
        } else {
          settle(result === true);
        }
      } catch {
        settle(false);
      }
      requestRender();
    }

    /**
     * Retires a held sketch move without committing it. The release that
     * follows is swallowed, so it cannot read as a selection click.
     */
    function cancelSketchMove(): boolean {
      const drag = sketchMoveRef.current;
      if (!drag) {
        return false;
      }
      sketchMovePointerGate.suppress(drag.pointerId);
      gestures.release(drag.pointerId, '');
      finishSketchMove(drag, false);
      return true;
    }
    cancelSketchMoveRef.current = cancelSketchMove;

    /** Commits a held sketch move where it is now, as a release would. */
    function commitSketchMove(): boolean {
      const drag = sketchMoveRef.current;
      if (!drag?.active) {
        return false;
      }
      sketchMovePointerGate.suppress(drag.pointerId);
      gestures.release(drag.pointerId, '');
      finishSketchMove(drag, true);
      return true;
    }

    /** Places the grab dot and text ring on the selected object, per frame. */
    function positionSketchMoveHandles() {
      const selection = movableSketchSelection();
      const drag = sketchMoveRef.current;
      const pending = sketchMoveCommitPendingRef.current;
      const data = selection
        ? ((drag?.objectId === selection.id ? drag.preview : null) ??
          (pending?.objectId === selection.id ? pending.data : null) ??
          selection.data)
        : null;
      const grab =
        selection && data
          ? sketchObjectGrabPoint(data, sketchModeResolver(selection.mode))
          : null;
      sketchHandleSpot.shown = false;
      if (!selection || !grab) {
        sketchGrabHandle.hidden = true;
        sketchRotateRing.hidden = true;
        return;
      }
      const basis = selection.mode.basis;
      const screen = projectToScreen(
        new THREE.Vector3(
          basis.origin.x + basis.u.x * grab.x + basis.v.x * grab.y,
          basis.origin.y + basis.u.y * grab.x + basis.v.y * grab.y,
          basis.origin.z + basis.u.z * grab.x + basis.v.z * grab.y
        ),
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );
      if (!screen) {
        sketchGrabHandle.hidden = true;
        sketchRotateRing.hidden = true;
        return;
      }
      sketchGrabHandle.dataset.active = String(
        drag?.active === true && drag.handle === 'translate'
      );
      hud.showAt(sketchGrabHandle, screen.x, screen.y);
      sketchHandleSpot.shown = true;
      sketchHandleSpot.x = screen.x;
      sketchHandleSpot.y = screen.y;
      // S05: a multi-selection only translates; turning one text of it
      // would tear it from the rest, so its ring is not offered.
      const ring =
        sketchObjectRotatable(selection.data) &&
        !((selection.mode.selectedObjectIds?.length ?? 0) > 1);
      sketchHandleSpot.ring = ring;
      if (ring) {
        sketchRotateRing.dataset.active = String(
          drag?.active === true && drag.handle === 'rotate'
        );
        hud.showAt(sketchRotateRing, screen.x, screen.y);
      } else {
        sketchRotateRing.hidden = true;
      }
    }

    const applyPointerMove = (event: PointerEvent) => {
      if (import.meta.env.OZ_PERF === '1') {
        const scope = window as typeof window & { __ozDragApplies?: number };
        scope.__ozDragApplies = (scope.__ozDragApplies ?? 0) + 1;
      }
      if (boxSelect && event.pointerId === boxSelect.pointerId) {
        if (boxSelect.faceGrab) {
          const rig = offsetRigRef.current;
          const press = boxSelect;
          if (
            rig &&
            !offsetHandleRef.current?.locked &&
            Math.hypot(
              event.clientX - press.startX,
              event.clientY - press.startY
            ) >= BOX_SELECT_MIN_PX
          ) {
            boxSelect = null;
            beginOffsetDrag(
              rig,
              null,
              {
                pointerId: press.pointerId,
                clientX: press.startX,
                clientY: press.startY
              },
              event
            );
            applyPointerMove(event);
          }
          return;
        }
        drawSelectionBand(boxSelect.startX, boxSelect.startY, event);
        return;
      }
      if (sketchModeRef.current) {
        const role = sketchMovePointerRole(
          sketchMoveRef.current?.pointerId,
          event.pointerId
        );
        if (role === 'owner') {
          event.preventDefault();
          updateSketchMove(event);
          return;
        }
        if (
          role === 'other' ||
          sketchMovePointerGate.ignores(event.pointerId)
        ) {
          return;
        }
        if (event.buttons === 0 || event.buttons === 1) {
          updateSketchInProgress(event);
        }
        if (event.buttons !== 2 && event.buttons !== 4) {
          // Select hovers as it always has; a step that takes a model
          // reference hovers what its click would take (I01).
          if (
            event.buttons !== 0 ||
            (sketchModeRef.current.tool !== 'select' &&
              !sketchReferenceHoverApplies(
                sketchModeRef.current.tool,
                event.pointerType
              ))
          ) {
            return;
          }
        }
      }
      if (moveDrag && event.pointerId === moveDrag.pointerId) {
        event.preventDefault();
        const drag = moveDrag;
        const fine = freeValue(event);
        const translation = { ...drag.startTranslation };
        const rotation = { ...drag.startRotation };
        setRayFromEvent(event);
        if (drag.kind === 'axis') {
          const t = closestAxisT(
            context.raycaster.ray,
            drag.pivot,
            drag.axisDirection
          );
          if (t !== null) {
            translation[drag.axis] = snapTo(
              drag.startTranslation[drag.axis] + (t - drag.startT),
              drag.snapMove,
              fine
            );
            // Center alignment outranks the step grid on the driven axis: a
            // face's center is a place someone meant, a grid line is not.
            // Shift frees both together, as it already means.
            const aligned = fine
              ? null
              : alignTranslationToCenters(
                  drag.restingCenter,
                  {
                    ...translation,
                    [drag.axis]:
                      drag.startTranslation[drag.axis] + (t - drag.startT)
                  },
                  moveCenterTargets,
                  [drag.axis],
                  drag.worldPerPixel * SNAP_RADIUS_PX * pointerSlack(event)
                );
            if (aligned && aligned.matches.length > 0) {
              translation[drag.axis] = aligned.translation[drag.axis];
              showCenterAlignGlyph(aligned.matches);
            } else {
              hud.hide(snapGlyph);
            }
          }
        } else if (drag.kind === 'ring') {
          const angle = ringAngleAt(
            drag.pivot,
            drag.axis,
            drag.ringU,
            drag.ringV
          );
          if (angle !== null) {
            let deltaDeg = THREE.MathUtils.radToDeg(angle - drag.startAngle);
            deltaDeg = ((deltaDeg + 540) % 360) - 180;
            rotation[drag.axis] = snapTo(
              drag.startRotation[drag.axis] + deltaDeg,
              drag.snapRotate,
              fine
            );
          }
        } else {
          const dx = event.clientX - drag.startX;
          const dy = event.clientY - drag.startY;
          const world = drag.cameraRight
            .clone()
            .multiplyScalar(dx * drag.worldPerPixel)
            .addScaledVector(drag.cameraUp, -dy * drag.worldPerPixel);
          // Geometry outranks the grid: a corner is a place someone meant,
          // and rounding it to the nearest whole step would land beside it.
          // Shift turns both off together, which is what it already means.
          const host = renderer.domElement;
          // Candidate projections are host-local pixels. Pointer events are
          // window-relative, so convert them before comparing distances; the
          // viewport normally sits below the top bar and beside the model tree.
          const pointer = hud.toLocal(event.clientX, event.clientY);
          const snapped =
            fine || !pointer
              ? null
              : resolveSnap(
                  moveSnaps,
                  pointer,
                  (point) =>
                    projectToScreen(
                      SNAP_PROJECT_SCRATCH.set(point.x, point.y, point.z),
                      context.activeCamera,
                      host.clientWidth,
                      host.clientHeight
                    ),
                  SNAP_RADIUS_PX * pointerSlack(event)
                );
          if (snapped) {
            // Land the handle itself on the point, so what the glyph marks is
            // exactly where the body ends up.
            const landed = translationToSnap(
              drag.startTranslation,
              drag.pivot,
              snapped.candidate.point
            );
            translation.x = landed.x;
            translation.y = landed.y;
            translation.z = landed.z;
            showSnapGlyph(snapped);
          } else {
            translation.x = snapTo(
              drag.startTranslation.x + world.x,
              drag.snapMove,
              fine
            );
            translation.y = snapTo(
              drag.startTranslation.y + world.y,
              drag.snapMove,
              fine
            );
            translation.z = snapTo(
              drag.startTranslation.z + world.z,
              drag.snapMove,
              fine
            );
            // No corner under the pointer: try lining centers up instead.
            // Raw (pre-grid) deltas feed the test so the grid cannot round
            // the drag out of the alignment window; each axis latches
            // independently, so centering on one axis or both just falls out.
            const aligned = fine
              ? null
              : alignTranslationToCenters(
                  drag.restingCenter,
                  {
                    x: drag.startTranslation.x + world.x,
                    y: drag.startTranslation.y + world.y,
                    z: drag.startTranslation.z + world.z
                  },
                  moveCenterTargets,
                  ['x', 'y', 'z'],
                  drag.worldPerPixel * SNAP_RADIUS_PX * pointerSlack(event)
                );
            if (aligned && aligned.matches.length > 0) {
              for (const match of aligned.matches) {
                translation[match.axis] = aligned.translation[match.axis];
              }
              showCenterAlignGlyph(aligned.matches);
            } else {
              hud.hide(snapGlyph);
            }
          }
        }
        // M10: in pivot mode the gizmo carries the pivot, and the body
        // stays where it is: the drag's move splits into the pivot's own
        // move and the translation that keeps the body still.
        let pivot: MovePreview['translation'] | undefined;
        // What the handle itself moved along its axis: in pivot mode the
        // HUD reads that, not the translation that keeps the body still.
        const handleTravel = translation[drag.axis];
        if (drag.pivotMode && drag.kind !== 'ring') {
          const step = pivotDragStep(drag.startTranslation, rotation, {
            x: translation.x - drag.startTranslation.x,
            y: translation.y - drag.startTranslation.y,
            z: translation.z - drag.startTranslation.z
          });
          pivot = {
            x: drag.startPivot.x + step.pivotDelta.x,
            y: drag.startPivot.y + step.pivotDelta.y,
            z: drag.startPivot.z + step.pivotDelta.z
          };
          moveCenterRef.current.set(pivot.x, pivot.y, pivot.z);
          translation.x = step.translation.x;
          translation.y = step.translation.y;
          translation.z = step.translation.z;
        }
        context.applyMovePreview(translation, rotation);
        // Live values go straight to the panel that shows them. Routing them
        // through workspace state instead would re-render the editor on every
        // pointer event for numbers the scene has already drawn.
        drag.pendingValues = {
          translation,
          rotation,
          ...(pivot ? { pivot } : {})
        };
        moveValuesSetterRef?.current?.(translation, rotation, {
          move: drag.snapMove,
          rotate: drag.snapRotate
        });
        const focus = { kind: drag.kind, axis: drag.axis };
        const value =
          drag.kind === 'ring'
            ? rotation[drag.axis]
            : drag.kind === 'axis'
              ? pivot
                ? handleTravel - drag.startTranslation[drag.axis]
                : translation[drag.axis]
              : undefined;
        updateMoveGizmoFocus(focus);
        positionMoveGizmoHud(event, focus, true, value);
        renderer.domElement.style.cursor = 'grabbing';
        requestRender();
        return;
      }
      if (edgeDrag && event.pointerId === edgeDrag.pointerId) {
        event.preventDefault();
        const rig = edgeRigRef.current;
        if (rig) {
          const dx = event.clientX - edgeDrag.startX;
          const dy = event.clientY - edgeDrag.startY;
          const projected = dx * edgeDrag.directionX + dy * edgeDrag.directionY;
          const raw = Math.max(
            0,
            edgeDrag.initialValue + projected / edgeDrag.pixelsPerUnit
          );
          // Round numbers as read at this zoom; free value skips the snap.
          const value = freeValue(event)
            ? Math.round(raw * 100) / 100
            : snapBlendValue(raw, edgeDrag.step, shownScaleRef.current);
          if (value !== rig.value()) {
            rig.setValue(value);
            // Every applied value goes to the previewer. It keeps one rebuild
            // in flight and drops superseded values, so the geometry follows
            // the hand at whatever rate the kernel can rebuild — no fixed
            // cadence sits between the two.
            if (value > 0 || edgeHandleRef.current?.allowRemoval) {
              traceFaceDrag('pointer', {
                value,
                ms: performance.now() - event.timeStamp
              });
              onEdgeRadiusPreviewRef.current(value);
            }
            requestRender();
          }
          renderer.domElement.style.cursor = 'grabbing';
        }
        return;
      }
      if (
        cylinderRadiusDrag &&
        event.pointerId === cylinderRadiusDrag.pointerId
      ) {
        event.preventDefault();
        const rig = cylinderRadiusRigRef.current;
        if (rig) {
          const dx = event.clientX - cylinderRadiusDrag.startX;
          const dy = event.clientY - cylinderRadiusDrag.startY;
          const projected =
            dx * cylinderRadiusDrag.directionX +
            dy * cylinderRadiusDrag.directionY;
          // The handle sits where the pointer names along its radial line,
          // so it stays under the hand as the wall grows toward the camera.
          // The press-time screen scale left it drifting well off the
          // pointer at large sizes, with its label under the cursor.
          let pointerTravel: number | null = null;
          if (cylinderRadiusDrag.grabTravel !== null) {
            const rect = renderer.domElement.getBoundingClientRect();
            pointerTravel = pointerAxisTravel(
              { x: event.clientX - rect.left, y: event.clientY - rect.top },
              context.activeCamera,
              rect,
              rig.origin,
              rig.direction,
              cylinderRadiusDrag,
              cylinderRadiusDrag.grabTravel
            );
          }
          const accumulatedDelta = cylinderDragRadialDelta({
            readsFromPointer: cylinderRadiusDrag.grabTravel !== null,
            pointerTravel,
            linearDelta:
              cylinderRadiusDrag.initialRadius -
              cylinderRadiusDrag.originalRadius +
              projected / cylinderRadiusDrag.pixelsPerUnit
          });
          if (accumulatedDelta === null) {
            // Past the radial line's vanishing point: the pointer names no
            // radius, so the handle and its value hold.
            renderer.domElement.style.cursor = 'grabbing';
            return;
          }
          const raw = radiusFromRadialDelta(
            cylinderRadiusDrag.originalRadius,
            accumulatedDelta
          );
          if (raw === null) {
            renderer.domElement.style.cursor = 'grabbing';
            return;
          }
          const snapped = freeValue(event)
            ? raw
            : snapCylinderRadius(
                raw,
                1 / cylinderRadiusDrag.pixelsPerUnit,
                cylinderDimensionModeRef.current
              );
          const value = radiusFromRadialDelta(
            cylinderRadiusDrag.originalRadius,
            snapped - cylinderRadiusDrag.originalRadius
          );
          if (value !== null && Math.abs(value - rig.value()) > 1e-9) {
            rig.setValue(value);
            traceFaceDrag('pointer', {
              value,
              ms: performance.now() - event.timeStamp
            });
            const usedProxy = queueCylinderRadiusProxy(value, event.timeStamp);
            onCylinderRadiusPreviewRef.current(value, !usedProxy);
            requestRender();
          }
          renderer.domElement.style.cursor = 'grabbing';
        }
        return;
      }
      if (offsetDrag && event.pointerId === offsetDrag.pointerId) {
        event.preventDefault();
        const rig = offsetRigRef.current;
        if (rig) {
          const dx = event.clientX - offsetDrag.startX;
          const dy = event.clientY - offsetDrag.startY;
          const raw =
            offsetDrag.initialOffset + screenDragValue(offsetDrag, dx, dy);
          // Zoom-adaptive snapping, matching the move gizmo; Shift = free.
          const snap = chooseMoveSnapStep(1 / offsetDrag.pixelsPerUnit);
          const value = freeValue(event)
            ? Math.round(raw * 100) / 100
            : Math.round(raw / snap) * snap;
          if (Math.abs(value - rig.value()) > 1e-9) {
            rig.setValue(value);
            traceFaceDrag('pointer', {
              value,
              ms: performance.now() - event.timeStamp
            });
            if (
              offsetDrag.exactPreviewOnly &&
              !offsetDrag.retaken &&
              value === 0
            ) {
              restoreOffsetBodyProxy();
            }
            const usedProxy =
              !offsetDrag.exactPreviewOnly &&
              queueOffsetBodyProxy(value, event.timeStamp);
            onOffsetPreviewRef.current(value, !usedProxy);
          }
          renderer.domElement.style.cursor = 'grabbing';
          requestRender();
        }
        return;
      }
      if (faceDrag && event.pointerId === faceDrag.pointerId) {
        event.preventDefault();
        const dx = event.clientX - faceDrag.startX;
        const dy = event.clientY - faceDrag.startY;
        const projected = dx * faceDrag.directionX + dy * faceDrag.directionY;
        const value =
          Math.round(
            Math.max(
              0.1,
              faceDrag.initialValue + projected / faceDrag.pixelsPerUnit
            ) * 10
          ) / 10;
        faceDrag.latestValue = value;
        const scale = value / faceDrag.initialValue;
        faceDrag.object.scale[faceDrag.axis] =
          faceDrag.initialScale[faceDrag.axis] * scale;
        faceDrag.object.position[faceDrag.axis] =
          faceDrag.initialPosition[faceDrag.axis] +
          (faceDrag.side * (value - faceDrag.initialValue)) / 2;
        renderer.domElement.style.cursor = 'grabbing';
        positionDragHud(event, value, faceDrag.axis);
        requestRender();
        return;
      }
      if (event.buttons !== 0) {
        return;
      }
      pendingHoverEvent = event;
      // I01: the reference hover rests where the pointer last moved, not
      // where the last applied frame saw it, so a re-read never goes back to
      // an older position than the move still waiting for its frame.
      if (
        sketchReferenceHoverApplies(
          sketchModeRef.current?.tool,
          event.pointerType
        )
      ) {
        lastReferenceHoverEvent = event;
      }
      // In a sketch the same move has already posed the sketch rig's guides
      // (`updateSketchInProgress` above), which change what is drawn without
      // asking for a render; those frames keep drawing as they always have.
      if (sketchModeRef.current) {
        requestRender();
      } else {
        requestHoverFrame();
      }
    };

    /**
     * Which drag owns this pointer, if any. `band` is the selection rubber
     * band, which is the one drag that never suppressed the browser's default
     * handling; the rest always have.
     */
    function pointerDragKind(event: PointerEvent): 'band' | 'handle' | null {
      const pointerId = event.pointerId;
      if (boxSelect !== null && boxSelect.pointerId === pointerId) {
        return 'band';
      }
      return (moveDrag !== null && moveDrag.pointerId === pointerId) ||
        sketchMoveRef.current?.pointerId === pointerId ||
        (offsetDrag !== null && offsetDrag.pointerId === pointerId) ||
        (cylinderRadiusDrag !== null &&
          cylinderRadiusDrag.pointerId === pointerId) ||
        (faceDrag !== null && faceDrag.pointerId === pointerId)
        ? 'handle'
        : null;
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (footprintDrag && event.pointerId === footprintDrag.pointerId) {
        event.preventDefault();
        moveFootprint(event);
        return;
      }
      const commandDrag = commandDragRef.current;
      const draggedRig = commandDrag
        ? commandRigsRef.current.get(commandDrag.valueId)?.rig
        : null;
      if (
        commandDrag &&
        draggedRig &&
        event.pointerId === commandDrag.pointerId
      ) {
        event.preventDefault();
        setRayFromEvent(event);
        // Angles in whole degrees and lengths in tenths, unless Shift asks
        // for the free value. A length rig snaps before it clamps, so a drag
        // past an end that is no tenth (a thread's 12.04 face) reaches it.
        const ownStep = commandHandlesRef.current.find(
          (handle) => handle.valueId === commandDrag.valueId
        )?.step;
        const step =
          ownStep !== undefined && ownStep > 0
            ? ownStep
            : draggedRig.kind === ANGLE_RIG_KIND
              ? 1
              : 0.1;
        // A whole count has no free value between its steps: Shift does not
        // lift its step, or the arrow would rest between teeth.
        const free = ownStep === undefined && freeValue(event);
        const snapsItself = draggedRig.kind === LINEAR_RIG_KIND;
        const next = draggedRig.valueFromRay?.(
          context.raycaster.ray,
          draggedRig.value(),
          snapsItself && !free ? step : undefined,
          { ray: commandDrag.grabRay, value: commandDrag.startValue }
        );
        if (next !== null && next !== undefined) {
          const value =
            free || snapsItself ? next : Math.round(next / step) * step;
          if (value !== draggedRig.value()) {
            draggedRig.setValue(value);
            onCommandHandlePreviewRef.current?.(
              commandDrag.valueId,
              draggedRig.value()
            );
          }
        }
        requestRender();
        return;
      }
      if (event.buttons === 0) {
        // Each picker asks for a draw only when its highlight changes: moving
        // along one candidate repaints nothing but the cursor, which is not
        // drawn by the canvas.
        const axisPickerRig = axisPickerRigRef.current;
        if (axisPickerRig) {
          axisPickerRig.group.updateMatrixWorld(true);
          setRayFromEvent(event);
          const axisHit = context.raycaster.intersectObjects(
            axisPickerRig.targets(),
            false
          )[0];
          const axisId =
            (axisHit?.object.userData.pickAxis as string | undefined) ?? null;
          if (axisPickerRig.setHover(axisId)) requestRender();
          if (axisId) {
            renderer.domElement.style.cursor = 'pointer';
            return;
          }
        }
        const curvePickerRig = curvePickerRigRef.current;
        if (curvePickerRig) {
          setRayFromEvent(event);
          const curveId = curvePickerRig.pick(
            context.raycaster.ray,
            curvePickThreshold(event)
          );
          if (curvePickerRig.setHover(curveId)) requestRender();
          if (curveId) {
            renderer.domElement.style.cursor = 'pointer';
            return;
          }
        }
        let overHandle = false;
        for (const { rig: commandRig } of commandRigsRef.current.values()) {
          if (!commandRig) continue;
          commandRig.group.updateMatrixWorld(true);
          setRayFromEvent(event);
          const over: boolean =
            !overHandle &&
            context.raycaster
              .intersectObjects(commandRig.group.children, true)
              .some((hit) => hit.object.userData.directHandle === true);
          setRigHot(commandRig, over);
          overHandle ||= over;
        }
        if (overHandle) {
          renderer.domElement.style.cursor = 'grab';
          return;
        }
      }
      lastPickListPointer = event;
      // Threshold tracking sees every event on purpose: it decides whether a
      // right-drag was a click, and sampling that at frame rate can miss the
      // moment the pointer crossed the threshold and came back.
      rightClickGesture.move(event.pointerId, event.clientX, event.clientY);
      if (event.buttons !== 0) {
        pendingHoverEvent = null;
        // A drag moves the pointer away from where the hover last rested.
        lastReferenceHoverEvent = null;
      }
      const dragKind = pointerDragKind(event);
      if (dragKind) {
        if (dragKind === 'handle') {
          // preventDefault has to happen while the event is being dispatched,
          // so it cannot wait for the frame that consumes the position. The
          // calls inside the handle branches are no-ops when the work is
          // deferred, and are kept because it often is not.
          event.preventDefault();
        }
        if (dragAppliedThisFrame) {
          pendingDragEvent = event;
        } else {
          dragAppliedThisFrame = true;
          applyPointerMove(event);
        }
        requestRender();
        return;
      }
      applyPointerMove(event);
    };

    /**
     * Orbit turns about the geometry under the cursor at gesture start, so a
     * detail being pointed at stays put while the view swings around it.
     * `pivotOn` keeps the camera still, so nothing shifts on screen; over
     * empty space the current pivot is kept.
     */
    function pivotOrbitOnCursor(event: PointerEvent) {
      const result = pick(event);
      if (result) {
        cameraRig.pivotOn(result.hit.point);
      }
    }

    // U09 footprint drag: the plane it draws on, where it started, and the
    // outline drawn while the exact solid catches up.
    let footprintDrag: {
      pointerId: number;
      frame: PlacementFrame;
      start: THREE.Vector3;
      end: THREE.Vector3;
      /** The press it began with. */
      press: PointerEvent;
      moved: boolean;
      /** The model follows it: no second finger may take it back. */
      reported: boolean;
    } | null = null;
    let footprintOutline: THREE.LineLoop | null = null;
    const drawFootprintOutline = () => {
      const drag = footprintDrag;
      const shape = footprintPickerRef.current?.shape;
      if (!drag || !shape) return;
      const u = new THREE.Vector3(
        drag.frame.u.x,
        drag.frame.u.y,
        drag.frame.u.z
      );
      const v = new THREE.Vector3(
        drag.frame.v.x,
        drag.frame.v.y,
        drag.frame.v.z
      );
      const delta = drag.end.clone().sub(drag.start);
      const along = delta.dot(u);
      const across = delta.dot(v);
      const points: THREE.Vector3[] = [];
      if (shape === 'rectangle') {
        points.push(
          drag.start.clone(),
          drag.start.clone().addScaledVector(u, along),
          drag.start
            .clone()
            .addScaledVector(u, along)
            .addScaledVector(v, across),
          drag.start.clone().addScaledVector(v, across)
        );
      } else {
        const radius = Math.hypot(along, across);
        for (let step = 0; step < 64; step += 1) {
          const angle = (step / 64) * Math.PI * 2;
          points.push(
            drag.start
              .clone()
              .addScaledVector(u, Math.cos(angle) * radius)
              .addScaledVector(v, Math.sin(angle) * radius)
          );
        }
      }
      if (!footprintOutline) {
        footprintOutline = new THREE.LineLoop(
          new THREE.BufferGeometry(),
          new THREE.LineBasicMaterial({
            color: SKETCH_COLOR,
            depthTest: false,
            transparent: true
          })
        );
        footprintOutline.renderOrder = 999;
        context.scene.add(footprintOutline);
      }
      footprintOutline.geometry.dispose();
      footprintOutline.geometry = new THREE.BufferGeometry().setFromPoints(
        points
      );
      requestRender();
    };
    const clearFootprintOutline = () => {
      if (!footprintOutline) return;
      context.scene.remove(footprintOutline);
      footprintOutline.geometry.dispose();
      (footprintOutline.material as THREE.Material).dispose();
      footprintOutline = null;
      requestRender();
    };
    const footprintGesture = (
      drag: NonNullable<typeof footprintDrag>,
      phase: FootprintGesture['phase']
    ): FootprintGesture => ({
      phase,
      frame: drag.frame,
      start: { x: drag.start.x, y: drag.start.y, z: drag.start.z },
      end: { x: drag.end.x, y: drag.end.y, z: drag.end.z },
      moved: drag.moved
    });
    /**
     * Starts a footprint where the press lands: on a flat face of a body the
     * command may stand on, else on the principal plane facing the view.
     */
    const beginFootprint = (event: PointerEvent): boolean => {
      const footprint = footprintPickerRef.current;
      if (!footprint) return false;
      // Unfiltered: a Body or Edge filter must not hide the face pressed on.
      const candidate = picker.pickFace(event, (bodyId) =>
        footprint.bodyIds.includes(bodyId)
      );
      setRayFromEvent(event);
      const ray = context.raycaster.ray;
      let frame: PlacementFrame | null = null;
      let start: THREE.Vector3 | null = null;
      const selection = candidate?.selection ?? null;
      if (selection && footprint.bodyIds.includes(selection.bodyId)) {
        const face = bodiesRef.current
          .find((body) => body.bodyId === selection.bodyId)
          ?.topology?.faces.find(
            (entry) => entry.topologyId === selection.topologyId
          );
        const geometry = face?.geometry;
        if (geometry?.surfaceType === 'plane') {
          // An imported flat face measured from its NURBS carries no exact
          // normal: the mesh's, at the point pressed, stands in for it.
          const meshed = candidate?.faceNormal;
          const normal =
            geometry.normal ?? (meshed ? meshNormal(meshed) : undefined);
          const on =
            (geometry.normal && (geometry.centroid ?? geometry.center)) ||
            candidate?.hit.point;
          if (normal && on) {
            frame = placementFrame(normal);
            // On the face's own plane, not the mesh's triangle under it.
            const hit = framePlaneHit(frame, on, ray.origin, ray.direction);
            start = hit ? new THREE.Vector3(hit.x, hit.y, hit.z) : null;
          }
        }
      }
      if (!frame || !start) {
        frame = principalFrameFor(ray.direction);
        const hit = framePlaneHit(
          frame,
          { x: 0, y: 0, z: 0 },
          ray.origin,
          ray.direction
        );
        start = hit ? new THREE.Vector3(hit.x, hit.y, hit.z) : null;
      }
      if (!start) return false;
      footprintDragActiveRef.current = true;
      footprintDrag = {
        pointerId: event.pointerId,
        frame,
        start,
        end: start.clone(),
        press: event,
        moved: false,
        reported: false
      };
      return true;
    };
    const moveFootprint = (event: PointerEvent) => {
      const drag = footprintDrag;
      if (!drag) return;
      setRayFromEvent(event);
      const ray = context.raycaster.ray;
      const hit = framePlaneHit(
        drag.frame,
        drag.start,
        ray.origin,
        ray.direction
      );
      if (hit) drag.end.set(hit.x, hit.y, hit.z);
      if (
        !drag.moved &&
        Math.hypot(
          event.clientX - drag.press.clientX,
          event.clientY - drag.press.clientY
        ) > 4
      ) {
        drag.moved = true;
      }
      if (!drag.moved) return;
      drawFootprintOutline();
      // A finger may yet be the first of two moving the view: the outline
      // alone follows it until then, so nothing has to be put back. Past
      // that it is a footprint for good, back near its press or not.
      if (
        !drag.reported &&
        event.pointerType === 'touch' &&
        strokeMayYield(drag.press, event, event.timeStamp)
      ) {
        return;
      }
      drag.reported = true;
      onFootprintRef.current?.(footprintGesture(drag, 'move'));
    };
    const endFootprint = (event: PointerEvent, report: boolean) => {
      const drag = footprintDrag;
      if (!drag) return;
      footprintDrag = null;
      footprintDragActiveRef.current = false;
      clearFootprintOutline();
      gestures.release(event, null);
      if (report) onFootprintRef.current?.(footprintGesture(drag, 'end'));
    };
    retireFootprintRef.current = () => {
      const drag = footprintDrag;
      if (!drag) return;
      footprintDrag = null;
      footprintDragActiveRef.current = false;
      clearFootprintOutline();
      gestures.release(drag.pointerId, null);
    };

    const handlePointerDown = (event: PointerEvent) => {
      sketchReentryPresses = [
        sketchReentryPresses[1],
        event.button === 0 &&
          !sketchModeRef.current &&
          (canEditSketchRef.current?.() ?? false)
      ];
      if (
        sketchMovePointerGate.press(
          sketchMoveRef.current?.pointerId,
          event.pointerId
        )
      ) {
        // A second pointer while one holds a sketch object: not a second
        // move, not a selection, not an orbit. Taking it would retarget the
        // gesture tracking out from under the drag, and it stays ignored
        // until its own release, even if the drag ends first.
        event.preventDefault();
        return;
      }
      // Several paths below cancel this press, which keeps the browser from
      // moving focus off a toolbar tile; release it here as a click would.
      releaseFocusOutside(host);
      lastPickListPointer = event;
      if (!topologyPickList.contains(event.target)) {
        topologyPickList.hide();
      }
      pendingHoverEvent = null;
      cameraRig.cancelTween();
      if (event.button === 2) {
        rightClickGesture.begin(event.pointerId, event.clientX, event.clientY);
        if (event.ctrlKey || event.metaKey) {
          pivotOrbitOnCursor(event);
        }
        rightPanStartTarget = cameraRig.controls.target.clone();
        return;
      }
      if (event.button === 1 && middleDragRef.current === 'orbit') {
        pivotOrbitOnCursor(event);
        return;
      }
      if (event.button !== 0) {
        return;
      }
      gestures.begin(event);
      // The viewport owns unmodified drag for box selection. Shift hands the
      // same left-button gesture to OrbitControls, whose modifier swap is
      // armed so it rotates rather than pans. A stationary Shift+click still
      // falls through to additive selection on release.
      if (event.shiftKey && !sketchModeRef.current) {
        shiftOrbitPointerId = event.pointerId;
        cameraRig.setShiftOrbitActive(true);
        pivotOrbitOnCursor(event);
        return;
      }
      const moveHit = pickMoveGizmo(event);
      if (moveHit && movePreviewRef.current) {
        const activeMove = movePreviewRef.current;
        const data = moveHit.object.userData as {
          kind: MoveHandleKind;
          axis?: MoveAxis;
        };
        const axis = data.axis ?? 'x';
        // A sketch is not a body, so every body contributes snap points and
        // alignment centers when one is being moved.
        const movingBodyId =
          activeMove.target === 'sketch' ? null : activeMove.bodyId;
        // Measured, not assumed: this walk is the pre-drag stall the feel
        // plan's row 2.2 exists for, so its cost is visible to the probe.
        const placingPivot =
          activeMove.pivotMode === true && data.kind !== 'ring';
        timed('move.snapCollect', () => {
          moveSnaps = collectMoveSnaps(movingBodyId);
          moveCenterTargets = collectCenterAlignTargets(movingBodyId);
          // M10: a pivot goes on the moving body's own corners, midpoints
          // and centres too, read where the preview shows the body now.
          if (placingPivot && movingBodyId !== null)
            moveSnaps = [
              ...moveSnaps,
              ...collectPosedBodySnaps(movingBodyId, activeMove)
            ];
        });
        if (import.meta.env.OZ_PERF === '1') {
          const scope = window as typeof window & {
            __ozMoveSnapCandidates?: { snaps: number; centers: number };
          };
          scope.__ozMoveSnapCandidates = {
            snaps: moveSnaps.length,
            centers: moveCenterTargets.length
          };
        }
        const pivot = moveGizmoGroup.position.clone();
        const worldPerPixel = worldPerPixelAt(pivot);
        const gizmoScale =
          (moveGizmoGroup.userData.gizmoScale as number | undefined) ?? 10;
        const ringRadiusPx =
          (gizmoScale * 0.85) / Math.max(worldPerPixel, 1e-9);
        const drag: MoveDragState = {
          pointerId: event.pointerId,
          kind: data.kind,
          axis,
          pivot,
          axisDirection: MOVE_AXIS_VECTORS[axis],
          startT: 0,
          ringU: new THREE.Vector3(1, 0, 0),
          ringV: new THREE.Vector3(0, 1, 0),
          startAngle: 0,
          startX: event.clientX,
          startY: event.clientY,
          cameraRight: new THREE.Vector3()
            .setFromMatrixColumn(context.activeCamera.matrixWorld, 0)
            .normalize(),
          cameraUp: new THREE.Vector3()
            .setFromMatrixColumn(context.activeCamera.matrixWorld, 1)
            .normalize(),
          worldPerPixel,
          startTranslation: { ...activeMove.translation },
          startRotation: { ...activeMove.rotationDeg },
          restingCenter: moveCenterRef.current.clone(),
          snapMove: chooseMoveSnapStep(worldPerPixel),
          snapRotate: chooseRotateSnapStep((ringRadiusPx * Math.PI) / 180),
          pendingValues: null,
          pivotMode: placingPivot,
          startPivot: moveCenterRef.current.clone()
        };
        setRayFromEvent(event);
        if (data.kind === 'axis') {
          const t = closestAxisT(
            context.raycaster.ray,
            pivot,
            drag.axisDirection
          );
          if (t === null) {
            beginBoxSelect(event);
            return;
          }
          drag.startT = t;
        } else if (data.kind === 'ring') {
          const basis = ringBasis(axis);
          drag.ringU = basis.u;
          drag.ringV = basis.v;
          const angle = ringAngleAt(pivot, axis, basis.u, basis.v);
          if (angle === null) {
            beginBoxSelect(event);
            return;
          }
          drag.startAngle = angle;
        }
        moveDrag = drag;
        moveDragActiveRef.current = true;
        onDirectManipulationChangeRef.current(true, 'move');
        const focus = { kind: data.kind, axis };
        updateMoveGizmoFocus(focus);
        positionMoveGizmoHud(event, focus, true);
        gestures.capture(event);
        event.preventDefault();
        return;
      }
      if (sketchModeRef.current && event.button === 0) {
        // A press on the selected object's grab point is a move, never an
        // orbit; anywhere else falls through to what a press always did.
        // With Shift or Cmd/Ctrl held it is a selection toggle instead, so a
        // selected entity can be dropped from the set.
        if (
          !(event.shiftKey || togglesSelection(event)) &&
          beginSketchMove(event)
        ) {
          return;
        }
        const mode = sketchModeRef.current;
        if (mode.tool === 'select' && !mode.drawing) {
          // A drag under Select sweeps a selection box over the entities,
          // as it does over bodies; a press that stays put is still a click.
          beginBoxSelect(event);
          boxSelect!.sketch = true;
          gestures.begin(event);
          return;
        }
        const gesture = sketchGestureRef.current;
        beforeSketchStroke = latestSketchPointerEvent;
        const point = sketchPointAt(event);
        rememberPlacedSnap(point);
        if (
          point &&
          ((mode.tool === 'rectangle' &&
            mode.rectangleMode !== 'three-point') ||
            mode.tool === 'polygon' ||
            (mode.tool === 'circle' && mode.circleMode !== 'three-point'))
        ) {
          if (!gesture.dragStart) {
            finishSketchNumericEntry();
            gesture.dragStart = point;
            gesture.awaitingSecondPoint = false;
          }
          gesture.pointerId = event.pointerId;
          gesture.moved = false;
          gestures.capture(event, null);
          onSketchDrawingChangeRef.current(true);
          event.preventDefault();
        } else if (
          point &&
          (mode.tool === 'line' ||
            mode.tool === 'arc' ||
            mode.tool === 'ellipse' ||
            mode.tool === 'spline' ||
            (mode.tool === 'circle' && mode.circleMode === 'three-point') ||
            (mode.tool === 'rectangle' &&
              mode.rectangleMode === 'three-point') ||
            mode.tool === 'slot' ||
            mode.tool === 'point')
        ) {
          gesture.pointerId = event.pointerId;
          gesture.moved = false;
          gesture.pressPoint = point;
          // Park the camera for the press: a drawing tool's drag is a stroke,
          // never an orbit. Rectangle and circle already claim the pointer
          // this way; the click-placed tools left it to the controls, so a
          // slightly moving press swung the view off the sketch plane.
          gestures.capture(event, null);
          event.preventDefault();
        }
        gestures.begin(event);
        return;
      }
      const armedCylinderRig = cylinderRadiusRigRef.current;
      const cylinderTarget = cylinderRadiusHandleRef.current;
      if (armedCylinderRig && cylinderTarget) {
        setRayFromEvent(event);
        const handleHits = context.raycaster
          .intersectObjects(armedCylinderRig.group.children, true)
          .filter((hit) => hit.object.userData.directHandle === true);
        if (
          handleHits.length > 0 &&
          cylinderTarget.locked &&
          onRetakeLockedHandleRef.current?.() !== true
        ) {
          lockedHandlePointerId = event.pointerId;
          gestures.capture(event, null);
          event.preventDefault();
          return;
        }
        if (handleHits.length > 0) {
          const screen = screenDirectionFor(
            armedCylinderRig.group.position,
            armedCylinderRig.direction
          );
          const initialRadius = armedCylinderRig.value();
          const pressRect = renderer.domElement.getBoundingClientRect();
          const pressTravel = pointerAxisTravel(
            {
              x: event.clientX - pressRect.left,
              y: event.clientY - pressRect.top
            },
            context.activeCamera,
            pressRect,
            armedCylinderRig.origin,
            armedCylinderRig.direction,
            screen,
            0
          );
          cylinderRadiusDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            directionX: screen.directionX,
            directionY: screen.directionY,
            pixelsPerUnit: screen.pixelsPerUnit,
            bodyId: cylinderTarget.bodyId,
            topologyId: cylinderTarget.topologyId,
            axisStart: new THREE.Vector3(
              cylinderTarget.axisStart.x,
              cylinderTarget.axisStart.y,
              cylinderTarget.axisStart.z
            ),
            axisEnd: new THREE.Vector3(
              cylinderTarget.axisEnd.x,
              cylinderTarget.axisEnd.y,
              cylinderTarget.axisEnd.z
            ),
            initialHitPoint: new THREE.Vector3(
              cylinderTarget.point.x,
              cylinderTarget.point.y,
              cylinderTarget.point.z
            ),
            radialDirection: new THREE.Vector3(
              cylinderTarget.radialDirection.x,
              cylinderTarget.radialDirection.y,
              cylinderTarget.radialDirection.z
            ),
            originalRadius: cylinderTarget.originalRadius,
            initialRadius,
            retaken: cylinderTarget.locked === true,
            grabTravel:
              pressTravel === null
                ? null
                : pressTravel - (initialRadius - cylinderTarget.originalRadius),
            readsFromPointer: screen.readsFromPointer
          };
          beginCylinderRadiusProxy(cylinderTarget);
          cylinderRadiusDragActiveRef.current = true;
          onDirectManipulationChangeRef.current(true);
          gestures.capture(event);
          event.preventDefault();
          return;
        }
      }
      // U09: the in-place command's handles, then its axis lines and sketch
      // curves. All are armed precisely to be grabbed, so they take the
      // press first.
      if (event.button === 0 && commandRigsRef.current.size > 0) {
        setRayFromEvent(event);
        for (const [valueId, { rig }] of commandRigsRef.current) {
          if (!rig) continue;
          // Its scale changes every frame; a press before the next render
          // must not test against last frame's matrices.
          rig.group.updateMatrixWorld(true);
          const grabbed = context.raycaster
            .intersectObjects(rig.group.children, true)
            .some((hit) => hit.object.userData.directHandle === true);
          if (!grabbed) continue;
          commandDragRef.current = {
            pointerId: event.pointerId,
            valueId,
            startValue: rig.value(),
            grabRay: context.raycaster.ray.clone()
          };
          onDirectManipulationChangeRef.current(true);
          gestures.capture(event, 'grabbing');
          event.preventDefault();
          return;
        }
      }
      // U09: a primitive's footprint. Its arrows above take the press first,
      // so a press anywhere else draws a new footprint.
      if (event.button === 0 && beginFootprint(event)) {
        gestures.capture(event, null);
        event.preventDefault();
        return;
      }
      const axisPickerRig = axisPickerRigRef.current;
      if (axisPickerRig && event.button === 0) {
        // A rig armed since the last render has no world matrices yet.
        axisPickerRig.group.updateMatrixWorld(true);
        setRayFromEvent(event);
        const axisHit = context.raycaster.intersectObjects(
          axisPickerRig.targets(),
          false
        )[0];
        const axisId = axisHit?.object.userData.pickAxis as string | undefined;
        if (axisId) {
          // The press is the line's, as a locked handle's is: its release
          // must not also pick the edge or face drawn under the line, which
          // an in-place command would take as another axis (U09).
          lockedHandlePointerId = event.pointerId;
          gestures.capture(event, null);
          event.preventDefault();
          onPickAxisRef.current?.(axisId);
          requestRender();
          return;
        }
      }
      const curvePickerRig = curvePickerRigRef.current;
      if (curvePickerRig && event.button === 0) {
        setRayFromEvent(event);
        const curveId = curvePickerRig.pick(
          context.raycaster.ray,
          curvePickThreshold(event)
        );
        if (curveId) {
          // The press is the curve's, as an axis line's is: its release must
          // not also land on what is under it (a bend's sheet, which takes a
          // click as its fixed region).
          lockedHandlePointerId = event.pointerId;
          gestures.capture(event, null);
          event.preventDefault();
          onPickCurveRef.current?.(curveId, addsToSelection(event));
          requestRender();
          return;
        }
      }
      const armedRig = offsetRigRef.current;
      if (armedRig) {
        setRayFromEvent(event);
        const handleHits = context.raycaster
          .intersectObjects(armedRig.group.children, true)
          .filter((hit) => hit.object.userData.directHandle === true);
        // Another selected region's arrow drives the same value: the drag
        // still runs through the armed rig, only the chip moves to the arrow
        // in the hand.
        const follower =
          handleHits.length > 0 ? null : regionFollowerUnderRay();
        if (handleHits.length > 0 || follower) {
          const retaking = offsetHandleRef.current?.locked === true;
          if (
            retaking &&
            (follower || onRetakeLockedHandleRef.current?.() !== true)
          ) {
            lockedHandlePointerId = event.pointerId;
            gestures.capture(event, null);
            event.preventDefault();
            return;
          }
          beginOffsetDrag(armedRig, follower, event, event, retaking);
          event.preventDefault();
          return;
        }
        // Mouse and Pencil can push or pull the armed face directly. A finger
        // swipe across the face is an orbit. The arrow above edits on touch.
        const armedTarget = offsetHandleRef.current;
        if (
          event.pointerType !== 'touch' &&
          armedTarget &&
          !armedTarget.locked
        ) {
          const hit = pick(event)?.selection;
          const shown = selectedTopologyRef.current;
          if (
            hit?.kind === 'face' &&
            hit.bodyId === armedTarget.bodyId &&
            (hit.topologyId === armedTarget.topologyId ||
              (shown?.kind === 'face' &&
                shown.bodyId === hit.bodyId &&
                shown.topologyId === hit.topologyId))
          ) {
            beginBoxSelect(event);
            boxSelect!.faceGrab = true;
            return;
          }
        }
      }
      const armedEdgeRig = edgeRigRef.current;
      if (armedEdgeRig) {
        setRayFromEvent(event);
        const edgeHits = context.raycaster
          .intersectObjects(armedEdgeRig.group.children, true)
          .filter((hit) => hit.object.userData.directHandle === true);
        if (edgeHits.length > 0) {
          const screen = screenDirectionFor(
            armedEdgeRig.group.position,
            armedEdgeRig.direction
          );
          const placement = edgeRigBuiltRef.current?.placement;
          const pixelsPerUnit = screen.pixelsPerUnit * (placement?.reach ?? 1);
          edgeDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            directionX: screen.directionX,
            directionY: screen.directionY,
            // The arrow moves `reach` per unit of value along its own
            // projected direction, so it stays under the pointer.
            pixelsPerUnit,
            step: blendDragStep(pixelsPerUnit, shownScaleRef.current),
            initialValue: armedEdgeRig.value()
          };
          beginEdgeGhost();
          edgeDragActiveRef.current = true;
          onDirectManipulationChangeRef.current(true);
          gestures.capture(event);
          event.preventDefault();
          return;
        }
      }
      // While any direct-manipulation handle is armed, the handles own
      // dragging — the legacy box resize would fight the gesture. So does an
      // armed command whose handles have not been drawn yet.
      if (
        onBoxSelectRegionsRef.current ||
        dragsHeldByCommandRef.current ||
        cylinderRadiusRigRef.current ||
        offsetRigRef.current ||
        edgeRigRef.current
      ) {
        beginBoxSelect(event);
        return;
      }
      const result = pick(event);
      if (
        !result?.faceNormal ||
        result.selection?.kind !== 'face' ||
        !editableBodyIdsRef.current.has(result.selection.bodyId)
      ) {
        beginBoxSelect(event);
        return;
      }
      const object = context.objectsByBodyId.get(result.selection.bodyId);
      if (!object) {
        beginBoxSelect(event);
        return;
      }
      const direction = directEditDirectionFromNormal(result.faceNormal);
      const size = new THREE.Box3()
        .setFromObject(object)
        .getSize(new THREE.Vector3());
      const initialValue = size[direction.axis];
      if (!Number.isFinite(initialValue) || initialValue <= 0) {
        beginBoxSelect(event);
        return;
      }

      const rect = renderer.domElement.getBoundingClientRect();
      const projectedStart = result.hit.point
        .clone()
        .project(context.activeCamera);
      const projectedEnd = result.hit.point
        .clone()
        .add(result.faceNormal)
        .project(context.activeCamera);
      const projectedX = ((projectedEnd.x - projectedStart.x) * rect.width) / 2;
      const projectedY =
        (-(projectedEnd.y - projectedStart.y) * rect.height) / 2;
      const projectedLength = Math.hypot(projectedX, projectedY);
      const distance = Math.max(
        camera.position.distanceTo(result.hit.point),
        1
      );
      const fallbackPixelsPerUnit =
        context.projection === 'orthographic'
          ? (rect.height * orthographic.zoom) /
            Math.max(orthographic.top - orthographic.bottom, 0.0001)
          : rect.height /
            (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * distance);
      const useProjectedDirection =
        projectedLength >= fallbackPixelsPerUnit * 0.15;

      faceDrag = {
        pointerId: event.pointerId,
        selection: result.selection,
        detail: {
          point: {
            x: result.hit.point.x,
            y: result.hit.point.y,
            z: result.hit.point.z
          },
          normal: result.faceNormal
            ? {
                x: result.faceNormal.x,
                y: result.faceNormal.y,
                z: result.faceNormal.z
              }
            : undefined
        },
        object,
        axis: direction.axis,
        side: direction.side,
        initialValue,
        latestValue: initialValue,
        startX: event.clientX,
        startY: event.clientY,
        directionX: useProjectedDirection ? projectedX / projectedLength : 0,
        directionY: useProjectedDirection ? projectedY / projectedLength : -1,
        pixelsPerUnit: Math.max(
          useProjectedDirection ? projectedLength : fallbackPixelsPerUnit,
          0.1
        ),
        initialPosition: object.position.clone(),
        initialScale: object.scale.clone()
      };
      gestures.capture(event, null);
      onDirectManipulationChangeRef.current(true, 'face');
      positionDragHud(event, initialValue, direction.axis);
      event.preventDefault();
    };
    const handlePointerUp = (event: PointerEvent) => {
      // A gesture until a selection click claims it (`selectAtPointer`).
      if (event.button === 0) gestureReleases = [gestureReleases[1], true];
      if (
        sketchMovePointerGate.release(event.pointerId) ||
        sketchMovePointerRole(
          sketchMoveRef.current?.pointerId,
          event.pointerId
        ) === 'other'
      ) {
        // Only the pointer holding the drag can end it, and a pointer the
        // viewport ignored stays ignored through its own release.
        return;
      }
      // The last pointer position may still be waiting for a frame. Apply it
      // before the release is handled, or the drag settles on the
      // second-to-last position and that is what gets committed.
      if (pendingDragEvent && pendingDragEvent.pointerId === event.pointerId) {
        const finalMove = pendingDragEvent;
        pendingDragEvent = null;
        applyPointerMove(finalMove);
      }
      const commandDrag = commandDragRef.current;
      if (commandDrag && event.pointerId === commandDrag.pointerId) {
        commandDragRef.current = null;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event, 'grab');
        const rig = commandRigsRef.current.get(commandDrag.valueId)?.rig;
        if (rig && rig.value() !== commandDrag.startValue) {
          onCommandHandleReleaseRef.current?.(commandDrag.valueId, rig.value());
        }
        requestRender();
        return;
      }
      if (footprintDrag && event.pointerId === footprintDrag.pointerId) {
        moveFootprint(event);
        endFootprint(event, true);
        return;
      }
      if (event.pointerId === shiftOrbitPointerId) {
        shiftOrbitPointerId = null;
        cameraRig.setShiftOrbitActive(false);
      }
      if (event.pointerId === lockedHandlePointerId) {
        lockedHandlePointerId = null;
        gestures.release(event, null);
        return;
      }
      if (boxSelect?.sketch && event.pointerId === boxSelect.pointerId) {
        const started = boxSelect;
        boxSelect = null;
        hud.hide(selectionBand);
        const from = hud.toLocal(started.startX, started.startY);
        const to = hud.toLocal(event.clientX, event.clientY);
        const rect =
          from && to ? rectFromDrag(from.x, from.y, to.x, to.y) : null;
        const rig = sketchRigRef.current;
        if (rect && isBoxSelectDrag(rect) && rig && sketchModeRef.current) {
          gestures.release(event, null);
          const host = renderer.domElement;
          const camera = cameraRig.activeCamera;
          const toScreen = (point: THREE.Vector3) => {
            const projected = point.clone().project(camera);
            return {
              x: ((projected.x + 1) / 2) * host.clientWidth,
              y: ((1 - projected.y) / 2) * host.clientHeight
            };
          };
          onSketchBoxSelectRef.current?.(
            sketchObjectsInBox(
              rig.objectOutlines().map(({ id, runs }) => ({
                id,
                runs: runs.map((run) => run.map(toScreen))
              })),
              rect,
              boxSelectMode(started.startX, event.clientX)
            ),
            event.shiftKey || togglesSelection(event)
          );
          requestRender();
          return;
        }
        // A press that never travelled falls through to the sketch's own
        // click selection below.
      }
      if (boxSelect && event.pointerId === boxSelect.pointerId) {
        const started = boxSelect;
        boxSelect = null;
        hud.hide(selectionBand);
        gestures.release(event, null);
        const from = hud.toLocal(started.startX, started.startY);
        const to = hud.toLocal(event.clientX, event.clientY);
        const rect =
          from && to ? rectFromDrag(from.x, from.y, to.x, to.y) : null;
        if (!rect || !isBoxSelectDrag(rect)) {
          // A press that never travelled is still an ordinary selection click.
          selectAtPointer(event);
          return;
        }
        depthCycle = null;
        const host = renderer.domElement;
        const sweepMode = boxSelectMode(started.startX, event.clientX);
        const projectionOptions = {
          camera: cameraRig.activeCamera,
          width: host.clientWidth,
          height: host.clientHeight
        };
        if (started.regions) {
          onBoxSelectRegionsRef.current?.(
            regionsInBox(
              profilePickTargetsRef.current,
              rect,
              sweepMode,
              projectionOptions
            ),
            togglesSelection(event)
          );
          return;
        }
        const liveBodies = bodiesRef.current.filter(
          (body) => !body.consumed && !assemblyViewport.drawsCopy(body.bodyId)
        );
        const filter = selectionFilterRef.current;
        const onTopology = onBoxSelectTopologyRef.current;
        // A Face or Edge filter says what the sweep is for; every other
        // filter keeps taking whole bodies.
        if ((filter === 'face' || filter === 'edge') && onTopology) {
          // Without X-ray, wireframe hides every face and shaded hides
          // every edge: a sweep takes nothing it cannot see.
          if (
            !xrayRef.current &&
            ((filter === 'face' && displayModeRef.current === 'wireframe') ||
              (filter === 'edge' && displayModeRef.current === 'shaded'))
          ) {
            onTopology([], filter);
            return;
          }
          onTopology(
            timed('viewer.boxSelectTopology', () =>
              topologyInBox(
                liveBodies.map((body) => {
                  const pose = assemblyViewport.poseOf(body.bodyId);
                  return {
                    bodyId: body.bodyId,
                    positions: posedPositions(body.mesh.vertices, pose),
                    indices: body.mesh.indices,
                    // Its edges carry points of their own: at the pose too.
                    topology: posedTopology(body.topology, pose),
                    // A translucent appearance draws without depth writes.
                    occludes: (body.opacity ?? 1) >= 1
                  };
                }),
                rect,
                sweepMode,
                {
                  ...projectionOptions,
                  kind: filter,
                  // Wireframe draws rear edges without face occlusion too.
                  selectThrough:
                    xrayRef.current ||
                    (filter === 'edge' &&
                      displayModeRef.current === 'wireframe'),
                  clippingPlane: sectionViewRef.current
                    ? sectionClippingPlane(sectionViewRef.current)
                    : null
                }
              )
            ),
            filter
          );
          return;
        }
        onBoxSelectRef.current(
          bodiesInBox(
            liveBodies.map((body) => ({
              bodyId: body.bodyId,
              // Kernel meshes are already world-space, so no placement is
              // applied here either — see createObjectForBody. Only an
              // assembly's pose is.
              positions: posedPositions(
                body.mesh.vertices,
                assemblyViewport.poseOf(body.bodyId)
              ),
              indices: body.mesh.indices
            })),
            rect,
            sweepMode,
            projectionOptions
          )
        );
        return;
      }
      if (event.button === 2) {
        const panStartTarget = rightPanStartTarget;
        rightPanStartTarget = null;
        if (
          panStartTarget &&
          cameraRig.controls.target.distanceToSquared(panStartTarget) >
            RIGHT_PAN_TARGET_EPSILON * RIGHT_PAN_TARGET_EPSILON
        ) {
          // OrbitControls changed the camera target, so this gesture panned
          // even if this element missed or coalesced its pointermove events.
          rightClickGesture.markDragged(event.pointerId);
        }
        if (
          rightClickGesture.end(
            event.pointerId,
            event.clientX,
            event.clientY
          ) &&
          // Build's pick list and context menu act on topology; Assemble
          // has neither.
          !assemblyViewport.active
        ) {
          // Shift+right-click keeps to the pick alone, with no Select other.
          openViewportContextMenu(event, !event.shiftKey);
        }
        return;
      }
      if (moveDrag && event.pointerId === moveDrag.pointerId) {
        const released = moveDrag.pendingValues;
        publishMoveDragResult(moveDrag);
        moveDrag = null;
        moveSnaps = [];
        hud.hide(snapGlyph);
        moveDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false, 'move');
        gestures.release(event, null);
        const moveFocus = moveGizmoFocusFromHit(pickMoveGizmo(event));
        updateMoveGizmoFocus(moveFocus);
        if (moveFocus) {
          positionMoveGizmoHud(
            event,
            moveFocus,
            false,
            heldMoveAmount(moveFocus, released)
          );
          renderer.domElement.style.cursor = 'grab';
        } else {
          moveGizmoHud.hidden = true;
          renderer.domElement.style.cursor = '';
        }
        return;
      }
      if (sketchModeRef.current && event.button === 0) {
        const sketchMove = sketchMoveRef.current;
        if (sketchMove && sketchMove.pointerId === event.pointerId) {
          if (sketchMove.active) {
            gestures.release(event, null);
            finishSketchMove(sketchMove, true);
            return;
          }
          sketchMoveRef.current = null;
          // S05: a press on a member of a multi-selection that never
          // travelled is the click it was before the drag existed, and
          // falls through to the click selection below.
          if (sketchMove.group.length === 0) {
            // The press never travelled: a click on the selected object's
            // own handle. The selection path below raycasts only drawn
            // curves, and a centre or text origin is not on one, so it
            // would read as empty canvas and deselect; the object stays
            // selected instead.
            gestures.release(event, null);
            requestRender();
            return;
          }
        }
        const mode = sketchModeRef.current;
        const rig = sketchRigRef.current;
        const gesture = sketchGestureRef.current;
        const point = sketchPointAt(event);
        rememberPlacedSnap(point);
        const moved = gestures.hasMoved(event);
        gestures.release(event, null);
        // I01: the Project tool picks model edges and faces through the
        // sketch plane; the host projects them into the sketch.
        if (sketchToolTakesReference(mode.tool)) {
          if (!moved) {
            const candidate = sketchReferencePick(picker.pickAll(event));
            onSelectTopologyRef.current(candidate?.selection ?? null, false);
          }
          requestRender();
          return;
        }
        if (mode.tool === 'select' && !moved) {
          setRayFromEvent(event);
          const pickThreshold =
            worldPerPixelAt(
              new THREE.Vector3(
                mode.basis.origin.x,
                mode.basis.origin.y,
                mode.basis.origin.z
              )
            ) * 8;
          const objectId =
            rig?.pickObject(context.raycaster, pickThreshold) ?? null;
          // `sketchPointAt` above already resolved the snap under the cursor;
          // surface it when it names a constraint-schema point.
          const snapPoint =
            activeSketchSnap?.sourceId && activeSketchSnap.pointRef
              ? {
                  objectId: activeSketchSnap.sourceId,
                  point: activeSketchSnap.pointRef
                }
              : null;
          const planePoint = screenRayToPlanePoint(
            context.raycaster.ray.origin,
            context.raycaster.ray.direction,
            mode.basis
          );
          const consumed = onSketchSelectObjectRef.current(
            objectId,
            snapPoint,
            { x: event.clientX, y: event.clientY },
            planePoint ? { x: planePoint.x, y: planePoint.y } : null,
            activeSketchSnap && !snapPoint
              ? {
                  kind: activeSketchSnap.kind,
                  ...(activeSketchSnap.sourceId
                    ? { sourceId: activeSketchSnap.sourceId }
                    : {})
                }
              : null,
            event.shiftKey || togglesSelection(event)
          );
          if (!objectId && consumed !== true) {
            const profile = picker.pick(event)?.region;
            if (profile) {
              onSelectRegionRef.current(profile, {
                additive: event.shiftKey,
                toggle: togglesSelection(event)
              });
            }
          }
          requestRender();
          return;
        }
        if (gesture.dragStart) {
          gestures.release(event, null);
          if (!moved && !gesture.awaitingSecondPoint) {
            gesture.awaitingSecondPoint = true;
            onSketchDrawingChangeRef.current(true);
            requestRender();
            return;
          }
          if (point && mode.tool === 'circle') {
            const object =
              mode.circleMode === 'two-point-diameter'
                ? circleObjectFromDiameter(gesture.dragStart, point)
                : sketchObjectFromDrag(mode.tool, gesture.dragStart, point);
            if (object) {
              commitSketchObject(object);
            }
          }
          if (point && (mode.tool === 'rectangle' || mode.tool === 'polygon')) {
            const shape = dragCompositeShape(
              mode.tool,
              mode.rectangleMode,
              mode.polygonSides,
              gesture.dragStart,
              point
            );
            if (shape) {
              commitSketchComposite(shape);
            }
          }
          gesture.dragStart = null;
          gesture.awaitingSecondPoint = false;
          rig?.setInProgress(null, false);
          finishSketchNumericEntry();
          onSketchDrawingChangeRef.current(false);
          requestRender();
          return;
        }
        if (mode.tool === 'point' && point && !moved) {
          // I01: one click places a point where it snapped.
          onSketchCommitRef.current({
            objectKind: 'point',
            x: point.x,
            y: point.y
          });
          requestRender();
          return;
        }
        if (mode.tool === 'slot' && point && !moved) {
          if (!gesture.circleFirst) {
            finishSketchNumericEntry();
            gesture.circleFirst = point;
            onSketchDrawingChangeRef.current(true);
          } else if (!slotDraft) {
            if (
              Math.hypot(
                point.x - gesture.circleFirst.x,
                point.y - gesture.circleFirst.y
              ) >= MIN_COMPOSITE_SIZE
            ) {
              slotDraft = {
                first: gesture.circleFirst,
                second: point,
                pointerRadius: 0
              };
              hideSketchDimLabel();
              renderSlotPlacement();
              showSlotChips(event);
              onSketchSlotStageRef.current?.('radius');
            }
          } else if (slotEntry) {
            slotEntry.cancel();
          } else {
            slotDraft.pointerRadius = slotRadiusAt(
              slotDraft.first,
              slotDraft.second,
              point
            );
            const shape = renderSlotPlacement();
            if (shape) {
              placeSlot(shape);
            } else {
              showSlotSizeRefusal(event);
            }
          }
          requestRender();
          return;
        }
        if (
          mode.tool === 'rectangle' &&
          mode.rectangleMode === 'three-point' &&
          point &&
          !moved
        ) {
          if (!gesture.circleFirst) {
            gesture.circleFirst = point;
            onSketchDrawingChangeRef.current(true);
          } else if (!gesture.circleSecond) {
            if (
              Math.hypot(
                point.x - gesture.circleFirst.x,
                point.y - gesture.circleFirst.y
              ) >= 0.5
            ) {
              gesture.circleSecond = point;
            }
          } else {
            const shape = threePointRectangleShape(
              gesture.circleFirst,
              gesture.circleSecond,
              point
            );
            if (isCompositeShape(shape)) {
              commitSketchComposite(shape);
              gesture.circleFirst = null;
              gesture.circleSecond = null;
              rig?.setInProgress(null, false);
              hideSketchDimLabel();
              onSketchDrawingChangeRef.current(false);
            } else {
              positionSketchDimLabel(event, shape.refusal, false);
            }
          }
          requestRender();
          return;
        }
        if (
          mode.tool === 'circle' &&
          mode.circleMode === 'three-point' &&
          point &&
          !moved
        ) {
          if (!gesture.circleFirst) {
            gesture.circleFirst = point;
            onSketchDrawingChangeRef.current(true);
          } else if (!gesture.circleSecond) {
            if (
              Math.hypot(
                point.x - gesture.circleFirst.x,
                point.y - gesture.circleFirst.y
              ) >= 0.5
            ) {
              gesture.circleSecond = point;
            }
          } else {
            const circle = circleObjectFromThreePoints(
              gesture.circleFirst,
              gesture.circleSecond,
              point
            );
            if (circle) {
              commitSketchObject(circle);
              gesture.circleFirst = null;
              gesture.circleSecond = null;
              rig?.setInProgress(null, false);
              hideSketchDimLabel();
              onSketchDrawingChangeRef.current(false);
            } else {
              positionSketchDimLabel(
                event,
                'Points cannot define a stable circle',
                false
              );
            }
          }
          requestRender();
          return;
        }
        if (mode.tool === 'text' && point && !moved) {
          // One click places the baseline origin; everything else about a text
          // object is the card's draft, so there is no drag and no second
          // click. A draft the card cannot place (no string, a size that
          // does not resolve, over budget, a solve in flight) places nothing
          // here either: one rule decides for both.
          const draft = mode.textDraft;
          if (
            draft &&
            canPlaceTextDraft(
              draft,
              mode.parameterScope,
              {
                busy: mode.textDraftBusy,
                budgetError: mode.textDraftBudgetError
              },
              mode.units
            )
          ) {
            commitSketchObject(textObjectFromPoint(point, draft));
          }
          requestRender();
          return;
        }
        if (mode.tool === 'line' && point && moved && gesture.pressPoint) {
          // Press-and-drag draws one segment from the press to the release,
          // continuing a chain when one is open. Same locking as a click.
          const anchor = gesture.chainAnchor ?? gesture.pressPoint;
          const locked = lockSketchLine(event, anchor, point);
          const object = lineObjectFromPoints(anchor, locked.point);
          if (object) {
            finishSketchNumericEntry();
            commitSketchObject(object);
            gesture.chainAnchor = locked.point;
            onSketchDrawingChangeRef.current(true);
          }
          gesture.pressPoint = null;
          requestRender();
        }
        if (mode.tool === 'line' && point && !moved) {
          gesture.pressPoint = null;
          if (!gesture.chainAnchor) {
            finishSketchNumericEntry();
            gesture.chainAnchor = point;
            onSketchDrawingChangeRef.current(true);
          } else {
            const locked = lockSketchLine(event, gesture.chainAnchor, point);
            const object = lineObjectFromPoints(
              gesture.chainAnchor,
              locked.point
            );
            if (object) {
              commitSketchObject(object);
              gesture.chainAnchor = locked.point;
            }
          }
          requestRender();
        }
        if (
          (mode.tool === 'ellipse' || mode.tool === 'spline') &&
          point &&
          !moved
        ) {
          placeSketchCurvePoint(event, point);
          requestRender();
          return;
        }
        if (mode.tool === 'arc' && point && !moved) {
          if (!gesture.arcCenter) {
            gesture.arcCenter = point;
            onSketchDrawingChangeRef.current(true);
          } else if (!gesture.arcStart) {
            if (
              Math.hypot(
                point.x - gesture.arcCenter.x,
                point.y - gesture.arcCenter.y
              ) >= 0.5
            ) {
              gesture.arcStart = point;
            }
          } else {
            const object = arcObjectFromPoints(
              tangentSketchArcCenter(
                event,
                gesture.arcCenter,
                gesture.arcStart
              ),
              gesture.arcStart,
              point
            );
            if (object) {
              commitSketchObject(object);
              gesture.arcCenter = null;
              gesture.arcStart = null;
              rig?.setInProgress(null, false);
              hideSketchDimLabel();
              onSketchDrawingChangeRef.current(false);
            }
          }
          requestRender();
        }
        return;
      }
      if (edgeDrag && event.pointerId === edgeDrag.pointerId) {
        const completed = edgeDrag;
        edgeDrag = null;
        edgeDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event, 'grab');
        const rig = edgeRigRef.current;
        const finalValue = rig?.value() ?? 0;
        const moved = Math.hypot(
          event.clientX - completed.startX,
          event.clientY - completed.startY
        );
        if (moved < 4) {
          rig?.setValue(completed.initialValue);
          clearEdgeGhost();
          onEdgeCancelRef.current();
          selectAtPointer(event);
          return;
        }
        depthCycle = null;
        if (
          rig &&
          (finalValue > 1e-9 || edgeHandleRef.current?.allowRemoval) &&
          Math.abs(finalValue - completed.initialValue) > 1e-9
        ) {
          // The ghost stays while the release is checked; the bodies the
          // check lands drop it.
          onEdgeCommitRef.current(finalValue);
        } else {
          clearEdgeGhost();
          onEdgeCancelRef.current();
        }
        return;
      }
      if (
        cylinderRadiusDrag &&
        event.pointerId === cylinderRadiusDrag.pointerId
      ) {
        const completed = cylinderRadiusDrag;
        cylinderRadiusDrag = null;
        cylinderRadiusDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event, 'grab');
        const rig = cylinderRadiusRigRef.current;
        const finalRadius = rig?.value() ?? completed.originalRadius;
        const moved = Math.hypot(
          event.clientX - completed.startX,
          event.clientY - completed.startY
        );
        if (moved < 4) {
          endCylinderRadiusDragWithoutCommit(completed, { resetRig: true });
          // A press on a handle still validating is no click on the model:
          // it leaves the pick and the release as they were.
          if (!completed.retaken) selectAtPointer(event);
          return;
        }
        depthCycle = null;
        if (rig && Math.abs(finalRadius - completed.originalRadius) > 1e-9) {
          queueCylinderRadiusProxy(finalRadius);
          if (!onCylinderRadiusCommitRef.current(finalRadius)) {
            // A retaken drag whose radius cannot start an edit lands the
            // release it set aside, as an abandoned one does.
            if (completed.retaken)
              endCylinderRadiusDragWithoutCommit(completed, {
                resetRig: false
              });
            else restoreCylinderRadiusProxy();
          }
        } else {
          endCylinderRadiusDragWithoutCommit(completed, {
            atOriginal: true,
            resetRig: false
          });
        }
        return;
      }
      if (offsetDrag && event.pointerId === offsetDrag.pointerId) {
        const completed = offsetDrag;
        offsetDrag = null;
        // Letting go makes the pulled material solid at once, before the
        // commit lands; the ghost of the old part stays until it does.
        syncOffsetVeil();
        requestRender();
        offsetDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event, 'grab');
        const rig = offsetRigRef.current;
        const finalOffset = rig?.value() ?? 0;
        const moved = Math.hypot(
          event.clientX - completed.startX,
          event.clientY - completed.startY
        );
        if (moved < 4) {
          endOffsetDragWithoutCommit(completed.initialOffset, {
            resetRig: true,
            clearGhost: !completed.retaken
          });
          // A press on a handle still validating is no click on the model:
          // it leaves the pick and the release as they were.
          if (!completed.retaken) selectAtPointer(event);
          return;
        }
        depthCycle = null;
        if (
          rig &&
          Math.abs(finalOffset - completed.initialOffset) > 1e-9 &&
          Math.abs(finalOffset) > 1e-9
        ) {
          // If the worker hasn't replaced the deformed mesh yet, the held
          // proxy can show the release value solid without a veil cap.
          if (!completed.exactPreviewOnly || offsetBodyProxy)
            queueOffsetBodyProxy(finalOffset);
          // A refusal may retain the last accepted exact shape. The
          // re-armed handle follows that projection, never the refused input.
          // The Total the chip read at release, so the commit can name it
          // beside the change the history records.
          const total =
            rig === offsetRigRef.current
              ? offsetTotalReading({
                  rawValue: finalOffset,
                  mode: offsetChipModeRef.current,
                  span:
                    offsetHandleRef.current?.totalBaseline ??
                    offsetExtentRef.current,
                  sense: offsetHandleRef.current?.totalSense ?? 1
                })
              : null;
          const outcome = onOffsetCommitRef.current(
            finalOffset,
            total === null ? undefined : { total }
          );
          if (outcome === 'blocked') {
            endOffsetDragWithoutCommit(completed.initialOffset, {
              resetRig: true,
              clearGhost: true
            });
          } else if (outcome === 'refused') {
            rig.setValue(offsetHandleRef.current?.initialValue ?? 0);
            clearOffsetGhost();
            restoreOffsetBodyProxy();
          }
        } else {
          endOffsetDragWithoutCommit(completed.initialOffset, {
            atOriginal: Math.abs(finalOffset) <= 1e-9,
            resetRig: false,
            clearGhost: true
          });
        }
        return;
      }
      if (faceDrag && event.pointerId === faceDrag.pointerId) {
        const completed = faceDrag;
        const moved = Math.hypot(
          event.clientX - completed.startX,
          event.clientY - completed.startY
        );
        restoreFaceDrag();
        faceDrag = null;
        onDirectManipulationChangeRef.current(false, 'face');
        if (moved < 4) {
          selectAtPointer(event);
          return;
        }
        depthCycle = null;
        // Primitive faces complete through this path rather than the generic
        // click below, so a completed resize keeps its original selection.
        cameraRig.pivotOn(
          new THREE.Vector3(
            completed.detail.point.x,
            completed.detail.point.y,
            completed.detail.point.z
          )
        );
        onSelectTopologyRef.current(
          completed.selection,
          false,
          completed.detail
        );
        if (moved >= 4 && completed.latestValue !== completed.initialValue) {
          onResizePrimitiveFaceRef.current({
            bodyId: completed.selection.bodyId,
            axis: completed.axis,
            value: completed.latestValue
          });
        }
        return;
      }
      if (event.button !== 0) {
        return;
      }
      const press = gestures.track(event);
      if (!press) {
        return;
      }
      const stayedPut = !press.moved;
      gestures.release(event, null);
      if (stayedPut) {
        selectAtPointer(event);
      } else {
        depthCycle = null;
      }
    };
    const handlePointerCancel = (event: PointerEvent) => {
      if (
        sketchMovePointerGate.release(event.pointerId) ||
        sketchMovePointerRole(
          sketchMoveRef.current?.pointerId,
          event.pointerId
        ) === 'other'
      ) {
        // Cancelling a pointer the viewport ignored must not reset the
        // gesture state the held drag still owns.
        return;
      }
      pendingHoverEvent = null;
      // An abandoned footprint keeps what it drew, as a release would.
      if (footprintDrag && event.pointerId === footprintDrag.pointerId) {
        endFootprint(event, true);
      }
      if (event.pointerId === lockedHandlePointerId) {
        lockedHandlePointerId = null;
        gestures.release(event, null);
      }
      if (sketchMoveRef.current?.pointerId === event.pointerId) {
        const drag = sketchMoveRef.current;
        gestures.release(event, '');
        finishSketchMove(drag, false);
      }
      // An abandoned command drag lets go of the handle where it was: the
      // value it reached stays previewed, as a release would leave it.
      const commandDrag = commandDragRef.current;
      if (commandDrag && commandDrag.pointerId === event.pointerId) {
        commandDragRef.current = null;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event, 'grab');
        const rig = commandRigsRef.current.get(commandDrag.valueId)?.rig;
        if (rig && rig.value() !== commandDrag.startValue) {
          onCommandHandleReleaseRef.current?.(commandDrag.valueId, rig.value());
        }
        requestRender();
      }
      // A cancelled gesture discards its pending position rather than
      // applying it: the drag is being abandoned, not completed.
      if (pendingDragEvent && pendingDragEvent.pointerId === event.pointerId) {
        pendingDragEvent = null;
      }
      if (event.pointerId === shiftOrbitPointerId) {
        shiftOrbitPointerId = null;
        cameraRig.setShiftOrbitActive(false);
      }
      if (boxSelect && event.pointerId === boxSelect.pointerId) {
        boxSelect = null;
        hud.hide(selectionBand);
        gestures.release(event, null);
      }
      if (edgeDrag && event.pointerId === edgeDrag.pointerId) {
        const initialValue = edgeDrag.initialValue;
        edgeDrag = null;
        edgeDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event);
        edgeRigRef.current?.setValue(initialValue);
        clearEdgeGhost();
        onEdgeCancelRef.current();
        requestRender();
      }
      if (
        cylinderRadiusDrag &&
        event.pointerId === cylinderRadiusDrag.pointerId
      ) {
        const originalRadius = cylinderRadiusDrag.originalRadius;
        cylinderRadiusDrag = null;
        cylinderRadiusDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event);
        cylinderRadiusRigRef.current?.setValue(originalRadius);
        restoreCylinderRadiusProxy();
        onCylinderRadiusCancelRef.current();
        requestRender();
      }
      if (offsetDrag && event.pointerId === offsetDrag.pointerId) {
        const initialOffset = offsetDrag.initialOffset;
        offsetDrag = null;
        offsetDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false);
        gestures.release(event);
        offsetRigRef.current?.setValue(initialOffset);
        restoreOffsetBodyProxy();
        onOffsetCancelRef.current();
        requestRender();
      }
      if (moveDrag && event.pointerId === moveDrag.pointerId) {
        publishMoveDragResult(moveDrag);
        moveDrag = null;
        moveSnaps = [];
        hud.hide(snapGlyph);
        moveDragActiveRef.current = false;
        onDirectManipulationChangeRef.current(false, 'move');
        gestures.release(event);
        clearMoveGizmoHover();
      }
      if (faceDrag && event.pointerId === faceDrag.pointerId) {
        restoreFaceDrag();
        faceDrag = null;
        onDirectManipulationChangeRef.current(false, 'face');
      }
      rightClickGesture.cancel(event.pointerId);
      rightPanStartTarget = null;
      gestures.reset();
    };
    /**
     * Lets go of the stroke a finger had just begun when a second one lands,
     * because the two are moving the view. Nothing is drawn, and the points
     * placed before this press stay placed. A handle or geometry drag keeps
     * its finger (false).
     */
    const yieldStroke = (pointerId: number): boolean => {
      const mode = sketchModeRef.current;
      const press = gestures.active;
      if (footprintDrag?.pointerId === pointerId) {
        // The model already follows it: only its own release ends it.
        if (footprintDrag.reported) return false;
        retireFootprintRef.current?.();
      } else if (
        mode &&
        mode.tool !== 'select' &&
        press?.pointerId === pointerId &&
        press.captured
      ) {
        const gesture = sketchGestureRef.current;
        const rig = sketchRigRef.current;
        if (pendingDragEvent?.pointerId === pointerId) pendingDragEvent = null;
        gestures.release(pointerId, null);
        gesture.pressPoint = null;
        if (gesture.dragStart && !gesture.awaitingSecondPoint) {
          // This press placed the corner or centre; an earlier tap did not.
          gesture.dragStart = null;
          rig?.setInProgress(null, false);
          onSketchDrawingChangeRef.current(false);
        } else if (mode.drawing && beforeSketchStroke) {
          // Back to the preview from before it followed this finger.
          updateSketchInProgress(beforeSketchStroke);
        }
        rig?.setInference(null);
        hideSketchSnapMarker();
        hideSketchDimLabel();
        sketchCenterTarget.hidden = true;
      } else {
        return false;
      }
      touchLoupe.hide();
      requestRender();
      return true;
    };
    const handlePointerLeave = () => {
      pendingHoverEvent = null;
      lastReferenceHoverEvent = null;
      sketchPointerOnCanvas = false;
      sketchRigRef.current?.setInference(null);
      sketchCenterTarget.hidden = true;
      if (moveDrag) {
        return;
      }
      clearMoveGizmoHover();
      applyHover(null);
      updateSketchEditHover(null);
      hud.hide(measurePreviewChip);
      hud.hide(snapGlyph);
      // What a sketch tool drew under the pointer goes with it. A move over
      // the canvas asks for its own frame; nothing after this one would.
      if (sketchRigRef.current) requestRender();
    };
    const handleDocumentPointerDown = (event: PointerEvent) => {
      if (
        topologyPickList.visible &&
        !topologyPickList.contains(event.target) &&
        event.target !== renderer.domElement
      ) {
        topologyPickList.hide();
      }
    };
    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    const handleDoubleClick = (event: MouseEvent) => {
      if (gestureReleases[0] || gestureReleases[1]) return;
      // M10: a point pick's clicks are picks; a double click selects nothing,
      // including the one whose second click just finished the pick.
      if (
        onPointPickRef.current ||
        (lastPointPickAt !== null &&
          event.timeStamp - lastPointPickAt < POINT_PICK_DOUBLE_CLICK_MS)
      )
        return;
      depthCycle = null;
      // Two quick picks on two different edges added both to the fillet;
      // they are not a double click on either. The touch recognizer's
      // double tap reads finger taps; a native double click (which may carry
      // no pointer type from a pen) reads mouse and pen clicks.
      if (
        pickPairSplitAcrossEdges(
          (event as Partial<PointerEvent>).pointerType === 'touch'
            ? fingerPicks
            : clickPicks,
          event.timeStamp
        )
      )
        return;
      // Double-clicking an edge takes the whole smooth run it belongs to.
      // Rounding a lip means selecting every edge around it, and a filleted
      // rim is a run of lines and arcs rather than one edge.
      const picked = picker.pick(event);
      // S06: a finished sketch's curve or region re-opens that sketch, as
      // its History row's double-click does.
      const reentry = sketchReentryId(picked, Boolean(sketchModeRef.current));
      if (
        reentry &&
        sketchReentryPresses[0] &&
        sketchReentryPresses[1] &&
        onEditSketchRef.current?.(reentry)
      )
        return;
      if (picked?.selection?.kind === 'edge' && picked.selection.topologyId) {
        const body = bodiesRef.current.find(
          (candidate) => candidate.bodyId === picked.selection?.bodyId
        );
        const edges = body?.topology?.edges;
        if (edges) {
          const chain = edgeRunSelections(
            edges,
            picked.selection.topologyId,
            picked.selection.bodyId
          );
          if (chain.length > 1) {
            onSelectEdgeChainRef.current(chain);
            return;
          }
        }
      }
      // A face or isolated edge is still an address on its owning body.
      // Promote that hit after the edge-run shortcut so double-clicking the
      // solid selects the whole body without changing the active filter.
      if (picked?.selection) {
        onSelectTopologyRef.current(
          { bodyId: picked.selection.bodyId, kind: 'body' },
          addsToSelection(event)
        );
        return;
      }
      // Like F, the user's own camera move (`autoCameraMove`), asked for
      // even with nothing yet to frame.
      noteCameraRequest(context);
      if (bodyGroup.children.length === 0) {
        return;
      }
      // Like F: keep the view direction, frame into the clear stage.
      const fill = fitFill(renderer.domElement);
      const pose = computeFitPose(
        camera,
        bodyGroup.children,
        cameraRig.viewDirection(),
        fill.margin,
        measureFitFrame(renderer.domElement),
        fill
      );
      noteFit(stageCameraRef, renderer.domElement);
      cameraRig.startTween(
        pose,
        () => {
          if (context.projection === 'orthographic') {
            cameraRig.syncOrthographic(true);
          }
        },
        { ease: viewJumpEase }
      );
    };

    const handleContextMenu = (event: MouseEvent) => {
      // Browsers may dispatch this before the right-button gesture finishes.
      // Suppress the native menu here; pointerup decides whether to open ours.
      event.preventDefault();
      const pointerType = (event as PointerEvent).pointerType;
      // Touch and pen long-presses arrive as contextmenu PointerEvents rather
      // than a secondary-button pointerup. Use that native gesture without
      // changing the mouse right-click path above. While a finger is down the
      // touch layer times its own long press, so the browser's is not a
      // second menu.
      if (
        pointerType &&
        pointerType !== 'mouse' &&
        !(pointerType === 'touch' && touchNavigation.active) &&
        !sketchModeRef.current &&
        !assemblyViewport.active
      ) {
        event.stopPropagation();
        openViewportContextMenu(event, true);
      }
    };
    // The canvas listener alone is not enough: HUD chips and the CSS2D label
    // layer sit above the canvas, and a right-click landing on them surfaces
    // the browser's own menu (Safari offers "Save Image As…" for the canvas
    // beneath). The host wrapper sees the event whichever layer was hit.
    host.addEventListener('contextmenu', handleContextMenu);

    // L02: fingers navigate unless the first one lands on something to drag
    // (viewer/touchNavigation.ts). Mouse and pen take the handlers above.
    const openTouchContextMenu = (event: PointerEvent) => {
      // Build's pick list and context menu act on topology; Assemble has
      // neither. The same order as a stationary right-click.
      if (assemblyViewport.active) return;
      openViewportContextMenu(event, true);
    };
    const touchNavigation = createTouchNavigation({
      pressDown: handlePointerDown,
      pressClaimed: (event) => {
        // Another pointer holds a sketch move and the gate ignores this one:
        // it stays ignored, as it was before touch had a layer of its own.
        if (sketchMovePointerGate.ignores(event.pointerId)) return true;
        if (sketchMoveRef.current?.pointerId === event.pointerId) return true;
        // Touch can tap to select, but a drag from the face or grid orbits.
        if (boxSelect?.pointerId === event.pointerId) return false;
        const press = gestures.active;
        return press?.pointerId === event.pointerId && press.captured;
      },
      pressMove: (event) => {
        handlePointerMove(event);
        // A finger drawing or moving sketch geometry hides its own point.
        if (sketchModeRef.current) {
          touchLoupe.follow(event.clientX, event.clientY);
          requestRender();
        }
      },
      pressUp: (event, tapCount) => {
        touchLoupe.hide();
        recognizerTapCount = tapCount ?? null;
        try {
          handlePointerUp(event);
        } finally {
          recognizerTapCount = null;
        }
      },
      pressCancel: (event) => {
        touchLoupe.hide();
        handlePointerCancel(event);
      },
      abandonPress: (pointerId) => {
        if (boxSelect?.pointerId === pointerId) {
          boxSelect = null;
          hud.hide(selectionBand);
        }
        gestures.release(pointerId, '');
      },
      yieldPress: yieldStroke,
      // Once a Pencil is in use, it draws; a finger moves the view.
      navigationOnly: () => {
        const mode = sketchModeRef.current;
        return (
          penSeen &&
          pencilDrawsOnlyRef.current &&
          mode !== null &&
          mode.tool !== 'select'
        );
      },
      canOrbit: () => cameraRig.controls.enableRotate,
      beginOrbit: (press) => {
        pivotOrbitOnCursor(press);
        cameraRig.beginOrbitDrag();
        renderer.domElement.dataset.touchOrbit = 'true';
      },
      orbitBy: (deltaX, deltaY) => cameraRig.orbitByPixels(deltaX, deltaY),
      beginPinch: () => {
        // It marks a point on the glass, which the view is leaving.
        hideSketchSnapMarker();
        cameraRig.beginPinchDrag();
      },
      panBy: (deltaX, deltaY) => cameraRig.panByPixels(deltaX, deltaY),
      zoomBy: (scale, x, y) => cameraRig.zoomByPinch(scale, x, y),
      endNavigation: () => {
        delete renderer.domElement.dataset.touchOrbit;
        cameraRig.endOrbitDrag();
      },
      longPress: openTouchContextMenu,
      doubleTap: handleDoubleClick,
      history: (step) => onTouchHistoryRef.current?.(step),
      now: () => performance.now(),
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle)
    });
    // iPadOS reclaims a background tab's GPU memory by losing the context.
    // three.js restores its own state; the frozen shadow map and the baked
    // environment are render targets whose contents went with it.
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      renderer.domElement.dataset.contextLost = 'true';
      stationaryDraws.reset();
      // Teardown removes this listener before `forceContextLoss`, so only
      // a loss the browser imposed is counted (and not in a hidden tab).
      trackGpuLost();
    };
    const handleContextRestored = () => {
      delete renderer.domElement.dataset.contextLost;
      stationaryDraws = createStationaryTimer();
      if (profile.environment) {
        const previous = scene.environment;
        scene.environment = createStudioEnvironment(renderer);
        previous?.dispose();
      }
      refreshShadowMap();
      ambientOcclusion?.invalidate();
      resizePending = true;
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener(
      'webglcontextrestored',
      handleContextRestored
    );
    /** When the last finger lifted: the browser's own dblclick follows it. */
    let lastTouchEndAt = Number.NEGATIVE_INFINITY;
    // Palm rejection: a hand resting on the glass while a pen writes. iPadOS
    // rejects most palms itself; these catch the contacts it lets through.
    let penSeen = false;
    let penPointerId: number | null = null;
    let penLiftedAt = Number.NEGATIVE_INFINITY;
    /** Fingers ignored until they lift: palms, and touches a pen displaced. */
    const rejectedTouches = new Set<number>();
    /** The press that placed a comment, whose release is consumed too. */
    let placementPointerId: number | null = null;
    const routePointerDown = (event: PointerEvent) => {
      // L08: while a comment is being placed the primary press is the
      // placement and nothing else: no handle, box selection, orbit or
      // click selection starts from it. A touch tap reaches the same
      // placement through `selectAtPointer`.
      if (
        commentPlacingRef.current &&
        event.pointerType !== 'touch' &&
        event.button === 0
      ) {
        event.stopImmediatePropagation();
        event.preventDefault();
        placementPointerId = event.pointerId;
        placeCommentRef.current?.(event);
        return;
      }
      if (event.pointerType === 'pen') {
        penSeen = true;
        penPointerId = event.pointerId;
        // Whatever the fingers were doing was most likely the palm landing.
        for (const id of touchNavigation.abandon()) rejectedTouches.add(id);
      }
      if (event.pointerType === 'touch') {
        // OrbitControls would run its own one-finger rotate and pinch beside
        // these; it listens on this element after this capture listener.
        event.stopImmediatePropagation();
        if (
          penPointerId !== null ||
          performance.now() - penLiftedAt < PALM_REJECT_AFTER_PEN_MS
        ) {
          rejectedTouches.add(event.pointerId);
          return;
        }
        touchNavigation.down(event);
        return;
      }
      handlePointerDown(event);
    };
    const routePointerMove = (event: PointerEvent) => {
      if (rejectedTouches.has(event.pointerId)) return;
      if (!touchNavigation.move(event)) handlePointerMove(event);
    };
    /** True when the event was a rejected finger's, now forgotten. */
    const releaseRejected = (event: PointerEvent) => {
      if (event.pointerId === penPointerId) {
        penPointerId = null;
        penLiftedAt = performance.now();
      }
      return rejectedTouches.delete(event.pointerId);
    };
    const routePointerUp = (event: PointerEvent) => {
      if (event.pointerId === placementPointerId) {
        placementPointerId = null;
        event.stopImmediatePropagation();
        return;
      }
      if (releaseRejected(event)) return;
      if (!touchNavigation.up(event)) {
        handlePointerUp(event);
      } else if (!touchNavigation.active) {
        lastTouchEndAt = performance.now();
      }
    };
    // A face resize that loses its capture with no pointerup or cancel
    // (the canvas left the page, say) ends where a cancel would: put back.
    // After an ordinary release this follows the pointerup and finds no drag.
    const handleLostPointerCapture = (event: PointerEvent) => {
      if (!faceDrag || event.pointerId !== faceDrag.pointerId) return;
      restoreFaceDrag();
      faceDrag = null;
      onDirectManipulationChangeRef.current(false, 'face');
      requestRender();
    };
    const routePointerCancel = (event: PointerEvent) => {
      if (releaseRejected(event)) return;
      if (!touchNavigation.cancel(event)) {
        handlePointerCancel(event);
      } else if (!touchNavigation.active) {
        lastTouchEndAt = performance.now();
      }
    };
    const cancelTouchEndingOutsideCanvas = (event: PointerEvent) => {
      // Navigation can release the first finger's capture before it lifts.
      // If it lifts over a tray or another overlay, retire that contact
      // without turning the off-canvas release into a pick or history tap.
      if (
        event.pointerType === 'touch' &&
        event.target !== renderer.domElement &&
        touchNavigation.cancel(event) &&
        !touchNavigation.active
      ) {
        lastTouchEndAt = performance.now();
      }
    };
    const routeDoubleClick = (event: MouseEvent) => {
      // A double tap already ran as one; this is the browser's echo of it.
      if (
        touchNavigation.active ||
        performance.now() - lastTouchEndAt < TOUCH_DBLCLICK_ECHO_MS
      ) {
        return;
      }
      handleDoubleClick(event);
    };
    // Safari's own pinch would zoom the page around the canvas.
    const preventPageGesture = (event: Event) => event.preventDefault();
    for (const type of SAFARI_GESTURE_EVENTS) {
      host.addEventListener(type, preventPageGesture, { passive: false });
    }

    const releaseTapThroughGuard = guardTapThrough(renderer.domElement);
    window.addEventListener('pointerdown', touchNavigation.notePress, true);
    renderer.domElement.addEventListener('pointermove', routePointerMove, true);
    renderer.domElement.addEventListener('pointerdown', routePointerDown, true);
    renderer.domElement.addEventListener('pointerup', routePointerUp, true);
    renderer.domElement.addEventListener(
      'pointercancel',
      routePointerCancel,
      true
    );
    renderer.domElement.addEventListener(
      'lostpointercapture',
      handleLostPointerCapture
    );
    document.addEventListener(
      'pointerup',
      cancelTouchEndingOutsideCanvas,
      true
    );
    document.addEventListener(
      'pointercancel',
      cancelTouchEndingOutsideCanvas,
      true
    );
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('dblclick', routeDoubleClick);
    renderer.domElement.addEventListener('contextmenu', handleContextMenu);

    const lastQuaternion = new THREE.Quaternion();
    /**
     * Frames drawn, for the one contract no other hook can express: that the
     * loop goes back to sleep. It is on-demand, so a still scene should stop
     * counting entirely — and a single condition stuck true (a retired
     * overlay that never finished fading, say) pins it at full rate for the
     * rest of the session with nothing on screen to show for it.
     */
    let framesDrawn = 0;
    /**
     * Whether the previous frame kept the loop awake. A frame that follows a
     * sleep sees the whole idle gap on the clock, which is not animation time.
     */
    let loopWasAnimating = false;
    /**
     * Whether only the ambient occlusion fade kept it awake. Those frames are
     * drawn at rest, so they say nothing about how fast the device navigates.
     */
    let loopOnlyFading = false;
    const resetAnimationContinuity = () => {
      navigationResolution.reset();
      loopWasAnimating = false;
    };
    document.addEventListener('visibilitychange', resetAnimationContinuity);
    function denseOffsetDrag() {
      return (
        offsetDrag !== null &&
        !offsetBodyProxy &&
        context.renderedBodies?.some(
          (body) =>
            body.bodyId === offsetHandleRef.current?.bodyId &&
            denseBodyNeedsPreparation(body)
        ) === true
      );
    }
    function animate(now: number) {
      // A sequence of full draws of a dense thread can queue seconds of old
      // handle positions ahead of the next exact mesh. Continue feeding the
      // geometry worker with the latest input while the previous draw finishes.
      if (denseOffsetDrag() && stationaryDraws.waitingForFullSize()) {
        const move = pendingDragEvent;
        pendingDragEvent = null;
        dragAppliedThisFrame = false;
        if (move) applyPointerMove(move);
        animationFrame = window.requestAnimationFrame(animate);
        return;
      }
      if (automaticFrame && stationaryDraws.waitingForFullSize()) {
        // Apply the pointer hit immediately. Only a changed highlight requests
        // a draw and preempts the wait for an automatic fade or camera glide.
        if (pendingHoverEvent) {
          const hover = pendingHoverEvent;
          pendingHoverEvent = null;
          applyHoverAt(hover);
        }
        if (automaticFrame) {
          animationFrame = window.requestAnimationFrame(animate);
          return;
        }
      }
      automaticFrame = false;
      animationFrame = null;
      // Read and cleared before anything this frame can ask again: a request
      // made while the frame runs is drawn by it and by the next one too,
      // exactly as when every frame drew.
      const drawRequested = drawPending;
      drawPending = false;
      const frameStarted = performance.now();
      const continuous =
        loopWasAnimating &&
        !loopOnlyFading &&
        document.visibilityState !== 'hidden';
      // The view cube's widget can remount with the chrome; follow whichever
      // link is current, and push it the camera at once so its hit layer is
      // not waiting for the next turn.
      const link = orientationRef.current;
      if (link !== cubeLink) {
        releaseCubeLink?.();
        cubeLink = link;
        releaseCubeLink = link?.attachOverlay(requestRender) ?? null;
        cubeLinkFresh = true;
        if (link?.element) cubeOverlay.setFonts(readCubeFonts(link.element));
      }
      // Measured before this frame writes anything, so the read finds layout
      // already clean instead of forcing it.
      const cubeElement = cubeLink?.element;
      if (cubeElement) {
        const cube = cubeElement.getBoundingClientRect();
        const canvasBox = renderer.domElement.getBoundingClientRect();
        cubeBox = {
          left: cube.left - canvasBox.left,
          top: cube.top - canvasBox.top,
          width: cube.width
        };
      } else {
        cubeBox = null;
      }
      if (resizePending) {
        resizePending = false;
        stationaryDraws.reset();
        const width = viewerHost.clientWidth;
        const height = viewerHost.clientHeight;
        // Read before the camera takes the new shape: a phone turned
        // upright crops a model that was all in view, which a zoom the user
        // made does too (`StageCamera.resized`).
        const { resized } = stageCameraRef.current;
        if (
          canvasCssWidth > 0 &&
          (width !== canvasCssWidth || height !== canvasCssHeight) &&
          (!resized || takenSince(resized.at, cameraUse(context))) &&
          viewerHost.closest('.app-shell[data-shell="compact"]')
        ) {
          const box = visibleBox(bodyGroup.children);
          if (!box.isEmpty()) {
            stageCameraRef.current = {
              ...stageCameraRef.current,
              resized: {
                at: performance.now(),
                whole: cornersWithinFrame(
                  projectedCorners(box, context.activeCamera),
                  WHOLE_CANVAS
                )
              }
            };
          }
        }
        cameraRig.handleResize();
        renderer.setSize(width, height);
        canvasCssWidth = width;
        canvasCssHeight = height;
        labelRenderer.setSize(width, height);
        // Screen-space fat lines rasterize against the viewport size. Walking
        // the scene covers body edges, sketches, previews and handle rigs
        // alike, so no creation site has to remember to register its material.
        syncFatLineResolution(scene, width, height);
      }
      // Camera glide first so controls and the ortho mirror see the result.
      const tweening = cameraRig.stepTween(now);
      const zooming = cameraRig.stepZoom(now);
      // Ahead of the orbit step, which applies the turn and pan it queues.
      const sixDofMoving = cameraRig.stepSixDof(now);
      const controlsChanged = cameraRig.stepOrbit(now);
      const cameraMoved =
        viewChangedSinceFrame && document.visibilityState !== 'hidden';
      viewChangedSinceFrame = false;
      // Trackpads have no button lifecycle. Damping can move the camera on
      // draws between wheel packets. End the pan when motion stops or another
      // camera action takes over.
      trackpadPanning =
        trackpadPanning &&
        cameraMoved &&
        !cameraRig.gestureHeld &&
        !tweening &&
        !zooming &&
        !sixDofMoving;
      // OrbitControls and the touch layer both report pose changes. A held
      // button, an idle gap or an animated overlay alone cannot qualify.
      const navigating =
        cameraMoved && (cameraRig.gestureHeld || trackpadPanning);
      const shadedEdges =
        displayModeRef.current === 'shaded-edges' &&
        !xrayRef.current &&
        !sectionViewRef.current;
      const model =
        shadedEdges && context.renderedBodies?.length
          ? context.renderedBodies
          : null;
      const perspective = context.projection === 'perspective';
      const viewHeight =
        (perspective
          ? camera.position.distanceTo(context.controls.target)
          : 1) / Math.abs(context.activeCamera.projectionMatrix.elements[5]);
      const stationaryGpuMs = stationaryDraws.read(
        model,
        viewHeight,
        perspective
      );
      const navigationCost =
        stationaryGpuMs ??
        (navigating ? stationaryDraws.backlogMs(performance.now()) : null);
      const ratio = navigationResolution.ratio(
        now,
        navigating,
        fullPixelRatio,
        navigationCost
      );
      const resolutionChanged = ratio !== renderer.getPixelRatio();
      if (resolutionChanged) renderer.setPixelRatio(ratio);

      const dragEvent = pendingDragEvent;
      pendingDragEvent = null;
      dragAppliedThisFrame = false;
      if (dragEvent) {
        applyPointerMove(dragEvent);
      }
      const hoverEvent = pendingHoverEvent;
      pendingHoverEvent = null;
      if (hoverEvent) {
        applyHoverAt(hoverEvent);
      }
      // A frame that only applied a hover, and whose hover changed nothing
      // drawn, ends here: the pointer swept empty space or stayed on what it
      // was already over. Whatever that pick did change on screen called
      // `requestRender` as it changed it, and so lands in `drawPending`. Every
      // other reason to draw — a camera step, a drag, a resize, an easing the
      // last frame left running (it asked for this frame through
      // `requestRender`), the loupe, a fresh cube link — still draws. The
      // hover itself is not deferred: this frame applied it at once, and a
      // later change still draws in the frame it lands in.
      if (
        !drawRequested &&
        !drawPending &&
        !dragEvent &&
        !tweening &&
        !zooming &&
        !sixDofMoving &&
        !controlsChanged &&
        !navigating &&
        !resolutionChanged &&
        !cubeLinkFresh &&
        !touchLoupe.visible
      ) {
        return;
      }
      if (e2eCanvasHooksEnabled) {
        framesDrawn += 1;
        renderer.domElement.dataset.e2eFrames = String(framesDrawn);
      }
      // The perspective camera stays the pose master; mirror it while the
      // ortho camera drives so switches and fits never jump.
      if (context.projection === 'orthographic' && !tweening) {
        camera.position.copy(orthographic.position);
        camera.quaternion.copy(orthographic.quaternion);
      }

      // Ghost planes hold their screen size, so they stay a target rather
      // than a backdrop as the camera dollies.
      datumPlaneRigRef.current?.setScale(worldPerPixelAtDepth);
      datumAxisRigRef.current?.setScale(worldPerPixelAtDepth);
      datumMarkerRigRef.current?.setScale(worldPerPixelAtDepth);
      const planePicker = planePickerRigRef.current;
      if (planePicker) {
        // Scale first: the offset is expressed in world units and has to be
        // divided back out of the group's screen-size scale.
        planePicker.setScale(worldPerPixelAt(new THREE.Vector3()));
        planePicker.setOffset(planePickerOffsetRef.current);
      }
      axisPickerRigRef.current?.setScale(worldPerPixelAtDepth);

      const activeSketchMode = sketchModeRef.current;
      const activeSketchRig = sketchRigRef.current;
      let inferenceAnimating = false;
      if (activeSketchMode && activeSketchRig) {
        const sketchOrigin = new THREE.Vector3(
          activeSketchMode.basis.origin.x,
          activeSketchMode.basis.origin.y,
          activeSketchMode.basis.origin.z
        );
        const spacing = activeSketchRig.setGrid(
          worldPerPixelAt(sketchOrigin),
          activeSketchMode.gridVisible
        );
        const gridSink = sketchGridReadoutRef?.current ?? null;
        if (activeSketchMode.gridVisible) {
          const gridSpacing = `${formatNumber(spacing)} ${unitLabelRef.current}`;
          if (gridSink) {
            gridSink(gridSpacing);
            sketchGridIndicator.hidden = true;
          } else {
            sketchGridIndicator.textContent = `Grid ${gridSpacing} · adaptive`;
            sketchGridIndicator.hidden = false;
          }
        } else {
          gridSink?.(null);
          sketchGridIndicator.hidden = true;
        }
        inferenceAnimating = activeSketchRig.advanceInference(
          now,
          reducesMotion(reducedMotionRef.current)
        );
        positionSketchMoveHandles();
      } else {
        sketchGridReadoutRef?.current?.(null);
        // Every frame passes here outside a sketch; rewriting an unchanged
        // attribute still dirties style before the frame's layout reads.
        if (!sketchGridIndicator.hidden) sketchGridIndicator.hidden = true;
        if (!sketchGrabHandle.hidden) sketchGrabHandle.hidden = true;
        if (!sketchRotateRing.hidden) sketchRotateRing.hidden = true;
        sketchHandleSpot.shown = false;
      }

      // Preselection and selection overlays cut to their targets; their
      // x-ray passes ease there.
      // Timer separates advancing time from reading it, so update once here.
      context.timer.update(now);
      const dt = animationStepSeconds(
        context.timer.getDelta(),
        loopWasAnimating
      );

      selection.step(dt);
      // The scene receding behind a selection, or coming back, eases over a
      // few frames; the loop stays awake only while it does. Reduce motion is
      // read every frame, so turning it on mid-ease lands the rest at once.
      const recedeAnimating = selectionRecedeRef.current!.step(
        dt * 1000,
        (bodyId, base, level) => {
          // A drag-phase colour preview owns that body's colour until it ends.
          const preview = appearanceColorPreviewRef.current;
          if (preview === bodyId) return;
          const object = context.objectsByBodyId.get(bodyId);
          if (!object) return;
          forEachMesh(object, (mesh) => {
            recededBodyColor(base, level, mesh.material.color);
          });
        },
        reducesMotion(reducedMotionRef.current)
      );
      // The cube's facets fade to their hover fill like the SVG's did.
      if (cubeLink) cubeOverlay.setHighlight(cubeLink.highlight);
      const cubeAnimating = cubeOverlay.step(
        dt * 1000,
        reducesMotion(reducedMotionRef.current)
      );
      // Edge highlight tiers ease on the overlays themselves, so each body
      // steps its own; any still moving keeps the loop awake below.
      let edgesAnimating = false;
      for (const overlay of context.edgeOverlaysByBodyId.values()) {
        if (overlay.step(dt * 1000)) {
          edgesAnimating = true;
        }
      }
      // `selection.step` above already eased every material in this set —
      // `context.fadeIns` is that same set — so there is no second pass here.
      disposeSettledOverlays(retiringOverlaysRef.current);
      // Dimensions are resized on every drawn frame, not behind a guard keyed
      // on the camera's orientation: a wheel-zoom changes the world size of a
      // pixel without rotating anything, and a rotation guard would leave the
      // arrowheads frozen at their pre-zoom size. The loop is already
      // on-demand, so this costs nothing on a still frame.
      sketchDimensionsRef.current?.update(
        (point) => moveGizmoWorldScale(worldPerPixelAt(point)) * 0.55,
        context.activeCamera
      );
      for (const entry of measurementDimensionsRef.current) {
        entry.graphic.orient(context.activeCamera);
        entry.graphic.update(
          entry.start,
          entry.end,
          moveGizmoWorldScale(worldPerPixelAt(entry.start)) * 0.55
        );
      }
      assemblyViewport.beforeRender();
      if (moveGizmoGroup.children.length > 0) {
        const baseScale = Math.max(
          (moveGizmoGroup.userData.baseGizmoScale as number | undefined) ?? 1,
          1e-9
        );
        const gizmoScale = moveGizmoWorldScale(
          worldPerPixelAt(moveGizmoGroup.position)
        );
        moveGizmoGroup.scale.setScalar(gizmoScale / baseScale);
        moveGizmoGroup.userData.gizmoScale = gizmoScale;
      }
      let rigsAnimating = stepRetiringRigs(retiringRigsRef.current, dt * 1000);
      const offsetRig = offsetRigRef.current;
      if (offsetRig) {
        // Screen-constant arrow, ~0.55× the move gizmo's reach.
        const rigScale =
          moveGizmoWorldScale(worldPerPixelAt(offsetRig.group.position)) * 0.55;
        if (offsetRig.step?.(dt * 1000)) {
          rigsAnimating = true;
        }
        offsetRig.group.scale.setScalar(rigScale);
        offsetRig.group.userData.gizmoScale = rigScale;
        offsetRig.orient?.(context.activeCamera);
        // Keep dimension arrowheads screen-sized across a pure wheel zoom.
        offsetRig.setValue(offsetRig.value());
      }
      if (stepRegionFollowers(dt * 1000)) {
        rigsAnimating = true;
      }
      // A face set's ticks ride the handle's value at a screen-constant size.
      offsetSetTicksRef.current?.update(
        offsetRigRef.current?.value() ?? 0,
        worldPerPixelAt
      );
      const cylinderRig = cylinderRadiusRigRef.current;
      if (cylinderRig) {
        const rigScale =
          moveGizmoWorldScale(worldPerPixelAt(cylinderRig.group.position)) *
          0.55;
        if (cylinderRig.step?.(dt * 1000)) {
          rigsAnimating = true;
        }
        cylinderRig.group.scale.setScalar(rigScale);
        cylinderRig.group.userData.gizmoScale = rigScale;
        cylinderRig.orient?.(context.activeCamera);
        // Re-run the rig's layout so its dimension-line arrowheads track the
        // freshly stamped screen-constant scale.
        cylinderRig.setValue(cylinderRig.value());
      }
      const edgeRig = edgeRigRef.current;
      if (edgeRig) {
        // The same pin as the face and cylinder arrows, at their size.
        const rigScale =
          moveGizmoWorldScale(worldPerPixelAt(edgeRig.group.position)) * 0.55;
        if (edgeRig.step?.(dt * 1000)) {
          rigsAnimating = true;
        }
        edgeRig.group.scale.setScalar(rigScale);
        edgeRig.group.userData.gizmoScale = rigScale;
        edgeRig.orient?.(context.activeCamera);
      }
      for (const { rig: commandRig } of commandRigsRef.current.values()) {
        if (!commandRig) continue;
        const rigScale =
          moveGizmoWorldScale(worldPerPixelAt(commandRig.group.position)) * 0.4;
        commandRig.group.scale.setScalar(rigScale);
        commandRig.group.userData.gizmoScale = rigScale;
      }
      const cylinderRadiusProxyFrame = flushCylinderRadiusProxy();
      const offsetBodyProxyFrame = flushOffsetBodyProxy();
      if (!offsetBodyProxyFrame || !offsetDrag) syncOffsetVeil();
      updateOffsetChip();
      updateAxisLabels();
      // After the offset chip, which clears the keypad anchor without a rig
      // of its own: the command's anchor has to be the frame's last word. And
      // after the axis names, which its chips stand clear of.
      updateCommandChips();
      updateCommentPinsRef.current?.();
      // Read the current presentation after every preview has posed its meshes.
      // Reuse the body's bounds for the scale bar, then include sketches in the
      // camera range without letting grids, axes or HUD decorations set it.
      presentedBounds(
        [bodyGroup, parameterPreviewController.current?.group],
        scaleBarModelBounds
      );
      presentedBounds([sketchGroup, regionGroup], clippingBounds);
      clippingBounds.union(scaleBarModelBounds);
      updateCameraClipping(
        context.activeCamera,
        clippingBounds,
        context.activeCamera.position.distanceTo(cameraRig.controls.target)
      );
      scaleIndicatorRef.current?.(
        chooseViewportScale(
          worldPerPixelAt(
            scaleBarAnchor(
              cameraRig.activeCamera.position,
              cameraRig.activeCamera.getWorldDirection(scaleBarForward),
              // What is drawn this frame, previews included, so a Move or
              // parameter preview does not leave the bar to jump at commit.
              scaleBarModelBounds.isEmpty()
                ? null
                : scaleBarModelBounds.getCenter(scaleBarModelCenter),
              cameraRig.controls.target
            )
          )
        )
      );
      grid.visible = shouldShowStudioGrid(
        showGridRef.current,
        sketchModeRef.current?.gridVisible === true
      );
      updateStudioGrid(grid, context.activeCamera, cameraRig.controls.target);
      updateAxesGizmo(axes, context.activeCamera);
      shadowCatcher.visible = shouldShowGroundShadow(
        context.activeCamera,
        showGridRef.current
      );
      // WHAT IS ON SCREEN IS DECIDED HERE, not by whoever put it there.
      //
      // Anything that draws a body somewhere other than where the document
      // built it — the Move gizmo, a face drag, a stand-in hiding it, or
      // something nobody has written yet — has to have posed the object
      // before this line, because otherwise the frame about to be rendered
      // would not show it. So the frame is asked, and the answer goes to the
      // workspace, which feeds it back in as `ViewportGeometry.drawnElsewhere`
      // and refuses to call any section of those bodies exact.
      //
      // Sampling is a handful of float compares per body and speaks only when
      // the set changes, so a drag reports twice — once when it starts, once
      // when it ends — not sixty times a second.
      const drawnElsewhere = drawnBodyReport.sample(context.objectsByBodyId);
      if (drawnElsewhere) {
        onBodiesDrawnElsewhereRef.current?.(drawnElsewhere);
      }
      // Push camera orientation to the view widget only when it changes, or
      // when a new widget has just attached.
      const orientationCamera = context.activeCamera;
      if (
        cubeLinkFresh ||
        !cubeAxes ||
        // lookAt during zoom/pan can change quaternion bits without a
        // visible turn. Accumulate against the last drawn orientation;
        // this angular tolerance moves a cube vertex by under 0.001 px.
        Math.abs(orientationCamera.quaternion.dot(lastQuaternion)) < 1 - 1e-12
      ) {
        lastQuaternion.copy(orientationCamera.quaternion);
        const inverse = orientationCamera.quaternion.clone().invert();
        const project = (axis: THREE.Vector3) => {
          const view = axis.clone().applyQuaternion(inverse);
          return { x: view.x, y: -view.y, z: view.z };
        };
        cubeAxes = {
          x: project(new THREE.Vector3(1, 0, 0)),
          y: project(new THREE.Vector3(0, 1, 0)),
          z: project(new THREE.Vector3(0, 0, 1))
        };
        cubeProjection = projectCube(cubeAxes);
        cubeLink?.update(cubeAxes);
        cubeLinkFresh = false;
      }
      aimCameraKey(cameraKey, context.activeCamera.quaternion);
      // A section's clip planes keep a face lying in the cut whole by a
      // margin sized for this frame's camera; before the occlusion pass,
      // which draws the bodies with those planes too.
      updateSectionDisplayPlanes(bodyGroup, context.activeCamera);
      // After everything above has posed the bodies and the camera: a change
      // to either hides the occlusion until the view rests again.
      const occlusion = ambientOcclusion?.beforeRender({
        now,
        camera: context.activeCamera,
        roots: [bodyGroup],
        enabled:
          !xrayRef.current &&
          displayModeRef.current !== 'wireframe' &&
          // A moved section plane: after its overlap pass, not with it.
          sectionOverlapTimerRef.current === null,
        reducedMotion: reducesMotion(reducedMotionRef.current)
      });
      if (occlusion) {
        if (
          e2eCanvasHooksEnabled &&
          occlusion.state !== ambientOcclusionState
        ) {
          renderer.domElement.dataset.e2eAmbientOcclusion = occlusion.state;
        }
        ambientOcclusionState = occlusion.state;
        if (occlusion.computedMs !== null && import.meta.env.OZ_PERF === '1') {
          mark('viewer.ambientOcclusion', { ms: occlusion.computedMs });
        }
      }
      if (e2eCanvasHooksEnabled) {
        writeE2ERecedeLevels(
          renderer.domElement,
          selectionRecedeRef.current!,
          context.objectsByBodyId
        );
      }
      // Every refresh of the frozen map (a rebuild, a move's preview, a
      // parameter drag) fits the rig around what casts at this moment, in
      // the model's own scale: a frustum fitted only on rebuilds dropped
      // the shadow of a body previewed outside it, and the millimetre
      // constants it replaced left a part in metres with a blocky, detached,
      // partly missing shadow.
      // Gated on `enabled` too: with shadows off three never clears the flag,
      // and every frame would refit.
      if (renderer.shadowMap.enabled && renderer.shadowMap.needsUpdate) {
        fitShadowRig(
          context.keyLight,
          context.shadowCatcher,
          shadowCasterBounds(scene),
          // The size the light was created with (viewer/renderBudget.ts).
          context.keyLight.shadow.mapSize.x
        );
      }
      let renderStarted = performance.now();
      translucentEdgeFrame.camera = context.activeCamera;
      translucentEdgeFrame.overlays = context.edgeOverlaysByBodyId;
      translucentEdgeFrame.enabled =
        !xrayRef.current && displayModeRef.current !== 'wireframe';
      const renderFrame = () =>
        translucentEdges.draw(translucentEdgeFrame, () =>
          renderer.render(scene, context.activeCamera)
        );
      // The first draw compiles every material's shaders and uploads the
      // environment map, so it costs far more than steady-state frames.
      if (firstFrame) {
        firstFrame = false;
        timed('viewer.firstFrame', renderFrame);
        mark('viewer.firstFrame.ready');
        measure(
          'viewer.interactive',
          'viewer.init:begin',
          'viewer.firstFrame.ready'
        );
      } else {
        renderStarted = performance.now();
        const drawScene = renderFrame;
        if (navigating && shadedEdges && ratio < fullPixelRatio) {
          withNavigationEdges(
            context.edgeOverlaysByBodyId.values(),
            context.activeCamera,
            ratio,
            drawScene
          );
        } else if (!cameraMoved && !renderer.shadowMap.needsUpdate) {
          stationaryDraws.draw(drawScene);
        } else {
          drawScene();
        }
      }
      // Read while this frame is still the drawing buffer's.
      if (touchLoupe.visible) {
        touchLoupe.capture(
          renderer.domElement,
          sketchSnapMarker.hidden ? null : sketchSnapMarker.title || null
        );
      }
      const renderMs = performance.now() - renderStarted;
      if (!interactionShaderWarmup.isScheduled) {
        const warmupEdges = context.edgeOverlaysByBodyId.values().next().value;
        if (warmupEdges) {
          const warmupBody = context.objectsByBodyId.values().next().value;
          interactionShaderWarmup.schedule(
            context.activeCamera,
            [selection.hoverFaceMesh, selection.hoverHiddenFaceMesh],
            [warmupEdges.hoverEdges, warmupEdges.hoverHiddenEdges],
            warmupBody instanceof THREE.Mesh &&
              !Array.isArray(warmupBody.material)
              ? (warmupBody.material as THREE.Material)
              : undefined
          );
        }
      }
      // The cube's renderer pass resets renderer.info. Retain the model load
      // before it draws, while reporting CPU time after all frame work below.
      const drawCalls = renderer.info.render.calls;
      const triangles = renderer.info.render.triangles;
      traceFaceDrag('frame', {
        ms: performance.now() - frameStarted,
        detail: {
          presented: pendingTracedFrameRef.current ? 1 : 0,
          ...(import.meta.env.OZ_PERF === '1' &&
          pendingTracedFrameRef.current &&
          context.renderedBodies?.length === 1 &&
          context.renderedBodies[0]?.bbox
            ? {
                solidMaxX: context.renderedBodies[0].bbox.max.x,
                solidMaxY: context.renderedBodies[0].bbox.max.y,
                solidMaxZ: context.renderedBodies[0].bbox.max.z
              }
            : {}),
          renderMs: performance.now() - renderStarted
        }
      });
      pendingTracedFrameRef.current = false;
      reportWorkspaceFrameRef.current();
      const presented = pendingEditFrameRef.current;
      if (presented) {
        pendingEditFrameRef.current = undefined;
        recordEditPhase(presented, 'frame', { analysis: presented.analysis });
        // The workspace's readiness marks (`lib/startupReadiness.ts`): this
        // frame is the first to show this revision's exact geometry.
        reportPresentedGeometry(presented, context.renderedBodies?.length ?? 0);
      }
      if (e2eCanvasHooksEnabled) {
        const distance = context.activeCamera.position.distanceTo(
          context.controls.target
        );
        renderer.domElement.dataset.e2eCameraDistance = String(distance);
        // Which way the view faces, for a spec to tell a reframe from a turn
        // without reading it off projected axes, whose angles perspective
        // changes wherever the origin lands on screen.
        renderer.domElement.dataset.e2eCameraQuaternion =
          context.activeCamera.quaternion.toArray().join(',');
        renderer.domElement.dataset.e2eOrthographicZoom = String(
          orthographic.zoom
        );
        renderer.domElement.dataset.e2eZoomActive = String(zooming);
        renderer.domElement.dispatchEvent(
          new CustomEvent('openzcad:e2e-camera-frame', {
            detail: {
              at: now,
              distance,
              orthographicZoom: orthographic.zoom,
              zooming,
              // Which way the camera faces, so a spec can tell an orbit's
              // frames from frames that only repaint.
              orientation: context.activeCamera.quaternion.toArray()
            }
          })
        );
      }
      // After the frame's statistics, which describe the model's scene: the
      // cube is drawn over it, into the same canvas, as the last word.
      const overlayStarted = performance.now();
      if (cubeBox && cubeProjection) {
        cubeOverlay.render(renderer, cubeProjection, cubeBox);
        if (e2eCanvasHooksEnabled) {
          renderer.domElement.dataset.e2eCubeOverlay = String(cubeBox.width);
          // Where it was painted, for a spec to hold against its click targets.
          renderer.domElement.dataset.e2eCubeAt = `${cubeBox.left},${cubeBox.top}`;
        }
      }
      updateDimensionLabels(context, canvasWidth(), canvasHeight());
      labelRenderer.render(scene, context.activeCamera);
      // Dimension labels settle first: the glyph layout below keeps out of
      // their boxes, margins included, so it must read this frame's.
      avoidSketchDimensionOverlays(labelRenderer.domElement);
      // Relation glyphs stand off their geometry in screen space, so they
      // are laid out against this frame's camera; a still frame writes no
      // style and the layout allocates nothing.
      const filletTargets = sketchFilletHudRef.current?.layout(
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );
      sketchRelationsRef.current?.layout(
        context.activeCamera,
        canvasWidth(),
        canvasHeight(),
        sketchDimensionsRef.current,
        sketchHandleSpot,
        filletTargets
      );
      if (cylinderRadiusProxyFrame && import.meta.env.OZ_PERF === '1') {
        mark('cylinder-radius.proxy-frame', {
          latencyMs: Math.max(
            performance.now() - cylinderRadiusProxyFrame.requestedAt,
            0
          ),
          radius: cylinderRadiusProxyFrame.radius
        });
      }
      if (offsetBodyProxyFrame && import.meta.env.OZ_PERF === '1') {
        mark('offset-face.proxy-frame', {
          latencyMs: performance.now() - offsetBodyProxyFrame.requestedAt,
          offset: offsetBodyProxyFrame.offset
        });
      }
      clampNameCallouts(labelRenderer.domElement);
      placeSelectionCallouts(labelRenderer.domElement);
      updateMeasurementCallouts(
        measurementCalloutsRef.current,
        measurementBoundsRef.current,
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );
      updatePmiCards(
        pmiCardsRef.current,
        context.activeCamera,
        canvasWidth(),
        canvasHeight()
      );

      const hoverAnimating = selection.isSettling;
      const occlusionFading = occlusion?.animating ?? false;
      // Inspect the frame following a moving camera even when damping is off.
      // If the pointer parks, that frame restores full resolution before sleep.
      const sceneAnimating =
        navigating ||
        tweening ||
        zooming ||
        sixDofMoving ||
        controlsChanged ||
        hoverAnimating ||
        cubeAnimating ||
        edgesAnimating ||
        recedeAnimating ||
        rigsAnimating ||
        retiringOverlaysRef.current.length > 0 ||
        inferenceAnimating ||
        context.fadeIns.size > 0;
      loopWasAnimating = sceneAnimating || occlusionFading;
      loopOnlyFading = occlusionFading && !sceneAnimating;
      if (ratio === fullPixelRatio) {
        stationaryDraws.submittedFullSize(performance.now(), denseOffsetDrag());
      }
      if (loopWasAnimating) {
        requestRender();
        automaticFrame = true;
      }
      const cpuMs = performance.now() - frameStarted;
      frameStatsRef?.current?.({
        at: now,
        renderMs,
        cpuMs,
        continuous,
        drawCalls,
        triangles
      });
      if (import.meta.env.OZ_PERF === '1') {
        mark('viewer.frame', {
          continuous,
          frameMs:
            lastPerfFrameAt === null
              ? null
              : Math.max(now - lastPerfFrameAt, 0),
          cpuMs,
          renderMs,
          overlayMs: performance.now() - overlayStarted,
          drawCalls,
          triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures
        });
        lastPerfFrameAt = now;
      }
    }
    // The React chrome can become actionable before this passive setup owns a
    // scene context. Replay a view chosen in that window instead of dropping
    // its one-shot nonce in the earlier request effect.
    if (viewRequestRef.current) {
      startRequestedView(
        context,
        viewRequestRef.current,
        handledViewRequestRef
      );
    }
    requestRender();
    performance.measure?.('oz:viewer.init', 'oz:viewer.init:begin');

    return () => {
      stationaryDraws.reset();
      interactionShaderWarmup.dispose();
      ambientOcclusion?.dispose();
      translucentEdges.dispose();
      document.removeEventListener(
        'visibilitychange',
        resetAnimationContinuity
      );
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }
      // This scene stops drawing here, so nothing of it is posed any more.
      onBodiesDrawnElsewhereRef.current?.(drawnBodyReport.reset());
      pixelRatioQuery?.removeEventListener('change', onPixelRatioChange);
      observer.disconnect();
      panelObserver.disconnect();
      activityObserver.disconnect();
      // A drag still held goes with this scene: let go of it, or App would
      // keep refusing what waits for the hand (Section Pick) until a reload.
      if (
        faceDrag ||
        moveDrag ||
        offsetDrag ||
        edgeDrag ||
        cylinderRadiusDrag ||
        commandDragRef.current
      ) {
        faceDrag = null;
        onDirectManipulationChangeRef.current(false, 'teardown');
      }
      retireCommandDragRef.current = null;
      pickPointUnderChipRef.current = null;
      areaObserver.disconnect();
      shellElement?.removeEventListener(
        INSPECT_PALETTE_PLACED_EVENT,
        onPalettePlaced
      );
      shellElement?.removeEventListener('toggle', onPalettePlaced, true);
      shellElement?.removeEventListener(NOTICE_PLACED_EVENT, onPalettePlaced);
      stopWatchingTheme();
      document.fonts?.removeEventListener?.('loadingdone', onCubeFontsLoaded);
      // The SVG paints the cube again for as long as it outlives this canvas.
      releaseCubeLink?.();
      releaseCubeLink = null;
      cubeLink = null;
      cubeOverlay.dispose();
      touchNavigation.dispose();
      releaseTapThroughGuard();
      window.removeEventListener(
        'pointerdown',
        touchNavigation.notePress,
        true
      );
      renderer.domElement.removeEventListener(
        'webglcontextlost',
        handleContextLost
      );
      renderer.domElement.removeEventListener(
        'webglcontextrestored',
        handleContextRestored
      );
      touchLoupe.dispose();
      for (const type of SAFARI_GESTURE_EVENTS) {
        host.removeEventListener(type, preventPageGesture);
      }
      renderer.domElement.removeEventListener(
        'pointermove',
        routePointerMove,
        true
      );
      renderer.domElement.removeEventListener(
        'pointerdown',
        routePointerDown,
        true
      );
      renderer.domElement.removeEventListener(
        'pointerup',
        routePointerUp,
        true
      );
      renderer.domElement.removeEventListener(
        'pointercancel',
        routePointerCancel,
        true
      );
      renderer.domElement.removeEventListener(
        'lostpointercapture',
        handleLostPointerCapture
      );
      document.removeEventListener(
        'pointerup',
        cancelTouchEndingOutsideCanvas,
        true
      );
      document.removeEventListener(
        'pointercancel',
        cancelTouchEndingOutsideCanvas,
        true
      );
      renderer.domElement.removeEventListener(
        'pointerleave',
        handlePointerLeave
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-edge-overlay-growth',
        handleE2EEdgeOverlayGrowth
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-select-cylinder',
        handleE2ECylinderSelection
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-select-planar-face',
        handleE2EPlanarFaceSelection
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-select-edge',
        handleE2EEdgeSelection
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-select-blend',
        handleE2EBlendSelection
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-visual-selection-probe',
        handleE2EVisualSelectionProbe
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-render-policy',
        handleE2ERenderPolicy
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-select-profile',
        handleE2EProfileSelection
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-locate-edge',
        handleE2ELocateEdge
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-input-state',
        handleE2EInputState
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-pixel-ratio',
        handleE2EPixelRatio
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-bodies-in-view',
        handleE2EBodiesInView
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-project-points',
        handleE2EProjectPoints
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-control-pointer',
        handleE2EControlPointer
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-locate-pick-stack',
        handleE2ELocatePickStack
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-hover-face-state',
        handleE2EHoverFaceState
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-sketch-state',
        handleE2ESketchState
      );
      renderer.domElement.removeEventListener(
        'openzcad:e2e-reset-body-picking',
        handleE2EResetBodyPicking
      );
      document.removeEventListener('keydown', handleCapturedEscape, true);
      document.removeEventListener(
        'pointerdown',
        handleDocumentPointerDown,
        true
      );
      renderer.domElement.removeEventListener('dblclick', routeDoubleClick);
      renderer.domElement.removeEventListener('contextmenu', handleContextMenu);
      host.removeEventListener('contextmenu', handleContextMenu);
      discardCylinderRadiusProxy();
      // Hover slots are children of body objects, but their buffers and
      // materials belong to SelectionManager. Detach them before the body
      // tree is disposed so ownership is not crossed or disposed twice.
      moveCopyPreview.clear();
      clearPointerHoverRef.current = null;
      replayReferenceHoverRef.current = null;
      selection.dispose();
      clearGroup(bodyGroup);
      clearGroup(sketchGroup);
      clearGroup(overlayGroup);
      clearGroup(measurementGroup);
      clearGroup(pmiGroup);
      clearGroup(gizmoGroup);
      clearGroup(moveGizmoGroup);
      for (const disposable of [
        gradientBackdrop,
        grid,
        shadowCatcher
      ] as THREE.Mesh[]) {
        disposable.geometry.dispose();
        (disposable.material as THREE.Material).dispose();
      }
      environment?.dispose();
      // One rebuilt after a lost context replaced it.
      if (scene.environment !== environment) scene.environment?.dispose();
      // The key light's shadow map is a render target of its own, which no
      // scene-graph clear reaches.
      keyLight.dispose();
      clearGroup(axes); // the triad is three fat lines now, not one helper
      stopSpaceMouseMotion();
      stopSpaceMouseKeys();
      cameraRig.dispose();
      // Rigs still fading out have no render loop left to finish them.
      for (const rig of retiringRigsRef.current) {
        rig.dispose();
      }
      retiringRigsRef.current = [];
      renderer.dispose();
      // dispose() frees three's own caches but leaves the context to the
      // garbage collector, and browsers cap live contexts by evicting the
      // oldest. Every project open builds a fresh viewer, so release now.
      renderer.forceContextLoss();
      host.removeChild(renderer.domElement);
      host.removeChild(labelRenderer.domElement);
      offsetChip.removeEventListener('click', handleChipClick);
      dimensionPrefix.removeEventListener('click', toggleCylinderDimensionMode);
      radiusLabelChip.removeEventListener('click', handleChipClick);
      resetSlotPlacement();
      hud.dispose();
      releaseHudElementRef.current = null;
      resetSketchSlotRef.current = null;
      finishSketchCurveRef.current = null;
      topologyPickListRef.current = null;
      // Dimension graphics own their own geometries and materials; clearing
      // the group they sit in would orphan those on the GPU.
      for (const entry of measurementDimensionsRef.current) {
        entry.graphic.dispose();
      }
      measurementDimensionsRef.current = [];
      offsetChipRef.current = null;
      sketchDimLabelRef.current = null;
      sketchSnapMarkerRef.current = null;
      sketchCenterTargetRef.current = null;
      sketchMoveRef.current = null;
      sketchMoveCommitPendingRef.current = null;
      cancelSketchMoveRef.current = null;
      offsetSetterRef.current = null;
      cancelDirectManipulationRef.current = null;
      openExactEntryRef.current = null;
      cylinderRadiusProxyControllerRef.current = null;
      cylinderRadiusProxyReportRef.current = null;
      offsetBodyProxyControllerRef.current = null;
      // The scene and its proxy go with this effect: nothing is drawn moved.
      onOffsetProxyShownRef.current?.(null);
      onCylinderRadiusProxyShownRef.current?.(null);
      resetBodyPickingRef.current = null;
      retireOffsetDragRef.current = null;
      offsetGhostClearRef.current?.();
      offsetGhostClearRef.current = null;
      edgeGhostClearRef.current?.();
      edgeGhostClearRef.current = null;
      offsetGhostClipRef.current = null;
      moveGizmoHudRef.current = null;
      assemblyViewport.dispose();
      assemblyViewportRef.current = null;
      if (orientationDragRef.current === orientationDragControls) {
        orientationDragRef.current = null;
      }
      if (viewportImageRef?.current === viewportImage) {
        viewportImageRef.current = null;
      }
      contextRef.current = null;
    };
  }, []);

  // A stack belongs to one rendered topology/filter snapshot. Close it when
  // either changes instead of leaving rows that point at retired geometry.
  useEffect(() => {
    topologyPickListRef.current?.hide();
  }, [
    bodies,
    pickListEnabled,
    selectedEdges,
    selectedTopology,
    selectionFilter
  ]);

  // D07: the model's PMI labels, one CSS2D label each at its anchor, the
  // frame offset up and right of a dot on the face so it never hides it.
  // Cards that would overlap are stacked each frame (#2376, updatePmiCards).
  useEffect(() => {
    const context = contextRef.current;
    const group = pmiGroupRef.current;
    if (!context || !group) return;
    clearGroup(group);
    const cards: PmiCardBinding[] = [];
    // #2263: in Assemble, one label per part drawing the entry's body.
    for (const entry of pmiLabels.flatMap((entry) =>
      (pmiPartBodies?.get(entry.bodyId) ?? [entry.bodyId]).map((bodyId) => ({
        ...entry,
        bodyId
      }))
    )) {
      const element = document.createElement('div');
      element.className = `pmi-label${entry.selected ? ' selected' : ''}${
        entry.broken ? ' is-broken' : ''
      }${entry.exportNote ? ' is-out-of-scope' : ''}`;
      element.setAttribute('role', 'img');
      element.setAttribute(
        'aria-label',
        `${entry.name}${entry.broken ? ' (broken)' : ''}${
          entry.exportNote ? ' (not in AP242)' : ''
        }`
      );
      element.title = entry.exportNote
        ? `${entry.name} — ${entry.exportNote}`
        : entry.name;
      const frame = document.createElement('div');
      frame.className = 'pmi-label-frame';
      // Generated by the PMI module from validated fields, its text escaped.
      frame.innerHTML = entry.svg;
      const leader = document.createElement('div');
      leader.className = 'pmi-label-leader';
      leader.style.display = 'none';
      element.append(leader, frame);
      const label = new CSS2DObject(element);
      label.name = 'pmi-label';
      const modelAnchor = new THREE.Vector3(
        entry.anchor.x,
        entry.anchor.y,
        entry.anchor.z
      );
      label.position.copy(modelAnchor);
      group.add(label);
      cards.push({
        element,
        frame,
        leader,
        label,
        bodyId: entry.bodyId,
        modelAnchor,
        anchor: modelAnchor.clone(),
        size: null
      });
    }
    pmiCardsRef.current = cards;
    context.requestRender();
  }, [pmiLabels, pmiPartBodies]);

  // #2263: the labels follow their bodies' Assemble poses. Apart from the
  // labels themselves, so a playback frame moves them without rebuilding.
  useEffect(() => {
    posePmiCards(pmiCardsRef.current, assemblyView?.matrices);
    contextRef.current?.requestRender();
  }, [pmiLabels, pmiPartBodies, assemblyView]);

  // Measurements are session-owned overlays. They use their own group so an
  // exact body refresh cannot remove a pinned result between React commits.
  useEffect(() => {
    const context = contextRef.current;
    const group = measurementGroupRef.current;
    if (!context || !group) {
      return;
    }
    for (const entry of measurementDimensionsRef.current) {
      entry.graphic.dispose();
    }
    measurementDimensionsRef.current = [];
    measurementCalloutsRef.current = [];
    clearGroup(group);
    const resolution = context.fatLineResolution();
    for (const annotation of measurementAnnotations) {
      const stale = annotation.status !== 'current';
      const color = stale
        ? 0xf59e0b
        : annotation.selected
          ? 0x9eb8ff
          : 0x81a9ff;
      // A measured span is drawn as a drawing's dimension rather than as a
      // bare line: witness ticks stand it off the geometry, and the arrowheads
      // say which two points the number is between. Angle arms are not a span,
      // so they keep the plain line — an arrowhead on the far end of an arm
      // would claim the arm's length was the measurement.
      if (annotation.graphic === 'span') {
        for (const segment of annotation.segments) {
          const dimension = createDimensionGraphic({ witnessLines: true });
          const start = new THREE.Vector3(
            segment.start.x,
            segment.start.y,
            segment.start.z
          );
          const end = new THREE.Vector3(
            segment.end.x,
            segment.end.y,
            segment.end.z
          );
          dimension.object.renderOrder =
            VIEWPORT_RENDER_ORDER.ACTIVE_SKETCH + 1;
          dimension.object.traverse((child) => {
            child.raycast = () => undefined;
          });
          group.add(dimension.object);
          measurementDimensionsRef.current.push({
            graphic: dimension,
            start,
            end
          });
        }
      }
      for (const segment of annotation.graphic === 'span'
        ? []
        : annotation.segments) {
        const line = createFatLine(
          [
            new THREE.Vector3(
              segment.start.x,
              segment.start.y,
              segment.start.z
            ),
            new THREE.Vector3(segment.end.x, segment.end.y, segment.end.z)
          ],
          {
            color,
            linewidth: annotation.selected ? 2.4 : 1.6,
            opacity: stale ? 0.55 : 0.92,
            depthTest: false,
            resolution
          }
        );
        line.name = 'measurement-witness';
        line.raycast = () => undefined;
        line.renderOrder = VIEWPORT_RENDER_ORDER.ACTIVE_SKETCH + 1;
        group.add(line);
      }
      const label = makeLabel(
        `selection-callout direct-edit-callout measurement-callout${
          annotation.selected ? ' selected' : ''
        }${stale ? ' stale' : ''}`,
        annotation.label
      );
      label.name = 'measurement-label';
      label.position.set(
        annotation.anchor.x,
        annotation.anchor.y,
        annotation.anchor.z
      );
      label.element.setAttribute('role', 'status');
      // The declutter pass slides the pill off the geometry; the leader keeps
      // pointing at the anchor so the number still reads as belonging to it.
      const leader = document.createElement('div');
      leader.className = 'measurement-leader';
      leader.style.display = 'none';
      label.element.appendChild(leader);
      group.add(label);
      const firstSegment = annotation.segments[0];
      const extent = annotation.extent;
      measurementCalloutsRef.current.push({
        element: label.element as HTMLDivElement,
        leader,
        anchor: new THREE.Vector3(
          annotation.anchor.x,
          annotation.anchor.y,
          annotation.anchor.z
        ),
        kind: annotation.graphic,
        spanStart:
          annotation.graphic === 'span' && firstSegment
            ? new THREE.Vector3(
                firstSegment.start.x,
                firstSegment.start.y,
                firstSegment.start.z
              )
            : undefined,
        spanEnd:
          annotation.graphic === 'span' && firstSegment
            ? new THREE.Vector3(
                firstSegment.end.x,
                firstSegment.end.y,
                firstSegment.end.z
              )
            : undefined,
        extent: extent
          ? [0, 1, 2, 3, 4, 5, 6, 7].map(
              (corner) =>
                new THREE.Vector3(
                  corner & 1 ? extent.max.x : extent.min.x,
                  corner & 2 ? extent.max.y : extent.min.y,
                  corner & 4 ? extent.max.z : extent.min.z
                )
            )
          : undefined
      });
    }
    context.requestRender();
  }, [measurementAnnotations]);

  // Body geometry is rebuilt only when the derived body projection changes.
  // Keep this before assemble poses, parameter visibility and handle effects.
  useEffect(() => {
    const context = contextRef.current;
    if (!context) {
      return;
    }

    const installationStarted = performance.now();
    const bodiesChanged = context.renderedBodies !== bodies;
    const previousBodies = new Map(
      context.renderedBodies?.map((body) => [body.bodyId, body])
    );
    const renderChanged =
      bodiesChanged &&
      (previousBodies.size !== bodies.length ||
        bodies.some((body) => {
          const previous = previousBodies.get(body.bodyId);
          return (
            !previous ||
            !sameBodyRenderGeometry(previous, body) ||
            !sameBodyPickingTopology(previous, body)
          );
        }));
    const xrayEnabled = sketchMode === null;
    context.selection.setXrayEnabled(xrayEnabled);
    // While anything is selected, whatever is not the selection recedes and
    // the selection keeps its own colour (design review F8). Not while
    // sketching: the solids already recede there, and the plane leads.
    const selectionRecedes =
      sketchMode === null &&
      (selectedBodyIds.length > 0 ||
        selectedTopology !== null ||
        selectedEdges.length > 0 ||
        holdsPickedEdgeLines ||
        focusFaces.length > 0 ||
        (focusGhostBodies?.length ?? 0) > 0);
    // The scene-wide recede eases on and off; which body is the pick cuts.
    const recede = selectionRecedeRef.current!;
    const easeRecede =
      sceneRecededRef.current !== null &&
      sceneRecededRef.current !== selectionRecedes &&
      !reducesMotion(reducedMotionRef.current);
    sceneRecededRef.current = selectionRecedes;
    recede.retain(new Set(bodies.map((body) => body.bodyId)));
    // Assemble draws the bodies that are not components faint, so the parts
    // being jointed read first.
    const assemblyDimmed = new Set(
      assemblyDimmedKey ? assemblyDimmedKey.split('\n') : []
    );
    if (bodiesChanged) mark('viewer.bodies:begin');
    if (renderChanged) {
      context.moveCopyPreview.clear();
      // The exact worker result is authoritative. Forget the visual proxy
      // before its old Three object is disposed and replaced.
      cylinderRadiusProxyControllerRef.current?.discard();
      offsetBodyProxyControllerRef.current?.discard();
      // Exact frames replace bodies mid-drag; once the drag is over, the
      // next bodies are the committed or restored part.
      // Typed entry keeps its ghost the same way while exact frames land.
      if (
        !offsetDragActiveRef.current &&
        !offsetHandleRef.current?.entry &&
        !offsetHandleRef.current?.locked
      )
        offsetGhostClearRef.current?.();
      if (!edgeDragActiveRef.current) edgeGhostClearRef.current?.();
      // The manager owns hover-slot geometry even while the slots are
      // parented under bodies, so it must detach them before body disposal.
      // This also disposes the highlights still retiring, for the same
      // reason as the one dropped rather than retired below: the bodies they
      // were fading against are about to be disposed, and their fade died
      // with the set `resetForRebuild` clears.
      resetBodyPickingRef.current?.();
      disposeRetiringOverlays(retiringOverlaysRef.current);
      const liveIds = new Set(bodies.map((body) => body.bodyId));
      for (const [id, object] of context.objectsByBodyId) {
        if (!liveIds.has(id as GeometryBodyRepresentation['bodyId'])) {
          context.bodyGroup.remove(object);
          disposeObject(object);
          context.objectsByBodyId.delete(id);
          context.edgeOverlaysByBodyId.delete(id);
        }
      }
    }
    clearGroup(context.overlayGroup);
    context.dimensionLabels.clear();
    if (E2E_CANVAS_HOOKS_ENABLED) {
      delete context.renderer.domElement.dataset.e2eSelectedFace;
      if (selectedEdges.length > 0) {
        context.renderer.domElement.dataset.e2eSelectedEdges = selectedEdges
          .map((selection) => selection.topologyId ?? '')
          .join(',');
      } else {
        delete context.renderer.domElement.dataset.e2eSelectedEdges;
      }
      if (previewFaceHighlights.length > 0) {
        context.renderer.domElement.dataset.e2ePreviewBlendCount = String(
          previewFaceHighlights.length
        );
      } else {
        delete context.renderer.domElement.dataset.e2ePreviewBlendCount;
      }
      // What the viewport is actually drawing, preview documents included —
      // the only way a test can see an exact preview land mid-gesture.
      context.renderer.domElement.dataset.e2eRenderedBodies = String(
        bodies.length
      );
      // And how many triangles they hand the GPU (M17: simplified threads).
      context.renderer.domElement.dataset.e2eRenderedTriangles = String(
        bodies.reduce((sum, body) => sum + body.mesh.indices.length / 3, 0)
      );
      if (xrayFactor < 1) {
        context.renderer.domElement.dataset.e2eXray = String(xrayFactor);
      } else {
        delete context.renderer.domElement.dataset.e2eXray;
      }
      // Pick order, as the boolean form numbers it.
      if (selectedBodyIds.length > 0) {
        context.renderer.domElement.dataset.e2eSelectedBodies =
          selectedBodyIds.join(',');
      } else {
        delete context.renderer.domElement.dataset.e2eSelectedBodies;
      }
    }
    const edgeResolution = context.fatLineResolution();
    // A body crossing full opacity starts or stops casting the ground
    // shadow, which the frozen map shows only once it is re-rendered.
    let shadowCastersChanged = false;

    for (const body of bodies) {
      let object = context.objectsByBodyId.get(body.bodyId);
      const previous = previousBodies.get(body.bodyId);
      const bodyChanged =
        bodiesChanged && (!previous || !sameBodyProjection(previous, body));
      const geometryChanged =
        bodiesChanged && (!previous || !sameBodyRenderGeometry(previous, body));
      const pickingChanged =
        bodyChanged && (!previous || !sameBodyPickingTopology(previous, body));
      if ((geometryChanged || pickingChanged) && object) {
        // Highlight attributes alias the installed mesh. Detach before changing
        // buffers so old face ranges can never pick or shade the new topology.
        for (const name of [
          'body-selection-overlay',
          'body-preview-face-overlay'
        ]) {
          const overlay = object.getObjectByName(name);
          if (overlay instanceof THREE.Group) {
            const group = overlay as unknown as THREE.Group;
            clearGroup(group);
            object.remove(group);
          }
        }
        const edges = context.edgeOverlaysByBodyId.get(body.bodyId);
        if (edges) {
          object.remove(edges);
          disposeObject(edges);
          context.edgeOverlaysByBodyId.delete(body.bodyId);
        }
        if (geometryChanged && !updateObjectForBody(object, body)) {
          context.bodyGroup.remove(object);
          disposeObject(object);
          object = undefined;
        }
      }
      if (!object) object = createObjectForBody(body, edgeResolution);
      // An unchanged installed geometry (e.g. a picking-only change) also
      // consumes readiness without needing the prepared smoothing arrays.
      releasePreparedBodyGeometry(body);
      object.userData.bodyId = body.bodyId;
      const previousSelectionOverlay = object.getObjectByName(
        'body-selection-overlay'
      );
      if (previousSelectionOverlay instanceof THREE.Group) {
        const selectionGroup =
          previousSelectionOverlay as unknown as THREE.Group;
        if (bodiesChanged) {
          // The body itself is being replaced, so there is nothing for the
          // old highlight to fade against.
          clearGroup(selectionGroup);
          object.remove(selectionGroup);
        } else {
          retireOverlay(context, retiringOverlaysRef.current, selectionGroup);
        }
      }
      const previousPreviewOverlay = object.getObjectByName(
        'body-preview-face-overlay'
      );
      if (previousPreviewOverlay instanceof THREE.Group) {
        const previewGroup = previousPreviewOverlay as unknown as THREE.Group;
        clearGroup(previewGroup);
        object.remove(previewGroup);
      }
      // A face, edges or a History row's faces on this body are the
      // selection; the body around them is only their context, so it takes
      // neither the whole-body tint nor the whole-body outline.
      const bodyFocusFaces = (body.topology?.faces ?? []).filter((face) =>
        focusFaces.some(
          (focus) =>
            focus.bodyId === body.bodyId && focus.topologyId === face.topologyId
        )
      );
      const partPicked =
        bodyFocusFaces.length > 0 ||
        (selectedTopology !== null &&
          selectedTopology.kind !== 'body' &&
          selectedTopology.bodyId === body.bodyId) ||
        selectedEdges.some((edge) => edge.bodyId === body.bodyId) ||
        // M11 (D2): edges held as lines (a Split plane's) are a part picked
        // on the body, as a Fillet's picked edges are: the body recedes
        // rather than wearing the body pick's tint and edges, which would
        // draw every edge as picked.
        holdsPickedEdgeLines;
      const isSelected =
        (selectedBodyIds.includes(body.bodyId) &&
          !(selectionRecedes && partPicked)) ||
        assemblySelectedBodyIds.has(body.bodyId);

      // X-ray scales every body's own opacity, so a body already made
      // translucent by its appearance stays the fainter of the two.
      const dimmedForAssembly = assemblyDimmed.has(body.bodyId);
      const faceOpacity =
        (body.opacity ?? 1) *
        xrayFactor *
        (dimmedForAssembly ? ASSEMBLY_DIMMED_OPACITY : 1);
      // A result not applied yet is one mint in every command. Receding
      // under its picked edge or face (Fillet, Shell) drew it a dull green,
      // and the selection's lift over it (Scale) a teal.
      const { previewFaces: addedFaces } = body as PreviewTintedBody;
      const previewed =
        body.color === PREVIEW_BODY_COLOR || addedFaces !== undefined;
      const recedeLevel = recede.set(
        body.bodyId,
        body.color,
        dimmedForAssembly || (selectionRecedes && !isSelected && !previewed)
          ? 1
          : 0,
        easeRecede
      );
      forEachMesh(object, (mesh) => {
        if (bodyChanged || mesh.userData.appliedOpacity !== faceOpacity) {
          updateBodyMaterialOpacity(mesh.material, faceOpacity);
          mesh.userData.appliedOpacity = faceOpacity;
        }
        // Follows the applied opacity (appearance, X-ray, assembly dimming),
        // not the sketch recede, which fades bodies only while sketching.
        if (syncBodyShadowCasting(mesh, faceOpacity))
          shadowCastersChanged = true;
        const baseEmissive =
          isSelected && !previewed ? SELECTION_EMISSIVE : 0x000000;
        mesh.material.emissive.setHex(baseEmissive);
        mesh.userData.baseEmissive = baseEmissive;
        // A colour write, not a new material: nothing recompiles when the
        // selection changes. Mid-ease, the render loop carries it on.
        recededBodyColor(body.color, recedeLevel, mesh.material.color);
        if (bodiesChanged) {
          mesh.userData.bodyId = body.bodyId;
          mesh.userData.topology = body.topology;
          mesh.receiveShadow = false;
        }
      });

      let edgeOverlay = context.edgeOverlaysByBodyId.get(body.bodyId);
      if (!edgeOverlay) {
        edgeOverlay = createBodyEdgeOverlay(body, edgeResolution);
        edgeOverlay.setDisplayMode(displayModeRef.current);
        edgeOverlay.setTangentEdgeStyle(tangentEdgesRef.current);
        object.add(edgeOverlay);
        context.edgeOverlaysByBodyId.set(body.bodyId, edgeOverlay);
      }
      edgeOverlay?.setSelected(selectedEdges);
      edgeOverlay?.setBodySelected(isSelected);
      edgeOverlay?.setXrayEnabled(xrayEnabled);
      edgeOverlay?.setXrayView(xrayFactor < 1);
      if (bodiesChanged) {
        context.bodyGroup.add(object);
        context.objectsByBodyId.set(body.bodyId, object);
      }

      const selectedFace =
        selectedTopology?.kind === 'face' &&
        selectedTopology.bodyId === body.bodyId
          ? body.topology?.faces.find(
              (face) => face.topologyId === selectedTopology.topologyId
            )
          : undefined;
      // A wall an exporter wrote in pieces is selected whole: its film and
      // rim cover every piece, as its hover did.
      const selectedWall =
        selectedFace && body.topology
          ? wholeFaceFrom(body.topology, selectedFace.topologyId)
          : [];
      edgeOverlay?.setSelectedFaceBoundary(
        selectedFace
          ? selectedWall.length > 1
            ? selectedWall.map((face) => face.hash)
            : selectedFace.hash
          : bodyFocusFaces.length > 0
            ? bodyFocusFaces.map((face) => face.hash)
            : null
      );
      /**
       * The visible fill of a selected face. While the rest recedes it is the
       * face's own colour lifted toward a light accent, drawn under the edges
       * so its rim and edges stay on top; it is what keeps the selection at
       * full brightness while the body around it dims. While sketching, the
       * old translucent accent film, since nothing recedes there.
       */
      const bodyMaterial =
        object instanceof THREE.Mesh && isBodyMaterial(object.material)
          ? object.material
          : null;
      const selectedFill = (geometry: THREE.BufferGeometry) => {
        // Rebuilt for every body refresh and every new pick, usually after
        // the previous one was disposed: kept, so it never relinks.
        let material: THREE.Material;
        let ownColour = false;
        if (selectionRecedes && bodyMaterial) {
          // The body's own material, so the face shades exactly as it does
          // unselected (and shares its compiled program); only its colour
          // is lifted.
          const fill = keepProgram(bodyMaterial.clone());
          selectedFaceColor(body.color, fill.color);
          fill.emissive.setHex(0x000000);
          fill.transparent = true;
          fill.opacity = 0;
          fill.depthWrite = false;
          fill.stencilWrite = false;
          fill.polygonOffset = true;
          fill.polygonOffsetFactor = -3;
          fill.polygonOffsetUnits = 0;
          fill.userData.targetOpacity = faceOpacity;
          material = fill;
          ownColour = true;
        } else {
          material = keepProgram(
            new THREE.MeshLambertMaterial({
              color: SELECTED_FACE_COLOR,
              toneMapped: false,
              transparent: true,
              opacity: 0,
              side: THREE.DoubleSide,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -3
            })
          );
          material.userData.targetOpacity = SELECTED_FACE_OPACITY;
        }
        const fill = new THREE.Mesh(geometry, material);
        // A regenerated face is still the active offset selection. Do not
        // restart its opacity ramp for every preview/commit mesh install.
        if (offsetHandleRef.current?.bodyId === body.bodyId) {
          material.opacity = material.userData.targetOpacity as number;
        }
        fill.renderOrder = ownColour
          ? VIEWPORT_RENDER_ORDER.SELECTED_FACE_FILL
          : VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY;
        fill.userData.selectionOverlay = true;
        // The fill follows the body: ordinary wireframe uses its rim,
        // while X-ray displays translucent surfaces (see applyDisplayMode).
        fill.userData.ownColourFill = ownColour;
        fill.visible =
          !ownColour ||
          displayModeRef.current !== 'wireframe' ||
          xrayRef.current;
        fill.raycast = () => undefined;
        context.fadeIns.add(material);
        return fill;
      };
      if (bodyFocusFaces.length > 0 && !selectedFace) {
        const focusOverlay = new THREE.Group();
        focusOverlay.name = 'body-selection-overlay';
        for (const face of bodyFocusFaces) {
          const geometry = createFaceHighlightGeometry(object, face);
          if (geometry) {
            const fill = selectedFill(geometry);
            fill.name = 'body-face-focused';
            focusOverlay.add(fill);
          }
        }
        object.add(focusOverlay);
      }
      if (selectedFace) {
        const filmFaces = selectedWall.length > 1 ? selectedWall : selectedFace;
        const geometry = createFaceHighlightGeometry(object, filmFaces);
        const hiddenGeometry = createFaceHighlightGeometry(object, filmFaces);
        if (!geometry || !hiddenGeometry) {
          geometry?.dispose();
          hiddenGeometry?.dispose();
          continue;
        }
        const selectionOverlay = new THREE.Group();
        selectionOverlay.name = 'body-selection-overlay';
        object.add(selectionOverlay);
        if (E2E_CANVAS_HOOKS_ENABLED) {
          context.renderer.domElement.dataset.e2eSelectedFace =
            selectedFace.topologyId;
        }
        const highlight = selectedFill(geometry);
        highlight.name = 'body-face-selected';
        selectionOverlay.add(highlight);

        // Kept, like the visible fill, so it never relinks its shader.
        const hiddenMaterial = keepProgram(
          new THREE.MeshBasicMaterial({
            color: SELECTED_FACE_COLOR,
            toneMapped: false,
            transparent: true,
            // The one eased half of the highlight: the visible fill cuts in,
            // but a pass seen through the solid reads as a flicker when it
            // pops, so this one rises (and, retired, falls) over a few frames.
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false,
            depthFunc: THREE.GreaterDepth
          })
        );
        hiddenMaterial.userData.targetOpacity = SELECTED_FACE_HIDDEN_OPACITY;
        if (offsetHandleRef.current?.bodyId === body.bodyId) {
          hiddenMaterial.opacity = SELECTED_FACE_HIDDEN_OPACITY;
        }
        context.selection.easeOpacity(hiddenMaterial);
        context.fadeIns.add(hiddenMaterial);
        const hiddenHighlight = new THREE.Mesh(hiddenGeometry, hiddenMaterial);
        hiddenHighlight.name = 'body-face-selected-hidden';
        hiddenHighlight.visible = xrayEnabled;
        hiddenHighlight.renderOrder =
          VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY - 1;
        hiddenHighlight.userData.selectionOverlay = true;
        hiddenHighlight.raycast = () => undefined;
        selectionOverlay.add(hiddenHighlight);

        if (selectedFace.geometry) {
          const analyticGhost = createAnalyticCylinderGhost(
            selectedFace.geometry,
            edgeResolution
          );
          if (analyticGhost) {
            selectionOverlay.add(analyticGhost);
          }
        }

        if (editableBodyIds.includes(body.bodyId)) {
          const normal = normalForTriangle(body, selectedFace.triangleStart);
          if (normal) {
            const { axis } = directEditDirectionFromNormal(normal);
            const value = body.bbox.max[axis] - body.bbox.min[axis];
            geometry.computeBoundingBox();
            const center = geometry.boundingBox?.getCenter(new THREE.Vector3());
            if (center) {
              const dimension = axisDimensionLabel(axis);
              const rounded = Math.round(value * 100) / 100;
              // Editable dimension pill: drag the face for a rough size, or
              // click the value and type an exact one.
              const bboxSize = new THREE.Vector3(
                body.bbox.max.x - body.bbox.min.x,
                body.bbox.max.y - body.bbox.min.y,
                body.bbox.max.z - body.bbox.min.z
              );
              const modelCenter = new THREE.Vector3(
                (body.bbox.min.x + body.bbox.max.x) / 2,
                (body.bbox.min.y + body.bbox.max.y) / 2,
                (body.bbox.min.z + body.bbox.max.z) / 2
              );
              const modelWorldSize = Math.max(
                bboxSize.x,
                bboxSize.y,
                bboxSize.z,
                1e-6
              );
              const lineStart = modelCenter.clone();
              const lineEnd = modelCenter.clone();
              lineStart[axis] = body.bbox.min[axis];
              lineEnd[axis] = body.bbox.max[axis];
              const offsetAxis: DirectEditAxis =
                axis === 'x' ? 'y' : axis === 'y' ? 'z' : 'x';
              const lineOffset =
                body.bbox.max[offsetAxis] +
                Math.max(modelWorldSize * 0.08, 0.5);
              lineStart[offsetAxis] = lineOffset;
              lineEnd[offsetAxis] = lineOffset;

              const dimensionGeometry = new LineGeometry();
              dimensionGeometry.setPositions([
                lineStart.x,
                lineStart.y,
                lineStart.z,
                lineEnd.x,
                lineEnd.y,
                lineEnd.z
              ]);
              const dimensionMaterial = createFatLineMaterial({
                color: 0x81a9ff,
                linewidth: 1.5,
                opacity: 0.48,
                depthTest: false,
                resolution: edgeResolution
              });
              dimensionMaterial.depthWrite = false;
              const dimensionLine = new Line2(
                dimensionGeometry,
                dimensionMaterial
              );
              dimensionLine.computeLineDistances();
              dimensionLine.raycast = () => undefined;
              dimensionLine.renderOrder = 18;
              context.overlayGroup.add(dimensionLine);

              const element = document.createElement('div');
              element.className = 'dimension-callout-anchor';
              element.style.pointerEvents = 'auto';
              const pill = document.createElement('div');
              pill.className =
                'selection-callout direct-edit-callout editable dimension-callout';
              const valueButton = document.createElement('button');
              valueButton.type = 'button';
              valueButton.className = 'callout-value';
              valueButton.title = `Click to type an exact ${dimension.toLowerCase()}`;
              // I03: in the display unit; what is typed back reads in it.
              const calloutScale = convertLength(
                1,
                units as UnitSystem,
                viewerShownUnits
              );
              const shownRounded =
                calloutScale === 1
                  ? rounded
                  : roundShownLength(value * calloutScale);
              valueButton.textContent = `${dimension} ${shownRounded} ${displayLengthName(
                viewerShownUnits
              )}`;
              pill.appendChild(valueButton);
              element.appendChild(pill);
              const bodyId = body.bodyId;
              valueButton.addEventListener('click', () => {
                const input = document.createElement('input');
                input.className = 'callout-input';
                // Same width as the value it replaces, so the pill does not
                // jump the instant it is clicked.
                input.style.width = `${Math.ceil(valueButton.getBoundingClientRect().width)}px`;
                input.value = String(shownRounded);
                input.inputMode = numberKeyboard({ min: 0 });
                input.enterKeyHint = 'done';
                input.autocomplete = 'off';
                input.setAttribute(
                  'aria-label',
                  `${dimension} in ${viewerShownUnits}`
                );
                pill.replaceChildren(input);
                input.focus();
                input.select();
                let done = false;
                const reason = document.createElement('small');
                reason.className = 'callout-refusal';
                reason.id = `${body.bodyId}-${axis}-callout-refusal`;
                reason.setAttribute('role', 'alert');
                const refuse = (message: string) => {
                  reason.textContent = message;
                  input.setAttribute('aria-invalid', 'true');
                  input.setAttribute('aria-describedby', reason.id);
                  if (!reason.isConnected) pill.appendChild(reason);
                };
                const finish = (commit: boolean) => {
                  if (done) {
                    return;
                  }
                  const text = input.value.trim();
                  // Emptied or untouched, there is nothing to change.
                  if (commit && text !== '' && text !== String(shownRounded)) {
                    // Read by the shared reader, never as much of the text
                    // as parses: "32,5" used to build a 32 mm body.
                    const typed = readTypedNumber(text);
                    if (!typed.ok) {
                      refuse(typed.reason);
                      return;
                    }
                    if (!(typed.value > 0)) {
                      refuse(`${dimension} must be more than 0.`);
                      return;
                    }
                    if (Math.abs(typed.value - shownRounded) > 1e-9) {
                      done = true;
                      pill.replaceChildren(valueButton);
                      // Back into the stored unit.
                      onResizePrimitiveFaceRef.current({
                        bodyId,
                        axis,
                        value: typed.value / calloutScale
                      });
                      return;
                    }
                  }
                  done = true;
                  pill.replaceChildren(valueButton);
                };
                input.addEventListener('input', () => {
                  reason.remove();
                  input.removeAttribute('aria-invalid');
                  input.removeAttribute('aria-describedby');
                });
                input.addEventListener('keydown', (keyEvent) => {
                  keyEvent.stopPropagation();
                  if (keyEvent.key === 'Enter') {
                    finish(true);
                  } else if (keyEvent.key === 'Escape') {
                    finish(false);
                  }
                });
                input.addEventListener('blur', () => finish(true));
              });
              const label = new CSS2DObject(element);
              label.position.copy(lineStart).lerp(lineEnd, 0.5);
              context.overlayGroup.add(label);
              context.dimensionLabels.add({
                pill,
                start: lineStart,
                end: lineEnd,
                modelCenter,
                modelWorldSize
              });
            }
          }
        }
      }
      const addedGeometry =
        addedFaces && bodyMaterial
          ? createFaceHighlightGeometry(object, addedFaces)
          : null;
      if (addedGeometry && bodyMaterial) {
        // The body's own material in the preview hue, as a whole new body
        // is drawn, under the edges.
        const material = keepProgram(bodyMaterial.clone());
        material.color.set(PREVIEW_BODY_COLOR);
        material.emissive.setHex(0x000000);
        material.stencilWrite = false;
        // One step in front of the body's own face, behind its edges.
        material.polygonOffsetUnits = 0;
        const fill = new THREE.Mesh(addedGeometry, material);
        fill.name = 'body-face-preview-added';
        fill.renderOrder = VIEWPORT_RENDER_ORDER.SELECTED_FACE_FILL;
        fill.userData.selectionOverlay = true;
        fill.userData.ownColourFill = true;
        fill.visible =
          displayModeRef.current !== 'wireframe' || xrayRef.current;
        fill.raycast = () => undefined;
        const overlay = new THREE.Group();
        overlay.name = 'body-preview-face-overlay';
        overlay.add(fill);
        object.add(overlay);
      }
      const previewFaces = previewFaceHighlights.flatMap((selection) =>
        selection.bodyId === body.bodyId
          ? (body.topology?.faces ?? []).filter(
              (face) => face.topologyId === selection.topologyId
            )
          : []
      );
      if (previewFaces.length > 0) {
        const previewOverlay = new THREE.Group();
        previewOverlay.name = 'body-preview-face-overlay';
        for (const face of previewFaces) {
          const geometry = createFaceHighlightGeometry(object, face);
          if (!geometry) {
            continue;
          }
          const material = new THREE.MeshLambertMaterial({
            color: SELECTION_SEMANTICS.preview.added,
            toneMapped: false,
            transparent: true,
            // Same cut as a committed selection: which code path built the
            // highlight should not be visible in how it arrives.
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -3
          });
          // Geometry that does not exist yet has to read against the body it
          // is being added to, so it keeps the stronger fill.
          material.userData.targetOpacity =
            SELECTION_SEMANTICS.preview.addedOpacity;
          context.fadeIns.add(material);
          const highlight = new THREE.Mesh(geometry, material);
          highlight.name = 'body-face-preview-created';
          highlight.renderOrder = VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY;
          highlight.userData.selectionOverlay = true;
          highlight.raycast = () => undefined;
          previewOverlay.add(highlight);
        }
        object.add(previewOverlay);
      }
    }

    if (bodiesChanged) {
      applyDisplayMode(
        context.bodyGroup,
        displayModeRef.current,
        xrayRef.current
      );
      applyCoplanarBodyDepthSlots(bodies, context.objectsByBodyId);
    }
    context.moveCopyPreview.refreshAppearance(
      displayModeRef.current,
      xrayRef.current
    );
    // A rebuilt body's mesh takes its M09 analysis overlay with it; draw it
    // again before the section pass gives it the cut.
    analysisOverlayModuleRef.current?.syncAnalysisOverlay(
      context.bodyGroup,
      analysisOverlayRef.current
    );
    // Rebuilt bodies and freshly created highlight geometry arrive without
    // clip planes; reapply so an active section survives both.
    const rebuiltPlane = sectionViewRef.current
      ? sectionClippingPlane(sectionViewRef.current)
      : null;
    const rebuiltPlaneKey = sectionPlaneKey(rebuiltPlane);
    // The overlap is found here only for a plane at rest. A plane moved in
    // this same commit is cut by the section effect after this one, which
    // reschedules the overlap for its own plane; a gesture still holding the
    // plane waits as well. Either way a pass is left pending, so a rebuild
    // never leaves the overlap off.
    const overlapsNow =
      sectionOverlapTimerRef.current === null &&
      rebuiltPlaneKey === sectionOverlapPlaneRef.current &&
      !sectionMovingRef.current;
    if (
      rebuiltPlane &&
      !overlapsNow &&
      sectionOverlapTimerRef.current === null
    ) {
      sectionOverlapTimingRef.current.schedule(
        sectionMovingRef.current
          ? SECTION_OVERLAP_HELD_MS
          : SECTION_OVERLAP_SETTLE_MS
      );
    }
    reportSectionOverlap(
      applySectionPlane(
        context.bodyGroup,
        rebuiltPlane,
        exactSectionRef.current
          ? {
              regions: exactSectionRef.current,
              displayMode: displayModeRef.current,
              xray: xrayRef.current
            }
          : null,
        // An overlap pass still waiting for the plane to rest finds it then,
        // from the caps this pass builds.
        { overlaps: overlapsNow }
      )
    );

    // The frame that redraws the map fits the shadow rig around the casters
    // first (the render loop, where every refresh lands).
    if (renderChanged) {
      // Bodies are the only dynamic shadow casters; camera and selection-only
      // frames reuse this map until geometry or the light rig changes again.
      context.refreshShadowMap();
    } else if (shadowCastersChanged) {
      context.refreshShadowMap();
    }
    if (bodiesChanged) context.renderedBodies = bodies;

    // A History row whose feature a later one consumed: the faces it made
    // are lit above (as a selected face is), and when none survived its
    // consumed body is drawn as a ghost where it was. The selection chip
    // then hangs over whichever of the two is showing.
    const callout = selectionCalloutRef.current ?? null;
    const focusBox = new THREE.Box3();
    for (const ghost of focusGhostBodiesRef.current ?? []) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(ghost.mesh.vertices, 3)
      );
      geometry.setIndex(new THREE.BufferAttribute(ghost.mesh.indices, 1));
      geometry.computeBoundingBox();
      const material = keepProgram(
        new THREE.MeshBasicMaterial({
          color: SELECTION_SEMANTICS.preview.added,
          toneMapped: false,
          transparent: true,
          opacity: 0.2,
          side: THREE.DoubleSide,
          depthWrite: false,
          // Seen through the part: the consumed body sits inside or on the
          // surface of what replaced it, where a depth-tested ghost would
          // only z-fight.
          depthTest: false
        })
      );
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'history-focus-ghost';
      mesh.renderOrder = VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY;
      mesh.raycast = () => undefined;
      context.overlayGroup.add(mesh);
      if (geometry.boundingBox) {
        focusBox.union(geometry.boundingBox);
      }
    }
    // What follows is placed over the parts, so they take or leave the saved
    // pose first. A live assembly has no callouts; it is posed below, where
    // a playback frame lands alone.
    if (restPose || assemblyDimmedKey === null)
      assemblyViewportRef.current?.setView(restPose);
    if (callout?.anchor === 'focus') {
      for (const object of context.objectsByBodyId.values()) {
        // The focused faces' fill; a live blend preview never shares a
        // focus (it needs a running tool), so that is all this finds.
        const overlay = object.getObjectByName('body-selection-overlay');
        if (overlay) {
          overlay.updateMatrixWorld(true);
          focusBox.union(new THREE.Box3().setFromObject(overlay));
        }
      }
    }
    if (E2E_CANVAS_HOOKS_ENABLED) {
      const ghosts = focusGhostBodiesRef.current?.length ?? 0;
      if (ghosts > 0) {
        context.renderer.domElement.dataset.e2eFocusGhosts = String(ghosts);
      } else {
        delete context.renderer.domElement.dataset.e2eFocusGhosts;
      }
      if (focusFaces.length > 0) {
        context.renderer.domElement.dataset.e2eFocusFaces = String(
          focusFaces.length
        );
        context.renderer.domElement.dataset.e2eFocusBody =
          focusFaces[0]!.bodyId;
      } else {
        delete context.renderer.domElement.dataset.e2eFocusFaces;
        delete context.renderer.domElement.dataset.e2eFocusBody;
      }
      // Whether the rest of the scene is receding behind a selection, which
      // a pixel probe would otherwise have to infer.
      if (selectionRecedes) {
        context.renderer.domElement.dataset.e2eSelectionRecedes = 'true';
      } else {
        delete context.renderer.domElement.dataset.e2eSelectionRecedes;
      }
    }
    /**
     * The selection chip: the name label of old, now also carrying the
     * pick's measurement, its verbs and the clear action when the caller
     * supplies them (lib/selectionCallout). It stays one CSS2D label so the
     * move preview, the edge clamp and the e2e readiness wait all still find
     * it where they always did.
     */
    const addSelectionCallout = (
      box: THREE.Box3,
      fallback: readonly LabelSegment[],
      bodyId: string | null,
      extraClass = ''
    ) => {
      if (!pickLabelRef.current) return;
      const top = box.getCenter(new THREE.Vector3());
      top.z = box.max.z + calloutLift(box, unitsRef.current);
      const label = makeLabel(`selection-callout${extraClass}`, '');
      // Segmented rather than one text run: a cylinder radius drag rewrites
      // the diameter node in place while the document still holds the old
      // value.
      renderSelectionCallout(label.element, fallback, callout);
      selectionCalloutElementRef.current = label.element;
      label.position.copy(top);
      if (bodyId) {
        // The callout lives in the overlay group, not under the body, so a
        // move preview would leave the name behind while its body slid out
        // from under it. Record which body it names and where it rests, and
        // `applyMovePreview` carries it along under the same transform.
        label.userData.calloutBodyId = bodyId;
        label.userData.calloutRestingPosition = top.clone();
      }
      context.overlayGroup.add(label);
    };
    selectionCalloutElementRef.current = null;

    // One body: a name callout. Several: every body wears its pick number,
    // the same number the boolean form's pick list shows, so "which of these
    // is body 1, the base a subtract cuts from" is answered in the viewport.
    // The name alone with a "+2" told the user how many were picked, but not
    // which ones. The chip for the whole pick hangs over all of them.
    // Faces lit together (a History row's, a box sweep's) are the pick even
    // when their bodies are selected, so their chip hangs over the faces.
    const focusCallout = callout?.anchor === 'focus' && !focusBox.isEmpty();
    // A command that names its picks' roles names them from the first pick.
    const roleOf = (bodyId: string): ViewerBodyPickRole | undefined =>
      bodyPickRoles?.[bodyId];
    const roled = selectedBodyIds.some((bodyId) => roleOf(bodyId));
    if ((selectedBodyIds.length > 1 || roled) && !focusCallout) {
      const pickBox = new THREE.Box3();
      // Labels already placed, by where they stand: a pick whose label would
      // land on one (a tool the preview consumed inside its base, labelled at
      // its picked box) joins that label, so both read from any view.
      const placed: {
        at: THREE.Vector3;
        reach: number;
        element: HTMLElement;
      }[] = [];
      selectedBodyIds.forEach((bodyId, index) => {
        const target = context.objectsByBodyId.get(bodyId);
        const body = bodies.find((candidate) => candidate.bodyId === bodyId);
        const role = roleOf(bodyId);
        const shown =
          target && body ? new THREE.Box3().setFromObject(target) : null;
        // Off screen under a preview that consumed it, a body with a role
        // is still named where it was picked.
        const box =
          shown && !shown.isEmpty()
            ? shown
            : role
              ? new THREE.Box3(
                  new THREE.Vector3(role.min.x, role.min.y, role.min.z),
                  new THREE.Vector3(role.max.x, role.max.y, role.max.z)
                )
              : null;
        const name = body?.name ?? role?.name;
        if (!box || box.isEmpty() || name === undefined) {
          return;
        }
        pickBox.union(box);
        if (bodyPickLabelsHidden) return;
        const top = box.getCenter(new THREE.Vector3());
        const lift = calloutLift(box, unitsRef.current);
        top.z = box.max.z + lift;
        const order = document.createElement('span');
        order.className = 'callout-order';
        order.textContent = role?.role ?? String(index + 1);
        if (role) order.dataset.role = role.role;
        const shared = placed.find(
          (entry) => entry.at.distanceTo(top) < Math.min(entry.reach, lift)
        );
        if (shared) {
          shared.element.append(
            document.createTextNode(' · '),
            order,
            document.createTextNode(name)
          );
          return;
        }
        const label = makeLabel('selection-callout body-order-callout', '');
        label.element.append(order, document.createTextNode(name));
        placed.push({ at: top.clone(), reach: lift, element: label.element });
        label.position.copy(top);
        label.userData.calloutBodyId = bodyId;
        label.userData.calloutRestingPosition = top.clone();
        context.overlayGroup.add(label);
      });
      if (callout && selectedBodyIds.length > 1 && !pickBox.isEmpty()) {
        addSelectionCallout(
          pickBox,
          textLabelSegments(`${selectedBodyIds.length} bodies`),
          null,
          ' selection-callout-over-picks'
        );
      }
    }
    const primaryId =
      selectedBodyIds.length === 1 && !focusCallout && !roled
        ? selectedBodyIds[0]
        : undefined;
    if (primaryId) {
      const target = context.objectsByBodyId.get(primaryId);
      const body = bodies.find((candidate) => candidate.bodyId === primaryId);
      if (target && body) {
        const box = new THREE.Box3().setFromObject(target);
        if (!box.isEmpty()) {
          // Spelled as every other surface spells a pick.
          addSelectionCallout(
            box,
            selectedTopology?.bodyId === primaryId &&
              selectedTopology.topologyId
              ? topologySelectionLabelSegments(body, selectedTopology)
              : textLabelSegments(body.name),
            primaryId
          );
        }
      }
    } else if (focusCallout) {
      addSelectionCallout(focusBox, callout.label ?? [], null);
    }

    if (
      !context.hasFitCamera &&
      !openingFitWaitsRef.current &&
      context.bodyGroup.children.length > 0
    ) {
      // Into the clear stage on a phone, where the rails cover a third of
      // the canvas; the whole canvas otherwise.
      const canvas = context.renderer.domElement;
      const fill = fitFill(canvas);
      const fitOpening = (frame: NdcFrame | undefined) => {
        fitCameraToObjects(
          context.camera,
          context.controls.target,
          [
            ...context.bodyGroup.children,
            ...waitingBodiesRef.current.map(meshBoundsStandIn)
          ],
          frame,
          fill.margin,
          fill
        );
        noteFit(stageCameraRef, canvas);
        if (context.projection === 'orthographic') {
          context.syncOrthographic(true);
        }
        context.controls.update();
        const view = context.captureView();
        onViewChangeRef.current(view);
        onViewSettledRef.current(view);
      };
      const open = () => {
        // Past the reveal it is a command's first body that arrives, and
        // the command's own bar stands over the foot of the canvas: a new
        // box had its near corner under it.
        let frame = openingCoverHides(canvas)
          ? measureOpeningFrame(canvas)
          : measureCreationFrame(canvas);
        fitOpening(frame);
        context.hasFitCamera = true;
        // A model built before the workspace's panels mount (a second project
        // in a session, its kernel and chunks already warm) was framed
        // without them: the Mounting Bracket opened on an iPad with its boss
        // and second hole behind History. Under the cover nobody can have
        // moved the camera, so the fit follows the stage until the reveal,
        // and stops at once if anything else does move it.
        cancelAnimationFrame(openingFollowRef.current);
        if (openingCoverHides(canvas)) {
          const pose = () => [
            ...context.camera.position.toArray(),
            ...context.controls.target.toArray()
          ];
          // Rounding drifts the pose in its last digits from frame to frame.
          const moved = (from: number[]) => {
            const now = pose();
            const reach = 1e-6 * (1 + context.camera.position.length());
            return now.some(
              (value, axis) => Math.abs(value - from[axis]!) > reach
            );
          };
          let fitted = pose();
          let fittedAspect = context.camera.aspect;
          const until = performance.now() + OPENING_FOLLOW_MS;
          const follow = () => {
            // Revealed (or past the deadline) before this frame ran: what is
            // on screen now is the user's to move.
            if (
              contextRef.current !== context ||
              moved(fitted) ||
              !openingCoverHides(canvas) ||
              performance.now() >= until
            ) {
              return;
            }
            const next = measureOpeningFrame(canvas);
            // A canvas of another shape shows the same frame at another size.
            if (
              !sameOpeningFrame(next, frame) ||
              context.camera.aspect !== fittedAspect
            ) {
              frame = next;
              fittedAspect = context.camera.aspect;
              fitOpening(frame);
              fitted = pose();
              context.requestRender();
            }
            openingFollowRef.current = requestAnimationFrame(follow);
          };
          openingFollowRef.current = requestAnimationFrame(follow);
        }
      };
      // An empty project's first body is a command's preview, and it can
      // land while a hand is on the viewport: a footprint half drawn, a
      // handle held, an orbit. Fitting then moved the ground under the
      // pointer, so the rest of the drag measured somewhere else (a box
      // drawn 20 mm wide read 11 mm, #2768). The fit waits for the hand to
      // let go, as any automatic camera move does (`autoCameraMove`), and
      // is dropped if the user takes the camera meanwhile.
      const handHeld = () =>
        context.cameraGestureHeld() ||
        commandDragRef.current !== null ||
        footprintDragActiveRef.current ||
        moveDragActiveRef.current ||
        edgeDragActiveRef.current ||
        offsetDragActiveRef.current ||
        cylinderRadiusDragActiveRef.current;
      if (!handHeld()) {
        open();
      } else {
        const since = performance.now();
        openingFitWaitsRef.current = true;
        cancelAnimationFrame(openingFollowRef.current);
        const awaitRelease = () => {
          if (contextRef.current !== context || context.hasFitCamera) {
            openingFitWaitsRef.current = false;
            return;
          }
          const verdict = autoCameraMove(
            {
              inputHeld: handHeld(),
              tweenActive: context.cameraTweenActive(),
              cameraRequestedAt: context.cameraRequestedAt,
              cameraInputAt: context.cameraInputAt()
            },
            since
          );
          if (verdict === 'wait') {
            openingFollowRef.current = requestAnimationFrame(awaitRelease);
            return;
          }
          openingFitWaitsRef.current = false;
          if (verdict === 'drop') {
            // The view on screen is the one the user chose.
            context.hasFitCamera = true;
            setOpeningFitSettled((count) => count + 1);
            return;
          }
          // A drag cancelled takes its preview with it: the next body
          // arriving makes the opening fit instead.
          if (context.bodyGroup.children.length === 0) return;
          open();
          context.requestRender();
          setOpeningFitSettled((count) => count + 1);
        };
        openingFollowRef.current = requestAnimationFrame(awaitRelease);
      }
    }
    context.requestRender();
    if (bodiesChanged) {
      const revision = geometryTraceRef.current;
      if (revision) {
        installedEditRevisionRef.current = revision;
        recordEditPhase(revision, 'installed', {
          analysis: revision.analysis,
          installationMs: performance.now() - installationStarted,
          renderChanged: renderChanged ? 1 : 0
        });
        pendingEditFrameRef.current = revision;
      }
      measure('viewer.bodies', 'viewer.bodies:begin');
      const installationMs = performance.now() - installationStarted;
      traceFaceDrag('install', {
        ms: installationMs,
        detail: { renderChanged: renderChanged ? 1 : 0 }
      });
      if (renderChanged) pendingTracedFrameRef.current = true;
      onGeometryPresentedRef.current?.(
        installationMs,
        [
          ...context.bodyGroup.children,
          ...(parameterPreviewController.current?.group.children ?? []),
          ...(regionGroupRef.current?.children ?? [])
        ].some((child) => child.visible)
      );
    }
  }, [
    bodies,
    editableBodyIds,
    selectedBodyIds,
    bodyPickRoles,
    bodyPickLabelsHidden,
    selectedEdges,
    holdsPickedEdgeLines,
    selectedTopology,
    previewFaceHighlights,
    focusFaces,
    focusGhostBodies,
    sketchMode,
    units,
    viewerShownUnits,
    xrayFactor,
    pickLabel,
    restPose,
    assemblyDimmedKey,
    assemblySelectedBodyIds
  ]);

  // Assemble poses component bodies by matrix and draws the joint glyphs.
  // Declared after the bodies pass so a body object it just replaced is
  // posed in the same commit; playback frames land here alone.
  useEffect(() => {
    assemblyViewportRef.current?.setView(assemblyView);
  }, [assemblyView, bodies]);

  useEffect(() => {
    const context = contextRef.current;
    const installed = installedEditRevisionRef.current;
    if (
      !context ||
      !geometryTrace ||
      context.renderedBodies !== bodies ||
      (installed?.projectId === geometryTrace.projectId &&
        installed.version === geometryTrace.version &&
        installed.analysis === geometryTrace.analysis)
    )
      return;
    // A committed revision can reuse geometry already drawn by its preview,
    // and a revision drawn before its analysis keeps that mesh once analysis
    // is ready. Record its acceptance and a real frame without uploading that
    // mesh again.
    installedEditRevisionRef.current = geometryTrace;
    recordEditPhase(geometryTrace, 'installed', {
      analysis: geometryTrace.analysis,
      installationMs: 0,
      renderChanged: 0,
      reusedInstalledGeometry: 1
    });
    pendingEditFrameRef.current = geometryTrace;
    context.requestRender();
  }, [geometryTrace, bodies]);

  const parameterPreviewFramed = useRef(false);
  const parameterPreviewController = useRef<ParameterPreviewController | null>(
    null
  );
  useEffect(() => {
    const context = contextRef.current;
    if (!context) return;
    const controller = (parameterPreviewController.current ??=
      new ParameterPreviewController());
    context.scene.add(controller.group);
    controller.update(parameterVisualPreview, assemblyView);
    if (parameterVisualPreview) {
      measure('parameter.preview.install', 'parameter.preview.input');
      performance.clearMarks?.('oz:parameter.preview.input');
    }
    if (
      controller.group.children.length &&
      !bodies.length &&
      !parameterPreviewFramed.current &&
      !initialView
    ) {
      fitCameraToObjects(
        context.camera,
        context.controls.target,
        controller.group.children
      );
      if (context.projection === 'orthographic') context.syncOrthographic(true);
      context.controls.update();
      context.hasFitCamera = true;
      parameterPreviewFramed.current = true;
    }
    const hidden = new Set(
      parameterVisualPreview?.flatMap(({ replaces }) =>
        replaces.flatMap((id) => [id, ...(assemblyCopies?.get(id) ?? [])])
      )
    );
    for (const [id, object] of context.objectsByBodyId) {
      object.visible = !hidden.has(id as GeometryBodyRepresentation['bodyId']);
    }
    context.requestRender();
  }, [
    parameterVisualPreview,
    bodies,
    initialView,
    assemblyView,
    assemblyCopies
  ]);
  useEffect(() => () => parameterPreviewController.current?.dispose(), []);

  // M13: a hovered measurement lights the edges and faces it measured, in
  // the pointer hover's own colours, on each body's object so a Move preview
  // carries them along. Nothing here touches selection.
  useEffect(() => {
    const context = contextRef.current;
    if (!context) return;
    const overlays: THREE.Object3D[] = [];
    const hover = SELECTION_SEMANTICS.hover;
    const clip = settings.sectionView
      ? sectionClippingPlane(settings.sectionView)
      : null;
    for (const target of measureHighlights) {
      const body = bodies.find(
        (candidate) => candidate.bodyId === target.bodyId && !candidate.consumed
      );
      const object = context.objectsByBodyId.get(target.bodyId);
      if (!body?.topology || !object) continue;
      let overlay: THREE.Object3D | null = null;
      if (target.kind === 'face') {
        // Resolved as Measure resolves it: an identity two faces now share
        // lights neither, as the row reads unresolved.
        const found = resolveFace(body, target);
        const face = found.ok ? found.entry : undefined;
        const geometry = face && createFaceHighlightGeometry(object, face);
        if (geometry) {
          const mesh = new THREE.Mesh(
            geometry,
            new THREE.MeshBasicMaterial({
              color: hover.face,
              transparent: true,
              opacity: hover.faceOpacity,
              side: THREE.DoubleSide,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -3,
              toneMapped: false
            })
          );
          mesh.renderOrder = VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY;
          overlay = mesh;
        }
      } else if (target.kind === 'edge') {
        const found = resolveEdge(body, target);
        const edge = found.ok ? found.entry : undefined;
        if (edge && edge.points.length >= 6) {
          const points: THREE.Vector3[] = [];
          for (let index = 0; index + 2 < edge.points.length; index += 3)
            points.push(
              new THREE.Vector3(
                edge.points[index],
                edge.points[index + 1],
                edge.points[index + 2]
              )
            );
          const line = createFatLine(points, {
            color: hover.edge,
            linewidth: hover.edgeWidth,
            resolution: context.fatLineResolution()
          });
          line.renderOrder = VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY;
          overlay = line;
        }
      }
      if (!overlay) continue;
      overlay.name = 'measure-hover-highlight';
      overlay.userData.selectionOverlay = true;
      // The display-mode pass leaves it as drawn; an active section cut
      // clips it as it clips the body.
      overlay.userData.measureHighlight = true;
      const material = (overlay as THREE.Mesh).material as THREE.Material;
      // The body's own GPU plane when the section pass has given it one:
      // that plane keeps a face lying in the cut whole, where the true
      // plane would speckle the highlight over it.
      const bodyPlanes: THREE.Plane[][] = [];
      if (clip) {
        forEachMesh(object, (mesh) => {
          if (mesh.material.clippingPlanes?.length) {
            bodyPlanes.push(mesh.material.clippingPlanes);
          }
        });
      }
      material.clippingPlanes = clip ? (bodyPlanes[0] ?? [clip]) : null;
      overlay.raycast = () => undefined;
      object.add(overlay);
      overlays.push(overlay);
    }
    if (E2E_CANVAS_HOOKS_ENABLED)
      context.renderer.domElement.dataset.e2eMeasureHighlights = String(
        overlays.length
      );
    context.requestRender();
    return () => {
      for (const overlay of overlays) {
        overlay.removeFromParent();
        disposeObject(overlay);
      }
      if (E2E_CANVAS_HOOKS_ENABLED)
        context.renderer.domElement.dataset.e2eMeasureHighlights = '0';
      context.requestRender();
    };
  }, [measureHighlights, bodies, settings.sectionView]);

  // Move/Rotate gizmo: translation arrows, rotation rings, and a free-move
  // center handle at the target body's center. The active drag owns the
  // gizmo imperatively, so prop-driven rebuilds pause until release.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || moveDragActiveRef.current) {
      return;
    }
    clearGroup(context.moveGizmoGroup);
    context.requestRender();
    if (E2E_CANVAS_HOOKS_ENABLED) {
      // Republished below only when a gizmo is built, so a probe never reads
      // the last Move's position as this one's.
      delete context.renderer.domElement.dataset.e2eMoveGizmoX;
      delete context.renderer.domElement.dataset.e2eMoveGizmoY;
    }
    if (!movePreview) {
      applyMoveGizmoFocus(context.moveGizmoGroup, null);
      if (moveGizmoHudRef.current) {
        moveGizmoHudRef.current.hidden = true;
      }
      if (moveCommitHold) {
        // Committed move, rebuild in flight: keep its mesh or temporary copy
        // at the applied transform until the exact result replaces it.
        const held = bodies.find(
          (candidate) => candidate.bodyId === moveCommitHold.bodyId
        );
        if (held) {
          const heldPivot = moveCommitHold.pivot;
          moveCenterRef.current.set(
            heldPivot?.x ?? (held.bbox.min.x + held.bbox.max.x) / 2,
            heldPivot?.y ?? (held.bbox.min.y + held.bbox.max.y) / 2,
            heldPivot?.z ?? (held.bbox.min.z + held.bbox.max.z) / 2
          );
          context.applyMovePreview(
            moveCommitHold.translation,
            moveCommitHold.rotationDeg
          );
        }
        return;
      }
      context.moveCopyPreview.clear();
      if (E2E_CANVAS_HOOKS_ENABLED) {
        context.renderer.domElement.dataset.e2eMoveCopyPreview = 'false';
      }
      // Cancel without a document change must restore the resting pose.
      for (const object of context.objectsByBodyId.values()) {
        object.position.set(0, 0, 0);
        object.rotation.set(0, 0, 0);
      }
      context.restSelectionCallouts();
      // Nothing about the document changed, so no rebuild will refresh the
      // shadow map — without this the shadow stays where the cancelled move
      // had dragged it.
      context.refreshShadowMap();
      const overlay = regionGroupRef.current;
      if (overlay) {
        for (const child of overlay.children) {
          if (child.userData.sketchViewId) {
            child.position.set(0, 0, 0);
          }
        }
      }
      return;
    }
    let center: THREE.Vector3;
    if (movePreview.target === 'sketch') {
      context.moveCopyPreview.clear();
      const view = sketchViews.find(
        (candidate) => candidate.sketchId === movePreview.bodyId
      );
      const lifted = view ? sketchViewCenter(view) : null;
      if (!lifted) {
        return;
      }
      center = lifted;
    } else {
      const body = bodies.find(
        (candidate) => candidate.bodyId === movePreview.bodyId
      );
      if (!body) {
        return;
      }
      // M10: a placed pivot is the gizmo's centre and what it turns about;
      // otherwise the body's centre, as every Move before stored.
      const pivot = movePreview.pivot;
      center = pivot
        ? new THREE.Vector3(pivot.x, pivot.y, pivot.z)
        : new THREE.Vector3(
            (body.bbox.min.x + body.bbox.max.x) / 2,
            (body.bbox.min.y + body.bbox.max.y) / 2,
            (body.bbox.min.z + body.bbox.max.z) / 2
          );
    }
    moveCenterRef.current.copy(center);
    const projectedUnitSizePx = projectedWorldSizePx(
      context.activeCamera,
      center,
      1,
      Math.max(context.renderer.domElement.clientHeight, 1)
    );
    const scale = moveGizmoWorldScale(1 / Math.max(projectedUnitSizePx, 1e-9));
    context.moveGizmoGroup.scale.setScalar(1);
    context.moveGizmoGroup.userData.baseGizmoScale = scale;
    context.moveGizmoGroup.userData.gizmoScale = scale;

    for (const part of buildMoveGizmoParts(scale)) {
      // A sketch translates only — a rectangle has no angle to store — so the
      // rotation rings are omitted rather than offered and ignored.
      if (
        movePreview.target === 'sketch' &&
        (part.userData as MoveGizmoVisualData).kind === 'ring'
      ) {
        continue;
      }
      context.moveGizmoGroup.add(part);
    }

    context.applyMovePreview(movePreview.translation, movePreview.rotationDeg);
    // M10: hidden while Move by two points picks (pickMoveGizmo skips it).
    context.moveGizmoGroup.visible = !movePreview.pointPick;
    applyMoveGizmoFocus(
      context.moveGizmoGroup,
      (context.moveGizmoGroup.userData.focus as MoveGizmoFocus | undefined) ??
        null
    );
    if (E2E_CANVAS_HOOKS_ENABLED) {
      // Where the centre handle sits on screen, so a probe can press it
      // instead of guessing at pixels — the same reason the offset rig
      // publishes its handle position.
      const host = context.renderer.domElement;
      const screen = projectToScreen(
        context.moveGizmoGroup.position,
        context.activeCamera,
        host.clientWidth,
        host.clientHeight
      );
      if (screen) {
        host.dataset.e2eMoveGizmoX = String(screen.x);
        host.dataset.e2eMoveGizmoY = String(screen.y);
      } else {
        delete host.dataset.e2eMoveGizmoX;
        delete host.dataset.e2eMoveGizmoY;
      }
    }
  }, [movePreview, moveCommitHold, bodies, sketchViews]);

  useEffect(() => {
    // The toolbar's projection toggle: the user choosing the view, so a
    // lift waiting on the rising sheet stands down (re-check on #2710).
    contextRef.current?.applyProjection(projection, { userInput: true });
  }, [projection]);

  useEffect(() => {
    const context = contextRef.current;
    if (!context) return;
    context.setFieldOfView(fieldOfView);
    if (E2E_CANVAS_HOOKS_ENABLED) {
      context.renderer.domElement.dataset.e2eFieldOfView = String(
        context.camera.fov
      );
    }
  }, [fieldOfView]);

  // Navigation preferences are read per call, but the orbit controls cache
  // them, so a live toggle has to push the new value onto the instance.
  useEffect(() => {
    contextRef.current?.refreshNavigation();
    // pointerNavigation is read per wheel event rather than cached on the
    // controls, so it needs no refresh — it is listed to keep the set of
    // navigation preferences in one place.
  }, [settings.zoomToCursor, settings.middleDrag, settings.pointerNavigation]);

  // Cylindrical wall radius: the handle moves radially while exact preview
  // geometry rebuilds concentrically around the immutable axis snapshot.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || cylinderRadiusDragActiveRef.current) {
      return;
    }
    const previous = cylinderRadiusRigRef.current;
    const built = cylinderRigBuiltRef.current;
    // Validating a released radius re-derives the same handle, locked: keep
    // the rig, its value and the proxy where the drag left them.
    if (
      previous &&
      built &&
      cylinderRadiusHandle?.locked &&
      sameCylinderHandleTarget(built.handle, cylinderRadiusHandle)
    ) {
      built.handle = cylinderRadiusHandle;
      return;
    }
    // A refused release re-arms the same wall: that handle takes over from
    // the held one at once instead of fading out and back in.
    const takesOver =
      previous !== null &&
      cylinderRadiusHandle !== null &&
      built?.handle.locked === true &&
      sameCylinderHandleTarget(built.handle, cylinderRadiusHandle);
    if (previous) {
      if (takesOver) previous.dispose();
      else retireRig(previous, retiringRigsRef.current);
    }
    cylinderRadiusRigRef.current = null;
    cylinderRigBuiltRef.current = null;
    if (offsetChipRef.current) {
      offsetChipRef.current.hidden = true;
    }
    if (!cylinderRadiusHandle) {
      context.requestRender();
      return;
    }
    // A failed exact release returns the same edit target. Its old mesh is
    // still installed, so restore the held proxy before re-arming the handle.
    cylinderRadiusProxyControllerRef.current?.restore();
    const rig = buildCylinderRadiusHandle({
      origin:
        cylinderRadiusHandle.concavity === 'hole'
          ? boreRimAnchor(cylinderRadiusHandle, context.camera.position)
          : cylinderRadiusHandle.point,
      direction: cylinderRadiusHandle.radialDirection,
      originalRadius: cylinderRadiusHandle.originalRadius
    });
    if (takesOver) rig.appear?.();
    context.scene.add(rig.group);
    context.scene.add(rig.worldGroup);
    cylinderRadiusRigRef.current = rig;
    cylinderRigBuiltRef.current = { handle: cylinderRadiusHandle };
    context.requestRender();
  }, [cylinderRadiusHandle]);

  // The cylinder rig effect retires its own rig when the handle changes; this
  // retires the last one when the viewer goes.
  useEffect(
    () => () => {
      const rig = cylinderRadiusRigRef.current;
      if (rig && !cylinderRadiusDragActiveRef.current) {
        retireRig(rig, retiringRigsRef.current);
        cylinderRadiusRigRef.current = null;
        cylinderRigBuiltRef.current = null;
      }
    },
    []
  );

  // Offset-face handle: built when a face is armed, torn down on deselect or
  // commit. Never rebuilt mid-drag (the drag holds offsetDragActiveRef).
  useEffect(() => {
    const context = contextRef.current;
    const builtTarget = offsetRigBuiltRef.current?.handle;
    if (
      offsetDragActiveRef.current &&
      builtTarget &&
      (!offsetDragTarget ||
        builtTarget.bodyId !== offsetDragTarget.bodyId ||
        builtTarget.topologyId !== offsetDragTarget.topologyId)
    ) {
      // A tool switch or another selection can end the session while the
      // pointer is captured. Retire that drag without reselecting its face.
      retireOffsetDragRef.current?.();
    }
    if (!context || offsetDragActiveRef.current) {
      return;
    }
    const previous = offsetRigRef.current;
    const built = offsetRigBuiltRef.current;
    // The region effect owns this shared slot while extruding. Exact draft
    // frames replace bodies, but must not retire the region's distance rig.
    if (!offsetHandle && previous && previous === regionRigRef.current) return;
    // Validating a released drag re-derives the same handle, locked. Keep the
    // rig where it was let go — value, ghost and proxy included — instead of
    // fading it out and back in around the commit. Meshes that land meanwhile
    // wait for the commit's own rebuild, as they did while the handle was
    // simply withdrawn for validation.
    if (
      previous &&
      (offsetHandle?.locked || offsetHandle?.entry) &&
      built &&
      sameOffsetHandleTarget(built.handle, offsetHandle)
    ) {
      built.handle = offsetHandle;
      return;
    }
    if (
      previous &&
      offsetHandle &&
      built &&
      !built.handle.locked &&
      !built.handle.entry &&
      sameOffsetHandleTarget(built.handle, offsetHandle)
    ) {
      // Preview cleanup and the analysis echo can re-derive an already
      // re-armed handle. Its semantic target did not change: preserve the
      // rig and HUD rather than hiding them for another render frame.
      built.handle = offsetHandle;
      offsetGhostClearRef.current?.();
      offsetBodyProxyControllerRef.current?.restore();
      previous.setValue(offsetHandle.initialValue ?? 0);
      context.requestRender();
      return;
    }
    // The handle validation held, re-armed on the face it just moved (or
    // restored after a refusal), takes over from the one on screen at once.
    const takesOver =
      previous !== null &&
      offsetHandle !== null &&
      (built?.handle.locked === true ||
        built?.handle.entry === true ||
        offsetHandle.inputValue !== undefined) &&
      built?.handle.bodyId === offsetHandle.bodyId;
    if (previous) {
      if (takesOver) previous.dispose();
      else retireRig(previous, retiringRigsRef.current);
    }
    offsetRigRef.current = null;
    offsetRigBuiltRef.current = null;
    // The replacement rig is ready in this effect, but its HUD is placed by
    // the next frame. Keep the submitted value visible across that handoff.
    if (offsetChipRef.current && !takesOver) {
      offsetChipRef.current.hidden = true;
    }
    if (!offsetHandle) {
      offsetGhostClearRef.current?.();
      offsetBodyProxyControllerRef.current?.restore();
      context.requestRender();
      return;
    }
    offsetGhostClearRef.current?.();
    offsetBodyProxyControllerRef.current?.restore();
    // Recognized primitive profiles have a disposable viewport preview.
    // Generic face edits stream exact worker geometry so unrelated faces and
    // compound siblings stay fixed. Neither path overlays a detached slab.
    const placement = offsetHandlePlacement(
      offsetHandle.point,
      offsetHandle.normal
    );
    const body = context.objectsByBodyId.get(offsetHandle.bodyId);
    const handleOrigin = new THREE.Vector3(
      placement.origin.x,
      placement.origin.y,
      placement.origin.z
    );
    const handleDirection = new THREE.Vector3(
      placement.direction.x,
      placement.direction.y,
      placement.direction.z
    );
    // Total reads plane to plane, from this face to the flat face across the
    // material from it that the line back from the pick reaches — never a
    // hole wall, fillet or chamfer the line passes, nor the whole body's
    // reach behind the face's plane (which spanned to an unrelated lobe).
    // With no such face only Offset is offered. The keypad's Total entry
    // reads this same span, so a typed Total subtracts what the chip shows.
    const extentBehind = body
      ? faceTotalSpan(
          body,
          offsetHandle.topologyId,
          handleOrigin,
          handleDirection,
          faceLift(body, offsetHandle.topologyId, handleOrigin, handleDirection)
        )
      : null;
    const chipState = faceOffsetChipState(
      offsetHandle.totalBaseline,
      extentBehind
    );
    offsetExtentRef.current = chipState.extent;
    const chosenFace = offsetChipFaceRef.current;
    const chosenHere =
      chosenFace !== null && continuesOffsetFace(chosenFace, offsetHandle);
    // The commit renumbered the face the switch was made on: it follows it.
    if (chosenHere) offsetChipFaceRef.current = offsetHandle;
    offsetChipModeRef.current = rearmedChipMode(
      chipState,
      offsetChipChosenRef.current,
      chosenHere
    );
    const rig = buildOffsetFaceHandle({
      ...placement,
      ghostGeometry: null
    });
    rig.setValue(offsetHandle.initialValue ?? 0);
    rig.setWarning?.(offsetPreviewInvalidRef.current);
    if (takesOver) rig.appear?.();
    // Fat-line materials need the viewport resolution for correct widths.
    const { width, height } = context.fatLineResolution();
    syncFatLineResolution(rig.worldGroup, width, height);
    context.scene.add(rig.group);
    context.scene.add(rig.worldGroup);
    offsetRigRef.current = rig;
    offsetRigBuiltRef.current = { handle: offsetHandle };
    context.requestRender();
  }, [offsetHandle, offsetDragTarget, bodies]);

  // The rig effect above retires its own rig when the handle changes; this
  // retires the last one when the viewer goes.
  useEffect(
    () => () => {
      const rig = offsetRigRef.current;
      if (rig && !offsetDragActiveRef.current) {
        retireRig(rig, retiringRigsRef.current);
        offsetRigRef.current = null;
        offsetRigBuiltRef.current = null;
      }
    },
    []
  );

  // Held landscape, the compact workspace's sheet stands at the stage's
  // right (U12), and a face picked there had its push/pull arrow under it:
  // the value could be moved clear, but not the arrow, which is what a drag
  // takes. Once per picked face, glide the view sideways (no orbit, no
  // zoom), as the region arrows do clear of the desktop's right lane, just
  // far enough to put the arrow and the value beside it clear of the sheet.
  // A face already clear, the face a commit re-arms on (where the drag
  // left it) and every other layout leave the view alone.
  const offsetClearanceKey =
    offsetHandle && !offsetHandle.movedFrom
      ? `${offsetHandle.bodyId}|${offsetHandle.topologyId}`
      : null;
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !offsetClearanceKey) return;
    let frame = requestAnimationFrame(() => {
      // Two frames: the rig is scaled to the screen and the sheet laid out.
      frame = requestAnimationFrame(() => {
        const rig = offsetRigRef.current;
        if (offsetDragActiveRef.current || rig?.kind !== 'offset-face') {
          return;
        }
        const canvas = context.renderer.domElement;
        const sheet = compactSideSheetRect(canvas);
        const bounds = canvas.getBoundingClientRect();
        if (!sheet || !(bounds.width > 0)) return;
        const camera = context.activeCamera;
        const arrow = new THREE.Box3().expandByObject(rig.group);
        if (arrow.isEmpty()) return;
        const reach = { left: Infinity, top: 0, right: -Infinity, bottom: 0 };
        const corner = new THREE.Vector3();
        for (let index = 0; index < 8; index += 1) {
          corner
            .set(
              index & 1 ? arrow.max.x : arrow.min.x,
              index & 2 ? arrow.max.y : arrow.min.y,
              index & 4 ? arrow.max.z : arrow.min.z
            )
            .project(camera);
          const x = bounds.left + ((corner.x + 1) / 2) * bounds.width;
          reach.left = Math.min(reach.left, x);
          reach.right = Math.max(reach.right, x);
        }
        // The value hangs right of the pin, and swaps to its left only
        // when the sheet would cover it: keep its own side clear too.
        const pin = rig.group.position.clone().project(camera);
        const chipEnd =
          bounds.left +
          ((pin.x + 1) / 2) * bounds.width +
          PIN_CHIP_GAP_PX +
          CHIP_LANE_CLEARANCE_PX;
        reach.right = Math.max(reach.right, chipEnd);
        const clearRight = sheet.left - SIDE_SHEET_HANDLE_MARGIN_PX;
        const shift = shiftIntoFrame(reach, bounds, {
          minX: -1,
          maxX: ((clearRight - bounds.left) / bounds.width) * 2 - 1,
          minY: -1,
          maxY: 1
        });
        // Only away from the sheet: a face clear of it stays put.
        if (shift > -1) return;
        const anchor = rig.group.position.clone();
        const moved = anchor.clone().project(camera);
        moved.x += (shift / bounds.width) * 2;
        moved.unproject(camera);
        const travel = anchor.sub(moved);
        const perspective = context.camera;
        const heldUp = perspective.up.clone();
        holdStageView(context, stageCameraRef);
        context.startCameraTween(
          {
            position: perspective.position.clone().add(travel),
            target: context.controls.target.clone().add(travel),
            near: perspective.near,
            far: perspective.far,
            // A held roll (a face view) stays as it is.
            ...(heldUp.z === 1 ? {} : { up: heldUp })
          },
          () => {
            if (context.projection === 'orthographic') {
              context.syncOrthographic(false);
            }
          },
          { ease: viewJumpEase }
        );
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [offsetClearanceKey]);

  useEffect(() => {
    offsetRigRef.current?.setWarning?.(offsetPreviewInvalid);
    edgeRigRef.current?.setWarning?.(offsetPreviewInvalid);
    contextRef.current?.requestRender();
  }, [offsetPreviewInvalid, offsetPreviewLimit, offsetWallContact]);
  // The chip reads the deferred state in the frame loop. A hand at rest, or
  // a value typed into the keypad, asks for no frame of its own, so the
  // catching-up state would otherwise wait for an unrelated repaint.
  useEffect(() => {
    contextRef.current?.requestRender();
  }, [previewDeferred]);

  // Edge-radius handle: built when edges arm fillet/chamfer, torn down on
  // deselect or commit. Never rebuilt mid-drag.
  useEffect(() => {
    const context = contextRef.current;
    edgeHandleOpRef.current = edgeHandle?.op ?? 'fillet';
    if (!context || edgeDragActiveRef.current) {
      return;
    }
    // The drag is over and the handle moved on (validating, re-armed or
    // gone). A refused release leaves the bodies as they were, so waiting
    // for new bodies would leave its ghost behind.
    edgeGhostClearRef.current?.();
    const previous = edgeRigRef.current;
    const built = edgeRigBuiltRef.current;
    if (!edgeHandle) {
      if (previous) retireRig(previous, retiringRigsRef.current);
      edgeRigRef.current = null;
      edgeRigBuiltRef.current = null;
      context.requestRender();
      return;
    }
    // A hidden, consumed or deleted body takes its handle with it.
    const body = bodies.find(
      (candidate) => candidate.bodyId === edgeHandle.bodyId
    );
    let placement: EdgeRigPlacement | null = edgeHandle.placement ?? null;
    if (!placement) {
      const topology = body?.topology;
      const edge = topology?.edges.find(
        (candidate) => candidate.topologyId === edgeHandle.topologyId
      );
      if (body && topology && edge) {
        const center = {
          x: (body.bbox.min.x + body.bbox.max.x) / 2,
          y: (body.bbox.min.y + body.bbox.max.y) / 2,
          z: (body.bbox.min.z + body.bbox.max.z) / 2
        };
        // Stand where the edge was clicked; failing that, where the arrow
        // already stood on this edge, so a re-arm or a landed preview does
        // not walk it along the rim.
        const pick = lastEdgePickRef.current;
        const stood =
          built &&
          built.handle.bodyId === edgeHandle.bodyId &&
          built.handle.topologyId === edgeHandle.topologyId
            ? built.placement
            : null;
        const near =
          pick &&
          pick.bodyId === edgeHandle.bodyId &&
          pick.topologyId === edgeHandle.topologyId
            ? pick.point
            : (stood?.origin ?? null);
        const adjacent = new Set(edge.adjacentFaceHashes ?? []);
        const camera = context.activeCamera.position;
        const frame = edgeBlendFrame({
          points: edge.points,
          vertices: body.mesh.vertices,
          indices: body.mesh.indices,
          faces: topology.faces
            .filter((face) => adjacent.has(face.hash))
            .map((face) => ({
              key: face.hash,
              triangleStart: face.triangleStart,
              triangleCount: face.triangleCount
            })),
          bodyCenter: center,
          near,
          viewer: { x: camera.x, y: camera.y, z: camera.z }
        });
        if (frame) {
          const pull = edgePullPlacement(frame, edgeHandle.op);
          placement = {
            origin: pull.origin,
            direction: pull.direction,
            reach: pull.reach
          };
        }
      }
    }
    // The same edge armed again — the keypad opening, a preview landing, a
    // value typed — keeps the rig on screen. Rebuilding it faded the handle
    // out and back in, and a preview body without the picked edge left no
    // handle at all until the preview went.
    const sameTarget =
      previous !== null &&
      built !== null &&
      sameEdgeHandleTarget(built.handle, edgeHandle);
    // A missing edge on a body still shown is a preview's topology: keep the
    // frame. A missing body is not.
    if (
      sameTarget &&
      body !== undefined &&
      (!placement || sameEdgeRigPlacement(built.placement, placement))
    ) {
      built.handle = edgeHandle;
      // The value a rebuild would have taken: the target's (restored after a
      // refusal or a cancelled entry).
      const value = edgeHandle.initialValue ?? 0;
      if (Math.abs(previous.value() - value) > 1e-9) {
        previous.setValue(value);
        context.requestRender();
      }
      return;
    }
    if (previous) {
      // A new frame for the same edge takes over at once; another edge or
      // tool fades the old handle out as before.
      if (sameTarget && body) previous.dispose();
      else retireRig(previous, retiringRigsRef.current);
    }
    edgeRigRef.current = null;
    edgeRigBuiltRef.current = null;
    if (!placement || !body) {
      context.requestRender();
      return;
    }
    const rig = buildEdgeRadiusHandle(placement);
    // Placed at its value at once: a re-armed arrow stands off the blend it
    // already made rather than sliding in from the sharp edge.
    rig.setValue(edgeHandle.initialValue ?? 0);
    // Fat-line materials need the viewport resolution for correct widths.
    const { width, height } = context.fatLineResolution();
    syncFatLineResolution(rig.worldGroup, width, height);
    rig.setWarning?.(offsetPreviewInvalidRef.current);
    if (sameTarget) rig.appear?.();
    if (E2E_CANVAS_HOOKS_ENABLED) {
      const host = context.renderer.domElement;
      host.dataset.e2eEdgeRigBuilds = String(
        Number(host.dataset.e2eEdgeRigBuilds ?? 0) + 1
      );
    }
    context.scene.add(rig.group);
    context.scene.add(rig.worldGroup);
    edgeRigRef.current = rig;
    edgeRigBuiltRef.current = { handle: edgeHandle, placement };
    context.requestRender();
  }, [edgeHandle, bodies]);

  // The edge rig effect retires its own rig when the handle changes; this
  // retires the last one when the viewer goes.
  useEffect(
    () => () => {
      const rig = edgeRigRef.current;
      if (rig && !edgeDragActiveRef.current) {
        retireRig(rig, retiringRigsRef.current);
        edgeRigRef.current = null;
        edgeRigBuiltRef.current = null;
      }
    },
    []
  );

  // I01: a reference step's hover belongs to that step. Leaving it — another
  // sketch tool, or the sketch closing — drops whatever it lit, since the
  // tools after it do not hover the model and would leave it standing.
  // Entering it drops a highlight another tool lit; the next pointer move
  // lights what the step would take.
  const sketchReferenceStep = sketchToolTakesReference(sketchMode?.tool);
  const sketchReferenceAccepts = sketchReferenceStep
    ? sketchMode?.referenceAccepts
    : undefined;
  useEffect(() => {
    if (!sketchReferenceStep) return;
    clearPointerHoverRef.current?.();
    return () => clearPointerHoverRef.current?.();
  }, [sketchReferenceStep]);
  // Its rule changes with the document (a projection added or undone, a
  // rebuild publishing new topology or identities) and when a re-pick is
  // armed or disarmed. The pointer may not move, so the hover is read again
  // where it rests, under the new rule.
  useEffect(() => {
    if (sketchReferenceStep) replayReferenceHoverRef.current?.();
  }, [sketchReferenceStep, sketchReferenceAccepts]);

  // Region-detected sketch rendering: curves stay readable while bounded
  // cells get cached fill, boundary, marker, and plane-local pick targets.
  useEffect(() => {
    const context = contextRef.current;
    const group = regionGroupRef.current;
    if (!context || !group) {
      return;
    }
    context.selection.setRegionHover(null);
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((node) => {
        if (
          node instanceof THREE.Mesh ||
          node instanceof THREE.Line ||
          node instanceof THREE.Points
        ) {
          (node.geometry as THREE.BufferGeometry).dispose();
          (node.material as THREE.Material).dispose();
        }
      });
    }
    profilePickTargetsRef.current = [];
    const buildGroups = new Map<
      string,
      THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[]
    >();
    for (const view of sketchViews) {
      const basis = view.basis;
      for (const curve of view.curves) {
        if (curve.points.length < 2) {
          continue;
        }
        const vertices = curve.points.map(
          (point) =>
            new THREE.Vector3(
              basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
              basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
              basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
            )
        );
        const line = createSketchCurve(vertices, {
          color: view.selected
            ? SKETCH_SELECTED_COLOR
            : curve.construction
              ? 0x7b8da3
              : SKETCH_COLOR,
          linewidth: view.selected ? 2.8 : SKETCH_CURVE_WIDTH,
          opacity: curve.construction ? 0.72 : 1,
          closed: curve.closed,
          resolution: context.fatLineResolution()
        });
        line.name = 'sketch-curve';
        line.userData.sketchViewId = view.sketchId;
        if (view.selected) {
          // What an image export draws instead: selection is a viewing state.
          line.userData[IMAGE_UNSELECTED_STYLE] = {
            color: curve.construction ? 0x7b8da3 : SKETCH_COLOR,
            linewidth: SKETCH_CURVE_WIDTH,
            opacity: curve.construction ? 0.72 : 1
          };
        }
        if (curve.construction) {
          line.material.dashed = true;
          line.material.dashSize = 1.4;
          line.material.gapSize = 1;
        }
        line.renderOrder = view.selected
          ? VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY
          : VIEWPORT_RENDER_ORDER.SKETCH_CURVE;
        group.add(line);
      }
      for (const region of view.regions) {
        const pick: RegionPickData = {
          sketchId: view.sketchId,
          profileId: region.profileId,
          regionFingerprint: region.regionFingerprint,
          samplePoint: region.samplePoint,
          centroid: region.centroid,
          boundingBox: region.boundingBox,
          sourceEntityIds: region.sourceEntityIds,
          sourceBoundaryLoops: region.sourceBoundaryLoops,
          area: region.area
        };
        const baseOpacity = view.active ? REGION_IDLE_OPACITY : 0;
        const mesh = buildRegionMesh(region.outer, region.holes, basis, pick, {
          baseOpacity,
          selected: false
        });
        const boundaries = [region.outer, ...region.holes].map((loop) => {
          const points = loop.map(
            (point) =>
              new THREE.Vector3(
                basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
                basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
                basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
              )
          );
          const boundary = createFatLine(points, {
            color: 0x7aa0ff,
            linewidth: 1.6,
            opacity: 0.72,
            closed: true,
            resolution: context.fatLineResolution()
          });
          boundary.name = 'sketch-region-boundary';
          // The base curve already renders the sketch. Keep region boundaries
          // dormant until hover/selection needs an intentional highlight;
          // drawing both continuously creates a second coincident sketch pass.
          boundary.visible = false;
          boundary.renderOrder = VIEWPORT_RENDER_ORDER.HOVER_HIGHLIGHT;
          boundary.raycast = () => undefined;
          boundary.userData.sketchViewId = view.sketchId;
          group.add(boundary);
          return boundary;
        });
        const markerPosition = new THREE.Vector3(
          basis.origin.x +
            basis.u.x * region.centroid.x +
            basis.v.x * region.centroid.y,
          basis.origin.y +
            basis.u.y * region.centroid.x +
            basis.v.y * region.centroid.y,
          basis.origin.z +
            basis.u.z * region.centroid.x +
            basis.v.z * region.centroid.y
        );
        const marker = new THREE.Points(
          new THREE.BufferGeometry().setFromPoints([markerPosition]),
          new THREE.PointsMaterial({
            color: 0xffffff,
            size: 7,
            sizeAttenuation: false,
            depthWrite: false
          })
        );
        marker.renderOrder = 12;
        marker.visible = false;
        marker.raycast = () => undefined;
        group.add(mesh, marker);
        mesh.userData.regionBoundaries = boundaries;
        mesh.userData.regionMarker = marker;
        mesh.userData.sketchViewId = view.sketchId;
        if (region.buildGroup !== undefined) {
          const key = `${view.sketchId}\u0000${region.buildGroup}`;
          const members = buildGroups.get(key) ?? [];
          members.push(mesh);
          buildGroups.set(key, members);
        }
        marker.userData.sketchViewId = view.sketchId;
        profilePickTargetsRef.current.push({
          pick,
          object: mesh,
          basis,
          outer: region.outer,
          holes: region.holes
        });
      }
    }
    // A pick of one glyph selects its whole text object, so hovering one
    // lights them all (SelectionManager.setRegionHover).
    for (const members of buildGroups.values()) {
      if (members.length > 1) {
        for (const member of members) {
          member.userData.regionCompanions = members;
        }
      }
    }
    context.requestRender();
  }, [sketchViews]);

  // Selection and command mode only alter materials/markers. The profile
  // triangulation above remains cached until sketchViews changes.
  useEffect(() => {
    const context = contextRef.current;
    const group = regionGroupRef.current;
    if (!context || !group) {
      return;
    }
    const selected = new Set(selectedProfileIds);
    const activeBySketch = new Map(
      sketchViews.map((view) => [view.sketchId, view.active] as const)
    );
    for (const child of group.children) {
      if (!(child instanceof THREE.Mesh) || !child.userData.region) {
        continue;
      }
      const pick = child.userData.region as RegionPickData;
      const baseOpacity = profileSelectionMode
        ? REGION_COMMAND_OPACITY
        : activeBySketch.get(pick.sketchId)
          ? REGION_IDLE_OPACITY
          : 0;
      context.selection.updateRegionState(
        child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>,
        selected.has(pick.profileId),
        baseOpacity
      );
    }
  }, [profileSelectionMode, selectedProfileIds, sketchViews]);

  // Armed region: keep its fill lit and share the offset arrow rig for the
  // extrude drag (the drag/chip/keypad machinery is rig-agnostic).
  useEffect(() => {
    const context = contextRef.current;
    const group = regionGroupRef.current;
    if (!context || !group || offsetDragActiveRef.current) {
      return;
    }
    // Whatever the previous run left behind goes first, whether or not a
    // new handle follows; a cleanup skipped mid-drag is settled here.
    const leftover = regionRigRef.current;
    if (leftover) {
      leftover.dispose();
      regionRigRef.current = null;
      if (offsetRigRef.current === leftover) {
        offsetRigRef.current = null;
      }
      context.requestRender();
    }
    if (!regionHandle) {
      return;
    }
    const view = sketchViews.find(
      (candidate) => candidate.sketchId === regionHandle.sketchId
    );
    const region = view?.regions.find(
      (candidate) =>
        candidate.regionFingerprint === regionHandle.regionFingerprint
    );
    if (!view || !region) {
      return;
    }
    const basis = regionStartBasis(view.basis, regionHandle.startOffset);
    const mesh = group.children.find(
      (child) =>
        (child.userData.region as RegionPickData | undefined)
          ?.regionFingerprint === regionHandle.regionFingerprint
    ) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
    if (mesh) {
      mesh.userData.regionSelected = true;
      mesh.material.userData.targetOpacity = REGION_SELECTED_OPACITY;
      context.fadeIns.add(mesh.material);
    }
    const { positions, indices } = triangulateRegionGeometry(
      region.outer,
      region.holes,
      basis
    );
    const toWorld = (point: { x: number; y: number }) => ({
      x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
      y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
      z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
    });
    const origin = toWorld(regionHandle.samplePoint);
    // The ghost is the swept volume, not the flat region: it tracks the hand
    // every frame, and the exact solid replaces the scene underneath it at
    // whatever rate the kernel rebuilds.
    const rig = buildOffsetFaceHandle({
      origin,
      direction: basis.normal,
      ghostGeometry: null,
      sweep: {
        cap: { positions, indices },
        loops: [region.outer, ...region.holes].map((loop) => loop.map(toWorld))
      }
    });
    rig.setValue(regionHandle.initialValue ?? 0);
    // The chip machinery is shared with the face offset, so its mode and span
    // still describe the last face armed; a region starts from its own.
    const chipState = regionChipState();
    offsetExtentRef.current = chipState.extent;
    offsetChipModeRef.current = chipState.mode;
    offsetChipChosenRef.current = chipState.mode;
    offsetChipFaceRef.current = null;
    context.scene.add(rig.group);
    context.scene.add(rig.worldGroup);
    offsetRigRef.current = rig;
    regionRigRef.current = rig;
    context.requestRender();
    return () => {
      if (mesh) {
        mesh.userData.regionSelected = false;
        mesh.material.userData.targetOpacity = 0;
        context.fadeIns.add(mesh.material);
      }
      if (!offsetDragActiveRef.current) {
        rig.dispose();
        if (offsetRigRef.current === rig) {
          offsetRigRef.current = null;
        }
        if (regionRigRef.current === rig) {
          regionRigRef.current = null;
        }
      }
      context.requestRender();
    };
  }, [regionHandle, sketchViews]);

  // The other selected regions of a multi-region extrude: one arrow and one
  // swept ghost each, mirroring the armed region rig's value every frame.
  // Kept apart from that rig so its arming stays a single-region concern; a
  // grab on any of these drives that rig (see the pointer-down handler).
  useEffect(() => {
    const context = contextRef.current;
    if (!context || offsetDragActiveRef.current) {
      return;
    }
    for (const leftover of regionFollowerRigsRef.current) {
      leftover.dispose();
    }
    regionFollowerRigsRef.current = [];
    regionChipRigRef.current = null;
    const followers = regionHandle?.followers ?? [];
    const view = regionHandle
      ? sketchViews.find(
          (candidate) => candidate.sketchId === regionHandle.sketchId
        )
      : undefined;
    if (!regionHandle || !view || followers.length === 0) {
      context.requestRender();
      return;
    }
    const rigs = followers.flatMap((follower) => {
      const region = view.regions.find(
        (candidate) =>
          candidate.regionFingerprint === follower.regionFingerprint
      );
      if (!region) {
        return [];
      }
      const rig = buildRegionFollowerRig(
        regionStartBasis(view.basis, regionHandle.startOffset),
        region,
        follower
      );
      rig.setValue(regionHandle.initialValue ?? 0);
      context.scene.add(rig.group);
      context.scene.add(rig.worldGroup);
      return [rig];
    });
    regionFollowerRigsRef.current = rigs;
    context.requestRender();
    return () => {
      if (!offsetDragActiveRef.current) {
        for (const rig of rigs) {
          rig.dispose();
        }
        if (regionFollowerRigsRef.current === rigs) {
          regionFollowerRigsRef.current = [];
        }
        if (
          regionChipRigRef.current &&
          rigs.includes(regionChipRigRef.current)
        ) {
          regionChipRigRef.current = null;
        }
      }
      context.requestRender();
    };
  }, [regionHandle, sketchViews]);

  // M07: one direction tick per face of an armed face set offset.
  const ticksShown = offsetHandle !== null && (offsetSetTicks?.length ?? 0) > 0;
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !ticksShown || !offsetSetTicks) {
      return;
    }
    const ticks = createFaceSetTicks(offsetSetTicks);
    context.scene.add(ticks.object);
    offsetSetTicksRef.current = ticks;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      context.renderer.domElement.dataset.e2eOffsetSetTicks = String(
        ticks.count
      );
    }
    context.requestRender();
    return () => {
      ticks.dispose();
      if (offsetSetTicksRef.current === ticks) {
        offsetSetTicksRef.current = null;
      }
      if (E2E_CANVAS_HOOKS_ENABLED) {
        delete context.renderer.domElement.dataset.e2eOffsetSetTicks;
      }
      context.requestRender();
    };
  }, [offsetSetTicks, ticksShown]);

  // A profile at the stage's right, where Finish sketch tends to leave one,
  // had its arrow and preview drawn under the panels docked there. Once
  // they are laid out, glide the view sideways (no orbit, no zoom) just far
  // enough to put the regions and their arrows in the stage the panels leave
  // clear. Once per pick or explicit panel request: value
  // changes and later orbits keep the key. Ending the command never pans.
  const regionClearanceKey = regionHandle
    ? [
        regionHandle.sketchId,
        regionHandle.regionFingerprint,
        ...(regionHandle.followers ?? []).map(
          (follower) => follower.regionFingerprint
        )
      ].join('|')
    : null;
  useEffect(() => {
    const context = contextRef.current;
    // At phone widths the panel lives in stage-right, outside the observed
    // dock layer. Every command's chips must reflow when it is revealed.
    context?.requestRender();
    if (!context || !regionClearanceKey) {
      return;
    }
    const [sketchId, ...fingerprints] = regionClearanceKey.split('|');
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (offsetDragActiveRef.current) {
          return;
        }
        // The arrows (and, below, the value chip) must stay reachable; the
        // regions themselves too when they fit in the clear stage.
        const arrows = new THREE.Box3();
        for (const rig of [
          regionRigRef.current,
          ...regionFollowerRigsRef.current
        ]) {
          if (rig) {
            arrows.expandByObject(rig.group);
          }
        }
        const target = arrows.clone();
        for (const child of regionGroupRef.current?.children ?? []) {
          const pick = child.userData.region as RegionPickData | undefined;
          if (
            pick &&
            pick.sketchId === sketchId &&
            fingerprints.includes(String(pick.regionFingerprint))
          ) {
            target.expandByObject(child);
          }
        }
        if (target.isEmpty()) {
          return;
        }
        const canvas = context.renderer.domElement;
        const bounds = canvas.getBoundingClientRect();
        const camera = context.activeCamera;
        const span = (box: THREE.Box3) => {
          const rect = { left: Infinity, top: 0, right: -Infinity, bottom: 0 };
          if (box.isEmpty()) {
            return rect;
          }
          const corner = new THREE.Vector3();
          for (let index = 0; index < 8; index += 1) {
            corner
              .set(
                index & 1 ? box.max.x : box.min.x,
                index & 2 ? box.max.y : box.min.y,
                index & 4 ? box.max.z : box.min.z
              )
              .project(camera);
            const x = bounds.left + ((corner.x + 1) / 2) * bounds.width;
            rect.left = Math.min(rect.left, x);
            rect.right = Math.max(rect.right, x);
          }
          return rect;
        };
        const screen = span(target);
        const reach = span(arrows);
        // The value chip hangs right of the armed arrow's pin, and swaps to
        // its left only when a panel would cover it; keep its own side
        // clear so it stays where it reads, not under the tool fold.
        const pin = regionRigRef.current?.group.position
          .clone()
          .project(camera);
        if (pin) {
          const chipEnd =
            bounds.left +
            ((pin.x + 1) / 2) * bounds.width +
            PIN_CHIP_GAP_PX +
            CHIP_LANE_CLEARANCE_PX;
          screen.right = Math.max(screen.right, chipEnd);
          reach.left = Math.min(reach.left, chipEnd);
          reach.right = Math.max(reach.right, chipEnd);
        }
        const shift = shiftIntoFrame(
          screen,
          bounds,
          measurePickFrame(canvas),
          reach.left <= reach.right ? reach : screen
        );
        // Only away from the right: a pick under the column or the tool fold
        // on the left was never under it, and stays where the user put it.
        if (shift > -1 || !(bounds.width > 0)) {
          return;
        }
        // Where the regions' centre must move to, at its own depth: the
        // camera travels the opposite way, parallel to the screen.
        const anchor = target.getCenter(new THREE.Vector3());
        const moved = anchor.clone().project(camera);
        moved.x += (shift / bounds.width) * 2;
        moved.unproject(camera);
        const travel = anchor.sub(moved);
        const perspective = context.camera;
        const heldUp = perspective.up.clone();
        context.startCameraTween(
          {
            position: perspective.position.clone().add(travel),
            target: context.controls.target.clone().add(travel),
            near: perspective.near,
            far: perspective.far,
            // A held roll (a face view) stays as it is.
            ...(heldUp.z === 1 ? {} : { up: heldUp })
          },
          () => {
            if (context.projection === 'orthographic') {
              context.syncOrthographic(false);
            }
          },
          { ease: viewJumpEase }
        );
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [regionClearanceKey, modelPanelsHidden]);

  // Upright, the compact workspace's sheet stands along the stage's foot
  // and rises over it: a value's keypad brings it to half, which put a
  // region's extrude arrow and a face's push/pull arrow under it and their
  // value under the undo pair riding its edge (the iPhone review). Once the
  // sheet settles higher than it last stood for this handle, glide the view
  // up (no orbit, no zoom) just far enough to stand the arrow and its value
  // clear above those controls. A handle already clear, a lowered sheet and
  // every other layout leave the view alone.
  //
  // Only a settled sheet counts: not one a finger is still dragging (a pause
  // mid-drag reads as settled, and the drag may come back down), nor one
  // still gliding to its detent. The camera is the user's first: a rise
  // during which they took it (held an orbit, pan or zoom, or swiped a
  // trackpad or turned a wheel, which hold nothing) lifts nothing, even
  // after they let go, since the view they left is the one they chose; and
  // a glide already running (a View Cube face, Fit, a clearance pan) runs to
  // its end before the handle is measured again from where it left the
  // view, so the lift composes after it instead of cutting it short. The
  // user cutting that glide short is the user taking the camera.
  //
  // A face re-armed by a commit (`movedFrom`) is watched too, so reopening
  // its value lifts it, but the sheet it is re-armed under only sets where
  // the sheet stood: the view is not moved off where a drag left its arrow.
  //
  // So are a running command's own handles, under the same rule: tapping a new
  // box's Width brought the keypad up over the box, and the value was typed
  // for a shape out of sight. Move's gizmo is one of them: its Options stood
  // over the arrows its step says to drag.
  const footClearanceKey =
    regionClearanceKey ??
    (offsetHandle
      ? `${offsetHandle.movedFrom ? 'rearmed' : 'picked'}|${
          offsetHandle.bodyId
        }|${offsetHandle.topologyId}`
      : commandHandles.length > 0
        ? `command|${commandHandles.map((handle) => handle.valueId).join(',')}`
        : movePreview && !movePreview.pointPick
          ? `command|move|${movePreview.bodyId}`
          : null);
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !footClearanceKey) return;
    const canvas = context.renderer.domElement;
    const shell = canvas.closest('.app-shell[data-shell="compact"]');
    const sheet = shell?.querySelector<HTMLElement>('.compact-sheet');
    if (!shell || !sheet) return;
    let frame = 0;
    let lastTop = Infinity;
    let stable = '';
    // The first settled sheet a re-armed face or a command sees is only where
    // it stands.
    let baselineOnly = /^(rearmed|command)\|/.test(footClearanceKey);
    // Whether a hand took the camera (or held a handle) while the sheet
    // moved and settled: the camera's input count moved from where it stood
    // when the sheet started to (whatever the input was), or a handle drag
    // was seen. What the hand did while the sheet stood still came before.
    let tookCamera = false;
    let watching = true;
    let inputSerial = context.cameraInputSerial();
    const settle = () => {
      if (!watching) {
        watching = true;
        inputSerial = context.cameraInputSerial();
      }
      cancelAnimationFrame(frame);
      stable = '';
      frame = requestAnimationFrame(check);
    };
    const handleHeld = () =>
      offsetDragActiveRef.current ||
      moveDragActiveRef.current ||
      commandDragRef.current !== null;
    function check() {
      if (
        context!.cameraGestureHeld() ||
        context!.cameraInputSerial() !== inputSerial ||
        handleHeld()
      ) {
        tookCamera = true;
      }
      const rect = sheet!.getBoundingClientRect();
      const moving =
        sheet!.classList.contains('is-dragging') ||
        sheet!
          .getAnimations()
          .some((animation) => animation.playState === 'running');
      const read = `${rect.top.toFixed(1)},${rect.height.toFixed(1)}`;
      if (moving || read !== stable || context!.cameraTweenActive()) {
        stable = moving ? '' : read;
        frame = requestAnimationFrame(check);
        return;
      }
      lift(rect);
    }
    function lift(sheetRect: DOMRect) {
      // Only a sheet newly risen above where it last stood for this handle,
      // with the camera left to it while it rose.
      const risen = !baselineOnly && sheetRect.top < lastTop - 0.5;
      const handsOff =
        !tookCamera && !context!.cameraGestureHeld() && !handleHeld();
      lastTop = sheetRect.top;
      baselineOnly = false;
      tookCamera = false;
      watching = false;
      // Drawn again now it stands: the value chips come out from under it.
      context?.requestRender();
      if (!context || !risen || !handsOff) return;
      if (sheet!.hidden || sheet!.dataset.detent === 'full') return;
      // Held landscape the sheet stands beside the stage instead.
      if (compactSideSheetRect(canvas)) return;
      const handles = [
        regionRigRef.current,
        ...regionFollowerRigsRef.current,
        offsetRigRef.current?.kind === 'offset-face'
          ? offsetRigRef.current
          : null,
        ...[...commandRigsRef.current.values()].map((entry) => entry.rig)
      ].flatMap((rig) => (rig ? [rig.group] : []));
      // Only while Move runs: the gizmo is emptied with it.
      handles.push(context.moveGizmoGroup);
      const bounds = canvas.getBoundingClientRect();
      if (!(bounds.height > 0)) return;
      const camera = context.activeCamera;
      const reach = drawnScreenReach(handles, camera, bounds);
      if (!reach) return;
      const handle = new THREE.Box3();
      for (const group of handles) handle.expandByObject(group);
      const chips = [
        offsetChipRef.current,
        ...[...commandRigsRef.current.values()].map((entry) => entry.chip)
      ];
      for (const chip of chips) {
        if (!chip || chip.hidden) continue;
        const chipRect = chip.getBoundingClientRect();
        if (!(chipRect.height > 0)) continue;
        reach.top = Math.min(reach.top, chipRect.top);
        reach.bottom = Math.max(reach.bottom, chipRect.bottom);
      }
      // The floor: the controls riding the sheet's edge (the undo pair,
      // the pick's chip), or the sheet itself.
      const riding = [
        ...shell!.querySelectorAll<HTMLElement>('.compact-stage-controls > *')
      ]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => rect.top);
      const floor =
        Math.min(sheetRect.top, ...riding) - FOOT_SHEET_HANDLE_MARGIN_PX;
      const header = shell!
        .querySelector('.compact-header')
        ?.getBoundingClientRect();
      const ceiling =
        Math.max(bounds.top, header?.bottom ?? bounds.top) +
        FOOT_SHEET_STATUS_CLEAR_PX;
      const shift = liftAboveFoot(reach, floor, ceiling);
      if (shift > -1) return;
      const anchor = handle.getCenter(new THREE.Vector3());
      const moved = anchor.clone().project(camera);
      moved.y -= (shift / bounds.height) * 2;
      moved.unproject(camera);
      const travel = anchor.sub(moved);
      const perspective = context.camera;
      const heldUp = perspective.up.clone();
      holdStageView(context, stageCameraRef);
      context.startCameraTween(
        {
          position: perspective.position.clone().add(travel),
          target: context.controls.target.clone().add(travel),
          near: perspective.near,
          far: perspective.far,
          // A held roll (a face view) stays as it is.
          ...(heldUp.z === 1 ? {} : { up: heldUp })
        },
        () => {
          if (context.projection === 'orthographic') {
            context.syncOrthographic(false);
          }
        },
        { ease: viewJumpEase }
      );
    }
    // Two frames first: the rig is scaled to the screen and the sheet laid
    // out. The sheet standing where it is counts as its first height.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(check);
    });
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(settle);
    observer?.observe(sheet);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [footClearanceKey]);

  /**
   * Brings the armed planes into what a phone's sheet leaves of the stage.
   * `fitOwed`: the camera has just been fitted beside that sheet, which is
   * owed another fit as it goes, and not this view.
   */
  const framePlanesRef = useRef<((fitOwed?: boolean) => void) | null>(null);
  // Ghost planes while the Sketch tool waits for one. Installed and torn
  // down with the armed state; the render loop keeps their screen size.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !planePickerArmed) {
      return;
    }
    const rig = buildPlanePickerRig({
      resolution: context.fatLineResolution(),
      backdrop: readStagePalette(context.renderer.domElement).backdropMiddle
    });
    // The render loop sizes it against the live camera on the next frame;
    // this only keeps the first frame from drawing a unit-sized sliver.
    rig.setScale(0.05);
    rig.setOffset(planePickerOffsetRef.current);
    context.scene.add(rig.group);
    planePickerRigRef.current = rig;
    context.requestRender();
    // The Sketch tool's chooser asks for one of these planes to be clicked:
    // they are slid into the room between the rails and below its card, which
    // covered the edge of Right YZ at 1280 px and the name of Top XY at
    // 1024. The view comes back once a plane is chosen or the tool put away.
    // A phone's sheet asks for its own room as it rises, grows or is turned
    // (the clear-stage requests below): it hid all but a sliver of them.
    const canvas = context.renderer.domElement;
    const compact = canvas.closest('.app-shell[data-shell="compact"]') !== null;
    let framed = false;
    const glide = (position: THREE.Vector3, target: THREE.Vector3) => {
      framed = true;
      context.startCameraTween(
        {
          position,
          target,
          near: context.camera.near,
          far: context.camera.far,
          ...heldRoll(context.camera)
        },
        () => {
          if (context.projection === 'orthographic') {
            context.syncOrthographic(false);
          }
        },
        { ease: viewJumpEase }
      );
    };
    const lookPast = (stage: NdcFrame, fitOwed: boolean) => {
      const { camera } = context;
      const model = visibleBox(context.bodyGroup.children);
      const alone = model.isEmpty();
      // Behind the eye.
      if (rig.corners().some((at) => Math.abs(at.project(camera).z) > 1))
        return;
      // A face of the part may be tapped too: it comes along, and where it
      // leaves no room for them the view stays as the sheet left it.
      const { direction, size } = lookIntoStage(
        camera,
        (share) => [...rig.corners(share), ...(alone ? [] : boxCorners(model))],
        stage,
        alone
      );
      rig.setSize(size);
      context.requestRender();
      if (!direction) return;
      if (!fitOwed) keepStageView(context, stageCameraRef, alone);
      const { position } = camera;
      glide(
        position.clone(),
        position
          .clone()
          .addScaledVector(
            direction,
            position.distanceTo(context.controls.target)
          )
      );
    };
    const place = (fitOwed = false) => {
      const stage = measureClearStageRequestFrame(canvas);
      if (!stage || context.cameraGestureHeld()) return;
      if (compact && context.projection === 'perspective') {
        lookPast(stage, fitOwed);
        return;
      }
      const camera = context.activeCamera;
      camera.updateMatrixWorld();
      const drawnAt = (size: number) =>
        rig.corners(size).map((corner) => corner.project(camera));
      // A sheet's stage keeps their size here (`lookPast` has its own).
      const size =
        compact || cornersOffCanvas(drawnAt(1))
          ? 1
          : sizeForStage(drawnAt(1), stage);
      rig.setSize(size);
      context.requestRender();
      const corners = drawnAt(size);
      const slide = cornersOffCanvas(corners)
        ? null
        : slideIntoStage(corners, stage);
      if (!slide) return;
      // Given back as it was, whatever the window does meanwhile.
      if (!fitOwed) keepStageView(context, stageCameraRef, true);
      const travel = screenSlide(
        camera,
        new THREE.Vector3(),
        slide.dx,
        slide.dy
      );
      glide(
        context.camera.position.clone().add(travel),
        context.controls.target.clone().add(travel)
      );
    };
    let tries = 0;
    const frame = () => {
      tries += 1;
      const card = canvas
        .closest('.app-shell')
        ?.querySelector('.sketch-plane-prompt');
      if (card && tries >= 3) place();
      // The card is loaded on demand; the planes are sized as drawn.
      else if (tries < 60) waiting = requestAnimationFrame(frame);
    };
    let waiting = 0;
    if (compact) framePlanesRef.current = place;
    else waiting = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(waiting);
      framePlanesRef.current = null;
      if (framed) {
        // A sketch started from here takes the view held, to come back to.
        requestAnimationFrame(() => {
          if (contextRef.current !== context || sketchModeRef.current) return;
          // A part framed beside a sheet still up has the sheet's own room,
          // and one framed anew on a turned screen another fit: both are
          // given back as the sheet goes.
          if (
            compactSheetStands(canvas) &&
            !visibleBox(context.bodyGroup.children).isEmpty()
          )
            return;
          giveStageViewBack(context, stageCameraRef);
        });
      }
      context.scene.remove(rig.group);
      rig.dispose();
      if (planePickerRigRef.current === rig) {
        planePickerRigRef.current = null;
      }
      context.requestRender();
    };
  }, [planePickerArmed]);

  // U09 axis lines while an in-place command shows its axis slot. Keyed on
  // the candidates' identity, so a hover or value change does not rebuild.
  const axisPickerKey = axisPicker
    ? axisPicker.candidates
        .map(
          (c) =>
            `${c.id}:${c.origin.x},${c.origin.y},${c.origin.z}:${c.direction.x},${c.direction.y},${c.direction.z}`
        )
        .join('|')
    : null;
  const axisPickerCandidatesRef = useRef(axisPicker?.candidates ?? []);
  axisPickerCandidatesRef.current = axisPicker?.candidates ?? [];
  useEffect(() => {
    const context = contextRef.current;
    if (!context || axisPickerKey === null) {
      return;
    }
    const rig = buildAxisPickerRig(
      axisPickerCandidatesRef.current,
      context.fatLineResolution()
    );
    rig.setScale(() => 0.05);
    context.scene.add(rig.group);
    axisPickerRigRef.current = rig;
    // Each line's name on a tag that picks it too: easier to aim at than
    // a line, and it says what the line is.
    const makeLabel = axisLabelFactoryRef.current;
    const labels = makeLabel
      ? axisPickerCandidatesRef.current.flatMap((candidate) => {
          if (!candidate.label) return [];
          const element = makeLabel();
          element.textContent = candidate.label;
          element.setAttribute('role', 'button');
          element.setAttribute('aria-label', `Use the ${candidate.label}`);
          element.tabIndex = 0;
          element.dataset.testid = `axis-pick-${candidate.id}`;
          const pick = () => {
            onPickAxisRef.current?.(candidate.id);
            // The tag has done its one job. Left focused, it took the Enter
            // meant for the command's Done and picked the same line again.
            element
              .closest('.app-shell')
              ?.querySelector<HTMLElement>('.in-place-command')
              ?.focus({ preventScroll: true });
          };
          const hover = (id: string | null) => {
            axisPickerRigRef.current?.setHover(id);
            context.requestRender();
          };
          element.addEventListener('click', pick);
          element.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            // Enter and Space are the workspace's own shortcuts too.
            event.preventDefault();
            event.stopPropagation();
            pick();
          });
          element.addEventListener('pointerenter', () => hover(candidate.id));
          element.addEventListener('pointerleave', () => hover(null));
          return [
            {
              id: candidate.id,
              element,
              origin: new THREE.Vector3(
                candidate.origin.x,
                candidate.origin.y,
                candidate.origin.z
              ),
              direction: new THREE.Vector3(
                candidate.direction.x,
                candidate.direction.y,
                candidate.direction.z
              ).normalize()
            }
          ];
        })
      : [];
    axisLabelsRef.current = labels;
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      for (const label of labels)
        releaseHudElement(releaseHudElementRef, label.element);
      if (axisLabelsRef.current === labels) axisLabelsRef.current = [];
      if (axisPickerRigRef.current === rig) {
        axisPickerRigRef.current = null;
      }
      context.requestRender();
    };
  }, [axisPickerKey]);
  const selectedAxisId = axisPicker?.selectedId ?? null;
  useEffect(() => {
    axisPickerRigRef.current?.setSelected(selectedAxisId);
    for (const label of axisLabelsRef.current) {
      label.element.classList.toggle(
        'is-selected',
        label.id === selectedAxisId
      );
    }
    contextRef.current?.requestRender();
  }, [selectedAxisId, axisPickerKey]);

  // L08 comment pins: rebuilt when the set of pins or their state changes,
  // placed every frame by `updateCommentPins`.
  const commentPinsKey = (commentPins ?? [])
    .map(
      (pin) =>
        `${pin.id}:${pin.label}:${pin.point.x},${pin.point.y},${pin.point.z}:${pin.resolved ? 1 : 0}${pin.active ? 1 : 0}:${pin.description}`
    )
    .join('|');
  const commentPinsPropRef = useRef(commentPins);
  commentPinsPropRef.current = commentPins;
  useEffect(() => {
    const context = contextRef.current;
    const makePin = commentPinFactoryRef.current;
    if (!context || !makePin) return;
    const pins = (commentPinsPropRef.current ?? []).map((pin) => {
      const element = makePin();
      element.textContent = pin.label;
      element.setAttribute('role', 'button');
      element.setAttribute('aria-label', pin.description);
      element.tabIndex = 0;
      element.dataset.commentId = pin.id;
      element.classList.toggle('is-resolved', Boolean(pin.resolved));
      element.classList.toggle('is-active', Boolean(pin.active));
      const open = (event: Event) => {
        event.stopPropagation();
        onCommentPinClickRef.current?.(pin.id);
      };
      element.addEventListener('pointerdown', (event) =>
        event.stopPropagation()
      );
      element.addEventListener('click', open);
      element.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        open(event);
      });
      return {
        id: pin.id,
        element,
        bodyId: pin.bodyId,
        origin: new THREE.Vector3(pin.point.x, pin.point.y, pin.point.z)
      };
    });
    commentPinsRef.current = pins;
    context.requestRender();
    return () => {
      for (const pin of pins)
        releaseHudElement(releaseHudElementRef, pin.element);
      if (commentPinsRef.current === pins) commentPinsRef.current = [];
      context.requestRender();
    };
  }, [commentPinsKey]);

  // U09 command handles: each built per key and disposed with it; a key
  // that survives keeps its rig, so a value change never rebuilds one. A
  // rig starts at the command's current value, so a rebuild never jumps.
  const commandHandlesKey = commandHandles
    .map((handle) => `${handle.valueId}=${handle.key}`)
    .join('|');
  useEffect(() => {
    const context = contextRef.current;
    const makeChip = commandChipFactoryRef.current;
    if (!context || !makeChip) return;
    const rigs = commandRigsRef.current;
    const wanted = commandHandlesRef.current;
    for (const [valueId, entry] of rigs) {
      if (wanted.some((h) => h.valueId === valueId && h.key === entry.key)) {
        continue;
      }
      entry.rig?.dispose();
      releaseHudElement(releaseHudElementRef, entry.chip);
      rigs.delete(valueId);
    }
    for (const handle of wanted) {
      if (rigs.has(handle.valueId)) continue;
      const drawn = handle.drawnValue ?? handle.value;
      const rig =
        handle.kind === 'angle'
          ? buildAngleHandle({
              ...handle.params,
              angleDeg: drawn,
              // The rig shares the value's domain, so a sub-degree revolve
              // is drawn and labelled as the angle that is stored.
              ...(handle.min === undefined ? {} : { minDeg: handle.min }),
              ...(handle.max === undefined ? {} : { maxDeg: handle.max })
            })
          : handle.kind === 'linear'
            ? buildLinearHandle({
                ...handle.params,
                value: drawn,
                ...(handle.min === undefined ? {} : { min: handle.min }),
                ...(handle.max === undefined ? {} : { max: handle.max })
              })
            : handle.kind === 'coil'
              ? buildCoilHandle({
                  ...handle.params,
                  turns: drawn,
                  // A count above zero: the rig keeps a sliver of a turn.
                  ...(handle.min === undefined || handle.min <= 0
                    ? {}
                    : { minTurns: handle.min }),
                  ...(handle.max === undefined ? {} : { maxTurns: handle.max })
                })
              : null;
      if (rig) {
        context.scene.add(rig.group);
        context.scene.add(rig.worldGroup);
      }
      const chip = makeChip();
      chip.dataset.testid = `command-handle-${handle.valueId}`;
      const valueId = handle.valueId;
      const openKeypad = () => {
        const entry = commandRigsRef.current.get(valueId);
        const view = commandHandlesRef.current.find(
          (candidate) => candidate.valueId === valueId
        );
        const value = commandChipValue(
          entry,
          view,
          commandDragRef.current?.valueId === valueId
        );
        if (value !== undefined)
          onOpenCommandKeypadRef.current?.(valueId, value);
      };
      if (handle.kind === 'instance') {
        // A copy's chip is a toggle: it skips the copy or brings it back.
        const { label } = handle.params;
        chip.classList.add('handle-instance-chip');
        prepareCommandChip(chip, () =>
          onToggleCommandInstanceRef.current?.(label)
        );
      } else {
        prepareCommandChip(chip, openKeypad, (event) =>
          Boolean(pickPointUnderChipRef.current?.(event))
        );
      }
      rigs.set(handle.valueId, {
        key: handle.key,
        rig,
        anchor:
          handle.kind === 'chip' || handle.kind === 'instance'
            ? new THREE.Vector3(
                handle.params.anchor.x,
                handle.params.anchor.y,
                handle.params.anchor.z
              )
            : null,
        chip
      });
    }
    commandSetterRef.current =
      rigs.size > 0
        ? (valueId, value) => {
            commandRigsRef.current.get(valueId)?.rig?.setValue(value);
            context.requestRender();
          }
        : null;
    if (commandDragRef.current && !rigs.has(commandDragRef.current.valueId)) {
      // A command canceled mid-drag lets go of the pointer and the drag
      // phase, or the pointer-up that follows finds no drag to end.
      retireCommandDragRef.current?.();
    }
    context.requestRender();
  }, [commandHandlesKey, commandSetterRef]);
  // A copy toggle keeps its button and focus as its pressed state changes.
  // A value that changes from outside the rig (a default the picks suggest,
  // an undo) moves its rig too: the rigs are rebuilt only for a new key, and
  // a stale one would draw one value and drag from it while another builds.
  useEffect(() => {
    for (const handle of commandHandles) {
      if (commandDragRef.current?.valueId === handle.valueId) continue;
      const entry = commandRigsRef.current.get(handle.valueId);
      if (!entry) continue;
      if (handle.kind === 'instance') {
        const { chip } = entry;
        const pressed = handle.params.skipped ? 'false' : 'true';
        if (chip.getAttribute('aria-pressed') !== pressed) {
          chip.classList.toggle('is-skipped', handle.params.skipped);
          chip.setAttribute('aria-pressed', pressed);
        }
      } else {
        const drawn = handle.drawnValue ?? handle.value;
        if (entry.rig && entry.rig.value() !== drawn) entry.rig.setValue(drawn);
      }
    }
    contextRef.current?.requestRender();
  }, [commandHandles]);
  // Everything goes when the viewer does.
  useEffect(
    () => () => {
      for (const entry of commandRigsRef.current.values()) {
        entry.rig?.dispose();
        releaseHudElement(releaseHudElementRef, entry.chip);
      }
      commandRigsRef.current.clear();
    },
    []
  );

  // U09 curve picker: sketch curves made clickable while a command wants
  // them (a sweep's path).
  const curvePickerKey = curvePicker
    ? curvePicker.candidates.map((candidate) => candidate.id).join('|')
    : null;
  const curvePickerCandidatesRef = useRef(curvePicker?.candidates ?? []);
  curvePickerCandidatesRef.current = curvePicker?.candidates ?? [];
  useEffect(() => {
    const context = contextRef.current;
    if (!context || curvePickerKey === null) return;
    const rig = buildCurvePickerRig(curvePickerCandidatesRef.current);
    context.scene.add(rig.group);
    curvePickerRigRef.current = rig;
    // E2E: how many curves a click can take now (a bend's lines, say).
    if (E2E_CANVAS_HOOKS_ENABLED) {
      context.renderer.domElement.dataset.e2eCurvePicker = String(
        curvePickerCandidatesRef.current.length
      );
    }
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      if (curvePickerRigRef.current === rig) curvePickerRigRef.current = null;
      if (E2E_CANVAS_HOOKS_ENABLED) {
        delete context.renderer.domElement.dataset.e2eCurvePicker;
      }
      context.requestRender();
    };
  }, [curvePickerKey]);
  // JSON, not a joined string: a curve id is itself `sketchId|entityId`.
  const selectedCurveKey = JSON.stringify(curvePicker?.selectedIds ?? []);
  useEffect(() => {
    curvePickerRigRef.current?.setSelected(
      JSON.parse(selectedCurveKey) as string[]
    );
    contextRef.current?.requestRender();
  }, [selectedCurveKey, curvePickerKey]);

  // Committed datum planes (viewer/datumPlaneRig), rebuilt when the set,
  // a frame or the selection changes; the render loop keeps their size.
  const datumPlaneKey = JSON.stringify(
    (datumPlanes ?? []).map(({ featureId, frame, selected }) => ({
      featureId,
      frame,
      selected
    }))
  );
  useEffect(() => {
    const context = contextRef.current;
    const planes = JSON.parse(datumPlaneKey) as DatumPlaneRigInput[];
    if (!context || planes.length === 0) {
      return;
    }
    const canvas = context.renderer.domElement;
    const rig = buildDatumPlaneRig(planes, {
      color: readDatumColor(canvas),
      resolution: context.fatLineResolution()
    });
    rig.setScale(() => 0.05);
    context.scene.add(rig.group);
    datumPlaneRigRef.current = rig;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      canvas.dataset.e2eDatumPlanes = JSON.stringify(
        planes.map(({ featureId, frame }) => ({
          featureId,
          origin: frame.origin,
          normal: frame.normal
        }))
      );
    }
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      if (datumPlaneRigRef.current === rig) datumPlaneRigRef.current = null;
      delete canvas.dataset.e2eDatumPlanes;
      context.requestRender();
    };
  }, [datumPlaneKey]);

  // I05 reference images (viewer/referenceImageRig). One texture per picture,
  // decoded once and kept while any shown image uses it; the rig is rebuilt
  // when the set, a placement, the selection or a finished decode changes.
  const referenceTexturesRef = useRef<ReferenceTextureCache | null>(null);
  referenceTexturesRef.current ??= new ReferenceTextureCache();
  const [referenceTextureVersion, setReferenceTextureVersion] = useState(0);
  const loadReferenceImageRef = useRef(loadReferenceImage);
  loadReferenceImageRef.current = loadReferenceImage;
  const referenceImageKey = JSON.stringify(referenceImages ?? []);
  // Where each picture can be read from, not just which: an archive rewrite
  // changes this and retries a picture that was not yet available.
  const referenceTextureKey = JSON.stringify(
    [
      ...new Map(
        (referenceImages ?? []).map(({ checksumSha256, artifactId }) => [
          `${checksumSha256}|${artifactId}`,
          { checksumSha256, artifactId }
        ])
      ).values()
    ].sort((a, b) =>
      `${a.checksumSha256}|${a.artifactId}`.localeCompare(
        `${b.checksumSha256}|${b.artifactId}`
      )
    )
  );
  useEffect(() => {
    const load = loadReferenceImageRef.current;
    referenceTexturesRef.current!.sync(
      JSON.parse(referenceTextureKey) as ReferenceTextureRequest[],
      (checksum) => (load ? load(checksum) : Promise.resolve(null)),
      () => setReferenceTextureVersion((version) => version + 1)
    );
  }, [referenceTextureKey]);
  useEffect(() => {
    const cache = referenceTexturesRef.current!;
    return () => cache.clear();
  }, []);
  useEffect(() => {
    const context = contextRef.current;
    const images = JSON.parse(referenceImageKey) as ReferenceImageDisplay[];
    if (!context || images.length === 0) {
      return;
    }
    const textures = referenceTexturesRef.current!.textures;
    const rig = buildReferenceImageRig(images, textures);
    context.scene.add(rig.group);
    const canvas = context.renderer.domElement;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      canvas.dataset.e2eReferenceImages = JSON.stringify(
        images.map(({ imageId, frame, width, height, opacity }, index) => ({
          imageId,
          center: frame.center,
          xAxis: frame.xAxis,
          normal: frame.normal,
          width,
          height,
          opacity,
          textured: textures.has(images[index]!.checksumSha256)
        }))
      );
    }
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      delete canvas.dataset.e2eReferenceImages;
      context.requestRender();
    };
  }, [referenceImageKey, referenceTextureVersion]);

  // Committed datum axes (viewer/datumAxisRig), rebuilt when the set, a line
  // or the selection changes; the render loop keeps their length.
  const datumAxisKey = JSON.stringify(
    (datumAxes ?? []).map(({ featureId, axis, selected }) => ({
      featureId,
      axis,
      selected
    }))
  );
  useEffect(() => {
    const context = contextRef.current;
    const axes = JSON.parse(datumAxisKey) as DatumAxisRigInput[];
    if (!context || axes.length === 0) {
      return;
    }
    const canvas = context.renderer.domElement;
    const rig = buildDatumAxisRig(axes, {
      color: readDatumColor(canvas),
      resolution: context.fatLineResolution()
    });
    rig.setScale(() => 0.05);
    context.scene.add(rig.group);
    datumAxisRigRef.current = rig;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      canvas.dataset.e2eDatumAxes = JSON.stringify(
        axes.map(({ featureId, axis }) => ({ featureId, ...axis }))
      );
    }
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      if (datumAxisRigRef.current === rig) datumAxisRigRef.current = null;
      delete canvas.dataset.e2eDatumAxes;
      context.requestRender();
    };
  }, [datumAxisKey]);

  // M11 (D2): held edges drawn from their exact ends, with the picked-edge
  // colour and width and the hidden twin the edge overlay's picked tier
  // draws, so they read the same as a Fillet's picked edges.
  const pickedEdgeLineKey = JSON.stringify(pickedEdgeLines ?? []);
  useEffect(() => {
    const context = contextRef.current;
    const lines = JSON.parse(pickedEdgeLineKey) as {
      start: Vector3;
      end: Vector3;
    }[];
    if (!context || lines.length === 0) {
      return;
    }
    const positions = new Float32Array(
      lines.flatMap(({ start, end }) => [
        start.x,
        start.y,
        start.z,
        end.x,
        end.y,
        end.z
      ])
    );
    const extent = Math.max(
      ...lines.map(({ start, end }) =>
        Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
      )
    );
    const group = new THREE.Group();
    group.name = 'picked-edge-lines';
    const make = (hidden: boolean) => {
      const segments = createFatLineSegments(positions, {
        color: EDGE_SELECTED_COLOR,
        linewidth: EDGE_SELECTED_WIDTH,
        opacity: hidden ? SELF_HIDDEN_EDGE_OPACITY : 1,
        resolution: context.fatLineResolution(),
        depthBias: fatLineDepthBiasForExtent(extent)
      });
      if (hidden) {
        segments.material.depthFunc = THREE.GreaterDepth;
        drawFatLineOncePerPixel(segments.material);
      }
      segments.renderOrder =
        VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY - (hidden ? 1 : 0);
      segments.raycast = () => undefined;
      group.add(segments);
      return segments;
    };
    const drawn = [make(false), make(true)];
    context.scene.add(group);
    const canvas = context.renderer.domElement;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      canvas.dataset.e2ePickedEdgeLines = JSON.stringify(lines);
    }
    context.requestRender();
    return () => {
      context.scene.remove(group);
      for (const segments of drawn) {
        segments.geometry.dispose();
        segments.material.dispose();
      }
      delete canvas.dataset.e2ePickedEdgeLines;
      context.requestRender();
    };
  }, [pickedEdgeLineKey]);

  // Committed datum points and coordinate systems (viewer/datumMarkerRig),
  // rebuilt when the set, a position or frame, or the selection changes.
  const datumMarkerKey = JSON.stringify({
    points: (datumMarkers?.points ?? []).map(
      ({ featureId, point, selected }) => ({ featureId, point, selected })
    ),
    systems: (datumMarkers?.systems ?? []).map(
      ({ featureId, frame, selected }) => ({ featureId, frame, selected })
    )
  });
  useEffect(() => {
    const context = contextRef.current;
    const { points, systems } = JSON.parse(datumMarkerKey) as {
      points: DatumPointRigInput[];
      systems: DatumCsysRigInput[];
    };
    if (!context || (points.length === 0 && systems.length === 0)) {
      return;
    }
    const canvas = context.renderer.domElement;
    const rig = buildDatumMarkerRig(points, systems, {
      color: readDatumColor(canvas),
      resolution: context.fatLineResolution()
    });
    rig.setScale(() => 0.05);
    context.scene.add(rig.group);
    datumMarkerRigRef.current = rig;
    if (E2E_CANVAS_HOOKS_ENABLED) {
      canvas.dataset.e2eDatumPoints = JSON.stringify(
        points.map(({ featureId, point }) => ({ featureId, ...point }))
      );
      canvas.dataset.e2eDatumCsys = JSON.stringify(
        systems.map(({ featureId, frame }) => ({ featureId, ...frame }))
      );
    }
    context.requestRender();
    return () => {
      context.scene.remove(rig.group);
      rig.dispose();
      if (datumMarkerRigRef.current === rig) datumMarkerRigRef.current = null;
      delete canvas.dataset.e2eDatumPoints;
      delete canvas.dataset.e2eDatumCsys;
      context.requestRender();
    };
  }, [datumMarkerKey]);

  // A footprint drag outlives no command: one canceled under the pointer,
  // or replaced by another (even of the same tool, in the same render),
  // lets go and draws nothing more.
  const footprintSession = footprintPicker?.session ?? null;
  useEffect(() => () => retireFootprintRef.current?.(), [footprintSession]);

  // The viewport renders on demand, so a typed offset has to ask for the
  // frame that shows it; without this the ghosts only move on the next
  // unrelated invalidation.
  useEffect(() => {
    const rig = planePickerRigRef.current;
    if (!rig) {
      return;
    }
    rig.setOffset(planePickerOffset);
    contextRef.current?.requestRender();
  }, [planePickerOffset]);

  // In-viewport sketch mode lifecycle: build the plane rig, glide the camera
  // head-on, and recede the solids; restore everything on exit. Keyed on the
  // basis object identity so drawing/object updates do not re-enter. The
  // frame rides a ref for the same reason: the entry glide wants the frame
  // as it was at entry, not a re-run per sketch edit.
  const sketchBasis = sketchMode?.basis ?? null;
  const finishSketchEntryRef = useRef<(() => void) | null>(null);
  useImperativeHandle(
    normalToSketchRef,
    () => () => {
      const context = contextRef.current;
      if (!context || !sketchBasis) return;
      const { camera, controls } = context;
      const target = controls.target.clone();
      const { position, up } = sketchEntryPose(
        { ...sketchBasis, origin: target },
        camera.position.distanceTo(target)
      );
      const finishEntry = finishSketchEntryRef.current;
      noteCameraRequest(context);
      context.startCameraTween(
        {
          position: new THREE.Vector3(position.x, position.y, position.z),
          target,
          near: camera.near,
          far: camera.far,
          ...(up ? { up: new THREE.Vector3(up.x, up.y, up.z) } : {})
        },
        // A return during entry replaces that glide and takes over its
        // pending projection switch. Later returns keep the live projection.
        finishEntry && context.hasTweenCompletion(finishEntry)
          ? finishEntry
          : undefined,
        { ease: viewJumpEase }
      );
    },
    [sketchBasis]
  );
  const sketchDimensions = sketchMode?.dimensions;
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !sketchBasis || !sketchDimensions) return;
    const overlay = buildSketchDimensions(
      sketchDimensions,
      sketchBasis,
      context.fatLineResolution(),
      (id, anchor) => editSketchDimensionRef.current(id, anchor),
      (clientX, clientY) => {
        const rect = context.renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const ndc = new THREE.Vector2(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1
        );
        context.raycaster.setFromCamera(ndc, context.activeCamera);
        const normal = new THREE.Vector3()
          .crossVectors(
            new THREE.Vector3(
              sketchBasis.u.x,
              sketchBasis.u.y,
              sketchBasis.u.z
            ),
            new THREE.Vector3(sketchBasis.v.x, sketchBasis.v.y, sketchBasis.v.z)
          )
          .normalize();
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
          normal,
          new THREE.Vector3(
            sketchBasis.origin.x,
            sketchBasis.origin.y,
            sketchBasis.origin.z
          )
        );
        const hit = context.raycaster.ray.intersectPlane(
          plane,
          new THREE.Vector3()
        );
        if (!hit) return null;
        const delta = hit.sub(
          new THREE.Vector3(
            sketchBasis.origin.x,
            sketchBasis.origin.y,
            sketchBasis.origin.z
          )
        );
        return {
          x: delta.dot(
            new THREE.Vector3(sketchBasis.u.x, sketchBasis.u.y, sketchBasis.u.z)
          ),
          y: delta.dot(
            new THREE.Vector3(sketchBasis.v.x, sketchBasis.v.y, sketchBasis.v.z)
          )
        };
      },
      (id, offset) => moveSketchDimensionRef.current(id, offset)
    );
    context.scene.add(overlay.group);
    sketchDimensionsRef.current = overlay;
    // A label that changes size (its web font arriving) moves the relation
    // glyphs that keep clear of it; draw again so they do.
    overlay.onLabelResize(() => context.requestRender());
    context.requestRender();
    const focusedReference = focusedReferenceDimensionRef.current;
    focusedReferenceDimensionRef.current = null;
    const focusFrame = focusedReference
      ? requestAnimationFrame(() => {
          if (document.activeElement === document.body)
            overlay.focusReference(focusedReference);
        })
      : null;
    return () => {
      if (focusFrame !== null) cancelAnimationFrame(focusFrame);
      focusedReferenceDimensionRef.current =
        document.activeElement instanceof HTMLElement
          ? (document.activeElement.dataset.annotationId ?? null)
          : null;
      context.scene.remove(overlay.group);
      overlay.dispose();
      if (sketchDimensionsRef.current === overlay)
        sketchDimensionsRef.current = null;
      context.requestRender();
    };
  }, [sketchBasis, sketchDimensions]);
  const sketchRelations = sketchMode?.relations;
  const sketchRelationStrokes = sketchMode?.relationStrokes;
  const sketchRelationKeepOuts = sketchMode?.relationKeepOuts;
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !sketchBasis || !sketchRelations?.length) return;
    const overlay = buildSketchRelationGlyphs(
      sketchRelations,
      sketchBasis,
      (constraintId) => selectSketchConstraintRef.current?.(constraintId),
      (constraintId, shown) =>
        sketchConstraintSelectionShownRef.current?.(constraintId, shown),
      sketchRelationStrokes,
      sketchRelationKeepOuts
    );
    context.scene.add(overlay.group);
    sketchRelationsRef.current = overlay;
    // The rails, flyouts and floating panels glyphs keep out from under are
    // measured on their own timer, so one that moves over an idle scene
    // still moves the glyphs (it draws a frame only on a change).
    overlay.watchObstacles(context.labelRenderer.domElement, () =>
      context.requestRender()
    );
    // A browser hands a finger's press to a button some 10px off where it
    // landed, unless what it landed on answers clicks itself: a tap on a line
    // selected the relation standing beside it. So the canvas answers them.
    const canvas = context.renderer.domElement;
    const keepPress = () => {};
    canvas.addEventListener('click', keepPress);
    context.requestRender();
    return () => {
      canvas.removeEventListener('click', keepPress);
      context.scene.remove(overlay.group);
      overlay.dispose();
      if (sketchRelationsRef.current === overlay)
        sketchRelationsRef.current = null;
      context.requestRender();
    };
  }, [
    sketchBasis,
    sketchRelations,
    sketchRelationStrokes,
    sketchRelationKeepOuts
  ]);
  /** How the last sketch was seen when it was left, for its `resume`. */
  const sketchLeftPoseRef = useRef<CameraPose | null>(null);
  const sketchEntryFrameRef = useRef<SketchEntryFrame | null>(null);
  sketchEntryFrameRef.current = sketchMode?.frame ?? null;
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !sketchBasis) {
      return;
    }
    const rig = buildSketchModeRig(sketchBasis, context.fatLineResolution);
    context.scene.add(rig.group);
    sketchRigRef.current = rig;
    sketchGestureRef.current = {
      chainAnchor: null,
      dragStart: null,
      arcCenter: null,
      arcStart: null,
      circleFirst: null,
      circleSecond: null,
      curvePoints: [],
      awaitingSecondPoint: false,
      pointerId: null,
      moved: false,
      pressPoint: null
    };
    // Save the pose to restore, then glide head-on to the plane. Started
    // from the plane prompt, whose sheet had moved the camera to make room,
    // it comes back to the view from before that sheet: the shrunken one
    // stood in the top half of a stage with no sheet on it.
    const use = cameraUse(context);
    const before = viewBeforeSheet(
      stageCameraRef.current.held,
      context.renderer.domElement.getBoundingClientRect(),
      use
    );
    const lastFit = before ? before.fit : stageCameraRef.current.fit;
    const returnPose = {
      position: before
        ? new THREE.Vector3(...before.view.position)
        : context.camera.position.clone(),
      target: before
        ? new THREE.Vector3(...before.view.target)
        : context.controls.target.clone(),
      // Making room kept the direction and the roll.
      up: sketchReturnUp(context.camera),
      projection: before?.projection ?? context.projection,
      view: before?.view ?? null,
      fit: fitStands(lastFit, use) ? lastFit : null
    };
    sketchReturnRef.current = returnPose;
    // The sketch brings its own view, and gives back the one before it: what
    // the stage outside it owed a sheet, or knew of its last fit and turn,
    // says nothing of this one.
    stageCameraRef.current = CLEAR_STAGE_CAMERA;
    const origin = new THREE.Vector3(
      sketchBasis.origin.x,
      sketchBasis.origin.y,
      sketchBasis.origin.z
    );
    // A face sketch arrives rolled so its +u reads rightward and +v upward:
    // a top face's stored frame has u along world -Y, so under world up its
    // text ran down the screen. Canonical planes keep world up (null).
    const entryUp = sketchEntryUp(sketchBasis);
    const sketchUp = entryUp
      ? new THREE.Vector3(entryUp.x, entryUp.y, entryUp.z)
      : null;
    // Frame the glide's subject when there is one — the attached face, or
    // re-entered content — reusing the normal-to-face fit so a wide face
    // fills a portrait viewport too. Fall back to orient-only at the current
    // distance: a fresh canonical-plane sketch has nothing to frame, and a
    // frame that fails to resolve must not block entering the sketch.
    const framedPose = (() => {
      const frame = sketchEntryFrameRef.current;
      if (!frame) {
        return null;
      }
      // Into the stage the docks, rails and lane leave clear (I6): a small
      // sketch re-entered with panels docked ran under them at both sides.
      const stage = measureFitFrame(context.renderer.domElement);
      const normal = new THREE.Vector3(
        sketchBasis.normal.x,
        sketchBasis.normal.y,
        sketchBasis.normal.z
      );
      if (frame.kind === 'face') {
        const body = bodiesRef.current.find(
          (candidate) => candidate.bodyId === frame.bodyId
        );
        const face = body?.topology?.faces.find(
          (candidate) => candidate.hash === frame.faceHash
        );
        if (!body || !face) {
          return null;
        }
        const points: THREE.Vector3[] = [];
        const firstIndex = face.triangleStart * 3;
        const endIndex = (face.triangleStart + face.triangleCount) * 3;
        for (let corner = firstIndex; corner < endIndex; corner += 1) {
          const vertexIndex = body.mesh.indices[corner];
          if (vertexIndex === undefined) {
            return null;
          }
          points.push(
            new THREE.Vector3().fromArray(body.mesh.vertices, vertexIndex * 3)
          );
        }
        // Target the triangles' area-weighted centroid. The display mesh is
        // already in hand here, so this costs nothing and needs no kernel
        // round trip — and it must not be used for anything persisted, since
        // tessellation quality is a user setting.
        const center =
          faceTrianglesCentroid(points) ??
          new THREE.Vector3(frame.center.x, frame.center.y, frame.center.z);
        return computeNormalToFacePose(
          context.camera,
          points,
          center,
          normal,
          sketchUp,
          stage
        );
      }
      if (frame.resume && sketchLeftPoseRef.current) {
        return sketchLeftPoseRef.current;
      }
      if (frame.points.length === 0) {
        return null;
      }
      const points = frame.points.map(
        (point) => new THREE.Vector3(point.x, point.y, point.z)
      );
      const center = points
        .reduce((sum, point) => sum.add(point), new THREE.Vector3())
        .divideScalar(points.length);
      return computeNormalToFacePose(
        context.camera,
        points,
        center,
        normal,
        sketchUp,
        stage
      );
    })();
    const distance = Math.max(returnPose.position.distanceTo(origin), 40);
    const entry = sketchEntryPose(sketchBasis, distance);
    const planePose: CameraPose = {
      position: new THREE.Vector3(
        entry.position.x,
        entry.position.y,
        entry.position.z
      ),
      target: new THREE.Vector3(entry.target.x, entry.target.y, entry.target.z),
      near: context.camera.near,
      far: context.camera.far,
      ...(sketchUp ? { up: sketchUp } : {})
    };
    // On a touch screen the docks, rails and sheets take most of the stage.
    const clearPose = () => {
      if (window.matchMedia?.('(pointer: coarse)').matches !== true)
        return null;
      const canvas = context.renderer.domElement;
      return clearSketchPose(
        context.camera,
        planePose,
        {
          origin,
          normal: new THREE.Vector3(
            sketchBasis.normal.x,
            sketchBasis.normal.y,
            sketchBasis.normal.z
          ),
          up: sketchUp,
          model: visibleBox(context.bodyGroup.children)
        },
        measureFitFrame(canvas),
        (corners) => cornersClearOfStage(canvas, corners)
      );
    };
    const finishEntry = () => {
      finishSketchEntryRef.current = null;
      context.applyProjection('orthographic');
      context.syncOrthographic(true);
    };
    finishSketchEntryRef.current = finishEntry;
    context.setRotationLocked(true);
    context.startCameraTween(
      // A user already looking at the plane has chosen its framing and roll.
      // Keep both; the stored sketch basis and its axis labels stay unchanged.
      alreadyFacesSketch(context.camera, sketchBasis.normal)
        ? {
            position: returnPose.position,
            target: returnPose.target,
            up: returnPose.up,
            near: context.camera.near,
            far: context.camera.far
          }
        : (framedPose ??
            clearPose() ??
            centredSketchPose(
              context.camera,
              planePose,
              origin,
              withRelationsLane(
                context.renderer.domElement,
                measureFitFrame(context.renderer.domElement)
              )
            )),
      finishEntry,
      { ease: sketchGlideEase, durationMs: SKETCH_GLIDE_MS }
    );
    if (E2E_CANVAS_HOOKS_ENABLED) {
      context.renderer.domElement.dispatchEvent(
        new CustomEvent('openzcad:e2e-sketch-entry-started', {
          detail: { projection: context.projection }
        })
      );
    }
    context.requestRender();
    return () => {
      finishSketchEntryRef.current = null;
      resetSketchSlotRef.current?.();
      rig.dispose();
      if (sketchRigRef.current === rig) {
        sketchRigRef.current = null;
      }
      const label = sketchDimLabelRef.current;
      if (label) {
        label.hidden = true;
      }
      const marker = sketchSnapMarkerRef.current;
      if (marker) {
        marker.hidden = true;
      }
      const centerTarget = sketchCenterTargetRef.current;
      if (centerTarget) {
        centerTarget.hidden = true;
      }
      context.setRotationLocked(false);
      stageCameraRef.current = CLEAR_STAGE_CAMERA;
      const saved = sketchReturnRef.current;
      sketchReturnRef.current = null;
      if (saved) {
        sketchLeftPoseRef.current = drawnPose(context);
        context.applyProjection(saved.projection);
        // Whatever was done to the sketch's view, a fit come back to is one.
        if (saved.fit) {
          stageCameraRef.current = {
            ...CLEAR_STAGE_CAMERA,
            fit: { ...saved.fit, at: performance.now() }
          };
        }
        const { view } = saved;
        context.startCameraTween(
          {
            position: saved.position,
            target: saved.target,
            up: saved.up,
            near: context.camera.near,
            far: context.camera.far
          },
          view ? () => context.restoreView(view, saved.projection) : undefined,
          { ease: sketchGlideEase, durationMs: SKETCH_GLIDE_MS }
        );
      }
      context.requestRender();
    };
  }, [sketchBasis]);

  const sketchFilletActive = Boolean(sketchFillet && sketchBasis);
  useEffect(() => {
    const context = contextRef.current;
    const host = hostRef.current;
    if (!context || !host || !sketchFilletActive) return;
    const hud = buildSketchFilletHud(host);
    sketchFilletHudRef.current = hud;
    return () => {
      hud.dispose();
      sketchFilletHudRef.current = null;
      context.requestRender();
    };
  }, [sketchFilletActive]);
  useEffect(() => {
    if (!sketchBasis || !sketchFillet) return;
    sketchFilletHudRef.current?.update(sketchFillet, sketchBasis);
    contextRef.current?.requestRender();
  }, [sketchBasis, sketchFillet]);
  // Set down with its picks lit; from there the pointer redraws it.
  const sketchEditRef = useRef(sketchEdit);
  sketchEditRef.current = sketchEdit;
  useEffect(() => {
    sketchRigRef.current?.setEditPreview(sketchEdit?.preview ?? null);
    contextRef.current?.requestRender();
  }, [sketchBasis, sketchEdit]);
  const filletPlan = sketchFillet?.plan ?? null;
  const filletFirstLine = sketchFillet?.firstLine;
  useEffect(() => {
    const rig = sketchRigRef.current;
    const context = contextRef.current;
    if (!rig || !context) return;
    rig.setFilletPreview(filletPlan, filletFirstLine);
    context.requestRender();
  }, [sketchBasis, filletPlan, filletFirstLine]);

  // Drag-phase appearance edits patch the live body material directly so
  // slider drags stay at pointer rate; no document write, no kernel rebuild.
  // The rebuild effect recreates materials from committed state, so this
  // re-applies on top after every bodies change, and its cleanup restores the
  // committed look when the preview clears or the drag ends without commit.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !appearancePreview) {
      return;
    }
    const object = context.objectsByBodyId.get(appearancePreview.bodyId);
    if (!object) {
      return;
    }
    const patched: {
      material: ViewerBodyMaterial;
      color: THREE.Color;
      opacity: number;
      transparent: boolean;
      depthWrite: boolean;
    }[] = [];
    forEachMesh(object, (mesh) => {
      const material = mesh.material;
      patched.push({
        material,
        color: material.color.clone(),
        opacity: material.opacity,
        transparent: material.transparent,
        depthWrite: material.depthWrite
      });
      if (appearancePreview.color !== undefined) {
        material.color.set(appearancePreview.color);
      }
      if (appearancePreview.opacity !== undefined) {
        const opacity = appearancePreview.opacity * xrayFactorRef.current;
        material.transparent = opacity < 1;
        material.opacity = opacity;
        material.depthWrite = opacity >= 1;
      }
    });
    if (patched.length === 0) {
      return;
    }
    context.requestRender();
    const bodyId = appearancePreview.bodyId;
    return () => {
      for (const entry of patched) {
        entry.material.color.copy(entry.color);
        entry.material.opacity = entry.opacity;
        entry.material.transparent = entry.transparent;
        entry.material.depthWrite = entry.depthWrite;
      }
      // The colour captured above may have been mid-way through a recede
      // that has since moved on; give the body its current one.
      const body = context.renderedBodies?.find(
        (candidate) => candidate.bodyId === bodyId
      );
      const level = selectionRecedeRef.current?.level(bodyId);
      if (body && level !== undefined) {
        forEachMesh(object, (mesh) => {
          recededBodyColor(body.color, level, mesh.material.color);
        });
      }
      context.requestRender();
    };
  }, [appearancePreview, bodies, xrayFactor]);

  // Solids recede while sketching so the plane reads as the work surface.
  // Re-applied after every body rebuild (each entity commit resyncs).
  useEffect(() => {
    const context = contextRef.current;
    if (!context) {
      return;
    }
    const active = sketchMode !== null;
    context.bodyGroup.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) {
        return;
      }
      if (child.userData.selectionOverlay === true) {
        return;
      }
      const material = child.material as THREE.MeshStandardMaterial;
      const stored = child.userData as {
        sketchRecede?: { opacity: number; transparent: boolean };
      };
      if (active) {
        if (!stored.sketchRecede) {
          stored.sketchRecede = {
            opacity: material.opacity,
            transparent: material.transparent
          };
        }
        // Eased, not flipped: the recede rides the same fade set as the
        // overlays, subordinate to the entry camera glide, and opts into the
        // ease that set otherwise cuts. A body rebuilt mid-sketch re-enters
        // here at full opacity and fades again.
        context.selection.fadeBodyOpacity(
          material,
          0.35,
          reducesMotion(reducedMotionRef.current)
        );
      } else if (stored.sketchRecede) {
        // The opacity the bodies pass set last, when it set one: an X-ray
        // switched during the sketch changed it after the recede began.
        const applied = (child.userData as { appliedOpacity?: number })
          .appliedOpacity;
        const restore =
          applied === undefined
            ? stored.sketchRecede
            : { opacity: applied, transparent: applied < 1 };
        context.selection.fadeBodyOpacity(
          material,
          restore.opacity,
          reducesMotion(reducedMotionRef.current)
        );
        delete stored.sketchRecede;
      }
    });
    context.requestRender();
    // X-ray is listed so a switch mid-sketch, which the bodies pass applies
    // at full strength, recedes again here.
  }, [sketchMode, bodies, xrayFactor]);

  // The drag handles appear and go with this flag; draw a frame for it.
  useEffect(() => {
    contextRef.current?.requestRender();
  }, [sketchMoveEnabled]);

  // Committed sketch entities re-render after every entity commit.
  useEffect(() => {
    const context = contextRef.current;
    const rig = sketchRigRef.current;
    // A move outlives nothing that owned it: leaving the sketch, the Select
    // tool or the selection drops the drag where it started.
    const heldMove = sketchMoveRef.current;
    if (
      heldMove &&
      (!sketchMode ||
        sketchMode.tool !== 'select' ||
        sketchMode.selectedObjectId !== heldMove.objectId ||
        (heldMove.group.length > 0 &&
          !sameSketchMoveSelection(heldMove, sketchMode.selectedObjectIds)))
    ) {
      cancelSketchMoveRef.current?.();
    }
    if (!context || !rig || !sketchMode) {
      snapTargetsRef.current = [];
      setSketchSnapRefusal(null);
      return;
    }
    const resolve = sketchModeResolver(sketchMode);
    // The machine changes when a drag starts and when it is released, and
    // each change lands here; keep drawing the moved object rather than its
    // stored position until the edit it became has answered.
    const move = sketchMoveRef.current;
    let pendingMove = sketchMoveCommitPendingRef.current;
    if (
      pendingMove &&
      [pendingMove, ...pendingMove.group].some(
        (entry) =>
          sketchMode.objects.find((object) => object.id === entry.objectId)
            ?.data !== entry.original
      )
    ) {
      // The edit has landed (or the object is gone): the document is the
      // truth again, solver adjustments and all.
      sketchMoveCommitPendingRef.current = null;
      pendingMove = null;
    }
    drawSketchModeObjects(
      rig,
      sketchMode,
      sketchMoveOverrides(move, pendingMove)
    );
    // The region fills are the stored profiles; while an object is dragged
    // (or its move is still being committed) they would mark where it was,
    // so they wait for the document to catch up.
    rig.setProfiles(sketchMode.profiles, !move?.active && !pendingMove);
    rig.setDiagnostics(sketchMode.diagnosticPoints);
    try {
      snapTargetsRef.current = collectSketchSnapTargets(
        sketchMode.objects,
        resolve,
        sketchMode.composites,
        requiredValueResolver(
          sketchMode.parameterScope,
          sketchMode.units ?? 'mm'
        )
      );
      setSketchSnapRefusal(null);
    } catch (error) {
      snapTargetsRef.current = [
        { id: 'sketch-origin', x: 0, y: 0, kind: 'origin' }
      ];
      setSketchSnapRefusal(
        error instanceof SketchSnapLimitError ? error.message : null
      );
    }
    context.requestRender();
  }, [sketchMode]);

  // The text card's live outline, laid out again whenever the draft or the
  // sketch it is budgeted against changes. It sits at the last pointer
  // position on the plane, or the sketch origin until the pointer gets there.
  useEffect(() => {
    const rig = sketchRigRef.current;
    if (!rig) {
      return;
    }
    const draft =
      sketchMode?.tool === 'text' ? (sketchMode.textDraft ?? null) : null;
    if (!sketchMode || !draft) {
      // A finished composition forgets where it was: the next one starts
      // under the pointer, not where the last text went.
      textAnchorRef.current = null;
      const sink = sketchTextAnchorSinkRef.current;
      if (sink) {
        sink.current = null;
      }
    }
    // No string, or a size that does not resolve in the current scope:
    // nothing could be placed, so nothing is drawn.
    if (
      !sketchMode ||
      !draft ||
      !textDraftPlaceable(draft, sketchMode.parameterScope, sketchMode.units)
    ) {
      rig.setTextPreview(null, [], () => 0);
    } else {
      const resolve = sketchModeResolver(sketchMode);
      rig.setTextPreview(
        textObjectFromPoint(
          draft.anchor ?? textAnchorRef.current ?? { x: 0, y: 0 },
          draft
        ),
        sketchMode.objects,
        resolve,
        sketchMode.textDraftBudgetError ?? sketchMode.textOutlineBudgetError
      );
    }
    contextRef.current?.requestRender();
  }, [sketchMode]);

  // Escape ends the line chain: clear the local anchor when the machine says
  // drawing stopped. At commit, not after it: a press handled between a
  // commit and its passive effects starts the next entity, and a late clear
  // took that new anchor away, so the entity was never drawn.
  useLayoutEffect(() => {
    if (!sketchMode?.drawing || sketchMode.tool !== 'slot') {
      resetSketchSlotRef.current?.();
    }
    if (sketchMode && !sketchMode.drawing) {
      const gesture = sketchGestureRef.current;
      gesture.chainAnchor = null;
      gesture.dragStart = null;
      gesture.arcCenter = null;
      gesture.arcStart = null;
      gesture.circleFirst = null;
      gesture.circleSecond = null;
      if (gesture.curvePoints.length > 0) {
        onSketchSplineProgressRef.current?.(null);
      }
      gesture.curvePoints = [];
      gesture.awaitingSecondPoint = false;
      sketchRigRef.current?.setInProgress(null, false);
      sketchRigRef.current?.setInference(null);
      const label = sketchDimLabelRef.current;
      if (label) {
        label.hidden = true;
      }
      const marker = sketchSnapMarkerRef.current;
      if (marker) {
        marker.hidden = true;
      }
      const centerTarget = sketchCenterTargetRef.current;
      if (centerTarget) {
        centerTarget.hidden = true;
      }
      contextRef.current?.requestRender();
    }
  }, [sketchMode]);

  // Sketch profiles render as line loops on their planes so upcoming
  // extrudes/revolves are visible before they exist.
  useEffect(() => {
    const context = contextRef.current;
    if (!context) {
      return;
    }
    clearGroup(context.sketchGroup);
    const firstClassSketchIds = new Set(
      sketchViews.map((view) => view.sketchId)
    );
    for (const sketch of sketches) {
      if (firstClassSketchIds.has(sketch.sketchId)) {
        continue;
      }
      if (sketch.points.length < 2) {
        continue;
      }
      const profileGeometry = new THREE.BufferGeometry();
      profileGeometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          sketch.points.flatMap((point) => [point.x, point.y, point.z]),
          3
        )
      );
      profileGeometry.setIndex(
        THREE.ShapeUtils.triangulateShape(
          sketch.profile.map((point) => new THREE.Vector2(point.x, point.y)),
          []
        ).flat()
      );
      const profileFill = new THREE.Mesh(
        profileGeometry,
        new THREE.MeshBasicMaterial({
          color: sketch.selected ? 0x6798ff : 0x2f4fa8,
          transparent: true,
          opacity: sketch.selected ? 0.3 : 0.1,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1
        })
      );
      profileFill.userData.sketchId = sketch.sketchId;
      if (sketch.selected) {
        profileFill.userData[IMAGE_UNSELECTED_STYLE] = {
          color: 0x2f4fa8,
          opacity: 0.1
        };
      }
      profileFill.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_FILL;
      context.sketchGroup.add(profileFill);

      const line = createSketchCurve(
        sketch.points.map(
          (point) => new THREE.Vector3(point.x, point.y, point.z)
        ),
        {
          color: sketch.selected ? SKETCH_SELECTED_COLOR : SKETCH_COLOR,
          linewidth: SKETCH_CURVE_WIDTH,
          opacity: 1,
          closed: true,
          resolution: context.fatLineResolution()
        }
      );
      line.name = 'sketch-curve';
      line.raycast = () => undefined;
      if (sketch.selected) {
        line.userData[IMAGE_UNSELECTED_STYLE] = {
          color: SKETCH_COLOR,
          opacity: 1
        };
      }
      line.renderOrder = sketch.selected
        ? VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY
        : VIEWPORT_RENDER_ORDER.SKETCH_CURVE;
      // A selected sketch is named by its feature card, not by a chip over
      // the model.
      context.sketchGroup.add(line);
    }

    if (
      bodies.length === 0 &&
      // Solids still in the preparation worker own the opening fit: the
      // bodies pass makes it, with stand-ins for those not drawn yet, once
      // the first one is drawn.
      waitingBodies.length === 0 &&
      !context.hasFitCamera &&
      context.sketchGroup.children.length > 0
    ) {
      fitCameraToObjects(
        context.camera,
        context.controls.target,
        context.sketchGroup.children
      );
      context.controls.update();
      context.hasFitCamera = true;
      const view = context.captureView();
      onViewChangeRef.current(view);
      onViewSettledRef.current(view);
    }
    context.requestRender();
  }, [bodies.length, waitingBodies.length, sketches, sketchViews]);

  useEffect(() => {
    const context = contextRef.current;
    if (context) {
      context.grid.visible = shouldShowStudioGrid(
        settings.showGrid,
        sketchModeRef.current?.gridVisible === true
      );
      context.shadowCatcher.visible = shouldShowGroundShadow(
        context.activeCamera,
        settings.showGrid
      );
      applyDisplayMode(
        context.bodyGroup,
        settings.displayMode,
        settings.xray === true
      );
      for (const edgeOverlay of context.edgeOverlaysByBodyId.values()) {
        edgeOverlay.setDisplayMode(settings.displayMode);
      }
      context.moveCopyPreview.refreshAppearance(
        settings.displayMode,
        xrayRef.current
      );
      context.requestRender();
    }
  }, [settings.showGrid, settings.displayMode, settings.xray]);

  useEffect(() => {
    const context = contextRef.current;
    if (!context) return;
    let changed = false;
    for (const edgeOverlay of context.edgeOverlaysByBodyId.values()) {
      changed = edgeOverlay.setTangentEdgeStyle(tangentEdges) || changed;
    }
    if (changed) context.requestRender();
  }, [tangentEdges]);

  useEffect(() => {
    const context = contextRef.current;
    if (!context) {
      return;
    }
    const sectionPlane = settings.sectionView
      ? sectionClippingPlane(settings.sectionView)
      : null;
    // An offset ghost stands outside the body group: cut it the same way.
    offsetGhostClipRef.current?.(sectionPlane);
    // An exact section arriving for a plane already cut changes the cut's
    // fill, not where the plane is: that plane is at rest, so its overlap is
    // drawn again at once rather than left blank under a note naming it.
    const planeKey = sectionPlaneKey(sectionPlane);
    const planeMoved = planeKey !== sectionOverlapPlaneRef.current;
    sectionOverlapPlaneRef.current = planeKey;
    const deferOverlap = sectionPlane !== null && planeMoved;
    const pairs = applySectionPlane(
      context.bodyGroup,
      sectionPlane,
      // The mode is read from the ref, not the deps: the display-mode effect
      // owns a mode CHANGE, and re-running this one for it would rebuild the
      // section geometry to no purpose.
      exactSection
        ? {
            regions: exactSection,
            displayMode: displayModeRef.current,
            xray: xrayRef.current
          }
        : null,
      // A moving plane draws only the cut. The overlap between bodies costs
      // more than the cut on a large model, so it is found once the plane
      // has rested. Until then there is none to report: the note beside the
      // slider never names an overlap in a cut that is no longer on screen.
      { overlaps: !deferOverlap }
    );
    reportSectionOverlap(pairs);
    // A gesture still under way waits for its end (the effect below), or
    // for a longer rest than a plane let go of.
    if (deferOverlap) {
      sectionOverlapTimingRef.current.schedule(
        sectionMovingRef.current
          ? SECTION_OVERLAP_HELD_MS
          : SECTION_OVERLAP_SETTLE_MS
      );
    } else {
      sectionOverlapTimingRef.current.cancel();
    }
    // The frozen ground shadow must follow the cut, not the uncut silhouette.
    context.refreshShadowMap();
    context.requestRender();
    // A radius proxy held through the change: say again what it draws.
    cylinderRadiusProxyReportRef.current?.();
  }, [settings.sectionView, exactSection]);

  // The gesture ended (the slider let go, the key up): the plane is at rest
  // now, so an overlap still waiting on it settles as for any rest.
  useEffect(() => {
    if (!sectionMoving && sectionOverlapTimerRef.current !== null) {
      sectionOverlapTimingRef.current.schedule(SECTION_OVERLAP_SETTLE_MS);
    }
  }, [sectionMoving]);

  useEffect(() => () => sectionOverlapTimingRef.current.cancel(), []);

  useEffect(() => {
    let live = true;
    const draw = (module: AnalysisOverlayModule) => {
      analysisOverlayModuleRef.current = module;
      const context = contextRef.current;
      if (!live || !context) return;
      if (module.syncAnalysisOverlay(context.bodyGroup, analysisOverlay)) {
        context.requestRender();
      }
    };
    if (analysisOverlayModuleRef.current) {
      draw(analysisOverlayModuleRef.current);
    } else if (analysisOverlay) {
      loadAnalysisOverlay().then(draw, () => {
        // A failed chunk load draws no overlay; the panel still reports.
      });
    }
    return () => {
      live = false;
    };
  }, [analysisOverlay]);

  // The count of Fit requests when this viewer (one per project) mounted.
  // Only a request made since is this project's: the last project's count
  // fitted the next one's model as it mounted, before its panels were
  // drawn, and the camera that move took ended its opening fit (the preview
  // check on #2451), so the Mounting Bracket opened behind History.
  const fitSignalAtMount = useRef(fitSignal);
  const fitRequestedAtRef = useRef(fitRequestedAt);
  fitRequestedAtRef.current = fitRequestedAt;
  useEffect(() => {
    const context = contextRef.current;
    // Fit has to include the sketch layer, not just the solids. While a
    // profile pick is open the app asks the user to click a shaded region it
    // has not framed — the camera sits on the model, and a sketch drawn away
    // from it can be off-screen entirely — so fitting to bodies alone answers
    // the wrong question at the one moment fit is most needed.
    if (!context || fitSignal === fitSignalAtMount.current) {
      return;
    }
    // Asked for as the user acted, even with nothing to frame: a clearance
    // wanted at or before then is dropped (`autoCameraMove`).
    noteCameraRequest(context, fitRequestedAtRef.current);
    const fitTargets = [
      ...context.bodyGroup.children,
      ...(parameterPreviewController.current?.group.children ?? []),
      ...(regionGroupRef.current?.children ?? [])
    ].filter((child) => child.visible);
    // The open sketch is drawn by its own rig, not with the finished ones: a
    // line that ran off the stage stayed off it.
    const openSketch = sketchRigRef.current;
    const drawn = openSketch
      ?.objectOutlines()
      .flatMap((object) => object.runs.flat());
    if (sketchSnapMarkerRef.current) {
      // Left where a finger last lifted, it would name a point gone from it.
      sketchSnapMarkerRef.current.hidden = true;
    }
    if (drawn?.length) {
      fitTargets.push(boundsStandIn(new THREE.Box3().setFromPoints(drawn)));
    }
    if (fitTargets.length === 0) {
      return;
    }
    // Fit keeps the view the user chose (`4` and the view menu give home)
    // and frames into the stage the side panels leave clear. On a touch
    // stage it fills that, short of its edges (`fitFill`).
    const canvas = context.renderer.domElement;
    const fill = fitFill(canvas);
    const heldUp = context.camera.up;
    const pose = computeFitPose(
      context.camera,
      fitTargets,
      context.viewDirection(),
      fill.margin,
      measureFitFrame(canvas),
      // A sketch on a face stands rolled so its text reads: it stays so.
      openSketch && heldUp.z !== 1 ? { ...fill, up: heldUp.clone() } : fill
    );
    noteFit(stageCameraRef, canvas);
    context.startCameraTween(
      pose,
      () => {
        if (context.projection === 'orthographic') {
          context.syncOrthographic(true);
        }
      },
      { ease: viewJumpEase }
    );
  }, [fitSignal]);

  useEffect(() => {
    if (finishSketchCurveSignal > 0) finishSketchCurveRef.current?.();
  }, [finishSketchCurveSignal]);

  // Bring an independently added body into view when needed. Changes to an
  // existing body must leave the camera alone, even if the result extends
  // outside the canvas. The user can explicitly Fit when they want to reframe.
  useEffect(() => {
    const context = contextRef.current;
    if (
      !context ||
      !autoFrame ||
      !context.hasFitCamera ||
      moveDragActiveRef.current ||
      edgeDragActiveRef.current ||
      offsetDragActiveRef.current ||
      cylinderRadiusDragActiveRef.current
    ) {
      return;
    }
    const reached = new THREE.Box3();
    for (const bodyId of createdBodiesToFrame(
      autoFrame.before,
      autoFrame.after,
      autoFrame.features
    )) {
      const object = context.objectsByBodyId.get(bodyId);
      if (object?.visible) reached.expandByObject(object);
    }
    if (
      reached.isEmpty() ||
      boxFullyInView(reached, context.activeCamera, AUTO_FRAME_MARGIN_NDC)
    ) {
      return;
    }
    const pose = computeFitPose(
      context.camera,
      context.bodyGroup.children.filter((child) => child.visible),
      context.camera.position.clone().sub(context.controls.target),
      // The whole canvas, like the trigger above: framing into the clear
      // stage here moved the camera on commits whose result was already in
      // view, because the clear stage changes with whatever card is open.
      AUTO_FRAME_MARGIN_NDC
    );
    // What a turned screen had shown is no longer the view.
    stageCameraRef.current = { ...stageCameraRef.current, resized: null };
    context.startCameraTween(
      pose,
      () => {
        if (context.projection === 'orthographic') {
          context.syncOrthographic(true);
        }
      },
      { ease: viewJumpEase }
    );
  }, [autoFrame]);

  // A creation preview sized by a typed value keeps to the clear stage: a
  // box typed 100 wide ran under the instrument rail and the docked panel,
  // its chips piled at the lane's edge. Only the bodies the command is
  // creating are measured and framed, only when they have left the stage
  // (the canvas less the panels, the rails and the bottom lane), and only on
  // a typed value: a drag stays under the hand that makes it, and an edit of
  // an existing body never moves the camera. The view keeps its direction.
  useEffect(() => {
    const context = contextRef.current;
    if (!creationFrame || creationFrame === 'cancelled') {
      // Cancelled, what was framed has gone, and the model stood small in a
      // view made for a row of copies. A view the user has moved since stays.
      const back = creationReturnRef.current;
      creationReturnRef.current = null;
      if (
        !context ||
        !creationFrame ||
        !back ||
        takenSince(back.at, cameraUse(context))
      )
        return;
      stageCameraRef.current = { ...stageCameraRef.current, held: null };
      glideToView(context, back.view, back.projection);
      return;
    }
    if (!context || !context.hasFitCamera) {
      return;
    }
    // Two frames: the preview's meshes and the panels' layout are in place.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (
          commandDragRef.current ||
          moveDragActiveRef.current ||
          edgeDragActiveRef.current ||
          offsetDragActiveRef.current ||
          cylinderRadiusDragActiveRef.current
        ) {
          return;
        }
        const createdIds = createdBodiesToFrame(
          creationFrame.before,
          creationFrame.after,
          creationFrame.features,
          creationFrame.startsPattern
        );
        const created = createdIds.flatMap((bodyId) => {
          const object = context.objectsByBodyId.get(bodyId);
          return object?.visible ? [object] : [];
        });
        const reached = new THREE.Box3();
        for (const object of created) reached.expandByObject(object);
        if (reached.isEmpty()) {
          return;
        }
        const stage = measureCreationFrame(context.renderer.domElement);
        const camera = context.activeCamera;
        camera.updateMatrixWorld();
        const corners = Array.from({ length: 8 }, (_, index) =>
          new THREE.Vector3(
            index & 1 ? reached.max.x : reached.min.x,
            index & 2 ? reached.max.y : reached.min.y,
            index & 4 ? reached.max.z : reached.min.z
          ).project(camera)
        );
        if (cornersWithinFrame(corners, stage)) {
          return;
        }
        const pose = computeFitPose(
          context.camera,
          created,
          context.viewDirection(),
          CREATION_FRAME_MARGIN,
          stage
        );
        const before = creationReturnRef.current;
        if (!before || takenSince(before.at, cameraUse(context))) {
          creationReturnRef.current = {
            view: context.captureView(),
            projection: context.projection,
            at: performance.now()
          };
        }
        // From here the view is of what is being made. The keypad it was
        // typed on goes at once: the view from before it is not given back,
        // a box typed wider ran off both sides of that, but the box is
        // fitted again in the room the keypad leaves.
        stageCameraRef.current = {
          ...stageCameraRef.current,
          held: { view: null, at: performance.now(), bodies: createdIds },
          resized: null
        };
        // The same glide a fit makes; reduced motion lands it at once.
        context.startCameraTween(
          pose,
          () => {
            if (context.projection === 'orthographic') {
              context.syncOrthographic(true);
            }
          },
          { ease: viewJumpEase }
        );
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [creationFrame]);

  // Something opened over the stage: keep the model where it can be seen.
  // A request made with nothing to frame (a phone's modeling guide rising
  // over an empty project) is kept, and honoured once when the first bodies
  // arrive: the box the guide then asks to be tapped stood under it.
  // Requests made before this viewer mounted (another project's) are not
  // its own to replay. One withdrawn before it ran (its sheet closed, or
  // stopped standing over the stage) is no longer listed and never runs.
  const handledClearStageRef = useRef(latestClearStageId(clearStageRequests));
  // When this viewer mounted: room asked back for a sheet that stood before
  // then was never taken here.
  const mountedAtRef = useRef(Infinity);
  useEffect(() => {
    mountedAtRef.current = performance.now();
  }, []);
  useEffect(() => {
    const context = contextRef.current;
    if (
      !context ||
      // The sketch's planes are framed with no part to have been fitted.
      !(context.hasFitCamera || framePlanesRef.current) ||
      !pendingClearStage(clearStageRequests, handledClearStageRef.current)
    ) {
      return;
    }
    const latest = latestClearStageId(clearStageRequests);
    // Two frames: whatever opened, and any preview it brought, are laid out.
    // Marked handled only once they have run: a body change in between
    // cancels them, and the request must still be there for the next run.
    let frame = 0;
    const run = () => {
      // Read again as each frame runs: one taken back since (its sheet
      // turned upright or closed) is marked at once, before the list
      // without it renders and this effect is cleaned up (review of #2712).
      const pending = pendingClearStage(
        clearStageRequests,
        handledClearStageRef.current
      );
      if (!pending) return;
      // Another project's sheet (`mountedAtRef`).
      if (pending.giveBack && pending.since < mountedAtRef.current) {
        handledClearStageRef.current = latest;
        return;
      }
      // A hand on a handle, a footprint or the camera itself (an orbit or
      // a pan held while the guide expands) owns the camera: the request
      // waits for it to let go, looked at again each frame, so a release
      // that changes nothing still brings it (preview check on #1969). So
      // does a glide under way, which it never cuts short. The user taking
      // the camera at or after the moment it was wanted (a wheel, a
      // trackpad, an orbit while the sheet rose), or asking for a view of
      // their own (Fit), drops it: the view they chose is the one they
      // meant to see (review of #2712).
      const verdict = autoCameraMove(
        {
          inputHeld:
            context.cameraGestureHeld() ||
            commandDragRef.current !== null ||
            moveDragActiveRef.current ||
            edgeDragActiveRef.current ||
            offsetDragActiveRef.current ||
            cylinderRadiusDragActiveRef.current ||
            footprintDragActiveRef.current,
          tweenActive: context.cameraTweenActive(),
          cameraRequestedAt: context.cameraRequestedAt,
          cameraInputAt: context.cameraInputAt()
        },
        pending.since
      );
      if (verdict === 'wait') {
        frame = requestAnimationFrame(run);
        return;
      }
      // Room given back still looks once at a model the turn left off the
      // screen altogether, whoever placed the camera (below).
      if (verdict === 'drop' && !pending.giveBack && !pending.rescue) {
        handledClearStageRef.current = latest;
        return;
      }
      let targets = [
        ...context.bodyGroup.children,
        ...(parameterPreviewController.current?.group.children ?? [])
      ].filter((child) => child.visible);
      // Whether they are a body still being made, in its value chips.
      let making = false;
      // Whether this fit is one the sheet standing is owed again.
      let fitOwed = false;
      const reached = visibleBox(targets);
      // In a sketch the drawing is what must stay in view. It may lie beside
      // the bodies, and a project's first sketch has none.
      const sketch = sketchModeRef.current;
      if (sketch?.frame?.kind === 'content' && sketch.frame.points.length > 0) {
        const drawing = new THREE.Points(
          new THREE.BufferGeometry().setFromPoints(
            sketch.frame.points.map(({ x, y, z }) => new THREE.Vector3(x, y, z))
          )
        );
        targets.push(drawing);
        reached.expandByObject(drawing);
      }
      // Nothing to frame yet: still owed, looked at again as bodies arrive.
      // But a sketch's planes, the only thing there to tap, are.
      const planes = framePlanesRef.current;
      if (planes && pending.giveBack) {
        // Drawn smaller for the sheet now pulled down off them.
        planePickerRigRef.current?.setSize(1);
        context.requestRender();
      }
      if (reached.isEmpty()) {
        if (planes) {
          handledClearStageRef.current = latest;
          if (pending.giveBack) giveStageViewBack(context, stageCameraRef);
          else if (verdict !== 'drop') planes();
        }
        return;
      }
      handledClearStageRef.current = latest;
      const { held, fit, resized } = stageCameraRef.current;
      const canvas = context.renderer.domElement;
      const corners = projectedCorners(reached, context.activeCamera);
      const compact = canvas.closest('.app-shell[data-shell="compact"]');
      const { width, height } = canvas.getBoundingClientRect();
      const use = cameraUse(context);
      // A model the change left wholly off the screen is brought back
      // whoever placed the camera: no view anyone chose shows none of it. A
      // zoom that still shows part of it stands.
      const lost = cornersOffCanvas(corners);
      if (pending.giveBack) {
        // What rose over the stage has gone: the view from before it, if the
        // camera moved for it and is still as that left it.
        stageCameraRef.current = { ...stageCameraRef.current, held: null };
        const back = givenBack(
          held,
          {
            since: pending.since,
            width,
            height,
            model: boxKey(visibleBox(context.bodyGroup.children)),
            framed: (view) => {
              const camera = context.camera.clone();
              camera.position.set(...view.position);
              if (view.up) camera.up.set(...view.up);
              camera.lookAt(...view.target);
              return cornersClearOfStage(
                canvas,
                projectedCorners(reached, camera)
              );
            },
            lost,
            sketching: sketch !== null
          },
          use
        );
        if (back === 'view' && held?.view) {
          // As it was before the sheet, a fit or not.
          stageCameraRef.current = { ...CLEAR_STAGE_CAMERA, fit: held.fit };
          glideToView(context, held.view, held.projection);
          return;
        }
        if (back === null) return;
        const owed = stillOwed(held, pending.since, use);
        const made = (owed?.view === null ? (owed.bodies ?? []) : []).flatMap(
          (bodyId) => {
            const object = context.objectsByBodyId.get(bodyId);
            return object?.visible ? [object] : [];
          }
        );
        if (made.length > 0) {
          targets = made;
          making = true;
        }
      } else {
        let turned = pending.rescue === true;
        if (verdict === 'drop') {
          // The user's view stands. `rescue`: Fit pressed beside a phone's
          // side sheet framed the model left of the middle, off the narrow
          // stage once turned upright.
          if (!turned || !lost) return;
        } else {
          // Turned, or its window resized, a view nobody has touched since it
          // was fitted is fitted again; the one that filled an upright phone
          // stood in the middle fifth of it held landscape.
          const refit =
            compact !== null &&
            fitStands(fit, use) &&
            !sameCanvas(fit, { width, height });
          // In plain view, beside the guide's card or above it, it stays.
          if (!refit && cornersClearOfStage(canvas, corners)) {
            planes?.();
            return;
          }
          // Zoomed in on a part of it, the user is looking there: a sheet
          // opened over the stage must not back the camera out of it.
          const whole =
            resized && !takenSince(resized.at, use)
              ? resized.whole
              : cornersWithinFrame(corners, WHOLE_CANVAS);
          if (compact && !refit && !whole && !(turned && lost)) return;
          turned ||= refit;
        }
        if (turned) {
          stageCameraRef.current = {
            ...stageCameraRef.current,
            held: heldThroughTurn(
              held,
              {
                at: performance.now(),
                sheetStands: compactSheetStands(canvas)
              },
              use
            )
          };
          fitOwed = stageCameraRef.current.held?.view === null;
        } else {
          holdStageView(context, stageCameraRef);
        }
      }
      const stage = measureClearStageRequestFrame(canvas, { chips: making });
      if (!stage) return;
      const fill = fitFill(canvas);
      const pose = computeFitPose(
        context.camera,
        targets,
        context.viewDirection(),
        fill.margin,
        stage,
        { ...fill, ...(compact ? heldRoll(context.camera) : {}) }
      );
      noteFit(stageCameraRef, canvas);
      context.startCameraTween(
        pose,
        () => {
          if (context.projection === 'orthographic') {
            context.syncOrthographic(true);
          }
          // Unless the prompt went as this ran, its planes with it.
          if (planes && !pending.giveBack) framePlanesRef.current?.(fitOwed);
        },
        { ease: viewJumpEase }
      );
    };
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(run);
    });
    return () => cancelAnimationFrame(frame);
    // An opening fit that waited for a hand settles after the bodies that
    // brought it: until then this request found no fitted camera.
  }, [clearStageRequests, bodies, openingFitSettled]);
  // View requests keep the current zoom and glide the camera to the axis —
  // named standard views and the cube's corner diagonals alike.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !viewRequest) {
      return;
    }
    // Read before the request itself counts as the camera being asked for.
    const wasFit = fitStands(stageCameraRef.current.fit, cameraUse(context));
    startRequestedView(
      context,
      viewRequest,
      handledViewRequestRef,
      sketchModeRef.current
        ? undefined
        : (view, direction) =>
            stageNamedView(context, stageCameraRef, view, direction, wasFit)
    );
  }, [viewRequest]);

  // A normal-to-face request uses the exact surface normal for orientation
  // and the selected face's display triangles for the target and framing.
  // The surface's own centre is only a fallback: it is the parametric
  // reference point, which on a cylinder-top disc sits on the rim. Body
  // vertices are already world-space projections, but for an assembly's
  // pose: the face is looked at where it is drawn, on the part picked.
  useEffect(() => {
    const context = contextRef.current;
    if (!context || !normalToFaceRequest) {
      return;
    }
    const handled = handledNormalToFaceRef.current;
    if (
      handled?.context === context &&
      handled.nonce === normalToFaceRequest.nonce
    ) {
      return;
    }
    // Stamped as it is asked for, not when its glide starts: one that
    // waits for its face's geometry drops a clearance wanted before it was
    // asked for, never one wanted while it waited (review of #2712).
    const stamped = stampedNormalToFaceRef.current;
    if (
      stamped?.context !== context ||
      stamped.nonce !== normalToFaceRequest.nonce
    ) {
      stampedNormalToFaceRef.current = {
        context,
        nonce: normalToFaceRequest.nonce
      };
      noteCameraRequest(context, normalToFaceRequest.requestedAt);
    }
    const body = bodies.find(
      (candidate) => candidate.bodyId === normalToFaceRequest.bodyId
    );
    const face = body?.topology?.faces.find(
      (candidate) => candidate.topologyId === normalToFaceRequest.topologyId
    );
    const geometry = face?.geometry;
    if (
      !body ||
      !face ||
      geometry?.surfaceType !== 'plane' ||
      !geometry.normal
    ) {
      return;
    }

    const points: THREE.Vector3[] = [];
    const firstIndex = face.triangleStart * 3;
    const endIndex = (face.triangleStart + face.triangleCount) * 3;
    for (let corner = firstIndex; corner < endIndex; corner += 1) {
      const vertexIndex = body.mesh.indices[corner];
      if (vertexIndex === undefined) {
        return;
      }
      points.push(
        new THREE.Vector3().fromArray(body.mesh.vertices, vertexIndex * 3)
      );
    }
    const center =
      faceTrianglesCentroid(points) ??
      new THREE.Vector3(
        geometry.center.x,
        geometry.center.y,
        geometry.center.z
      );
    const normal = new THREE.Vector3(
      geometry.normal.x,
      geometry.normal.y,
      geometry.normal.z
    );
    const drawnAt = assemblyViewportRef.current?.poseOf(
      shownCopies.get(body.bodyId) ?? body.bodyId
    );
    if (drawnAt) {
      const placed = new THREE.Matrix4().fromArray(drawnAt);
      for (const point of [...points, center]) point.applyMatrix4(placed);
      normal.transformDirection(placed);
    }
    const pose = computeNormalToFacePose(
      context.camera,
      points,
      center,
      normal
    );
    if (!pose) {
      return;
    }
    handledNormalToFaceRef.current = {
      context,
      nonce: normalToFaceRequest.nonce
    };
    context.startCameraTween(
      pose,
      () => {
        if (context.projection === 'orthographic') {
          context.syncOrthographic(true);
        }
      },
      { ease: viewJumpEase }
    );
  }, [bodies, normalToFaceRequest, shownCopies]);

  return (
    <div className="viewer-host" ref={hostRef}>
      {sketchSnapRefusal && (
        <div className="sketch-snap-refusal" role="status">
          {sketchSnapRefusal}
        </div>
      )}
    </div>
  );
}
