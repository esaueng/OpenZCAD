import { listFeaturesInOrder } from '@openzcad/document-core';
import type { ProjectDocument, UnitSystem } from '@openzcad/shared';
import type {
  SectionViewSettings,
  ViewportCameraState
} from '@openzcad/viewport';
import {
  scaledCameraPose,
  scaledSectionView,
  storedUnitFactor
} from './storedUnitView';

/**
 * L03 save-state preview: while a saved version is on screen in place of the
 * project, the workspace is a reading view of that version. Editing is
 * refused (App's `projectEditDisabledReason`), and so is everything that
 * would read the project instead of the version on screen without saying
 * so: model exports (#2366) and Measure (#2364). What the viewport draws is
 * sized by the version's own stored units, and nothing pinned to the
 * project's geometry is drawn over it (#2365).
 *
 * #2422 makes that one gate rather than a check per path:
 * - every output of the project is refused by `previewLiveOutputRefusal`;
 * - the project's view is held, not written (`useProjectView`'s `suspend`);
 * - a readout takes the stored unit of the document its geometry is from
 *   (`viewportStoredUnits`, and the Inspector's own documents);
 * - the viewport's overlays come from `viewportOverlayDocument`;
 * - a preview still building ends when `savePreviewContextKey` changes.
 *
 * #2431 adds what the camera and the model panels make of it:
 * - the camera follows the viewport's stored unit (`previewCameraPose`), so
 *   a version in another unit opens on the same place, not 25.4 times off;
 * - Objects and History keep listing the project, and mark what the version
 *   on screen does not have (`previewedVersionContents`).
 */

/**
 * Why a model export is refused while a saved version is previewed. The
 * exports read the project, so a file written now would silently hold a
 * model other than the one on screen. Branch makes the version a project of
 * its own, which exports it.
 */
export const SAVE_PREVIEW_EXPORT_REASON =
  'A saved version is open for preview. Close it to export the project, or branch it to export that version.';

/**
 * Why Measure does not open while a saved version is previewed. Its picks,
 * readings and kept results belong to the project, so it would measure the
 * model the preview hides; opening it used to close the preview silently.
 */
export const SAVE_PREVIEW_MEASURE_REASON =
  'A saved version is open for preview. Close it to measure the project, or branch it to measure that version.';

/**
 * Why a link without history is not made or updated while a saved version
 * is previewed. It freezes the project's model, not the version on screen.
 */
export const SAVE_PREVIEW_SHARE_REASON =
  'A saved version is open for preview. Close it to share the project, or branch it to share that version.';

/**
 * Why the project is not saved to the account while a saved version is
 * previewed: the upload is the project's copy, not the version on screen.
 */
export const SAVE_PREVIEW_ACCOUNT_REASON =
  'A saved version is open for preview. Close it to save the project to your account, or branch it to save that version.';

/**
 * Why a named view is not saved, renamed or deleted while a saved version
 * is previewed: the list is the project's, and the camera on screen frames
 * the version, in its stored unit.
 */
export const SAVE_PREVIEW_VIEW_REASON =
  'A saved version is open for preview. Close it to change the project’s saved views.';

/**
 * The central preview gate (#2422). Every action that hands the project's
 * model, or a view of it, to somewhere that outlives the preview is named
 * here with the refusal it gets while a saved version is on screen. Each
 * is refused through `previewLiveOutputRefusal`, never by a check of its
 * own, so a new output is covered by adding its name (and the coverage
 * test fails until the name is routed).
 *
 * Not listed, because they read the version on screen or do not read the
 * model at all: the PNG of the view and the section DXF (drawn from the
 * viewport, which shows the version), and the complete `.openzcad` backup
 * (labeled as the whole project with every save point).
 */
export const PREVIEW_LIVE_OUTPUTS = {
  'export-step': SAVE_PREVIEW_EXPORT_REASON,
  'export-iges': SAVE_PREVIEW_EXPORT_REASON,
  'export-mesh': SAVE_PREVIEW_EXPORT_REASON,
  'open-in-slicer': SAVE_PREVIEW_EXPORT_REASON,
  'export-cnc-layout': SAVE_PREVIEW_EXPORT_REASON,
  'export-face-dxf': SAVE_PREVIEW_EXPORT_REASON,
  'export-sketch': SAVE_PREVIEW_EXPORT_REASON,
  'export-flat-pattern': SAVE_PREVIEW_EXPORT_REASON,
  'check-printability': SAVE_PREVIEW_EXPORT_REASON,
  'share-link': SAVE_PREVIEW_SHARE_REASON,
  'share-frozen-model': SAVE_PREVIEW_SHARE_REASON,
  'share-invite': SAVE_PREVIEW_SHARE_REASON,
  'save-to-account': SAVE_PREVIEW_ACCOUNT_REASON,
  'saved-views': SAVE_PREVIEW_VIEW_REASON
} as const;

export type PreviewLiveOutput = keyof typeof PREVIEW_LIVE_OUTPUTS;

/**
 * The one predicate of the gate: why `output` is refused now, or null when
 * no saved version is previewed.
 */
export function previewLiveOutputRefusal(
  previewing: boolean,
  output: PreviewLiveOutput
): string | null {
  return previewing ? PREVIEW_LIVE_OUTPUTS[output] : null;
}

/**
 * #2424: why a saved version does not open for preview now. An open sketch
 * would stay live over a read-only version, its tools and their guidance
 * naming edits the preview refuses; an edit whose Done is still landing
 * would be withdrawn by the preview's quiet close. Null when it may open.
 */
export function savePreviewBlockedReason(state: {
  sketching: boolean;
  editLanding: boolean;
}): string | null {
  if (state.sketching) return SAVE_PREVIEW_SKETCH_REASON;
  if (state.editLanding) return SAVE_PREVIEW_EDIT_LANDING_REASON;
  return null;
}

export const SAVE_PREVIEW_SKETCH_REASON =
  'Finish the sketch before previewing a saved version.';

export const SAVE_PREVIEW_EDIT_LANDING_REASON =
  'A change is still being applied · preview the version once it lands.';

/**
 * What a preview still building was asked over. Anything that leaves that
 * place (another workspace, a tool, a sketch, an edit or Measure opened,
 * the Revisions panel closed or moved, another project) ends the request.
 * It is compared when the build lands, so no path has to remember to
 * cancel a pending preview.
 */
export function savePreviewContextKey(context: {
  projectId: string | null;
  workspaceMode: string | null;
  /** Where the Revisions panel is shown, however the layout says it. */
  revisions: unknown;
  tool: string | null;
  sketching: boolean;
  editing: boolean;
  measuring: boolean;
}): string {
  return JSON.stringify([
    context.projectId,
    context.workspaceMode,
    context.revisions,
    context.tool,
    context.sketching,
    context.editing,
    context.measuring
  ]);
}

/**
 * The document the viewport's overlays are read from: the previewed
 * version's own sketches (with what consumes them), reference images and
 * datums, else the project's. The project's later ones are not drawn over
 * a version that does not have them.
 */
export function viewportOverlayDocument<T>(
  live: T,
  preview: { document: T } | null
): T {
  return preview ? preview.document : live;
}

/**
 * The stored unit the viewport draws in: the previewed version's, whose
 * coordinates are what is on screen, else the project's. A version saved
 * before a unit conversion holds its lengths in the old unit.
 */
export function viewportStoredUnits(
  liveUnits: UnitSystem,
  preview: { document: { units: UnitSystem } } | null
): UnitSystem {
  return preview ? preview.document.units : liveUnits;
}

/**
 * #2431: the pose that frames, in the viewport's stored unit now, what the
 * camera on screen framed in `shownUnits`: a version saved before a unit
 * conversion is drawn in its old unit, and a camera left in the project's
 * opened on it 25.4 times too close (or too far). Null when the camera
 * needs no move: it is already in that unit, or there is none yet (the
 * viewer then frames what it is given).
 */
export function previewCameraPose(
  camera: ViewportCameraState | null,
  shownUnits: UnitSystem,
  viewportUnits: UnitSystem
): ViewportCameraState | null {
  if (!camera || shownUnits === viewportUnits) return null;
  return scaledCameraPose(camera, storedUnitFactor(shownUnits, viewportUnits));
}

/**
 * #2431: the move for the camera as a version opens for preview. Only the
 * project's own pose, still the one on screen, is in the project's unit and
 * moves into the version's. When the project had none (nothing framed yet),
 * the viewer frames the version as it arrives, in the version's unit
 * already, and its pose stays as it is.
 */
export function previewOpeningCameraPose(state: {
  camera: ViewportCameraState | null;
  /** The project's pose when its view was held for the preview. */
  projectPose: ViewportCameraState | null;
  projectUnits: UnitSystem;
  viewportUnits: UnitSystem;
}): ViewportCameraState | null {
  const { camera, projectPose } = state;
  if (!camera || !projectPose || !samePose(camera, projectPose)) return null;
  return previewCameraPose(camera, state.projectUnits, state.viewportUnits);
}

function samePose(a: ViewportCameraState, b: ViewportCameraState): boolean {
  return (
    a.position.every((value, axis) => value === b.position[axis]) &&
    a.target.every((value, axis) => value === b.target[axis])
  );
}

/**
 * #2431: what the previewed version has, by the ids the model panels key
 * their rows by. Objects and History list the project while a version is on
 * screen (their actions are the project's, and refused meanwhile), so a row
 * the version does not have says so rather than reading as part of it.
 */
export interface PreviewedVersionContents {
  readonly featureIds: ReadonlySet<string>;
  readonly bodyIds: ReadonlySet<string>;
  readonly imageIds: ReadonlySet<string>;
}

export function previewedVersionContents(
  version: ProjectDocument
): PreviewedVersionContents {
  return {
    featureIds: new Set(
      listFeaturesInOrder(version).map((feature) => feature.featureId)
    ),
    bodyIds: new Set(Object.keys(version.derived.bodyRepresentations)),
    imageIds: new Set(
      (version.referenceImages?.images ?? []).map((image) => image.imageId)
    )
  };
}

/** A row's tag, and its longer wording, for what the version lacks. */
export const SAVE_PREVIEW_LIVE_ONLY_TAG = 'not in version';
export const SAVE_PREVIEW_LIVE_ONLY_NOTE =
  'Not in the version being previewed: added to the project since.';

/**
 * The note heading a panel that lists the project over a previewed version,
 * with how many of its rows the version does not have; null when nothing is
 * previewed.
 */
export function previewedVersionPanelNote(
  contents: PreviewedVersionContents | null | undefined,
  liveOnlyCount: number,
  noun: { one: string; many: string }
): string | null {
  if (!contents) return null;
  const listed = 'Listing the project, not the previewed version';
  return liveOnlyCount === 0
    ? `${listed}.`
    : `${listed} · ${liveOnlyCount} ${liveOnlyCount === 1 ? noun.one : noun.many} not in it`;
}

/**
 * The measurement pins drawn over the viewport: none over a previewed
 * version. Every kept result was taken on the project's geometry, so over a
 * version's geometry its targets and positions are unresolved.
 */
export function viewportMeasurementAnnotations<T>(
  annotations: T[],
  previewing: boolean
): T[] {
  return previewing ? NO_ANNOTATIONS : annotations;
}

// One empty list, so the viewer's memo of the pins holds across renders.
const NO_ANNOTATIONS: never[] = [];

/**
 * A section cut as the viewport draws it: the project keeps its cut in its
 * own stored unit, and a previewed version saved in another unit is cut at
 * the same physical place (#2365).
 */
export function viewportSectionView(
  section: SectionViewSettings,
  projectUnits: UnitSystem,
  viewportUnits: UnitSystem
): SectionViewSettings {
  return projectUnits === viewportUnits
    ? section
    : scaledSectionView(section, storedUnitFactor(projectUnits, viewportUnits));
}

/**
 * A section cut set over the viewport, as the project keeps it: moved over
 * a previewed version, the cut stays at that physical place once the
 * preview closes rather than keeping the version's number in the project's
 * unit.
 */
export function projectSectionView(
  section: SectionViewSettings,
  projectUnits: UnitSystem,
  viewportUnits: UnitSystem
): SectionViewSettings {
  return projectUnits === viewportUnits
    ? section
    : scaledSectionView(section, storedUnitFactor(viewportUnits, projectUnits));
}
