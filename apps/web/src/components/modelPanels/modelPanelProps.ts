/**
 * L15: what a non-assistant patch brings to the app's apply path: its undo
 * label, the edit-permission action, its status wording, and the document
 * version it was written against (a moved document refuses it). Supplied by
 * the lazily loaded caller, so none of it sits in the entry bundle.
 */
export interface PatchSource {
  label: string;
  action: string;
  checking: string;
  moved: string;
  baseVersion: number;
  /**
   * #2141: told the exact refusal (the status line's own words) when the
   * check refuses the patch, so a dialog over the status bar can show it.
   */
  refused?(reason: string): void;
}
import type { LocalHistoryAppend } from '../../lib/localHistoryAppend';
import type { BlockedFailure } from '../../lib/featureRepair';
import type { ReactNode } from 'react';
import type {
  BodyId,
  DerivedBodyRepresentation,
  FeatureId,
  FeatureNode,
  ParameterKind,
  ParameterNode,
  ParamValue,
  ProjectCheckpoint,
  ProjectDocument,
  UnitSystem
} from '@openzcad/shared';
import type { DiagnosticRow } from '../../lib/diagnosticsRows';
import type { IncomingJob } from '../../lib/importProgress';
import type { AnyCommand } from '@openzcad/command-system';
import type { HistoryRowActions } from '../HistoryTimeline';
import type { ObjectFolderActions } from './ObjectsPanel';
import type { BodyAppearancePreview } from '../ModelViewer';
import type { BodyAppearancePatch } from './BodyAppearanceEditor';
import type { PrintClearanceState } from '../PrintClearanceRow';
import type { ConfigurationTableProps } from '../ConfigurationTable';
import type { PreviewedVersionContents } from '../../lib/saveStatePreview';

/**
 * Everything the five model panels read from the open document and the
 * workspace, and every action they offer. Each panel picks what it needs.
 */
/** A refused, uncommitted operation, as History's transient last row. */
export interface PendingHistoryStep {
  title: string;
  message: string;
  /** A failed edit the selection left: the row brings it back. */
  onReopen?: () => void;
}

export interface ModelPanelSource {
  parameters: ParameterNode[];
  parameterValues: Record<string, number>;
  features: FeatureNode[];
  localAppend?: LocalHistoryAppend | null;
  representations: Record<string, DerivedBodyRepresentation>;
  /**
   * U11: the bodies Objects lists in place of `representations` while a
   * command picks from another model than the one committed (a Boolean's
   * edit lists the inputs it consumed); absent, Objects lists those.
   */
  objectRepresentations?: Record<string, DerivedBodyRepresentation>;
  /**
   * U11: Objects rows that offer only the pick (no colour, rename, isolate,
   * hide or drag): bodies a running command lists that the frame on screen
   * does not have live.
   */
  pickOnlyBodyIds?: ReadonlySet<string>;
  /**
   * #2431: what the saved version on screen has, while one is previewed.
   * Objects and History still list the project; a row the version lacks is
   * marked as not in it. Absent or null when nothing is previewed.
   */
  previewedVersion?: PreviewedVersionContents | null;
  failedFeatureIds?: ReadonlySet<FeatureId>;
  /**
   * Failed steps whose missing or stale pick an earlier failure on the same
   * body explains (`blockedFailures`), each with that failure. Session-only.
   */
  blockedFailures?: ReadonlyMap<FeatureId, BlockedFailure>;
  relatedFeatureIds?: ReadonlySet<FeatureId> | null;
  geometryPending?: boolean;
  /**
   * Whether to say so: `geometryPending` held long enough to be worth
   * announcing. Stale-state guards read `geometryPending` itself, so a brief
   * gap neither flashes "preparing" nor shows a failure that is not one.
   * Defaults to `geometryPending`.
   */
  geometryPendingShown?: boolean;
  /**
   * The pending analysis is only an uncommitted live preview's (a face
   * offset held or under validation). History rows cannot change before it
   * commits, so they show no "preparing" glyph for it (#1598); Objects still
   * says its details are incomplete.
   */
  previewPending?: boolean;
  /**
   * A file on its way into the project (lib/importProgress incomingJob):
   * an empty Objects or History list says it is coming rather than inviting
   * a first step the user has already taken.
   */
  incoming?: IncomingJob | null;
  selectedFeatureNodeId: string | null;
  selectedSketchProfileId: string | null;
  selectedBodyIds: string[];
  hiddenBodyIds: ReadonlySet<string>;
  /** Sketches currently hidden — consumed by default, or by the eye toggle. */
  hiddenSketchIds: ReadonlySet<string>;
  /**
   * The open document, for its R01 datum plane rows (source and dependents).
   * Absent, Items lists no planes.
   */
  document?: ProjectDocument;
  /** Datum planes hidden by their eye toggle: view state, as sketches' is. */
  hiddenDatumIds?: ReadonlySet<string>;
  onHiddenDatumIdsChange?(hidden: ReadonlySet<string>): void;
  /** I05 reference images hidden by their eye toggle: view state too. */
  hiddenReferenceImageIds?: ReadonlySet<string>;
  onHiddenReferenceImageIdsChange?(hidden: ReadonlySet<string>): void;
  /** The reference image whose card is open, drawn selected. */
  selectedReferenceImageId?: string | null;
  /** Opens a reference image's card. */
  onSelectReferenceImage?(imageId: string): void;
  /**
   * D07: runs a PMI command behind the edit guard (the workspace's own
   * command runner); absent, Objects lists no PMI.
   */
  onPmiCommand?(command: AnyCommand): boolean;
  warnings: DiagnosticRow[];
  historyDetails?: ReactNode;
  /**
   * The operation on the model that the kernel just refused, shown as a
   * transient last row in History so a failed step is not silently missing
   * from the list. Never a feature: it goes when the operation re-arms or
   * ends.
   */
  pendingHistoryStep?: PendingHistoryStep | null;
  /** The existing feature a running command edits (`editedFeatureIdFor`). */
  editingHistoryFeatureId?: string | null;
  checkpoints: ProjectCheckpoint[];
  projectId?: string;
  /** The open document's version, to mark the save point it sits on. */
  documentVersion: number;
  /**
   * Checkpoints whose model can actually be opened, from this device or the
   * account. The rest are listed as history without an action.
   */
  restorableCheckpointIds: ReadonlySet<string>;
  /** L03: the checkpoints the account holds a copy of (the sync column). */
  accountCheckpointIds?: ReadonlySet<string>;
  /** The signed-in account, so its own saves read "You". */
  currentUserId?: string | null;
  onSelectFeature(nodeId: string): void;
  onSelectBody(bodyId: string, additive: boolean): void;
  onToggleBodyVisibility(bodyId: string): void;
  /** Isolate a live result body, or restore its prior visibility. */
  onIsolateBody?(bodyId: string): void;
  isolatedBodyId?: string | null;
  /** Renames a body in place from Objects (ZC-127): one undoable step. */
  onRenameBody?(bodyId: BodyId, name: string): void;
  bodyAppearancePreview?: BodyAppearancePreview | null;
  onPreviewBodyAppearance?(preview: BodyAppearancePreview | null): void;
  /** Absent when model edits are unavailable; swatches still show the colors. */
  onCommitBodyAppearance?(bodyId: BodyId, patch: BodyAppearancePatch): void;
  /** Objects folders (ZC-128); absent, folders list but cannot be edited. */
  objectFolderActions?: ObjectFolderActions;
  onToggleSketchVisibility(sketchId: string): void;
  /** Opens the feature menu at a point: a right-click, or a row's ⋯ button. */
  onFeatureContextMenu(
    at: { clientX: number; clientY: number },
    feature: FeatureNode,
    row?: HistoryRowActions
  ): void;
  onToggleFeatureSuppression(feature: FeatureNode): void;
  onRollbackAfterFeature(featureId: FeatureId, name: string): void;
  onResumeHistory(): void;
  /** Renames a history feature in place, from its row's menu. */
  onRenameFeature?(featureId: FeatureId, name: string): void;
  /** Opens a sketch step for editing; a History row's double-click. */
  onEditSketch?(feature: FeatureNode): void;
  /**
   * Deletes a History multi-selection as one undoable step. Without it the
   * rows select one at a time, as before.
   */
  onDeleteFeatures?(featureIds: readonly FeatureId[]): void;
  /** The document's length unit, for the value each history row shows. */
  units: UnitSystem;
  onConfigureToggle?: (name: string, bodyIds: BodyId[]) => void;
  onPreviewParameter?(name: string, expression: string | null): void;
  onSetParameter(
    name: string,
    expression: string
  ): void | Promise<string | null>;
  /** L09: the document's print clearance, as stored and as it resolves. */
  printClearance?: PrintClearanceState;
  /** L09: sets or clears the print clearance; answers with a refusal. */
  onSetPrintClearance?(
    value: ParamValue | null
  ): string | null | Promise<string | null>;
  /**
   * F06: the variant table under the parameters, without the parameters and
   * bodies the panel already has. Absent hides it.
   */
  configurationTable?: Omit<ConfigurationTableProps, 'parameters' | 'bodies'>;
  /** A new parameter the add row refused before setting it (a taken name). */
  onParameterAddRefused?(name: string, message: string): void;
  /** F05: retypes a parameter; answers with a refusal. */
  onSetParameterQuantity?(
    name: string,
    quantity: ParameterKind | null,
    /** The row's unsaved or still-committing expression draft. */
    expression?: string
  ): void | Promise<string | null>;
  /** F05: each unitless parameter's suggested quantity, by name. */
  parameterQuantitySuggestions?: Readonly<Record<string, ParameterKind>>;
  /** Untyped parameters only ever used as a length, to label with its unit. */
  parametersInUnits?: ReadonlySet<string>;
  onViewActivityLog(): void;
  /** Saves the held refused rebuild as a reproduction; absent when none is. */
  refusalReproductionFor?:
    ((name: string, message: string) => (() => void) | undefined) | undefined;
  parameterMinimums?: Record<string, number>;
  onDeleteParameter(name: string): void;
  onRenameParameter(name: string, newName: string): string | null;
  onExposeParameter(name: string, exposed: boolean): void;
  onDescribeParameter(name: string, description: string): void;
  /** Names currently offered in Tweak, from `listExposedParameters`. */
  exposedParameterNames: ReadonlySet<string>;
  onReorderFeature(featureId: FeatureId, toIndex: number): void;
  /** An exact operation is running; History holds its reorder grips. */
  reorderBusy?: boolean;
  onRestoreCheckpoint(checkpoint: ProjectCheckpoint): void;
  onBranchCheckpoint(checkpoint: ProjectCheckpoint): void;
  /** L03: opens a save point read only in the viewport. */
  onPreviewCheckpoint?(checkpoint: ProjectCheckpoint): void;
  /** L03: compares a save point with the project now or another save. */
  onCompareCheckpoint?(checkpoint: ProjectCheckpoint): void;
  /** The save point the viewport is previewing, if any. */
  previewingCheckpointId?: string | null;
  /** L03: renames a save point; absent where the project cannot be edited. */
  onRenameCheckpoint?(checkpoint: ProjectCheckpoint, name: string): void;
}
