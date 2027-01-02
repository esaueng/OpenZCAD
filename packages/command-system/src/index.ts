import {
  assertBooleanRepickKeepsReferences,
  validateProfileOperation
} from '@openzcad/document-core';
import { importedOpeningCommand } from './imported-opening';
import {
  faceOffsetFold,
  type FaceOffsetFoldPermission
} from './face-offset-fold';
export {
  faceOffsetFold,
  faceOffsetFoldTarget,
  foldedFaceOffset,
  type FaceOffsetFold,
  type FaceOffsetFoldPermission
} from './face-offset-fold';
import {
  convertLegacySketchObject,
  releaseSketchPromotionStructure,
  type LegacySketchConversionInput,
  type SketchPromotionReleaseInput
} from './sketch-promotion';
export type { LegacySketchConversionInput } from './sketch-promotion';
export { prepareLegacySketchConversion } from './sketch-promotion';
import {
  growingHolderCommand,
  growingHolderHistories,
  recipeFromRecognizedOpening
} from './growing-holder';
import {
  growingHolderHoleCommand,
  matchGrowingHolderHoles
} from './growing-holder-holes';
export {
  createGrowingHolderHoleProposal,
  GROWING_HOLDER_HOLE_PARAMETER,
  growingHolderHoleCommand,
  growingHolderHoleControls,
  matchGrowingHolderHoles,
  type GrowingHolderHole,
  type GrowingHolderHoleCompilation,
  type GrowingHolderHoleMatch,
  type GrowingHolderHolePair
} from './growing-holder-holes';
export { importedOpeningCommand } from './imported-opening';
export {
  GROWING_HOLDER_HEIGHT_PARAMETER,
  GROWING_HOLDER_RECIPE_METADATA_KEY,
  growingHolderCommand,
  growingHolderHistories,
  growingHolderPlan,
  recipeFromRecognizedOpening,
  validateGrowingHolderRecipe,
  type GrowingHolderBridge,
  type GrowingHolderCompilation,
  type GrowingHolderHeight,
  type GrowingHolderHistory,
  type GrowingHolderPiece,
  type GrowingHolderPlan,
  type GrowingHolderRecipe,
  type OpeningAxis
} from './growing-holder';
import {
  isDrawingGeometryAnnotation,
  PIPE_THREAD_SIZES,
  isPipeThreadSize,
  standardPartGeometry,
  standardPartHasLength,
  standardPartMinimumLengthMm,
  standardPartNoun,
  standardPartIsThreaded,
  standardPartProblem,
  standardPartForHole,
  createId,
  createSketchReferenceAnnotationId,
  createSketchCompositeId,
  MAX_SKETCH_POLYGON_SIDES,
  assertDocumentHistory,
  assertDocumentTextBudget,
  resolveSketchPromotionBoundaryTokens,
  isVariableFilletLaw,
  VARIABLE_FILLET_LAWS,
  type UserId,
  deepClone,
  nowIso,
  toEntityId,
  toShaprImportId,
  type BodyId,
  type BodyNode,
  type DatumAxisDefinition,
  type DatumPlaneDefinition,
  type DatumPlaneSource,
  type DatumPointSource,
  type TopologyReferenceV5,
  isFeatureSuppressed,
  datumPlaneSources,
  datumPointSources,
  datumAxisPlaneSources,
  datumAxisPointSources,
  type EntityId,
  type FeatureId,
  holeStandardDiameterMm,
  millimetresPerUnit,
  type FeatureNode,
  type ParamValue,
  type ParameterKind,
  type DocumentHistoryEntry,
  type ProjectDocument,
  type SerializedCommand,
  toSketchConstraintId,
  type SketchId,
  type SketchObjectData,
  type SketchProfileReference,
  type UnitSystem,
  UNIT_SYSTEM_WORDS,
  describeMassDensitySelection,
  type BodyMaterialSetInput,
  isDatumPlaneRef,
  isFeatureRollbackSuppressed,
  ownEntry,
  reservedIdentifierError,
  COMMAND_FEATURE_KINDS,
  transformOperations,
  transformOperationsPhrase,
  transformStampBodyIds,
  type FeatureKind
} from '@openzcad/shared';
import {
  assertFeatureProfileProvenance,
  assertDocumentContentSchema,
  assertDocumentContentCommandSchema,
  addSketchComposite,
  type SketchCompositeAddInput,
  addSketchReferenceDimension,
  restoreSketchReferenceDimensionForReplay,
  setParameterForReplay,
  assertReferenceCommandSchema,
  assertReferenceDocumentSchema,
  assertSketchProvenance,
  deleteSketchReferenceDimension,
  setSketchReferenceLabelPosition,
  type SketchReferenceDimensionAddInput,
  type SketchReferenceDimensionDeleteInput,
  type SketchReferenceLabelPositionInput,
  archiveHistorySources,
  renameCheckpoint,
  setShareLinkSheets,
  type ImportedSourceArchiveIdentity,
  applyDocumentChanges,
  assertNoNewHistoryFork,
  booleanConsumedBodyIds,
  recordDocumentEdit,
  normalizeDocumentHistory,
  addPrimitiveFeature,
  addSketchConstraint,
  addSketchFeature,
  addSketchObjects,
  addDatumAxis,
  addDatumCsys,
  addDatumPoint,
  validateDatumCsysDefinition,
  validateCsysAlign,
  validateReferenceAlign,
  assertReferenceAlignSchema,
  validateDatumPointDefinition,
  addDatumPlane,
  addSplitFeature,
  appendRevision,
  attachDerivedState,
  booleanBodies,
  type BooleanInput,
  chamferEdges,
  createBodyFeatureIds,
  createTransformStampIds,
  transformStampsProblem,
  createFeatureOnlyIds,
  createParameterIds,
  createSketchFeatureIds,
  createSplitFeatureIds,
  type DatumAxisInput,
  type DatumCsysInput,
  type DatumPointInput,
  type DatumPlaneInput,
  deleteFeature,
  deleteParameter,
  deleteSketchConstraint,
  deleteSketchObject,
  directEditBody,
  authoredDirectEdit,
  type DirectEditInput,
  draftBody,
  type DraftInput,
  type EdgeModifierInput,
  type CustomFeatureInput,
  evaluateExpression,
  type ExtrudeInput,
  extrudeSketch,
  type FeatureDeleteInput,
  type FeatureMoveInput,
  type FeatureUpdateInput,
  filletEdges,
  customFeatureBody,
  findFeature,
  findParameterReferences,
  findSketch,
  getParameterScope,
  listParameters,
  newTypedParameterMisuse,
  parameterKindsOf,
  withParameterKinds,
  type HelicalSweepInput,
  helicalSweepProfile,
  recordedCoilRadiusReads,
  recordedCoilRadiusRefusal,
  holeBody,
  type HoleInput,
  gearBody,
  type GearInput,
  sheetMetalBody,
  type SheetMetalInput,
  standardPartBody,
  type StandardPartInput,
  threadBody,
  type ThreadInput,
  type ImportedMeshInput,
  type ImportedStepInput,
  importMeshBody,
  importShaprGuided,
  importStepBody,
  isValidParameterName,
  listFeaturesInOrder,
  listNodesByKind,
  type LoftInput,
  loftSections,
  mirrorBody,
  type MirrorInput,
  moveFeature,
  type NodeMetadataInput,
  type NodeRenameInput,
  numberedBodyName,
  numberedFeatureName,
  offsetSolidBody,
  type ParameterDeleteInput,
  type ParameterDescribeInput,
  type ParameterExposeInput,
  type ParameterRenameInput,
  type ParameterSetInput,
  type ParameterToggleInput,
  patternBody,
  validatePatternDefinition,
  validateHolePoints,
  validateHoleStandard,
  type PatternInput,
  type PrimitiveInput,
  renameNode,
  renameParameter,
  addDrawingSheet,
  updateDrawingSheet,
  deleteDrawingSheet,
  addDrawingView,
  updateDrawingView,
  deleteDrawingView,
  type DrawingSheetAddInput,
  type DrawingSheetUpdateInput,
  type DrawingSheetDeleteInput,
  type DrawingViewAddInput,
  type DrawingViewUpdateInput,
  type DrawingViewDeleteInput,
  createObjectFolder,
  renameObjectFolder,
  deleteObjectFolder,
  moveToObjectFolder,
  setPrintClearance,
  type PrintClearanceSetInput,
  setDisplayUnits,
  type DisplayUnitsSetInput,
  setBodyMaterial,
  applyUnitsConversion,
  unitsConvertLabel,
  type UnitsConvertInput,
  createConfigurations,
  deleteConfigurations,
  addConfigurationRow,
  renameConfigurationRow,
  deleteConfigurationRow,
  addConfigurationColumn,
  deleteConfigurationColumn,
  setConfigurationCell,
  activateConfiguration,
  type ConfigurationCreateInput,
  type ConfigurationRowAddInput,
  type ConfigurationRowRenameInput,
  type ConfigurationRowDeleteInput,
  type ConfigurationColumnAddInput,
  type ConfigurationColumnDeleteInput,
  type ConfigurationCellSetInput,
  type ConfigurationActivateInput,
  addAssemblyComponents,
  updateAssemblyComponent,
  deleteAssemblyComponent,
  addAssemblyJoint,
  updateAssemblyJoint,
  deleteAssemblyJoint,
  setAssemblyPose,
  saveAssemblyPosition,
  deleteAssemblyPosition,
  setAssemblyStudy,
  deleteAssemblyStudy,
  addAssemblyCoupling,
  updateAssemblyCoupling,
  deleteAssemblyCoupling,
  setAssemblyExplode,
  type AssemblyExplodeSetInput,
  type AssemblyCouplingAddInput,
  type AssemblyCouplingUpdateInput,
  type AssemblyCouplingDeleteInput,
  type AssemblyComponentsAddInput,
  type AssemblyComponentUpdateInput,
  type AssemblyComponentDeleteInput,
  type AssemblyJointAddInput,
  type AssemblyJointUpdateInput,
  type AssemblyJointDeleteInput,
  type AssemblyPoseSetInput,
  type AssemblyPositionSaveInput,
  type AssemblyPositionDeleteInput,
  type AssemblyStudySetInput,
  type AssemblyStudyDeleteInput,
  type ObjectFolderCreateInput,
  type ObjectFolderRenameInput,
  type ObjectFolderDeleteInput,
  type ObjectFolderMoveInput,
  addDrawingAnnotation,
  assertDrawingAnnotationToleranceFloor,
  updateDrawingAnnotation,
  deleteDrawingAnnotation,
  type DrawingAnnotationAddInput,
  type DrawingAnnotationUpdateInput,
  type DrawingAnnotationDeleteInput,
  addReferenceImage,
  updateReferenceImage,
  deleteReferenceImage,
  type ReferenceImageAddInput,
  type ReferenceImageUpdateInput,
  type ReferenceImageDeleteInput,
  addModelPmi,
  updateModelPmi,
  deleteModelPmi,
  addSimulationStudy,
  updateSimulationStudy,
  deleteSimulationStudy,
  type SimulationStudyAddInput,
  type SimulationStudyUpdateInput,
  type SimulationStudyDeleteInput,
  type ModelPmiAddInput,
  type ModelPmiUpdateInput,
  type ModelPmiDeleteInput,
  resolveParamValue,
  resolvedSketchDocument,
  resolveSketchInput,
  type RevolveInput,
  revolveSketch,
  setNodeMetadata,
  setParameter,
  configureParameterToggle,
  setParameterDescription,
  setParameterExposed,
  setSketchDimensionLabelPosition,
  shellBody,
  type ShellInput,
  ribBody,
  type RibInput,
  wrapBody,
  type WrapInput,
  type ShaprGuidedImportInput,
  type SketchConstraintAddInput,
  type SketchConstraintDeleteInput,
  type SketchDimensionLabelPositionInput,
  type SketchInput,
  type SketchObjectAddInput,
  type SketchObjectDeleteInput,
  type SketchObjectUpdateInput,
  type SketchTranslateInput,
  type SketchUpdateInput,
  type SolidOffsetInput,
  type SplitInput,
  type SweepInput,
  sweepProfile,
  thickenFace,
  type ThickenInput,
  transformBody,
  type TransformInput,
  translateSketch,
  updateFeature,
  updateSketch,
  updateSketchObject,
  validateDatumAxisDefinition,
  validateDatumAxisRef,
  validateDatumPlaneDefinition,
  validateModelingPlane,
  documentIdentifierError,
  featureDeleteRefusal
} from '@openzcad/document-core';
import {
  PARAMETER_RESOLVED_SKETCH_UPDATE_KIND,
  SHEET_METAL_MAX_BEND_ANGLE_DEG,
  SHEET_METAL_MOLD_LINE_MAX_ANGLE_DEG,
  sheetMetalGaugeById,
  sheetMetalMaterialById,
  type SheetMetalBend,
  type SheetMetalRelief
} from '@openzcad/shared';
import { drawingCommandInputs } from './drawing-annotations';
import {
  createCadDocumentDigest,
  isDrawingOperation,
  validateCadPatchProposalAgainstDigest,
  expandEditCandidateProposal,
  unmodifiedImportedSource,
  sketchObjectExposesDimension,
  isLocalBodyRef,
  normalizeLocalId,
  type CadDatumPlaneSource,
  type CadDatumPlaneSourceV2,
  type CadDatumPlaneDefinitionV2,
  type CadDatumPointSource,
  type CadDatumAxisDefinition,
  type CadPatchProposal
} from '@openzcad/ai-contracts';
import { compileScript, customFeatureScriptError } from '@openzcad/scripting';
import {
  computeSketchProfileAnalysis,
  computeSketchRegions,
  newCanonicalPlaneRef,
  regionAtPoint,
  type SketchRegion
} from '@openzcad/geometry';

export type CommandKind =
  | 'transaction'
  | 'primitive.add'
  | 'sketch.add'
  | 'sketch.update'
  | 'sketch.translate'
  | 'sketch.object.add'
  | 'sketch.object.update'
  | 'sketch.object.delete'
  | 'sketch.constraint.add'
  | 'sketch.constraint.delete'
  | 'sketch.constraint.label-position'
  | 'sketch.composite.add'
  | 'sketch.legacy.convert'
  | 'sketch.promotion.release'
  | 'reference-dimension.add'
  | 'reference-dimension.delete'
  | 'reference-dimension.label-position'
  | 'feature.extrude'
  | 'feature.revolve'
  | 'feature.loft'
  | 'feature.sweep'
  | 'feature.helical-sweep'
  | 'feature.boolean'
  | 'feature.transform'
  | 'feature.mirror'
  | 'feature.split'
  | 'feature.datum-plane'
  | 'feature.datum-axis'
  | 'feature.datum-point'
  | 'feature.datum-csys'
  | 'feature.hole'
  | 'feature.gear'
  | 'feature.sheet-metal'
  | 'feature.standard-part'
  | 'feature.thread'
  | 'feature.shell'
  | 'feature.rib'
  | 'feature.wrap'
  | 'feature.solid-offset'
  | 'feature.draft'
  | 'feature.thicken'
  | 'feature.direct-edit'
  | 'feature.fillet'
  | 'feature.chamfer'
  | 'feature.pattern'
  | 'feature.custom-feature'
  | 'feature.update'
  | 'feature.delete'
  | 'feature.reorder'
  | 'parameter.set'
  | 'parameter.configure-toggle'
  | 'parameter.expose'
  | 'parameter.describe'
  | 'parameter.rename'
  | 'parameter.delete'
  | 'import.mesh'
  | 'import.step'
  | 'import.shapr-guided'
  | 'node.rename'
  | 'node.metadata.set'
  | 'drawing.sheet.add'
  | 'drawing.sheet.update'
  | 'drawing.sheet.delete'
  | 'drawing.view.add'
  | 'drawing.view.update'
  | 'drawing.view.delete'
  | 'objectFolder.create'
  | 'objectFolder.rename'
  | 'objectFolder.delete'
  | 'objectFolder.move'
  | 'printClearance.set'
  | 'displayUnits.set'
  | 'bodyMaterial.set'
  | 'units.convert'
  | 'configuration.create'
  | 'configuration.delete'
  | 'configuration.row.add'
  | 'configuration.row.rename'
  | 'configuration.row.delete'
  | 'configuration.column.add'
  | 'configuration.column.delete'
  | 'configuration.cell.set'
  | 'configuration.activate'
  | 'assembly.components.add'
  | 'assembly.component.update'
  | 'assembly.component.delete'
  | 'assembly.joint.add'
  | 'assembly.joint.update'
  | 'assembly.joint.delete'
  | 'assembly.pose.set'
  | 'assembly.position.save'
  | 'assembly.position.delete'
  | 'assembly.study.set'
  | 'assembly.study.delete'
  | 'assembly.coupling.add'
  | 'assembly.coupling.update'
  | 'assembly.coupling.delete'
  | 'assembly.explode.set'
  | 'drawing.annotation.add'
  | 'drawing.annotation.update'
  | 'drawing.annotation.delete'
  | 'reference-image.add'
  | 'reference-image.update'
  | 'reference-image.delete'
  | 'pmi.add'
  | 'pmi.update'
  | 'pmi.delete'
  | 'study.add'
  | 'study.update'
  | 'study.delete';

/**
 * The feature kind each feature-creating command creates: every
 * `feature.<kind>` command a `<kind>` feature, and the few named otherwise.
 */
type CommandFeatureKinds = {
  readonly [
    K in Extract<CommandKind, `feature.${FeatureKind}`>
  ]: K extends `feature.${infer F}` ? F : never;
} & {
  readonly 'primitive.add': 'primitive';
  readonly 'sketch.add': 'sketch';
  readonly 'import.mesh': 'imported-mesh';
  readonly 'import.step': 'imported-step';
};

/**
 * Stored-command validation reads a creation command's payload by the
 * feature it creates, from `@openzcad/shared`'s `COMMAND_FEATURE_KINDS`
 * (shared cannot depend on this package). This typing holds that table to
 * {@link CommandKind} both ways: it must name every feature-creating command
 * with the kind it creates, and nothing else.
 */
export const COMMAND_CREATED_FEATURE_KINDS: CommandFeatureKinds &
  Record<
    Exclude<keyof typeof COMMAND_FEATURE_KINDS, keyof CommandFeatureKinds>,
    never
  > = COMMAND_FEATURE_KINDS;

export interface CommandDefinition<TPayload> {
  kind: CommandKind;
  label: string;
  replayVersion: number;
  payload: TPayload;
  readonly commands?: readonly AnyCommand[];
  /**
   * For a command whose effect depends on the document it lands on: the
   * plain command it is on `document`. Its own `validate` and `apply` decide
   * the same way, so a preview, a validation and the commit each judge the
   * document they are given; `CommandManager` resolves before it records,
   * so the log and the undo history hold what was actually done. Its own
   * `serialize` is the unresolved default (see {@link resolveCommand}).
   */
  resolve?(document: ProjectDocument): AnyCommand;
  /**
   * The existing feature this command rewrites or removes in place of
   * adding one, so a validation attributes the rebuild's records to it.
   */
  readonly amends?: FeatureId;
  validate(document: ProjectDocument): void;
  apply(document: ProjectDocument): ProjectDocument;
  serialize(): SerializedCommand<TPayload>;
}

/** The plain command `command` is on `document` (`CommandDefinition.resolve`). */
export function resolveCommand(
  command: AnyCommand,
  document: ProjectDocument
): AnyCommand {
  let resolved = command;
  while (resolved.resolve) {
    const next = resolved.resolve(document);
    if (next === resolved) break;
    resolved = next;
  }
  return resolved;
}

export type AnyCommand =
  | CommandDefinition<SerializedCommand[]>
  | CommandDefinition<PrimitiveInput>
  | CommandDefinition<SketchInput>
  | CommandDefinition<SketchUpdateInput>
  | CommandDefinition<SketchTranslateInput>
  | CommandDefinition<SketchObjectAddInput>
  | CommandDefinition<SketchObjectUpdateInput>
  | CommandDefinition<SketchObjectDeleteInput>
  | CommandDefinition<SketchConstraintAddInput>
  | CommandDefinition<SketchConstraintDeleteInput>
  | CommandDefinition<SketchDimensionLabelPositionInput>
  | CommandDefinition<SketchCompositeAddInput>
  | CommandDefinition<LegacySketchConversionInput>
  | CommandDefinition<SketchPromotionReleaseInput>
  | CommandDefinition<SketchReferenceDimensionAddInput>
  | CommandDefinition<SketchReferenceDimensionDeleteInput>
  | CommandDefinition<SketchReferenceLabelPositionInput>
  | CommandDefinition<ExtrudeInput>
  | CommandDefinition<RevolveInput>
  | CommandDefinition<LoftInput>
  | CommandDefinition<SweepInput>
  | CommandDefinition<HelicalSweepInput>
  | CommandDefinition<GearInput>
  | CommandDefinition<ThreadInput>
  | CommandDefinition<StandardPartInput>
  | CommandDefinition<BooleanInput>
  | CommandDefinition<TransformInput>
  | CommandDefinition<MirrorInput>
  | CommandDefinition<ShellInput>
  | CommandDefinition<SolidOffsetInput>
  | CommandDefinition<DraftInput>
  | CommandDefinition<ThickenInput>
  | CommandDefinition<DirectEditInput>
  | CommandDefinition<EdgeModifierInput>
  | CommandDefinition<PatternInput>
  | CommandDefinition<FeatureUpdateInput>
  | CommandDefinition<FeatureDeleteInput>
  | CommandDefinition<ParameterSetInput>
  | CommandDefinition<ParameterToggleInput>
  | CommandDefinition<ParameterRenameInput>
  | CommandDefinition<ParameterDeleteInput>
  | CommandDefinition<ImportedMeshInput>
  | CommandDefinition<ImportedStepInput>
  | CommandDefinition<ShaprGuidedImportInput>
  | CommandDefinition<NodeRenameInput>
  | CommandDefinition<NodeMetadataInput>
  | CommandDefinition<DrawingSheetAddInput>
  | CommandDefinition<DrawingSheetUpdateInput>
  | CommandDefinition<DrawingSheetDeleteInput>
  | CommandDefinition<DrawingViewAddInput>
  | CommandDefinition<DrawingViewUpdateInput>
  | CommandDefinition<DrawingViewDeleteInput>
  | CommandDefinition<ObjectFolderCreateInput>
  | CommandDefinition<ObjectFolderRenameInput>
  | CommandDefinition<ObjectFolderDeleteInput>
  | CommandDefinition<ObjectFolderMoveInput>
  | CommandDefinition<PrintClearanceSetInput>
  | CommandDefinition<DisplayUnitsSetInput>
  | CommandDefinition<BodyMaterialSetInput>
  | CommandDefinition<UnitsConvertInput>
  | CommandDefinition<ConfigurationCreateInput>
  | CommandDefinition<Record<string, never>>
  | CommandDefinition<ConfigurationRowAddInput>
  | CommandDefinition<ConfigurationRowRenameInput>
  | CommandDefinition<ConfigurationRowDeleteInput>
  | CommandDefinition<ConfigurationColumnAddInput>
  | CommandDefinition<ConfigurationColumnDeleteInput>
  | CommandDefinition<ConfigurationCellSetInput>
  | CommandDefinition<ConfigurationActivateInput>
  | CommandDefinition<AssemblyComponentsAddInput>
  | CommandDefinition<AssemblyComponentUpdateInput>
  | CommandDefinition<AssemblyComponentDeleteInput>
  | CommandDefinition<AssemblyJointAddInput>
  | CommandDefinition<AssemblyJointUpdateInput>
  | CommandDefinition<AssemblyJointDeleteInput>
  | CommandDefinition<AssemblyPoseSetInput>
  | CommandDefinition<AssemblyPositionSaveInput>
  | CommandDefinition<AssemblyPositionDeleteInput>
  | CommandDefinition<AssemblyStudySetInput>
  | CommandDefinition<AssemblyStudyDeleteInput>
  | CommandDefinition<AssemblyCouplingAddInput>
  | CommandDefinition<AssemblyCouplingUpdateInput>
  | CommandDefinition<AssemblyCouplingDeleteInput>
  | CommandDefinition<AssemblyExplodeSetInput>
  | CommandDefinition<DrawingAnnotationAddInput>
  | CommandDefinition<DrawingAnnotationUpdateInput>
  | CommandDefinition<DrawingAnnotationDeleteInput>
  | CommandDefinition<ReferenceImageAddInput>
  | CommandDefinition<ReferenceImageUpdateInput>
  | CommandDefinition<ReferenceImageDeleteInput>
  | CommandDefinition<ModelPmiAddInput>
  | CommandDefinition<ModelPmiUpdateInput>
  | CommandDefinition<ModelPmiDeleteInput>
  | CommandDefinition<SimulationStudyAddInput>
  | CommandDefinition<SimulationStudyUpdateInput>
  | CommandDefinition<SimulationStudyDeleteInput>;

/**
 * The Undo label of a transform, named for what it authors (#2395): a pure
 * Scale is "Scale body", so its status reads "Scaled body." rather than
 * "Moved body."; a scale with a move or turn names each ("Rotate and scale
 * body"). A transform without a scale keeps "Transform body".
 */
function transformCommandLabel(payload: TransformInput): string {
  if (payload.copy) return 'Copy body';
  const operations = transformOperations(payload);
  if (!operations.scales) return 'Transform body';
  return `${transformOperationsPhrase(operations)} body`;
}

function makeCommand<TPayload>(
  kind: CommandKind,
  label: string,
  payload: TPayload,
  apply: (document: ProjectDocument) => ProjectDocument,
  validate: (document: ProjectDocument) => void = () => {}
): CommandDefinition<TPayload> {
  return {
    kind,
    label,
    replayVersion: 1,
    payload,
    validate,
    apply,
    serialize() {
      return {
        kind,
        payload,
        replayVersion: 1,
        label,
        timestamp: nowIso()
      };
    }
  };
}

/** Keeps validation and preview atomic while persisting ordinary replay commands. */
export function composeCommands(
  label: string,
  commands: readonly AnyCommand[]
): AnyCommand {
  const apply = (document: ProjectDocument): ProjectDocument => {
    let next = document;
    for (const command of commands) {
      command.validate(next);
      next = command.apply(next);
    }
    return next;
  };
  return {
    ...makeCommand(
      'transaction',
      label,
      commands.flatMap(serializedLeaves),
      apply
    ),
    commands,
    validate(document) {
      apply(document);
    },
    // Each step resolves on the document the steps before it produce.
    ...(commands.some((command) => command.resolve)
      ? {
          resolve(document: ProjectDocument): AnyCommand {
            let next = document;
            const resolved = commands.map((command) => {
              const plain = resolveCommand(command, next);
              next = plain.apply(next);
              return plain;
            });
            return composeCommands(label, resolved);
          }
        }
      : {})
  };
}

function serializedLeaves(command: AnyCommand): SerializedCommand[] {
  return command.commands
    ? command.commands.flatMap(serializedLeaves)
    : [command.serialize()];
}

/**
 * Refuses commands whose payload uses a reserved name as an id, a key or a
 * parameter name, or an enum value outside the union of the feature it
 * creates or changes (see `reservedIdentifierError`), before any of them
 * runs: the ids a creation command supplies become keys of `nodes` and other
 * maps, and its enums the feature data a save then refuses. A
 * `feature.update` is judged by its feature's kind in `document`.
 */
function assertCommandIdentifiers(
  commands: readonly SerializedCommand[],
  document: ProjectDocument
): void {
  const error = reservedIdentifierError(commands, 'commandLog', document);
  if (error) throw new Error(`The command cannot run: ${error}`);
}

/** Every string primitive nested anywhere in a feature's data payload. */
function collectDataStrings(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    into.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDataStrings(item, into);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) {
      collectDataStrings(item, into);
    }
  }
}

/**
 * Every id a feature consumes. A sketch feature's payload names only its
 * sketch; an R01 datum it is drawn on lives on the sketch node's plane, so
 * that id is added here or a reorder could replay the sketch before its datum.
 */
function featureReferences(
  document: ProjectDocument,
  feature: FeatureNode
): Set<string> {
  const referenced = new Set<string>();
  collectDataStrings(feature.data, referenced);
  if (feature.data.featureKind === 'sketch') {
    const planeRef = findSketch(document, feature.data.sketchId)?.planeRef;
    if (planeRef?.type === 'datum') referenced.add(planeRef.datumFeatureId);
  }
  return referenced;
}

/**
 * Qualified sketch reads depend on the history that existed at their own
 * position. Follow identities through earlier producers, including linked
 * object data and face/datum attachments, without making an unrelated edit
 * invalidate every sketch. A later in-place body edit cannot affect a sketch
 * earlier in history.
 */
function sketchReadDependencies(
  document: ProjectDocument
): Map<SketchId, Set<string>> {
  const producers = new Map<string, Set<string>>();
  const sketches = new Map<SketchId, Set<string>>();
  const bodyIds = new Map<string, string[]>();
  for (const body of listNodesByKind(document, 'body')) {
    const ids = bodyIds.get(body.featureId) ?? [];
    ids.push(body.bodyId);
    bodyIds.set(body.featureId, ids);
  }
  for (const feature of listFeaturesInOrder(document)) {
    const references = featureReferences(document, feature);
    const sketch =
      feature.data.featureKind === 'sketch'
        ? findSketch(document, feature.data.sketchId)
        : undefined;
    if (sketch) {
      collectDataStrings(sketch, references);
      for (const id of sketch.objectIds) {
        const object = ownEntry(document.nodes, id);
        if (object?.kind === 'sketch-object')
          collectDataStrings(object.data, references);
      }
    }
    const dependencies = new Set<string>([feature.featureId]);
    for (const id of references) {
      for (const dependency of producers.get(id) ?? [])
        dependencies.add(dependency);
    }
    // An in-place Move has no output body node: later readers of the same
    // body must nevertheless depend on the Move and its own upstream inputs.
    if (feature.data.featureKind === 'transform' && !feature.data.copy) {
      producers.set(feature.data.targetBodyId, dependencies);
    }
    producers.set(feature.featureId, dependencies);
    if (feature.bodyId) producers.set(feature.bodyId, dependencies);
    for (const id of bodyIds.get(feature.featureId) ?? [])
      producers.set(id, dependencies);
    if (sketch) {
      sketches.set(sketch.sketchId, dependencies);
      producers.set(sketch.sketchId, dependencies);
      producers.set(sketch.id, dependencies);
      for (const id of sketch.objectIds) producers.set(id, dependencies);
    }
  }
  return sketches;
}

/**
 * Refuse a parameter delete that would strand an expression still reading it.
 *
 * Deleting is not symmetric with the failures around it. A feature whose
 * expression breaks reports a build error at its own row and keeps the text
 * the user typed, so the repair is obvious. A sketch dimension is solved, not
 * built: the constraint stays in the schema reading a name that no longer
 * resolves, the solve stops moving the geometry, and nothing on screen says
 * which parameter went missing. Since the check has to exist for constraints,
 * it may as well cover every reader — the alternative is a rule the user
 * cannot predict.
 *
 * Validate-only, deliberately: `replayCommands` replays a serialized
 * `parameter.delete` straight through, so a log written before this guard
 * existed still replays exactly as it did.
 */
function validateParameterDelete(
  document: ProjectDocument,
  payload: ParameterDeleteInput
): void {
  const references = findParameterReferences(document, payload.name);
  if (references.length === 0) {
    return;
  }
  const named = references.slice(0, 3).map((reference) => reference.label);
  const rest = references.length - named.length;
  const list =
    rest > 0 ? `${named.join(', ')}, +${rest} more` : named.join(', ');
  throw new Error(
    `Cannot delete parameter "${payload.name}": ${references.length} ${
      references.length === 1 ? 'value' : 'values'
    } still read it (${list}). Retype those to a number first.`
  );
}

/**
 * Refuse a reorder that would replay a feature before something it consumes
 * exists. The dependency walk is identity-based rather than schema-based:
 * every body id in a feature's payload must be produced by a strictly
 * earlier feature (body nodes record their producing feature), and every
 * feature id it references (a face attachment's producing feature, a
 * lineage reference) must likewise come earlier. Ids are namespaced
 * (`body_*`, `feat_*` UUIDs), so bare membership is collision-free, and a
 * schema walk would rot every time a feature kind adds a field.
 *
 * Without this gate an illegal order does not fail loudly — the exact
 * replay is fail-soft per feature, so the model would quietly lose every
 * downstream body behind one warning.
 *
 * The opposite direction, a step that edits a body in place landing after
 * the feature that consumes that body, is a history fork (ADR-025). It is
 * NOT judged here: this gate sees one command against the order the commands
 * before it left, and a transaction may pass through such an order on its
 * way to one that forks nothing. `CommandManager` judges the order a commit
 * ends on, and {@link assertFeatureReorderCommits} judges a reorder that
 * runs alone.
 */
function validateFeatureReorder(
  document: ProjectDocument,
  payload: FeatureMoveInput
): void {
  const ordered = listFeaturesInOrder(document);
  const from = ordered.findIndex(
    (feature) => feature.featureId === payload.featureId
  );
  if (from === -1) {
    throw new Error(`Feature ${payload.featureId} not found.`);
  }
  if (
    !Number.isInteger(payload.toIndex) ||
    payload.toIndex < 0 ||
    payload.toIndex >= ordered.length ||
    payload.toIndex === from
  ) {
    return; // The apply is a no-op; nothing to validate.
  }
  const reordered = [...ordered];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(payload.toIndex, 0, moved!);

  const featurePosition = new Map<string, number>();
  const sketchProducerPosition = new Map<string, number>();
  reordered.forEach((feature, index) => {
    featurePosition.set(feature.featureId, index);
    if (feature.data.featureKind === 'sketch') {
      sketchProducerPosition.set(feature.data.sketchId, index);
    }
  });
  const bodyProducerPosition = new Map<string, number>();
  const bodies = new Map<string, BodyNode>();
  for (const body of listNodesByKind(document, 'body')) {
    const producer = featurePosition.get(body.featureId);
    if (producer !== undefined) {
      bodyProducerPosition.set(body.bodyId, producer);
      bodies.set(body.bodyId, body);
    }
  }

  reordered.forEach((feature, index) => {
    const referenced = featureReferences(document, feature);
    for (const id of referenced) {
      const producedAt = bodyProducerPosition.get(id);
      if (
        producedAt !== undefined &&
        producedAt > index &&
        featurePosition.get(feature.featureId) !== producedAt
      ) {
        throw new Error(
          bodyOrderRefusal(
            document,
            feature,
            bodies.get(id)!,
            reordered[producedAt]!
          )
        );
      }
      const featureAt = featurePosition.get(id);
      if (
        featureAt !== undefined &&
        id !== feature.featureId &&
        featureAt > index
      ) {
        throw new Error(
          `Cannot reorder: "${feature.name}" would run before the feature it depends on.`
        );
      }
      if ((sketchProducerPosition.get(id) ?? -1) > index) {
        throw new Error(
          `Cannot reorder: "${feature.name}" would run before the sketch it uses exists.`
        );
      }
    }
  });
}

/**
 * Everything that refuses a History reorder run by itself, before anything
 * is rebuilt: the command's own order gate, and the fork check
 * `CommandManager.execute` would run on the moved order (ADR-025, #2334).
 *
 * Every id a placement reads is still produced in time when it moves below
 * the boolean that consumes the placed body, so the order gate alone passed
 * that move, it committed, and the boolean cut at the unplaced position.
 * History asks here first, so the refusal names the body and its consumer
 * without waiting on an exact rebuild of the moved span.
 *
 * Only for a reorder that is the whole edit. One move of several is judged
 * with the others, on the order the transaction ends on.
 */
export function assertFeatureReorderCommits(
  document: ProjectDocument,
  payload: FeatureMoveInput
): void {
  validateFeatureReorder(document, payload);
  // The fork check reads the order alone, so a shallow copy stands in for
  // the moved document.
  const order = listFeaturesInOrder(document).map(
    (feature) => feature.featureId
  );
  const from = order.indexOf(payload.featureId);
  if (
    !Number.isInteger(payload.toIndex) ||
    payload.toIndex < 0 ||
    payload.toIndex >= order.length ||
    payload.toIndex === from
  ) {
    return; // The apply is a no-op.
  }
  order.splice(payload.toIndex, 0, ...order.splice(from, 1));
  assertNoNewHistoryFork(document, { ...document, featureOrder: order });
}

/**
 * Why a feature cannot run before the feature that produced a body it
 * uses. With Box → Fillet → Hole, moving Hole above Fillet was refused as
 * running "before the body it uses exists", though the box had stood since
 * the first step: the hole is on the body the fillet leaves. A producer that
 * reads another body (a fillet, a hole, a boolean) changes a body that was
 * already there, so the sentence names that change and the feature behind it.
 */
function bodyOrderRefusal(
  document: ProjectDocument,
  feature: FeatureNode,
  body: BodyNode,
  producer: FeatureNode
): string {
  const bodyIds = new Set(
    listNodesByKind(document, 'body').map((node) => node.bodyId as string)
  );
  const changes = [...featureReferences(document, producer)].some((id) =>
    bodyIds.has(id)
  );
  return changes
    ? `Cannot reorder: "${feature.name}" uses ${body.name} as "${producer.name}" leaves it, so it must stay after "${producer.name}".`
    : `Cannot reorder: "${feature.name}" would run before the body it uses exists ("${producer.name}" makes ${body.name}).`;
}

/**
 * Refuses an edit that points a feature at something later in its own history.
 *
 * `validateFeatureReorder` above already refuses the arrangement where a
 * feature "would run before the body it uses exists" — but only when the
 * arrangement is reached by dragging a row. An edit could reach the identical
 * arrangement without moving anything, because every per-kind check below asks
 * whether a referenced body EXISTS and never where it exists. The Inspector's
 * body picker lists the whole of `bodyOrder`, so retargeting a Move to a
 * cylinder added after it validated, committed, and synced.
 *
 * What that costs is silent: the replay is fail-soft per feature, so the
 * feature is skipped behind one warning. A transform node carries no `bodyId`,
 * so the sidebar's failed badge never lights up either — the row looks healthy
 * while the body sits back at the origin. And the document is now in a state
 * the reorder gate calls illegal, so unrelated drags start throwing too.
 *
 * Applied once, to the whole feature, rather than per kind: the reference set
 * comes from `collectDataStrings`, so a kind that adds a field is covered by
 * having added it.
 */
function validateFeatureHistoryPosition(
  document: ProjectDocument,
  featureId: string
): void {
  const ordered = listFeaturesInOrder(document);
  const index = ordered.findIndex((entry) => entry.featureId === featureId);
  const feature = ordered[index];
  if (index === -1 || !feature) {
    return;
  }
  const featurePosition = new Map<string, number>();
  const sketchProducerPosition = new Map<string, number>();
  ordered.forEach((entry, at) => {
    featurePosition.set(entry.featureId, at);
    if (entry.data.featureKind === 'sketch') {
      sketchProducerPosition.set(entry.data.sketchId, at);
    }
  });
  const bodyProducerPosition = new Map<string, number>();
  for (const body of listNodesByKind(document, 'body')) {
    const producer = featurePosition.get(body.featureId);
    if (producer !== undefined) {
      bodyProducerPosition.set(body.bodyId, producer);
    }
  }
  const referenced = featureReferences(document, feature);
  for (const id of referenced) {
    // A body the feature produces itself resolves to its own position, which
    // is not "later" — that is what keeps a split's second body legal here.
    if ((bodyProducerPosition.get(id) ?? -1) > index) {
      throw new Error(
        `"${feature.name}" would run before the body it uses exists.`
      );
    }
    if (id !== feature.featureId && (featurePosition.get(id) ?? -1) > index) {
      throw new Error(
        `"${feature.name}" would run before the feature it depends on.`
      );
    }
    if ((sketchProducerPosition.get(id) ?? -1) > index) {
      throw new Error(
        `"${feature.name}" would run before the sketch it uses exists.`
      );
    }
  }
}

/**
 * L15: a custom feature's script must match its pin, compile, and take the
 * inputs given; and a published version is immutable, so every other
 * instance of the same id and version in the document carries the same
 * source. `featureId` is the instance being edited, or null for a new one.
 */
function validateCustomFeature(
  document: ProjectDocument,
  input: Pick<CustomFeatureInput, 'script' | 'inputs'>,
  featureId: FeatureId | null
): void {
  const problem = customFeatureScriptError(input.script);
  if (problem) throw new Error(problem);
  const compiled = compileScript(input.script.source).script!;
  const declared = new Set(compiled.inputs.map((entry) => entry.name));
  for (const name of Object.keys(input.inputs)) {
    if (!declared.has(name))
      throw new Error(`Script ${input.script.id} has no input \`${name}\`.`);
  }
  for (const entry of compiled.inputs) {
    if (entry.defaultValue === null && !Object.hasOwn(input.inputs, entry.name))
      throw new Error(
        `Input \`${entry.name}\` of ${input.script.id} has no default; give it a value.`
      );
  }
  for (const node of Object.values(document.nodes)) {
    if (
      node.kind === 'feature' &&
      node.featureId !== featureId &&
      node.data.featureKind === 'custom-feature' &&
      node.data.script.id === input.script.id &&
      node.data.script.version === input.script.version &&
      node.data.script.digest !== input.script.digest
    )
      throw new Error(
        `${input.script.id} ${input.script.version} is already published in this project with other source; publish the change as a new version.`
      );
  }
}

function validateBodyTarget(document: ProjectDocument, bodyId: BodyId): void {
  if (!document.bodyOrder.includes(bodyId)) {
    throw new Error(`Target body ${bodyId} not found.`);
  }
}

/**
 * F01 (v29): a to-face target must name an existing body other than the
 * extrude's own result. Where it sits in history is the history-position
 * gate's question (every body id in the payload must come earlier), and
 * whether the face itself still resolves there is the exact build's.
 */
function validateToFaceBody(
  document: ProjectDocument,
  input: Pick<ExtrudeInput, 'toFace' | 'toSurface'>,
  ownBodyId: BodyId | undefined
): void {
  // F01 (v131): a curved target names its body the same way.
  const bodyId = input.toFace?.bodyId ?? input.toSurface?.bodyId;
  if (bodyId === undefined) return;
  if (bodyId === ownBodyId) {
    throw new Error(
      'An extrusion cannot extrude up to a face of its own result.'
    );
  }
  if (!document.bodyOrder.includes(bodyId)) {
    throw new Error(`The target face's body ${bodyId} does not exist.`);
  }
}

/**
 * F01 (v172): a start plane names an existing datum plane, or a face of an
 * existing body other than the extrude's own result. Whether it is parallel
 * to the sketch, and resolves where the extrude reads it, is the build's.
 */
function validateStartPlaneSource(
  document: ProjectDocument,
  input: Pick<ExtrudeInput, 'startPlane'>,
  ownBodyId: BodyId | undefined
): void {
  const plane = input.startPlane;
  if (!plane) return;
  if (plane.type === 'datum') {
    const datum = findFeature(document, plane.datumFeatureId);
    if (datum?.data.featureKind !== 'datum-plane') {
      throw new Error(
        `The start plane's datum plane ${plane.datumFeatureId} does not exist.`
      );
    }
    return;
  }
  if (plane.bodyId === ownBodyId) {
    throw new Error('An extrusion cannot start at a face of its own result.');
  }
  if (!document.bodyOrder.includes(plane.bodyId)) {
    throw new Error(`The start plane's body ${plane.bodyId} does not exist.`);
  }
}

function validateExtrudeInput(
  document: ProjectDocument,
  input: ExtrudeInput,
  ownBodyId: BodyId | undefined = input.ids?.bodyId
): void {
  if (!findSketch(document, input.sketchId)) {
    throw new Error('Extrude requires an existing sketch.');
  }
  validateToFaceBody(document, input, ownBodyId);
  validateStartPlaneSource(document, input, ownBodyId);
  const operation = input.operation ?? 'new-body';
  if (operation === 'new-body') {
    if (input.targetBodyId !== undefined) {
      throw new Error('A new-body extrusion cannot store a target body.');
    }
    return;
  }
  if (input.targetBodyId === undefined) {
    throw new Error(`Extrude ${operation} requires a stored target body.`);
  }
  validateBodyTarget(document, input.targetBodyId);
  if (input.ids?.bodyId === input.targetBodyId) {
    throw new Error('An extrusion cannot target its own result body.');
  }
}

function validateDirectEditReference(input: DirectEditInput): void {
  const faces: {
    faceHash: number;
    faceReference?: { kind: string; currentHash: number };
  }[] = [
    input.operation,
    ...(input.operation.kind === 'remove-faces' ||
    input.operation.kind === 'offset-faces'
      ? input.operation.additionalFaces
      : [])
  ];
  for (const { faceHash, faceReference: reference } of faces) {
    if (!reference) continue;
    if (reference.kind !== 'face' || reference.currentHash !== faceHash) {
      throw new Error(
        'The direct-edit face reference does not match its legacy face hash.'
      );
    }
  }
}

function validateEdgeReferences(input: EdgeModifierInput): void {
  if (!input.edgeReferences) {
    return;
  }
  const referenceHashes = new Set(
    input.edgeReferences.map((reference) => reference.currentHash)
  );
  const legacyHashes = new Set(input.edgeHashes);
  if (
    input.edgeReferences.some((reference) => reference.kind !== 'edge') ||
    referenceHashes.size !== input.edgeReferences.length ||
    referenceHashes.size !== legacyHashes.size ||
    [...referenceHashes].some((hash) => !legacyHashes.has(hash))
  ) {
    throw new Error(
      'The edge lineage references must uniquely match the legacy edge hashes.'
    );
  }
}

/**
 * The two experimental blends, checked where a command is authored rather
 * than only where it rebuilds.
 *
 * The rebuild refuses an unqualified configuration too — that is the gate
 * that matters, because it also covers a document nobody in this app
 * authored. This runs first so a form or an assistant call is told no before
 * the edit lands in history, and so the two never disagree about what the
 * kernel qualifies.
 */
function validateEdgeModifierBlend(
  document: ProjectDocument,
  kind: 'fillet' | 'chamfer',
  input: EdgeModifierInput
): void {
  if (kind === 'fillet') {
    if (input.endRadius === undefined) {
      return;
    }
    if (
      input.radiusLaw !== undefined &&
      !isVariableFilletLaw(input.radiusLaw)
    ) {
      throw new Error(
        `Variable-radius fillet law "${String(input.radiusLaw)}" is not one of the radius laws this kernel qualifies (${VARIABLE_FILLET_LAWS.join(', ')}).`
      );
    }
    const endRadius = resolvedModelingValue(
      document,
      `${input.name} end radius`,
      input.endRadius
    );
    if (!(endRadius > 0)) {
      throw new Error('Variable fillet end radius must be greater than zero.');
    }
    return;
  }
  if (input.distance2 === undefined) {
    return;
  }
  if (input.angleDeg !== undefined) {
    throw new Error(
      'A chamfer sets either a second distance or an angle, not both.'
    );
  }
  const distance2 = resolvedModelingValue(
    document,
    `${input.name} second distance`,
    input.distance2
  );
  if (!(distance2 > 0)) {
    throw new Error('Chamfer second distance must be greater than zero.');
  }
}

function resolvedModelingValue(
  document: ProjectDocument,
  label: string,
  value: ParamValue
): number {
  return resolveParamValue(
    value,
    getParameterScope(document).scope,
    label,
    document.units
  );
}

function validateMirrorInput(
  document: ProjectDocument,
  input: MirrorInput
): void {
  validateBodyTarget(document, input.targetBodyId);
  if (isDatumPlaneRef(input.plane)) {
    validateModelingPlane(document, input.plane, null);
    return;
  }
  const origin = input.plane.origin;
  const normal = input.plane.normal;
  for (const [label, value] of Object.entries({
    'mirror origin X': origin.x,
    'mirror origin Y': origin.y,
    'mirror origin Z': origin.z,
    'mirror normal X': normal.x,
    'mirror normal Y': normal.y,
    'mirror normal Z': normal.z
  })) {
    resolvedModelingValue(document, label, value);
  }
  const length = Math.hypot(
    resolvedModelingValue(document, 'mirror normal X', normal.x),
    resolvedModelingValue(document, 'mirror normal Y', normal.y),
    resolvedModelingValue(document, 'mirror normal Z', normal.z)
  );
  if (!Number.isFinite(length) || length <= 1e-12) {
    throw new Error('Mirror plane normal must be finite and non-zero.');
  }
}

function validateSplitInput(
  document: ProjectDocument,
  input: SplitInput
): void {
  validateBodyTarget(document, input.targetBodyId);
  // M11 (v170): every tool of a Split by several tools, the plane first.
  const tools = [input.plane, ...(input.tools ?? [])];
  tools.forEach((plane, index) => {
    const named = (what: string) =>
      tools.length > 1 ? `split tool ${index + 1} ${what}` : `split ${what}`;
    if (isDatumPlaneRef(plane)) {
      validateModelingPlane(document, plane, null);
      return;
    }
    const { origin, normal } = plane;
    for (const [label, value] of Object.entries({
      [named('origin X')]: origin.x,
      [named('origin Y')]: origin.y,
      [named('origin Z')]: origin.z
    })) {
      resolvedModelingValue(document, label, value);
    }
    const length = Math.hypot(
      resolvedModelingValue(document, named('normal X'), normal.x),
      resolvedModelingValue(document, named('normal Y'), normal.y),
      resolvedModelingValue(document, named('normal Z'), normal.z)
    );
    if (!Number.isFinite(length) || length <= 1e-12) {
      throw new Error(
        tools.length > 1
          ? `Split tool ${index + 1} normal must be finite and non-zero.`
          : 'Split plane normal must be finite and non-zero.'
      );
    }
  });
}

function validateHoleInput(
  document: ProjectDocument,
  input: HoleInput,
  ownFeatureId: FeatureId | null = null
): void {
  validateBodyTarget(document, input.targetBodyId);
  // M01 (schema v64): the sketch points, at the hole's history position.
  validateHolePoints(document, input.points, ownFeatureId);
  validateHoleStandard(input.standard, input.tapped);
  if (input.tapped?.length !== undefined) {
    const length = resolvedModelingValue(
      document,
      'tapped length',
      input.tapped.length
    );
    if (!(length > 0)) {
      throw new Error('Tapped length must resolve to a positive value.');
    }
  }
  if (input.tapped?.clearance !== undefined) {
    const clearance = resolvedModelingValue(
      document,
      'tapped clearance',
      input.tapped.clearance
    );
    if (!(clearance >= 0)) {
      throw new Error('Tapped clearance must be zero or more.');
    }
  }
  // M01 (schema v65): a standard hole's table gives its diameter.
  const diameter = input.standard
    ? holeStandardDiameterMm(input.standard) /
      millimetresPerUnit(document.units)
    : resolvedModelingValue(document, 'hole diameter', input.diameter);
  if (!(diameter > 0)) {
    throw new Error('Hole diameter must resolve to a positive value.');
  }
  // On sketch points (M01) the position is stored but not read, so a
  // parameter it names may be gone without breaking the hole.
  if (!input.points) {
    resolvedModelingValue(document, 'hole position U', input.position.u);
    resolvedModelingValue(document, 'hole position V', input.position.v);
  }
  if (input.depthMode === 'blind') {
    if (input.depth === undefined) {
      throw new Error('A blind hole needs a depth.');
    }
    const depth = resolvedModelingValue(document, 'hole depth', input.depth);
    if (!(depth > 0)) {
      throw new Error('Hole depth must resolve to a positive value.');
    }
  }
  if (input.style === 'counterbore') {
    if (
      input.counterboreDiameter === undefined ||
      input.counterboreDepth === undefined
    ) {
      throw new Error('A counterbore needs its diameter and depth.');
    }
    const counterbore = resolvedModelingValue(
      document,
      'counterbore diameter',
      input.counterboreDiameter
    );
    if (!(counterbore > diameter)) {
      throw new Error(
        'Counterbore diameter must be larger than the hole diameter.'
      );
    }
    const counterboreDepth = resolvedModelingValue(
      document,
      'counterbore depth',
      input.counterboreDepth
    );
    if (!(counterboreDepth > 0)) {
      throw new Error('Counterbore depth must resolve to a positive value.');
    }
  }
  if (input.style === 'countersink') {
    if (
      input.countersinkDiameter === undefined ||
      input.countersinkAngleDeg === undefined
    ) {
      throw new Error('A countersink needs its diameter and angle.');
    }
    const countersink = resolvedModelingValue(
      document,
      'countersink diameter',
      input.countersinkDiameter
    );
    if (!(countersink > diameter)) {
      throw new Error(
        'Countersink diameter must be larger than the hole diameter.'
      );
    }
    const angle = resolvedModelingValue(
      document,
      'countersink angle',
      input.countersinkAngleDeg
    );
    if (!(angle > 0 && angle < 180)) {
      throw new Error(
        'Countersink angle must be strictly between 0 and 180 degrees.'
      );
    }
  }
}

/** M16: the most bends one sheet-metal feature holds. */
const MAX_SHEET_METAL_BENDS = 64;
/** M16: a bend id is part of its faces' names, so it stays a plain token. */
const SHEET_METAL_BEND_ID = /^[A-Za-z0-9_-]{1,64}$/;

const SHEET_METAL_RELIEF_SHAPES: ReadonlySet<string> = new Set([
  'rectangular',
  'obround',
  'none'
]);
const SHEET_METAL_BEND_POSITIONS: ReadonlySet<string> = new Set([
  'centerline',
  'fixed-side',
  'moving-side',
  'outside-mold-line'
]);

/**
 * M16: the rule fields and the bend table a sheet-metal edit replaces in one
 * transaction. A rule field left out keeps its stored value, `clear` returns
 * an optional one to its default, and `bends`, when given, is the whole new
 * table. Values are stored as given, so an expression stays an expression.
 */
export interface SheetMetalUpdateInput {
  featureId: FeatureId;
  name?: string;
  rule?: Partial<
    Pick<
      SheetMetalInput,
      | 'profiles'
      | 'thickness'
      | 'thicknessSide'
      | 'bendRadius'
      | 'kFactor'
      | 'kFactorMethod'
      | 'relief'
      | 'materialPresetId'
      | 'gaugeId'
      | 'fixedPoint'
    >
  >;
  clear?: readonly (
    | 'thicknessSide'
    | 'kFactorMethod'
    | 'relief'
    | 'materialPresetId'
    | 'gaugeId'
    | 'fixedPoint'
  )[];
  bends?: SheetMetalBend[];
}

/**
 * Structural checks for a sheet-metal feature (spec ranges, M16). Whether
 * the bends fold (a zone that is not clear, a flange still attached beside
 * its bend, a loop of bends) depends on the blank's geometry and surfaces as
 * the builder's `sheet-metal:*` refusal at rebuild.
 */
function validateSheetMetalInput(
  document: ProjectDocument,
  input: SheetMetalInput
): void {
  if (!findSketch(document, input.sketchId)) {
    throw new Error('Sheet metal needs an existing sketch for its blank.');
  }
  if (!Array.isArray(input.profiles) || input.profiles.length === 0) {
    throw new Error('Sheet metal needs at least one sketch cell as its blank.');
  }
  const value = (label: string, param: ParamValue) =>
    resolvedModelingValue(document, `sheet metal ${label}`, param);
  const positive = (label: string, param: ParamValue) => {
    const resolved = value(label, param);
    if (!(resolved > 0) || !Number.isFinite(resolved)) {
      throw new Error(`Sheet metal ${label} must be greater than 0.`);
    }
    return resolved;
  };
  const kFactor = (label: string, param: ParamValue) => {
    const resolved = value(label, param);
    if (!(resolved > 0 && resolved < 1)) {
      throw new Error(
        `Sheet metal ${label} must be greater than 0 and less than 1.`
      );
    }
  };
  const relief = (label: string, entry: SheetMetalRelief | undefined) => {
    if (entry === undefined) return;
    if (!SHEET_METAL_RELIEF_SHAPES.has(entry.shape)) {
      throw new Error(`Unknown ${label} shape ${String(entry.shape)}.`);
    }
    if (entry.width !== undefined) positive(`${label} width`, entry.width);
    if (entry.extension !== undefined) {
      const extension = value(`${label} extension`, entry.extension);
      if (!(extension >= 0) || !Number.isFinite(extension)) {
        throw new Error(`Sheet metal ${label} extension must not be negative.`);
      }
    }
  };
  positive('thickness', input.thickness);
  positive('inside bend radius', input.bendRadius);
  kFactor('K-factor', input.kFactor);
  if (
    input.thicknessSide !== undefined &&
    input.thicknessSide !== 'positive' &&
    input.thicknessSide !== 'negative'
  ) {
    throw new Error(
      `Unknown sheet metal thickness side ${String(input.thicknessSide)}.`
    );
  }
  if (
    input.kFactorMethod !== undefined &&
    input.kFactorMethod !== 'value' &&
    input.kFactorMethod !== 'din-6935'
  ) {
    throw new Error(
      `Unknown sheet metal K-factor method ${String(input.kFactorMethod)}.`
    );
  }
  relief('relief', input.relief);
  if (
    input.materialPresetId !== undefined &&
    !sheetMetalMaterialById(input.materialPresetId)
  ) {
    throw new Error(
      `Unknown sheet metal material ${String(input.materialPresetId)}.`
    );
  }
  if (input.gaugeId !== undefined && !sheetMetalGaugeById(input.gaugeId)) {
    throw new Error(`Unknown sheet metal gauge ${String(input.gaugeId)}.`);
  }
  if (
    input.fixedPoint !== undefined &&
    (!Array.isArray(input.fixedPoint) ||
      input.fixedPoint.length !== 2 ||
      !input.fixedPoint.every(
        (coordinate) =>
          typeof coordinate === 'number' && Number.isFinite(coordinate)
      ))
  ) {
    throw new Error(
      'The sheet metal fixed point needs two finite coordinates.'
    );
  }
  if (!Array.isArray(input.bends)) {
    throw new Error('Sheet metal needs a bend table (it may be empty).');
  }
  if (input.bends.length > MAX_SHEET_METAL_BENDS) {
    throw new Error(
      `Sheet metal holds at most ${MAX_SHEET_METAL_BENDS} bends.`
    );
  }
  const ids = new Set<string>();
  const lines = new Set<string>();
  input.bends.forEach((bend, index) => {
    const label = `bend ${index + 1}`;
    if (typeof bend.id !== 'string' || !SHEET_METAL_BEND_ID.test(bend.id)) {
      throw new Error(
        `Sheet metal ${label} needs an id of letters, digits, "-" or "_".`
      );
    }
    if (ids.has(bend.id)) {
      throw new Error(`Sheet metal bend id ${bend.id} is used twice.`);
    }
    ids.add(bend.id);
    const sketch = bend.line ? findSketch(document, bend.line.sketchId) : null;
    const object = bend.line
      ? ownEntry(document.nodes, bend.line.objectId)
      : undefined;
    if (
      !sketch ||
      !sketch.objectIds.includes(bend.line.objectId) ||
      object?.kind !== 'sketch-object' ||
      object.data.objectKind !== 'line'
    ) {
      throw new Error(`Sheet metal ${label} needs a straight sketch line.`);
    }
    if (lines.has(bend.line.objectId)) {
      throw new Error(`Sheet metal ${label} reuses another bend's line.`);
    }
    lines.add(bend.line.objectId);
    const angle = value(`${label} angle`, bend.angleDeg);
    if (!(angle > 0 && angle <= SHEET_METAL_MAX_BEND_ANGLE_DEG)) {
      throw new Error(
        `Sheet metal ${label} angle must be greater than 0° and at most ${SHEET_METAL_MAX_BEND_ANGLE_DEG}°.`
      );
    }
    if (bend.direction !== 'up' && bend.direction !== 'down') {
      throw new Error(`Sheet metal ${label} direction must be up or down.`);
    }
    if (
      bend.position !== undefined &&
      !SHEET_METAL_BEND_POSITIONS.has(bend.position)
    ) {
      throw new Error(
        `Unknown sheet metal ${label} position ${String(bend.position)}.`
      );
    }
    if (
      bend.position === 'outside-mold-line' &&
      angle > SHEET_METAL_MOLD_LINE_MAX_ANGLE_DEG
    ) {
      throw new Error(
        `Sheet metal ${label} is placed by its outside mold line, which needs an angle of at most ${SHEET_METAL_MOLD_LINE_MAX_ANGLE_DEG}°.`
      );
    }
    if (bend.radius !== undefined) {
      positive(`${label} inside radius`, bend.radius);
    }
    if (bend.kFactor !== undefined) kFactor(`${label} K-factor`, bend.kFactor);
    relief(`${label} relief`, bend.relief);
  });
}

/** Schema v53: the most thread starts the kernel's thread generator builds. */
const MAX_THREAD_STARTS = 16;
/** Schema v53: the steepest flank the kernel's thread generator builds. */
const MAX_THREAD_FLANK_DEG = 75;

/**
 * Structural checks for a thread feature. Whether the form fits the picked
 * face (a boss too small, a root reaching the axis, a span past the face) is
 * the kernel's call and surfaces as its typed refusal at rebuild.
 */
function validateThreadInput(
  document: ProjectDocument,
  input: ThreadInput
): void {
  validateBodyTarget(document, input.targetBodyId);
  if (typeof input.faceHash !== 'number') {
    throw new Error('A thread needs a cylindrical face.');
  }
  const value = (label: string, param: ParamValue | undefined) =>
    param === undefined
      ? undefined
      : resolvedModelingValue(document, `thread ${label}`, param);
  const positive = (label: string, param: ParamValue | undefined) => {
    const resolved = value(label, param);
    if (resolved !== undefined && !(resolved > 0)) {
      throw new Error(`Thread ${label} must resolve to a positive value.`);
    }
    return resolved;
  };
  const nonNegative = (label: string, param: ParamValue | undefined) => {
    const resolved = value(label, param);
    if (resolved !== undefined && !(resolved >= 0)) {
      throw new Error(`Thread ${label} must not be negative.`);
    }
    return resolved;
  };
  positive('major diameter', input.majorDiameter);
  const pitch = positive('pitch', input.pitch);
  positive('length', input.length);
  nonNegative('offset', input.offset);
  nonNegative('clearance', input.clearance);
  value('phase', input.phaseDeg);
  const chamfer = value('chamfer angle', input.chamferAngleDeg);
  if (chamfer !== undefined && !(chamfer > 0 && chamfer < 90)) {
    throw new Error(
      'Thread chamfer angle must be strictly between 0 and 90 degrees.'
    );
  }
  // Schema v57: an end takes a chamfer or a runout, not both.
  for (const [end, chamfered, runout] of [
    ['start', input.chamferStart, input.runoutStart],
    ['end', input.chamferEnd, input.runoutEnd]
  ] as const) {
    if (chamfered && runout) {
      throw new Error(
        `A thread's ${end} takes a chamfer or a runout, not both.`
      );
    }
  }
  const pipe = input.profile === 'npt' || input.profile === 'bspt';
  if (
    !pipe &&
    input.profile !== 'iso-metric' &&
    input.profile !== 'printable' &&
    input.profile !== 'custom'
  ) {
    throw new Error(`Unknown thread profile ${String(input.profile)}.`);
  }
  if (input.pipeSize !== undefined) {
    if (!pipe) {
      throw new Error('Only an NPT or BSPT pipe thread takes a pipe size.');
    }
    if (!isPipeThreadSize(input.pipeSize)) {
      throw new Error(
        `Pipe thread sizes are ${PIPE_THREAD_SIZES.join(', ')}; ${String(input.pipeSize)} is not one.`
      );
    }
  }
  if (pipe) {
    // The pipe size sets the diameter and pitch, and the standard its form.
    for (const [label, present] of [
      ['diameter', input.majorDiameter],
      ['pitch', input.pitch]
    ] as const) {
      if (present !== undefined) {
        throw new Error(
          `A pipe thread takes its ${label} from its pipe size; set the size instead.`
        );
      }
    }
  }
  const starts = value('starts', input.starts);
  if (
    starts !== undefined &&
    !(Number.isInteger(starts) && starts >= 1 && starts <= MAX_THREAD_STARTS)
  ) {
    throw new Error(
      `Thread starts must be a whole number from 1 to ${MAX_THREAD_STARTS}.`
    );
  }
  const custom = [
    ['depth', input.depth],
    ['crest width', input.crestWidth],
    ['upper flank angle', input.upperFlankAngleDeg],
    ['lower flank angle', input.lowerFlankAngleDeg]
  ] as const;
  if (input.profile !== 'custom') {
    for (const [label, present] of custom) {
      if (present !== undefined) {
        throw new Error(
          pipe
            ? `Only a custom thread profile sets its ${label}; a pipe thread takes its standard's.`
            : `Only a custom thread profile sets its ${label}; this one derives it from the pitch.`
        );
      }
    }
    return;
  }
  if (pitch === undefined) {
    throw new Error('A custom thread profile needs a pitch.');
  }
  for (const [label, present] of custom) {
    if (present === undefined) {
      throw new Error(`A custom thread profile needs its ${label}.`);
    }
  }
  const depth = positive('depth', input.depth)!;
  const crest = nonNegative('crest width', input.crestWidth)!;
  const angles = [
    value('upper flank angle', input.upperFlankAngleDeg)!,
    value('lower flank angle', input.lowerFlankAngleDeg)!
  ];
  for (const angle of angles) {
    if (!(angle >= 0 && angle <= MAX_THREAD_FLANK_DEG)) {
      throw new Error(
        `Thread flank angles must be from 0° to ${MAX_THREAD_FLANK_DEG}°.`
      );
    }
  }
  const flanks = angles.reduce(
    (sum, angle) => sum + depth * Math.tan((angle * Math.PI) / 180),
    0
  );
  if (crest + flanks > pitch * (1 + 1e-9)) {
    throw new Error(
      'The crest and flanks take more than the pitch, leaving no root. Use a smaller depth, crest or flank angle, or a larger pitch.'
    );
  }
}

/** M14: the most teeth the kernel's gear generator builds. */
const MAX_GEAR_TEETH = 1000;
/** M14: the steepest helix angle the kernel's gear generator builds. */
const MAX_GEAR_HELIX_DEG = 45;
/** M14: the fewest teeth on either gear of a bevel pair. */
const MIN_BEVEL_TEETH = 4;
/** M14: the most thread starts the kernel's worm generator builds. */
const MAX_WORM_STARTS = 10;
/** M14: the fewest wheel teeth an enveloping worm is built for. */
const MIN_ENVELOPED_TEETH = 10;

/**
 * Structural checks for a gear feature. Whether the tooth form is buildable
 * (a pointed tip, a closed root land, a cylinder too small) is the kernel's
 * call and surfaces as its typed refusal at rebuild.
 */
/**
 * M17: structural checks for a standard part. The row is the catalogue's
 * (`standardPartProblem`); a length only on a screw or dowel pin, positive
 * and long enough to build; a placement with a non-zero axis.
 */
function validateStandardPartInput(
  document: ProjectDocument,
  input: StandardPartInput
): void {
  const problem = standardPartProblem(input);
  if (problem) throw new Error(problem);
  // M17 (schema v83): only a threaded part has a thread to simplify.
  if (input.thread !== undefined) {
    if (input.thread !== 'modeled' && input.thread !== 'simplified') {
      throw new Error('A thread is modeled or simplified.');
    }
    if (!standardPartIsThreaded(input.partKind)) {
      throw new Error(`A ${standardPartNoun(input)} has no thread.`);
    }
  }
  const value = (label: string, param: ParamValue) =>
    resolvedModelingValue(document, `standard part ${label}`, param);
  if (input.hole !== undefined) validateStandardPartHole(document, input);
  if (standardPartHasLength(input.partKind)) {
    // M17 (schema v77): in a hole, an absent length is matched to it.
    if (input.length === undefined) {
      if (input.hole !== undefined) return validatePlacement();
      throw new Error(`A ${standardPartNoun(input)} needs a length.`);
    }
    const length = value('length', input.length);
    const minimum =
      standardPartMinimumLengthMm(standardPartGeometry(input)) /
      millimetresPerUnit(document.units);
    if (!(length > minimum - 1e-9)) {
      throw new Error(
        `A ${standardPartNoun(input)} this size must be longer than ${Number(minimum.toPrecision(4))} ${document.units}.`
      );
    }
  } else if (input.length !== undefined) {
    throw new Error(
      `A ${standardPartNoun(input)} takes its height from its table, not a length.`
    );
  }
  validatePlacement();

  function validatePlacement(): void {
    if (input.origin === undefined || input.axis === undefined) {
      throw new Error('A standard part needs an origin and an axis.');
    }
    value('origin X', input.origin.x);
    value('origin Y', input.origin.y);
    value('origin Z', input.origin.z);
    const axisLength = Math.hypot(
      value('axis X', input.axis.x),
      value('axis Y', input.axis.y),
      value('axis Z', input.axis.z)
    );
    if (!(axisLength > 1e-12)) {
      throw new Error('A standard part axis must be non-zero.');
    }
    if (input.xDirection !== undefined) {
      value('x direction X', input.xDirection.x);
      value('x direction Y', input.xDirection.y);
      value('x direction Z', input.xDirection.z);
    }
  }
}

/**
 * M17 (schema v77): a part inserted into a hole names an M01 hole feature,
 * is a screw or a dowel pin, and is the size the hole takes: a screw the
 * hole's standard size, a dowel pin the hole's diameter.
 */
function validateStandardPartHole(
  document: ProjectDocument,
  input: StandardPartInput
): void {
  const hole = findFeature(document, input.hole!.featureId);
  if (!hole || hole.data.featureKind !== 'hole') {
    throw new Error('A part is inserted into a hole feature.');
  }
  if (input.partKind !== 'screw' && input.partKind !== 'dowel') {
    throw new Error('Only a screw or a dowel pin goes into a hole.');
  }
  const data = hole.data;
  const diameterMm = data.standard
    ? holeStandardDiameterMm(data.standard)
    : resolvedModelingValue(document, 'hole diameter', data.diameter) *
      millimetresPerUnit(document.units);
  const matched = standardPartForHole(
    input.partKind,
    {
      ...(data.standard
        ? {
            standard: {
              system: data.standard.system,
              size: data.standard.size,
              kind: data.standard.kind
            }
          }
        : {}),
      diameterMm,
      through: data.depthMode === 'through',
      boreMm: 0
    },
    input.system,
    input.head
  );
  if (typeof matched === 'string') throw new Error(matched);
  if (matched.system !== input.system || matched.size !== input.size) {
    throw new Error(
      `${hole.name} takes ${matched.system === 'iso' ? 'an ISO' : 'an ANSI'} ${matched.size}, not ${input.size}.`
    );
  }
}

function validateGearInput(document: ProjectDocument, input: GearInput): void {
  const value = (label: string, param: ParamValue): number => {
    const resolved = resolvedModelingValue(document, label, param);
    if (!Number.isFinite(resolved)) {
      throw new Error(`Gear ${label} must be finite.`);
    }
    return resolved;
  };
  const positive = (label: string, param: ParamValue): number => {
    const resolved = value(label, param);
    if (!(resolved > 0)) {
      throw new Error(`Gear ${label} must be greater than zero.`);
    }
    return resolved;
  };
  const bevel = input.gearType === 'bevel';
  const worm = input.gearType === 'worm';
  const wormWheel = input.gearType === 'worm-wheel';
  const enveloping = input.gearType === 'enveloping-worm';
  const envelopingWheel = input.gearType === 'enveloping-wheel';
  const toothCount = (
    label: string,
    param: ParamValue,
    min: number,
    max = MAX_GEAR_TEETH
  ): number => {
    const count = value(label, param);
    if (
      Math.abs(count - Math.round(count)) > 1e-9 ||
      count < min ||
      count > max
    ) {
      throw new Error(
        `Gear ${label} must be a whole number from ${min} to ${max}.`
      );
    }
    return count;
  };
  if (worm || enveloping) {
    toothCount('starts', input.teeth, 1, MAX_WORM_STARTS);
  } else {
    toothCount(
      'teeth',
      input.teeth,
      input.gearType === 'internal'
        ? 6
        : input.gearType === 'rack'
          ? 1
          : bevel
            ? MIN_BEVEL_TEETH
            : envelopingWheel
              ? MIN_ENVELOPED_TEETH
              : 3
    );
  }
  if (worm || wormWheel) {
    const starts = worm
      ? value('starts', input.teeth)
      : input.mateTeeth === undefined
        ? undefined
        : toothCount('worm starts', input.mateTeeth, 1, MAX_WORM_STARTS);
    if (starts === undefined) {
      throw new Error('A worm wheel needs its worm’s thread starts.');
    }
    if (worm && input.mateTeeth !== undefined) {
      throw new Error('A worm takes no mate; its teeth are its starts.');
    }
    if (input.diameterFactor === undefined) {
      throw new Error('A worm gear needs the worm’s diameter factor.');
    }
    // tan γ = z₁ / q: the lead angle stays within 45° while q ≥ z₁.
    if (positive('diameter factor', input.diameterFactor) < starts) {
      throw new Error(
        'The worm’s lead angle exceeds 45°: use a diameter factor of at least its starts.'
      );
    }
    // The worm's thread winds by its hand with no helix angle of its own;
    // the wheel's follows from the lead angle. Both are new bodies.
    const kind = worm ? 'worm' : 'worm wheel';
    for (const [label, present] of [
      ['profile shift', input.profileShift],
      ['helix angle', input.helixAngleDeg],
      ['herringbone', input.herringbone],
      ['shaft angle', input.shaftAngleDeg],
      ['rim diameter', input.rimDiameter],
      ['back depth', input.backDepth],
      ['target body', input.targetBodyId],
      ['fit', input.fit]
    ] as const) {
      if (present !== undefined) {
        throw new Error(`A ${kind} takes no ${label}.`);
      }
    }
  } else if (enveloping) {
    if (input.mateTeeth === undefined) {
      throw new Error('An enveloping worm needs its wheel’s tooth count.');
    }
    const wheel = toothCount(
      'wheel teeth',
      input.mateTeeth,
      MIN_ENVELOPED_TEETH
    );
    if (wheel < 2 * value('starts', input.teeth)) {
      throw new Error(
        'An enveloping worm’s wheel needs at least two teeth per start.'
      );
    }
    if (input.diameterFactor === undefined) {
      throw new Error('An enveloping worm needs its diameter factor.');
    }
    positive('diameter factor', input.diameterFactor);
    // The thread is cut by the wheel's straight teeth, so it has no shift,
    // fillet or helix of its own, and it is a new body.
    for (const [label, present] of [
      ['profile shift', input.profileShift],
      ['root fillet', input.rootFillet],
      ['helix angle', input.helixAngleDeg],
      ['herringbone', input.herringbone],
      ['shaft angle', input.shaftAngleDeg],
      ['rim diameter', input.rimDiameter],
      ['back depth', input.backDepth],
      ['target body', input.targetBodyId],
      ['fit', input.fit]
    ] as const) {
      if (present !== undefined) {
        throw new Error(`An enveloping worm takes no ${label}.`);
      }
    }
  } else if (envelopingWheel) {
    if (input.mateTeeth === undefined) {
      throw new Error('An enveloping wheel needs its worm’s thread starts.');
    }
    const starts = toothCount(
      'worm starts',
      input.mateTeeth,
      1,
      MAX_WORM_STARTS
    );
    if (value('teeth', input.teeth) < 2 * starts) {
      throw new Error(
        'An enveloping wheel needs at least two teeth per worm start.'
      );
    }
    if (input.diameterFactor === undefined) {
      throw new Error('An enveloping wheel needs its worm’s diameter factor.');
    }
    positive('diameter factor', input.diameterFactor);
    if (input.wormLength === undefined) {
      throw new Error('An enveloping wheel needs its worm’s length.');
    }
    // How far the worm reaches along its hourglass, and whether it cuts
    // into the teeth near the faces, is the kernel's check.
    positive('worm length', input.wormLength);
    // The teeth are the straight-sided teeth that cut the worm, so they
    // have no shift, fillet or helix of their own, and it is a new body.
    for (const [label, present] of [
      ['profile shift', input.profileShift],
      ['root fillet', input.rootFillet],
      ['helix angle', input.helixAngleDeg],
      ['herringbone', input.herringbone],
      ['shaft angle', input.shaftAngleDeg],
      ['rim diameter', input.rimDiameter],
      ['back depth', input.backDepth],
      ['target body', input.targetBodyId],
      ['fit', input.fit]
    ] as const) {
      if (present !== undefined) {
        throw new Error(`An enveloping wheel takes no ${label}.`);
      }
    }
  } else if (input.diameterFactor !== undefined) {
    throw new Error('Only a worm gear takes a diameter factor.');
  }
  if (input.wormLength !== undefined && !envelopingWheel) {
    throw new Error('Only an enveloping wheel takes a worm length.');
  }
  if (input.throated !== undefined) {
    if (typeof input.throated !== 'boolean') {
      throw new Error('Gear throated must be true or false.');
    }
    if (input.throated && !wormWheel) {
      throw new Error('Only a worm wheel can be throated.');
    }
  }
  if (input.outsideDiameter !== undefined) {
    if (input.throated !== true && !envelopingWheel) {
      throw new Error(
        'Only a throated worm wheel or an enveloping wheel takes an outside diameter.'
      );
    }
    // Whether it clears the tips and stays inside the throat torus is the
    // kernel's check, which needs the worm's dimensions.
    positive('outside diameter', input.outsideDiameter);
  }
  if (bevel) {
    if (input.mateTeeth === undefined) {
      throw new Error('A bevel gear needs its mate’s tooth count.');
    }
    toothCount('mate teeth', input.mateTeeth, MIN_BEVEL_TEETH);
    if (input.shaftAngleDeg !== undefined) {
      const shaft = value('shaft angle', input.shaftAngleDeg);
      if (!(shaft > 0 && shaft < 180)) {
        throw new Error('Gear shaft angle must be above 0° and below 180°.');
      }
    }
    // The straight bevel form has no shift, fillet or helix, and is a new
    // body only.
    for (const [label, present] of [
      ['profile shift', input.profileShift],
      ['root fillet', input.rootFillet],
      ['helix angle', input.helixAngleDeg],
      ['hand', input.hand],
      ['herringbone', input.herringbone],
      ['rim diameter', input.rimDiameter],
      ['back depth', input.backDepth],
      ['target body', input.targetBodyId],
      ['fit', input.fit]
    ] as const) {
      if (present !== undefined) {
        throw new Error(`A bevel gear takes no ${label}.`);
      }
    }
  } else if (
    !worm &&
    !wormWheel &&
    !enveloping &&
    !envelopingWheel &&
    (input.mateTeeth !== undefined || input.shaftAngleDeg !== undefined)
  ) {
    throw new Error('Only a bevel gear takes a mate and a shaft angle.');
  }
  if (input.pressureAngleDeg !== undefined) {
    const angle = value('pressure angle', input.pressureAngleDeg);
    if (!(angle > 0 && angle <= 45)) {
      throw new Error('Gear pressure angle must be above 0° and at most 45°.');
    }
  }
  if (input.backlash !== undefined && value('backlash', input.backlash) < 0) {
    throw new Error('Gear backlash must not be negative.');
  }
  if (input.addendum !== undefined) positive('addendum', input.addendum);
  if (input.dedendum !== undefined) positive('dedendum', input.dedendum);
  if (
    input.rootFillet !== undefined &&
    value('root fillet', input.rootFillet) < 0
  ) {
    throw new Error('Gear root fillet must not be negative.');
  }
  if (input.profileShift !== undefined) {
    const shift = value('profile shift', input.profileShift);
    if (input.gearType === 'rack' && shift !== 0) {
      throw new Error('A rack has no profile shift.');
    }
  }
  if (input.phaseDeg !== undefined) {
    const phase = value('phase', input.phaseDeg);
    if (input.gearType === 'rack' && phase !== 0) {
      throw new Error('A rack takes no phase; place it with its origin.');
    }
  }
  if (input.helixAngleDeg !== undefined) {
    const helix = value('helix angle', input.helixAngleDeg);
    if (!(helix >= 0 && helix <= MAX_GEAR_HELIX_DEG)) {
      throw new Error(
        `Gear helix angle must be from 0° to ${MAX_GEAR_HELIX_DEG}°.`
      );
    }
    if (input.gearType === 'rack' && helix !== 0) {
      throw new Error('A rack cannot be helical.');
    }
  }
  if (input.herringbone !== undefined) {
    if (typeof input.herringbone !== 'boolean') {
      throw new Error('Gear herringbone must be true or false.');
    }
    const helix =
      input.helixAngleDeg === undefined
        ? 0
        : value('helix angle', input.helixAngleDeg);
    if (input.herringbone && !(helix > 0)) {
      throw new Error('A herringbone gear needs a helix angle above 0°.');
    }
  }
  if (
    input.hand !== undefined &&
    input.hand !== 'right' &&
    input.hand !== 'left'
  ) {
    throw new Error('Gear hand must be right or left.');
  }

  if (input.targetBodyId !== undefined) {
    validateBodyTarget(document, input.targetBodyId);
    if (typeof input.faceHash !== 'number') {
      throw new Error('Gear teeth on a body need its cylindrical face.');
    }
    if (input.gearType === 'rack') {
      throw new Error('A rack cannot be cut into a cylinder.');
    }
    // Schema v55: the teeth may cover part of the face. Whether they stay
    // on it needs the face's length, which is the build's check.
    if (input.faceWidth !== undefined) {
      positive('face width', input.faceWidth);
    }
    if (input.offset !== undefined && value('offset', input.offset) < 0) {
      throw new Error('Gear teeth offset must not be negative.');
    }
    if (
      input.anchor !== undefined &&
      input.anchor !== 'start' &&
      input.anchor !== 'end'
    ) {
      throw new Error('Gear teeth anchor must be start or end.');
    }
    for (const [label, present] of [
      ['origin', input.origin],
      ['axis', input.axis],
      ['x direction', input.xDirection],
      ['bore diameter', input.boreDiameter],
      ['rim diameter', input.rimDiameter],
      ['back depth', input.backDepth]
    ] as const) {
      if (present !== undefined) {
        throw new Error(
          `Gear teeth on a body take their ${label} from the body.`
        );
      }
    }
    if (input.fit === 'module') {
      if (input.pitch === undefined) {
        throw new Error('A gear sized by module needs a pitch.');
      }
      positive('pitch', input.pitch);
    } else if (input.pitch !== undefined) {
      throw new Error(
        "A gear that keeps the cylinder's diameter solves its own pitch."
      );
    }
    return;
  }

  if (input.fit !== undefined) {
    throw new Error('Only teeth on a body choose a fit.');
  }
  if (input.offset !== undefined || input.anchor !== undefined) {
    throw new Error('Only teeth on a body take an offset along the face.');
  }
  if (input.pitch === undefined) {
    throw new Error('A new gear needs a pitch.');
  }
  positive('pitch', input.pitch);
  if (input.faceWidth === undefined) {
    throw new Error('A new gear needs a face width.');
  }
  positive('face width', input.faceWidth);
  if (input.origin === undefined || input.axis === undefined) {
    throw new Error('A new gear needs an origin and an axis.');
  }
  for (const [label, component] of [
    ['origin X', input.origin.x],
    ['origin Y', input.origin.y],
    ['origin Z', input.origin.z]
  ] as const) {
    value(label, component);
  }
  const axisLength = Math.hypot(
    value('axis X', input.axis.x),
    value('axis Y', input.axis.y),
    value('axis Z', input.axis.z)
  );
  if (!(axisLength > 1e-12)) {
    throw new Error('Gear axis must be non-zero.');
  }
  if (input.xDirection !== undefined) {
    value('x direction X', input.xDirection.x);
    value('x direction Y', input.xDirection.y);
    value('x direction Z', input.xDirection.z);
  }
  if (input.boreDiameter !== undefined) {
    if (
      input.gearType !== 'external' &&
      !bevel &&
      !worm &&
      !wormWheel &&
      !enveloping &&
      !envelopingWheel
    ) {
      throw new Error('Only an external, bevel or worm gear takes a bore.');
    }
    positive('bore diameter', input.boreDiameter);
  }
  if (input.gearType === 'internal') {
    if (input.rimDiameter === undefined) {
      throw new Error('An internal gear needs a rim diameter.');
    }
    positive('rim diameter', input.rimDiameter);
  } else if (input.rimDiameter !== undefined) {
    throw new Error('Only an internal gear takes a rim.');
  }
  if (input.backDepth !== undefined) {
    if (input.gearType !== 'rack') {
      throw new Error('Only a rack takes a back depth.');
    }
    positive('back depth', input.backDepth);
  }
}

function validatePositiveModelingValue(
  document: ProjectDocument,
  label: string,
  value: ParamValue
): void {
  if (resolvedModelingValue(document, label, value) <= 0) {
    throw new Error(`${label} must be greater than zero.`);
  }
}

function validateShellInput(
  document: ProjectDocument,
  input: ShellInput
): void {
  validateBodyTarget(document, input.targetBodyId);
  validatePositiveModelingValue(document, 'Shell thickness', input.thickness);
  const hashes = new Set(input.openingFaceHashes);
  if (hashes.size === 0 || hashes.size !== input.openingFaceHashes.length) {
    throw new Error('Shell opening faces must be a nonempty unique set.');
  }
  if (!input.openingFaceReferences) {
    return;
  }
  // Replay binds each opening by the reference whose `currentHash` is its
  // hash, and an opening with none by its hash, so a set may name some of
  // its openings and not others (#3245): an unnamed face beside a named one.
  const referenceHashes = new Set(
    input.openingFaceReferences.map((reference) => reference.currentHash)
  );
  if (
    referenceHashes.size === 0 ||
    referenceHashes.size !== input.openingFaceReferences.length ||
    [...referenceHashes].some((hash) => !hashes.has(hash))
  ) {
    throw new Error(
      'Shell opening-face references must uniquely match their legacy hashes.'
    );
  }
}

/** M06: a rib braces an existing body with a positive thickness. */
function validateRibInput(document: ProjectDocument, input: RibInput): void {
  validateBodyTarget(document, input.targetBodyId);
  validatePositiveModelingValue(document, 'Rib thickness', input.thickness);
  const sketch = findSketch(document, input.profile.sketchId);
  if (!sketch) throw new Error('The rib profile sketch no longer exists.');
  if (
    input.profile.entityIds.length === 0 ||
    input.profile.entityIds.some((id) => !sketch.objectIds.includes(id))
  ) {
    throw new Error('The rib profile names a curve its sketch does not hold.');
  }
}

/** M12: a wrap's body, face and regions exist, and its depth is positive. */
function validateWrapInput(document: ProjectDocument, input: WrapInput): void {
  validateBodyTarget(document, input.targetBodyId);
  validatePositiveModelingValue(document, 'Wrap depth', input.depth);
  if (!findSketch(document, input.sketchId))
    throw new Error('The wrap sketch no longer exists.');
  if (input.profiles.length === 0)
    throw new Error('A wrap needs at least one sketch region.');
  if (input.faceReference?.kind !== 'face')
    throw new Error('A wrap needs its cylindrical face by lineage.');
}

function validateModelingFeatureUpdate(
  document: ProjectDocument,
  input: FeatureUpdateInput
): void {
  const preview = updateFeature(document, input);
  const feature = findFeature(preview, input.featureId)!;
  validateFeatureHistoryPosition(preview, input.featureId);
  // M11: a re-pick that would re-point a later reference at another body's
  // face is refused by name, never rebound. A check, not part of the edit:
  // a command log recorded before it replays unchanged.
  if (feature.data.featureKind === 'boolean') {
    assertBooleanRepickKeepsReferences(
      document,
      feature.featureId,
      feature.data.targetBodyIds
    );
  }
  switch (feature.data.featureKind) {
    case 'extrude':
      validateExtrudeInput(
        preview,
        {
          name: feature.name,
          sketchId: feature.data.sketchId,
          distance: feature.data.distance,
          operation: feature.data.operation,
          targetBodyId: feature.data.targetBodyId,
          profile: feature.data.profile,
          profiles: feature.data.profiles,
          ...(feature.data.toFace ? { toFace: feature.data.toFace } : {}),
          ...(feature.data.startPlane
            ? { startPlane: feature.data.startPlane }
            : {})
        },
        feature.bodyId
      );
      // The creation-time guard keys off `input.ids`, which an update never
      // carries; the stored feature knows its own result body directly.
      if (
        feature.data.targetBodyId !== undefined &&
        feature.data.targetBodyId === feature.bodyId
      ) {
        throw new Error('An extrusion cannot target its own result body.');
      }
      break;
    case 'revolve':
      if (!findSketch(preview, feature.data.sketchId)) {
        throw new Error('Revolve requires an existing sketch.');
      }
      break;
    case 'loft':
      if (feature.data.sections.length < 2) {
        throw new Error('Loft requires at least two profile sections.');
      }
      for (const section of feature.data.sections) {
        if (!findSketch(preview, section.sketchId)) {
          throw new Error(`Loft sketch ${section.sketchId} not found.`);
        }
      }
      break;
    case 'sweep': {
      if (!findSketch(preview, feature.data.profile.sketchId)) {
        throw new Error('Sweep profile sketch not found.');
      }
      const pathSketch = findSketch(preview, feature.data.path.sketchId);
      if (!pathSketch || feature.data.path.entityIds.length === 0) {
        throw new Error('Sweep path sketch is unavailable or empty.');
      }
      // A guide rail is one more sketch the sweep depends on, so an edit has
      // to be held to the same checks the path is.
      const guide = feature.data.guide;
      if (guide) {
        const guideSketch = findSketch(preview, guide.sketchId);
        if (!guideSketch || guide.entityIds.length === 0) {
          throw new Error('Sweep guide rail sketch is unavailable or empty.');
        }
        const guideObjects = new Set(guideSketch.objectIds);
        if (guide.entityIds.some((id) => !guideObjects.has(id))) {
          throw new Error(
            'Sweep guide rail references a missing sketch entity.'
          );
        }
      }
      break;
    }
    case 'helical-sweep':
      if (!findSketch(preview, feature.data.profile.sketchId)) {
        throw new Error('Helical sweep profile sketch not found.');
      }
      break;
    case 'boolean': {
      const targetBodyIds = feature.data.targetBodyIds;
      if (targetBodyIds.length < 2) {
        throw new Error('Boolean operations need at least two target bodies.');
      }
      if (new Set(targetBodyIds).size !== targetBodyIds.length) {
        throw new Error(
          'Boolean operations cannot target the same body twice.'
        );
      }
      const known = new Set(preview.bodyOrder);
      for (const bodyId of targetBodyIds) {
        if (!known.has(bodyId)) {
          throw new Error(`Boolean target body ${bodyId} not found.`);
        }
      }
      if (
        feature.bodyId !== undefined &&
        targetBodyIds.includes(feature.bodyId)
      ) {
        throw new Error('A boolean cannot target its own result body.');
      }
      break;
    }
    case 'transform':
      if (!preview.bodyOrder.includes(feature.data.targetBodyId)) {
        throw new Error(
          `Transform target body ${feature.data.targetBodyId} not found.`
        );
      }
      if (
        feature.data.copy &&
        ((feature.bodyId !== undefined &&
          feature.data.targetBodyId === feature.bodyId) ||
          transformStampBodyIds(feature.data).includes(
            feature.data.targetBodyId
          ))
      ) {
        throw new Error('A copy cannot target its own body.');
      }
      break;
    case 'direct-edit':
      validateBodyTarget(preview, feature.data.targetBodyId);
      validateDirectEditReference({
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        operation: feature.data.operation
      });
      break;
    case 'fillet': {
      validateBodyTarget(preview, feature.data.targetBodyId);
      const filletInput: EdgeModifierInput = {
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        edgeHashes: feature.data.edgeHashes,
        edgeReferences: feature.data.edgeReferences,
        size: feature.data.radius,
        ...(feature.data.endRadius !== undefined
          ? { endRadius: feature.data.endRadius }
          : {}),
        ...(feature.data.radiusLaw !== undefined
          ? { radiusLaw: feature.data.radiusLaw }
          : {})
      };
      validateEdgeReferences(filletInput);
      validateEdgeModifierBlend(preview, 'fillet', filletInput);
      break;
    }
    case 'chamfer': {
      validateBodyTarget(preview, feature.data.targetBodyId);
      const chamferInput: EdgeModifierInput = {
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        edgeHashes: feature.data.edgeHashes,
        edgeReferences: feature.data.edgeReferences,
        size: feature.data.distance,
        ...(feature.data.angleDeg !== undefined
          ? { angleDeg: feature.data.angleDeg }
          : {}),
        ...(feature.data.distance2 !== undefined
          ? { distance2: feature.data.distance2 }
          : {})
      };
      validateEdgeReferences(chamferInput);
      validateEdgeModifierBlend(preview, 'chamfer', chamferInput);
      break;
    }
    case 'pattern':
      validateBodyTarget(preview, feature.data.targetBodyId);
      validatePatternDefinition(preview, feature.data, feature.featureId);
      break;
    case 'mirror':
      validateMirrorInput(preview, {
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        plane: feature.data.plane
      });
      break;
    case 'split':
      validateSplitInput(preview, {
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        plane: feature.data.plane,
        ...(feature.data.tools ? { tools: feature.data.tools } : {})
      });
      break;
    case 'hole':
      validateHoleInput(
        preview,
        {
          name: feature.name,
          ...feature.data
        },
        feature.featureId
      );
      break;
    case 'gear': {
      const { featureKind: _kind, ...gear } = feature.data;
      validateGearInput(preview, { name: feature.name, ...gear });
      break;
    }
    case 'thread': {
      const { featureKind: _kind, ...thread } = feature.data;
      validateThreadInput(preview, { name: feature.name, ...thread });
      break;
    }
    case 'sheet-metal': {
      const { featureKind: _kind, ...sheet } = feature.data;
      validateSheetMetalInput(preview, { name: feature.name, ...sheet });
      break;
    }
    case 'standard-part': {
      const { featureKind: _kind, ...part } = feature.data;
      validateStandardPartInput(preview, { name: feature.name, ...part });
      break;
    }
    case 'custom-feature': {
      validateBodyTarget(preview, feature.data.targetBodyId);
      validateCustomFeature(preview, feature.data, feature.featureId);
      // The instance being edited is a publication too: its own version
      // may not take other source in place.
      const before = findFeature(document, input.featureId)?.data;
      if (
        before?.featureKind === 'custom-feature' &&
        before.script.id === feature.data.script.id &&
        before.script.version === feature.data.script.version &&
        before.script.digest !== feature.data.script.digest
      )
        throw new Error(
          `${before.script.id} ${before.script.version} is already published in this project with other source; publish the change as a new version.`
        );
      break;
    }
    case 'shell':
      validateShellInput(preview, {
        name: feature.name,
        targetBodyId: feature.data.targetBodyId,
        openingFaceHashes: feature.data.openingFaceHashes,
        openingFaceReferences: feature.data.openingFaceReferences,
        thickness: feature.data.thickness
      });
      break;
    case 'rib': {
      const { featureKind: _kind, ...rib } = feature.data;
      validateRibInput(preview, { name: feature.name, ...rib });
      break;
    }
    case 'wrap': {
      const { featureKind: _kind, ...wrap } = feature.data;
      validateWrapInput(preview, { name: feature.name, ...wrap });
      break;
    }
    case 'solid-offset':
      validateBodyTarget(preview, feature.data.targetBodyId);
      validatePositiveModelingValue(
        preview,
        'Solid offset distance',
        feature.data.distance
      );
      break;
    case 'draft':
      validateBodyTarget(preview, feature.data.targetBodyId);
      if (feature.data.faceHashes.length === 0) {
        throw new Error('Draft requires at least one face.');
      }
      break;
    case 'thicken':
      validateBodyTarget(preview, feature.data.targetBodyId);
      break;
  }
}

// Every factory resolves the IDs the operation will create *before* the
// command is serialized, so replaying a command log rebuilds the exact same
// entity graph. Without this, commands that reference earlier results
// (extrude -> sketch, boolean/transform -> bodies) would dangle on replay.
/** Mesh formats whose import names its format in undo and the log. */
const MESH_IMPORT_FORMATS = new Set([
  'stl',
  '3mf',
  'obj',
  'glb',
  'gltf',
  'ply'
]);

/**
 * The undo and Activity log label of a mesh import: the source file's format
 * ("Import 3MF mesh"), or a format-neutral "Import mesh" when the name gives
 * none. Every mesh format shares one command, and its label used to say STL
 * whatever was imported (#1638).
 */
export function meshImportLabel(sourceName: string): string {
  const extension = /\.([a-z0-9]+)$/i.exec(sourceName.trim())?.[1];
  const format = extension?.toLowerCase();
  return format && MESH_IMPORT_FORMATS.has(format)
    ? `Import ${format.toUpperCase()} mesh`
    : 'Import mesh';
}

export const commandFactories = {
  addPrimitive(payload: PrimitiveInput): CommandDefinition<PrimitiveInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'primitive.add',
      `Add ${payload.primitiveKind}`,
      withIds,
      (document) => addPrimitiveFeature(document, withIds)
    );
  },
  addSketch(payload: SketchInput): CommandDefinition<SketchInput> {
    const { objects } = resolveSketchInput(payload);
    const withIds = {
      ...payload,
      ids: payload.ids ?? createSketchFeatureIds(Math.max(objects.length, 1))
    };
    const label =
      objects.length === 1
        ? `Add ${objects[0]!.objectKind} sketch`
        : 'Add sketch';
    return makeCommand(
      'sketch.add',
      label,
      withIds,
      (document) => addSketchFeature(document, withIds).document
    );
  },
  addSketchObjects(
    payload: SketchObjectAddInput,
    label = 'Add sketch geometry'
  ): CommandDefinition<SketchObjectAddInput> {
    const withIds = {
      ...payload,
      ids: payload.ids ?? {
        objectNodeIds: payload.objects.map(() => toEntityId(createId('ent')))
      }
    };
    return makeCommand(
      'sketch.object.add',
      label,
      withIds,
      (document) => addSketchObjects(document, withIds).document,
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  updateSketchObject(
    input: SketchObjectUpdateInput,
    label = 'Edit sketch geometry'
  ): CommandDefinition<SketchObjectUpdateInput> {
    // F06: no payload can say who wrote it. A `derivedFrom` marker from a
    // patch, History text, a stored log or any other caller is dropped; the
    // parameter re-solve's writes are marked out of band
    // (`parameterResolvedSketchUpdate`).
    const { derivedFrom: _claimed, ...payload } =
      input as SketchObjectUpdateInput & { derivedFrom?: unknown };
    return makeCommand(
      'sketch.object.update',
      label,
      payload,
      (document) => updateSketchObject(document, payload),
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  deleteSketchObject(
    payload: SketchObjectDeleteInput,
    label = 'Delete sketch geometry'
  ): CommandDefinition<SketchObjectDeleteInput> {
    return makeCommand(
      'sketch.object.delete',
      label,
      payload,
      (document) => deleteSketchObject(document, payload),
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  addSketchConstraint(
    payload: SketchConstraintAddInput,
    label = 'Add sketch constraint'
  ): CommandDefinition<SketchConstraintAddInput> {
    const withIds = {
      ...payload,
      ids: payload.ids ?? {
        constraintId: toSketchConstraintId(createId('scon'))
      }
    };
    return makeCommand(
      'sketch.constraint.add',
      label,
      withIds,
      (document) => addSketchConstraint(document, withIds).document,
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  deleteSketchConstraint(
    payload: SketchConstraintDeleteInput,
    label = 'Delete sketch constraint'
  ): CommandDefinition<SketchConstraintDeleteInput> {
    return makeCommand(
      'sketch.constraint.delete',
      label,
      payload,
      (document) => deleteSketchConstraint(document, payload),
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  setSketchDimensionLabelPosition(
    payload: SketchDimensionLabelPositionInput,
    label = 'Move driving dimension label'
  ): CommandDefinition<SketchDimensionLabelPositionInput> {
    return makeCommand(
      'sketch.constraint.label-position',
      label,
      payload,
      (document) => setSketchDimensionLabelPosition(document, payload),
      (document) => {
        const sketch = findSketch(document, payload.sketchId);
        if (!sketch) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
        if (
          !sketch.constraints?.some(
            (constraint) => constraint.constraintId === payload.constraintId
          )
        ) {
          throw new Error(
            `Sketch ${payload.sketchId} has no constraint ${payload.constraintId}.`
          );
        }
      }
    );
  },
  addSketchComposite(
    payload: SketchCompositeAddInput,
    label = 'Group sketch geometry'
  ): CommandDefinition<SketchCompositeAddInput> {
    const withIds = {
      ...payload,
      ids: payload.ids ?? { compositeId: createSketchCompositeId() }
    };
    return makeCommand(
      'sketch.composite.add',
      label,
      withIds,
      (document) => addSketchComposite(document, withIds).document,
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  releaseSketchPromotionStructure(
    payload: SketchPromotionReleaseInput,
    label = 'Release shape constraints'
  ): CommandDefinition<SketchPromotionReleaseInput> {
    const snapshot = deepClone(payload);
    const command = makeCommand(
      'sketch.promotion.release',
      label,
      snapshot,
      (document) => releaseSketchPromotionStructure(document, snapshot)
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  convertLegacySketchObject(
    payload: LegacySketchConversionInput,
    label = 'Convert to editable edges'
  ): CommandDefinition<LegacySketchConversionInput> {
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? {
        promotionId: createId('sprm'),
        edgeIds: Array.from({ length: MAX_SKETCH_POLYGON_SIDES }, () =>
          toEntityId(createId('ent'))
        ),
        centerSpokeId: toEntityId(createId('ent')),
        helperIds: [toEntityId(createId('ent'))]
      }
    });
    const command = makeCommand(
      'sketch.legacy.convert',
      label,
      withIds,
      (document) => convertLegacySketchObject(document, withIds)
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  addSketchReferenceDimension(
    payload: SketchReferenceDimensionAddInput,
    label = 'Add reference dimension'
  ): CommandDefinition<SketchReferenceDimensionAddInput> {
    // The topology snapshot belongs to this command, not a caller's live
    // composite or a later edited input object.
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? { annotationId: createSketchReferenceAnnotationId() }
    });
    const command = makeCommand(
      'reference-dimension.add',
      label,
      withIds,
      (document) => addSketchReferenceDimension(document, withIds).document
    );
    return {
      ...command,
      // A recorded log entry must not share the command's mutable payload.
      serialize: () => deepClone(command.serialize())
    };
  },
  deleteSketchReferenceDimension(
    payload: SketchReferenceDimensionDeleteInput,
    label = 'Delete reference dimension'
  ): CommandDefinition<SketchReferenceDimensionDeleteInput> {
    return makeCommand(
      'reference-dimension.delete',
      label,
      payload,
      (document) => deleteSketchReferenceDimension(document, payload)
    );
  },
  setSketchReferenceLabelPosition(
    payload: SketchReferenceLabelPositionInput,
    label = 'Move reference dimension label'
  ): CommandDefinition<SketchReferenceLabelPositionInput> {
    return makeCommand(
      'reference-dimension.label-position',
      label,
      payload,
      (document) => setSketchReferenceLabelPosition(document, payload)
    );
  },
  updateSketch(
    payload: SketchUpdateInput,
    label = 'Edit sketch'
  ): CommandDefinition<SketchUpdateInput> {
    return makeCommand(
      'sketch.update',
      label,
      payload,
      (document) => updateSketch(document, payload),
      (document) => {
        if (!findSketch(document, payload.sketchId)) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
      }
    );
  },
  translateSketch(
    payload: SketchTranslateInput,
    label = 'Move sketch'
  ): CommandDefinition<SketchTranslateInput> {
    return makeCommand(
      'sketch.translate',
      label,
      payload,
      (document) => translateSketch(document, payload),
      (document) => {
        if (![payload.du, payload.dv, payload.dn ?? 0].every(Number.isFinite)) {
          throw new Error('Sketch translation must be finite.');
        }
        const sketch = findSketch(document, payload.sketchId);
        if (!sketch) {
          throw new Error(`Sketch ${payload.sketchId} not found.`);
        }
        if ((payload.dn ?? 0) !== 0 && sketch.planeRef.type !== 'canonical') {
          throw new Error(
            'A face-attached sketch cannot move along its normal.'
          );
        }
      }
    );
  },
  extrudeSketch(payload: ExtrudeInput): CommandDefinition<ExtrudeInput> {
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? createBodyFeatureIds()
    });
    const command = makeCommand(
      'feature.extrude',
      'Extrude sketch',
      withIds,
      (document) => extrudeSketch(document, withIds).document,
      (document) => validateExtrudeInput(document, withIds)
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  revolveSketch(payload: RevolveInput): CommandDefinition<RevolveInput> {
    // Deep, like the extrude's: the region profile is a nested record a
    // caller or a serialized payload must not be able to reach into.
    // Every new revolve shares its axis corners (v175), whoever asks for it,
    // and the payload records it. A recorded command never passes here: it
    // replays through `revolveSketch` with the layout it has, or none.
    const withIds = deepClone({
      ...payload,
      // Only an absent layout is filled in; any other value, `null` included,
      // is the validator's to refuse.
      axisCorners:
        payload.axisCorners === undefined
          ? ('shared' as const)
          : payload.axisCorners,
      ids: payload.ids ?? createBodyFeatureIds()
    });
    const command = makeCommand(
      'feature.revolve',
      'Revolve sketch',
      withIds,
      (document) => revolveSketch(document, withIds).document,
      (document) => {
        validateProfileOperation(document, withIds);
        if (!findSketch(document, payload.sketchId)) {
          throw new Error('Revolve requires an existing sketch.');
        }
        assertFeatureProfileProvenance(withIds, document);
        if (payload.axisRef)
          validateDatumAxisRef(document, payload.axisRef, null);
      }
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  loftSections(payload: LoftInput): CommandDefinition<LoftInput> {
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? createBodyFeatureIds()
    });
    const command = makeCommand(
      'feature.loft',
      'Loft profiles',
      withIds,
      (document) => loftSections(document, withIds).document,
      (document) => {
        validateProfileOperation(document, withIds);
        if (withIds.sections.length < 2) {
          throw new Error('Loft requires at least two profile sections.');
        }
        for (const section of withIds.sections) {
          if (!findSketch(document, section.sketchId)) {
            throw new Error(`Loft sketch ${section.sketchId} not found.`);
          }
        }
      }
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  sweepProfile(payload: SweepInput): CommandDefinition<SweepInput> {
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? createBodyFeatureIds()
    });
    const command = makeCommand(
      'feature.sweep',
      'Sweep profile',
      withIds,
      (document) => sweepProfile(document, withIds).document,
      (document) => {
        validateProfileOperation(document, withIds);
        if (!findSketch(document, withIds.profile.sketchId)) {
          throw new Error('Sweep profile sketch not found.');
        }
        const pathSketch = findSketch(document, withIds.path.sketchId);
        if (!pathSketch) {
          throw new Error('Sweep path sketch not found.');
        }
        if (withIds.path.entityIds.length === 0) {
          throw new Error('Sweep requires at least one path entity.');
        }
        const available = new Set(pathSketch.objectIds);
        if (withIds.path.entityIds.some((id) => !available.has(id))) {
          throw new Error('Sweep path references a missing sketch entity.');
        }
        if (withIds.guide) {
          const guideSketch = findSketch(document, withIds.guide.sketchId);
          if (!guideSketch) {
            throw new Error('Sweep guide rail sketch not found.');
          }
          if (withIds.guide.entityIds.length === 0) {
            throw new Error('A sweep guide rail needs at least one entity.');
          }
          const guideAvailable = new Set(guideSketch.objectIds);
          if (withIds.guide.entityIds.some((id) => !guideAvailable.has(id))) {
            throw new Error(
              'Sweep guide rail references a missing sketch entity.'
            );
          }
        }
      }
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  helicalSweepProfile(
    payload: HelicalSweepInput
  ): CommandDefinition<HelicalSweepInput> {
    const withIds = deepClone({
      ...payload,
      ids: payload.ids ?? createBodyFeatureIds()
    });
    const command = makeCommand(
      'feature.helical-sweep',
      'Helical sweep profile',
      withIds,
      (document) => helicalSweepProfile(document, withIds).document,
      (document) => {
        if (!findSketch(document, withIds.profile.sketchId)) {
          throw new Error('Helical sweep profile sketch not found.');
        }
      }
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  booleanBodies(payload: BooleanInput): CommandDefinition<BooleanInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.boolean',
      `Boolean ${payload.operation}`,
      withIds,
      (document) => booleanBodies(document, withIds).document,
      (document) => {
        const known = new Set(document.bodyOrder);
        for (const bodyId of payload.targetBodyIds) {
          if (!known.has(bodyId)) {
            throw new Error(`Boolean target body ${bodyId} not found.`);
          }
        }
      }
    );
  },
  transformBody(payload: TransformInput): CommandDefinition<TransformInput> {
    // A copy (M10) owns a body, so its ids carry one; replay must recreate
    // the copy under the same BodyId for later features to keep finding it.
    const withIds = {
      ...payload,
      ids:
        payload.copy && payload.ids && !('bodyId' in payload.ids)
          ? { ...createBodyFeatureIds(), ...payload.ids }
          : (payload.ids ??
            (payload.copy ? createBodyFeatureIds() : createFeatureOnlyIds())),
      // M10: each further stamp's body is named here too, so replay keeps it.
      // Only for a count the document will accept, so an absurd one is
      // refused by validation rather than allocated first.
      ...(payload.copy &&
      !payload.stampIds &&
      transformStampsProblem(payload.stamps, payload.copy) === null &&
      (payload.stamps ?? 1) > 1
        ? { stampIds: createTransformStampIds(payload.stamps!) }
        : {})
    };
    return makeCommand(
      'feature.transform',
      transformCommandLabel(payload),
      withIds,
      (document) => transformBody(document, withIds).document,
      (document) => {
        if (!document.bodyOrder.includes(payload.targetBodyId)) {
          throw new Error(
            `Transform target body ${payload.targetBodyId} not found.`
          );
        }
        if (payload.axisRotation)
          validateDatumAxisRef(document, payload.axisRotation.axis, null);
        validateCsysAlign(document, payload.csysAlign, null);
        assertReferenceAlignSchema(payload, document.schemaVersion);
        validateReferenceAlign(
          document,
          payload.referenceAlign,
          null,
          payload.targetBodyId
        );
      }
    );
  },
  mirrorBody(payload: MirrorInput): CommandDefinition<MirrorInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.mirror',
      'Mirror body',
      withIds,
      (document) => mirrorBody(document, withIds).document,
      (document) => validateMirrorInput(document, withIds)
    );
  },
  splitBody(payload: SplitInput): CommandDefinition<SplitInput> {
    const withIds = {
      ...payload,
      ids: payload.ids ?? createSplitFeatureIds(payload.pieceSides?.length ?? 2)
    };
    return makeCommand(
      'feature.split',
      'Split body',
      withIds,
      (document) => addSplitFeature(document, withIds).document,
      (document) => validateSplitInput(document, withIds)
    );
  },
  addDatumPlane(payload: DatumPlaneInput): CommandDefinition<DatumPlaneInput> {
    const withIds = { ...payload, ids: payload.ids ?? createFeatureOnlyIds() };
    return makeCommand(
      'feature.datum-plane',
      {
        offset: 'Add offset plane',
        midplane: 'Add midplane',
        'three-point': 'Add three-point plane',
        'parallel-point': 'Add parallel plane',
        'normal-to-edge': 'Add plane square to an edge',
        'edge-angle': 'Add plane through an edge at an angle'
      }[payload.definition.kind],
      withIds,
      (document) => addDatumPlane(document, withIds).document,
      (document) =>
        validateDatumPlaneDefinition(document, withIds.definition, null)
    );
  },
  addDatumAxis(payload: DatumAxisInput): CommandDefinition<DatumAxisInput> {
    const withIds = { ...payload, ids: payload.ids ?? createFeatureOnlyIds() };
    return makeCommand(
      'feature.datum-axis',
      {
        'two-point': 'Add axis through two points',
        edge: 'Add axis along edge',
        cylinder: 'Add cylinder axis',
        'plane-intersection': 'Add axis where planes meet',
        'csys-axis': 'Add coordinate system axis',
        'face-normal': 'Add axis square to a face'
      }[payload.definition.kind],
      withIds,
      (document) => addDatumAxis(document, withIds).document,
      (document) =>
        validateDatumAxisDefinition(document, withIds.definition, null)
    );
  },
  addDatumPoint(payload: DatumPointInput): CommandDefinition<DatumPointInput> {
    const withIds = { ...payload, ids: payload.ids ?? createFeatureOnlyIds() };
    return makeCommand(
      'feature.datum-point',
      {
        offset: 'Add point',
        'edge-midpoint': 'Add point at edge midpoint',
        'arc-center': 'Add point at arc centre',
        'axis-plane': 'Add point where axis meets plane'
      }[payload.definition.kind],
      withIds,
      (document) => addDatumPoint(document, withIds).document,
      (document) =>
        validateDatumPointDefinition(document, withIds.definition, null)
    );
  },
  addDatumCsys(payload: DatumCsysInput): CommandDefinition<DatumCsysInput> {
    const withIds = { ...payload, ids: payload.ids ?? createFeatureOnlyIds() };
    return makeCommand(
      'feature.datum-csys',
      'Add coordinate system',
      withIds,
      (document) => addDatumCsys(document, withIds).document,
      (document) =>
        validateDatumCsysDefinition(document, withIds.definition, null)
    );
  },
  holeBody(payload: HoleInput): CommandDefinition<HoleInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.hole',
      'Drill hole',
      withIds,
      (document) => holeBody(document, withIds).document,
      (document) => validateHoleInput(document, withIds)
    );
  },
  gearBody(payload: GearInput): CommandDefinition<GearInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.gear',
      payload.targetBodyId === undefined ? 'Add gear' : 'Cut gear teeth',
      withIds,
      (document) => gearBody(document, withIds).document,
      (document) => validateGearInput(document, withIds)
    );
  },
  /** M16: a sheet-metal part from sketch cells; `bends` may be empty. */
  sheetMetalBody(payload: SheetMetalInput): CommandDefinition<SheetMetalInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.sheet-metal',
      'Add sheet metal',
      withIds,
      (document) => sheetMetalBody(document, withIds).document,
      (document) => validateSheetMetalInput(document, withIds)
    );
  },
  /**
   * M16: replaces a sheet-metal feature's rule fields and bend table in one
   * transaction (one `feature.update` command, so one undo step).
   */
  updateSheetMetal(
    payload: SheetMetalUpdateInput
  ): CommandDefinition<FeatureUpdateInput> {
    return commandFactories.updateFeature(
      {
        featureId: payload.featureId,
        ...(payload.name === undefined ? {} : { name: payload.name }),
        data: {
          featureKind: 'sheet-metal',
          ...payload.rule,
          ...(payload.bends === undefined ? {} : { bends: payload.bends })
        },
        ...(payload.clear && payload.clear.length > 0
          ? { clearData: [...payload.clear] }
          : {})
      },
      'Edit sheet metal'
    );
  },
  /** M17: a standard part from its standard's table, as a new body. */
  standardPartBody(
    payload: StandardPartInput
  ): CommandDefinition<StandardPartInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.standard-part',
      `Add ${standardPartNoun(payload)}`,
      withIds,
      (document) => standardPartBody(document, withIds).document,
      (document) => validateStandardPartInput(document, withIds)
    );
  },
  threadBody(payload: ThreadInput): CommandDefinition<ThreadInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.thread',
      'Add thread',
      withIds,
      (document) => threadBody(document, withIds).document,
      (document) => validateThreadInput(document, withIds)
    );
  },
  ribBody(payload: RibInput): CommandDefinition<RibInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.rib',
      'Add rib',
      withIds,
      (document) => ribBody(document, withIds).document,
      (document) => validateRibInput(document, withIds)
    );
  },
  wrapBody(payload: WrapInput): CommandDefinition<WrapInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.wrap',
      payload.mode === 'emboss'
        ? 'Emboss onto cylinder'
        : 'Engrave into cylinder',
      withIds,
      (document) => wrapBody(document, withIds).document,
      (document) => validateWrapInput(document, withIds)
    );
  },
  shellBody(payload: ShellInput): CommandDefinition<ShellInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.shell',
      'Shell body',
      withIds,
      (document) => shellBody(document, withIds).document,
      (document) => validateShellInput(document, withIds)
    );
  },
  offsetSolidBody(
    payload: SolidOffsetInput
  ): CommandDefinition<SolidOffsetInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.solid-offset',
      'Offset solid',
      withIds,
      (document) => offsetSolidBody(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validatePositiveModelingValue(
          document,
          'Solid offset distance',
          payload.distance
        );
      }
    );
  },
  draftBody(payload: DraftInput): CommandDefinition<DraftInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.draft',
      'Draft faces',
      withIds,
      (document) => draftBody(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        if (payload.faceHashes.length === 0) {
          throw new Error('Draft requires at least one face.');
        }
      }
    );
  },
  thickenFace(payload: ThickenInput): CommandDefinition<ThickenInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.thicken',
      'Thicken face',
      withIds,
      (document) => thickenFace(document, withIds).document,
      (document) => validateBodyTarget(document, payload.targetBodyId)
    );
  },
  directEditBody(payload: DirectEditInput): CommandDefinition<DirectEditInput> {
    const withIds = {
      ...authoredDirectEdit(payload),
      ids: payload.ids ?? createFeatureOnlyIds()
    };
    return makeCommand(
      'feature.direct-edit',
      payload.name,
      withIds,
      (document) => directEditBody(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validateDirectEditReference(payload);
      }
    );
  },
  /**
   * A face push/pull: appended as an Offset face, or, when the newest
   * feature is `foldInto` and already moved this face, folded into it
   * (`faceOffsetFold`). `foldInto` is the planner's word that the feature
   * built cleanly in the state the drag was planned on
   * (`faceOffsetFoldTarget`), and names that state; without it, or on any
   * other state, the push appends. Whether the fold
   * still applies is decided on the document the command is applied to,
   * never when it is built. Its own `serialize` is the appended form; a
   * manager records the resolved command — a `feature.update` (or
   * `feature.delete` when the moves cancel out) of that feature — so
   * replay, collaboration and undo see exactly what happened, in commands
   * every build knows, and the permission is never stored.
   */
  offsetFace(
    payload: DirectEditInput,
    foldInto?: FaceOffsetFoldPermission
  ): CommandDefinition<DirectEditInput> {
    const append = commandFactories.directEditBody(payload);
    const resolve = (document: ProjectDocument): AnyCommand => {
      const fold = faceOffsetFold(document, append.payload, foldInto);
      if (!fold) return append;
      if (fold.kind === 'remove') {
        // A feature something still depends on stays, and the move appends.
        if (featureDeleteRefusal(document, fold.featureId)) return append;
        return {
          ...commandFactories.deleteFeature(
            { featureId: fold.featureId },
            payload.name
          ),
          amends: fold.featureId
        };
      }
      return {
        ...commandFactories.updateFeature(
          {
            featureId: fold.featureId,
            data: { featureKind: 'direct-edit', operation: fold.operation }
          },
          payload.name
        ),
        amends: fold.featureId
      };
    };
    return {
      ...append,
      resolve,
      validate: (document) => resolve(document).validate(document),
      apply: (document) => resolve(document).apply(document)
    };
  },
  filletEdges(
    payload: EdgeModifierInput
  ): CommandDefinition<EdgeModifierInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.fillet',
      'Fillet edges',
      withIds,
      (document) => filletEdges(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validateEdgeReferences(payload);
        validateEdgeModifierBlend(document, 'fillet', payload);
      }
    );
  },
  chamferEdges(
    payload: EdgeModifierInput
  ): CommandDefinition<EdgeModifierInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.chamfer',
      'Chamfer edges',
      withIds,
      (document) => chamferEdges(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validateEdgeReferences(payload);
        validateEdgeModifierBlend(document, 'chamfer', payload);
      }
    );
  },
  /** L15: a custom feature running an embedded, pinned script. */
  customFeature(
    payload: CustomFeatureInput
  ): CommandDefinition<CustomFeatureInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.custom-feature',
      `Add ${payload.name}`,
      withIds,
      (document) => customFeatureBody(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validateCustomFeature(document, payload, null);
      }
    );
  },
  patternBody(payload: PatternInput): CommandDefinition<PatternInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'feature.pattern',
      `${
        payload.patternKind === 'linear'
          ? 'Linear'
          : payload.patternKind === 'grid'
            ? 'Grid'
            : payload.patternKind === 'points'
              ? 'Point'
              : payload.patternKind === 'path'
                ? 'Path'
                : payload.patternKind === 'mirror'
                  ? 'Mirror'
                  : 'Circular'
      } pattern`,
      withIds,
      (document) => patternBody(document, withIds).document,
      (document) => {
        validateBodyTarget(document, payload.targetBodyId);
        validatePatternDefinition(document, payload, null);
        if (payload.axisRef) {
          if (payload.patternKind !== 'circular') {
            throw new Error(
              'Only a circular pattern turns about a datum axis.'
            );
          }
          validateDatumAxisRef(document, payload.axisRef, null);
        }
      }
    );
  },
  updateFeature(
    payload: FeatureUpdateInput,
    label = 'Edit feature'
  ): CommandDefinition<FeatureUpdateInput> {
    const snapshot = deepClone(payload);
    const command = makeCommand(
      'feature.update',
      label,
      snapshot,
      (document) => updateFeature(document, snapshot),
      (document) => validateModelingFeatureUpdate(document, snapshot)
    );
    return { ...command, serialize: () => deepClone(command.serialize()) };
  },
  moveFeature(
    payload: FeatureMoveInput,
    label = 'Reorder feature'
  ): CommandDefinition<FeatureMoveInput> {
    return makeCommand(
      'feature.reorder',
      label,
      payload,
      (document) => moveFeature(document, payload),
      (document) => validateFeatureReorder(document, payload)
    );
  },
  deleteFeature(
    payload: FeatureDeleteInput,
    label = 'Delete feature'
  ): CommandDefinition<FeatureDeleteInput> {
    return makeCommand(
      'feature.delete',
      label,
      payload,
      (document) => deleteFeature(document, payload),
      (document) => {
        if (!findFeature(document, payload.featureId)) {
          throw new Error(`Feature ${payload.featureId} not found.`);
        }
      }
    );
  },
  setParameter(
    payload: ParameterSetInput
  ): CommandDefinition<ParameterSetInput> {
    const withIds = { ...payload, ids: payload.ids ?? createParameterIds() };
    return makeCommand(
      'parameter.set',
      `Set parameter ${payload.name}`,
      withIds,
      (document) => setParameter(document, withIds)
    );
  },
  configureParameterToggle(
    payload: ParameterToggleInput
  ): CommandDefinition<ParameterToggleInput> {
    const withIds = { ...payload, ids: payload.ids ?? createParameterIds() };
    return makeCommand(
      'parameter.configure-toggle',
      `Configure on/off parameter ${payload.name}`,
      withIds,
      (document) => configureParameterToggle(document, withIds)
    );
  },
  setParameterExposed(
    payload: ParameterExposeInput
  ): CommandDefinition<ParameterExposeInput> {
    return makeCommand(
      'parameter.expose',
      `${payload.exposed ? 'Show' : 'Hide'} parameter ${payload.name} in Tweak`,
      payload,
      (document) => setParameterExposed(document, payload)
    );
  },
  setParameterDescription(
    payload: ParameterDescribeInput
  ): CommandDefinition<ParameterDescribeInput> {
    return makeCommand(
      'parameter.describe',
      `Describe parameter ${payload.name}`,
      payload,
      (document) => setParameterDescription(document, payload)
    );
  },
  renameParameter(
    payload: ParameterRenameInput
  ): CommandDefinition<ParameterRenameInput> {
    return makeCommand(
      'parameter.rename',
      `Rename parameter ${payload.name} to ${payload.newName}`,
      payload,
      (document) => renameParameter(document, payload)
    );
  },
  deleteParameter(
    payload: ParameterDeleteInput
  ): CommandDefinition<ParameterDeleteInput> {
    return makeCommand(
      'parameter.delete',
      `Delete parameter ${payload.name}`,
      payload,
      (document) => deleteParameter(document, payload),
      (document) => validateParameterDelete(document, payload)
    );
  },
  importMesh(payload: ImportedMeshInput): CommandDefinition<ImportedMeshInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'import.mesh',
      meshImportLabel(payload.sourceName),
      withIds,
      (document) => importMeshBody(document, withIds).document
    );
  },
  importStep(payload: ImportedStepInput): CommandDefinition<ImportedStepInput> {
    const withIds = { ...payload, ids: payload.ids ?? createBodyFeatureIds() };
    return makeCommand(
      'import.step',
      'Import editable STEP solid',
      withIds,
      (document) => importStepBody(document, withIds).document
    );
  },
  importShaprGuided(
    payload: ShaprGuidedImportInput
  ): CommandDefinition<ShaprGuidedImportInput> {
    const withIds = {
      ...payload,
      importId: payload.importId ?? toShaprImportId(createId('shapr')),
      step: {
        ...payload.step,
        ids: payload.step.ids ?? createBodyFeatureIds()
      }
    };
    return makeCommand(
      'import.shapr-guided',
      'Import Shapr3D project with exact STEP witness',
      withIds,
      (document) => importShaprGuided(document, withIds).document
    );
  },
  renameNode(payload: NodeRenameInput): CommandDefinition<NodeRenameInput> {
    return makeCommand(
      'node.rename',
      `Rename to ${payload.name}`,
      payload,
      (document) => renameNode(document, payload)
    );
  },
  setNodeMetadata(
    payload: NodeMetadataInput,
    label = 'Edit properties'
  ): CommandDefinition<NodeMetadataInput> {
    return makeCommand('node.metadata.set', label, payload, (document) =>
      setNodeMetadata(document, payload)
    );
  },
  addDrawingSheet(
    payload: DrawingSheetAddInput
  ): CommandDefinition<DrawingSheetAddInput> {
    return makeCommand(
      'drawing.sheet.add',
      `Add drawing ${payload.sheet.name}`,
      payload,
      (document) => addDrawingSheet(document, payload)
    );
  },
  updateDrawingSheet(
    payload: DrawingSheetUpdateInput,
    label = payload.source ? 'Update drawing' : 'Edit drawing sheet'
  ): CommandDefinition<DrawingSheetUpdateInput> {
    // v156: a fresh format change works out its own tolerance pin, so a
    // caller that states none never reinterprets a tolerance; a logged one
    // replays with the payload it was recorded with.
    const derived: DrawingSheetUpdateInput =
      payload.format !== undefined && payload.pinToleranceUnits === undefined
        ? { ...payload, derivePinToleranceUnits: true }
        : payload;
    return makeCommand('drawing.sheet.update', label, derived, (document) =>
      updateDrawingSheet(document, derived)
    );
  },
  deleteDrawingSheet(
    payload: DrawingSheetDeleteInput
  ): CommandDefinition<DrawingSheetDeleteInput> {
    return makeCommand(
      'drawing.sheet.delete',
      'Delete drawing',
      payload,
      (document) => deleteDrawingSheet(document, payload)
    );
  },
  addDrawingView(
    payload: DrawingViewAddInput
  ): CommandDefinition<DrawingViewAddInput> {
    return makeCommand(
      'drawing.view.add',
      'Add drawing view',
      payload,
      (document) => addDrawingView(document, payload)
    );
  },
  updateDrawingView(
    payload: DrawingViewUpdateInput,
    label = payload.centerMm
      ? 'Move drawing view'
      : payload.configurationId !== undefined
        ? 'Set view configuration'
        : 'Edit drawing view'
  ): CommandDefinition<DrawingViewUpdateInput> {
    return makeCommand('drawing.view.update', label, payload, (document) =>
      updateDrawingView(document, payload)
    );
  },
  deleteDrawingView(
    payload: DrawingViewDeleteInput
  ): CommandDefinition<DrawingViewDeleteInput> {
    return makeCommand(
      'drawing.view.delete',
      'Delete drawing view',
      payload,
      (document) => deleteDrawingView(document, payload)
    );
  },
  addAssemblyComponents(
    payload: AssemblyComponentsAddInput
  ): CommandDefinition<AssemblyComponentsAddInput> {
    return makeCommand(
      'assembly.components.add',
      payload.components.length === 1
        ? `Add ${payload.components[0]?.name ?? 'component'} to the assembly`
        : `Add ${payload.components.length} components`,
      payload,
      (document) => addAssemblyComponents(document, payload)
    );
  },
  updateAssemblyComponent(
    payload: AssemblyComponentUpdateInput,
    label = payload.grounded === true
      ? 'Ground component'
      : payload.grounded === false
        ? 'Unground component'
        : payload.placement
          ? 'Move component'
          : payload.configurationId !== undefined
            ? 'Set component configuration'
            : 'Edit component'
  ): CommandDefinition<AssemblyComponentUpdateInput> {
    return makeCommand(
      'assembly.component.update',
      label,
      payload,
      (document) => updateAssemblyComponent(document, payload)
    );
  },
  deleteAssemblyComponent(
    payload: AssemblyComponentDeleteInput
  ): CommandDefinition<AssemblyComponentDeleteInput> {
    return makeCommand(
      'assembly.component.delete',
      'Remove component',
      payload,
      (document) => deleteAssemblyComponent(document, payload)
    );
  },
  addAssemblyJoint(
    payload: AssemblyJointAddInput
  ): CommandDefinition<AssemblyJointAddInput> {
    return makeCommand(
      'assembly.joint.add',
      `Add joint ${payload.joint.name}`,
      payload,
      (document) => addAssemblyJoint(document, payload)
    );
  },
  updateAssemblyJoint(
    payload: AssemblyJointUpdateInput,
    label = 'Edit joint'
  ): CommandDefinition<AssemblyJointUpdateInput> {
    return makeCommand('assembly.joint.update', label, payload, (document) =>
      updateAssemblyJoint(document, payload)
    );
  },
  deleteAssemblyJoint(
    payload: AssemblyJointDeleteInput
  ): CommandDefinition<AssemblyJointDeleteInput> {
    return makeCommand(
      'assembly.joint.delete',
      'Delete joint',
      payload,
      (document) => deleteAssemblyJoint(document, payload)
    );
  },
  setAssemblyPose(
    payload: AssemblyPoseSetInput,
    label = 'Move joint'
  ): CommandDefinition<AssemblyPoseSetInput> {
    return makeCommand('assembly.pose.set', label, payload, (document) =>
      setAssemblyPose(document, payload)
    );
  },
  saveAssemblyPosition(
    payload: AssemblyPositionSaveInput
  ): CommandDefinition<AssemblyPositionSaveInput> {
    return makeCommand(
      'assembly.position.save',
      `Save position ${payload.name}`,
      payload,
      (document) => saveAssemblyPosition(document, payload)
    );
  },
  deleteAssemblyPosition(
    payload: AssemblyPositionDeleteInput
  ): CommandDefinition<AssemblyPositionDeleteInput> {
    return makeCommand(
      'assembly.position.delete',
      'Delete position',
      payload,
      (document) => deleteAssemblyPosition(document, payload)
    );
  },
  setAssemblyStudy(
    payload: AssemblyStudySetInput,
    label = 'Edit animation'
  ): CommandDefinition<AssemblyStudySetInput> {
    return makeCommand('assembly.study.set', label, payload, (document) =>
      setAssemblyStudy(document, payload)
    );
  },
  setAssemblyExplode(
    payload: AssemblyExplodeSetInput,
    label = 'Move exploded part'
  ): CommandDefinition<AssemblyExplodeSetInput> {
    return makeCommand('assembly.explode.set', label, payload, (document) =>
      setAssemblyExplode(document, payload)
    );
  },
  deleteAssemblyStudy(
    payload: AssemblyStudyDeleteInput
  ): CommandDefinition<AssemblyStudyDeleteInput> {
    return makeCommand(
      'assembly.study.delete',
      'Delete animation',
      payload,
      (document) => deleteAssemblyStudy(document, payload)
    );
  },
  addAssemblyCoupling(
    payload: AssemblyCouplingAddInput,
    label = 'Couple joints'
  ): CommandDefinition<AssemblyCouplingAddInput> {
    return makeCommand('assembly.coupling.add', label, payload, (document) =>
      addAssemblyCoupling(document, payload)
    );
  },
  updateAssemblyCoupling(
    payload: AssemblyCouplingUpdateInput,
    label = 'Edit coupling'
  ): CommandDefinition<AssemblyCouplingUpdateInput> {
    return makeCommand('assembly.coupling.update', label, payload, (document) =>
      updateAssemblyCoupling(document, payload)
    );
  },
  deleteAssemblyCoupling(
    payload: AssemblyCouplingDeleteInput
  ): CommandDefinition<AssemblyCouplingDeleteInput> {
    return makeCommand(
      'assembly.coupling.delete',
      'Remove coupling',
      payload,
      (document) => deleteAssemblyCoupling(document, payload)
    );
  },
  createObjectFolder(
    payload: ObjectFolderCreateInput
  ): CommandDefinition<ObjectFolderCreateInput> {
    return makeCommand(
      'objectFolder.create',
      `New folder ${payload.name}`,
      payload,
      (document) => createObjectFolder(document, payload)
    );
  },
  renameObjectFolder(
    payload: ObjectFolderRenameInput,
    label = `Rename folder to ${payload.name}`
  ): CommandDefinition<ObjectFolderRenameInput> {
    return makeCommand('objectFolder.rename', label, payload, (document) =>
      renameObjectFolder(document, payload)
    );
  },
  deleteObjectFolder(
    payload: ObjectFolderDeleteInput,
    label = 'Delete folder'
  ): CommandDefinition<ObjectFolderDeleteInput> {
    return makeCommand('objectFolder.delete', label, payload, (document) =>
      deleteObjectFolder(document, payload)
    );
  },
  moveToObjectFolder(
    payload: ObjectFolderMoveInput,
    label = 'Move to folder'
  ): CommandDefinition<ObjectFolderMoveInput> {
    return makeCommand('objectFolder.move', label, payload, (document) =>
      moveToObjectFolder(document, payload)
    );
  },
  createConfigurations(
    payload: ConfigurationCreateInput,
    label = 'Add configurations'
  ): CommandDefinition<ConfigurationCreateInput> {
    return makeCommand('configuration.create', label, payload, (document) =>
      createConfigurations(document, payload)
    );
  },
  deleteConfigurations(
    label = 'Remove configurations'
  ): CommandDefinition<Record<string, never>> {
    return makeCommand('configuration.delete', label, {}, (document) =>
      deleteConfigurations(document)
    );
  },
  addConfigurationRow(
    payload: ConfigurationRowAddInput,
    label = `Add configuration ${payload.name}`
  ): CommandDefinition<ConfigurationRowAddInput> {
    return makeCommand('configuration.row.add', label, payload, (document) =>
      addConfigurationRow(document, payload)
    );
  },
  renameConfigurationRow(
    payload: ConfigurationRowRenameInput,
    label = `Rename configuration to ${payload.name}`
  ): CommandDefinition<ConfigurationRowRenameInput> {
    return makeCommand('configuration.row.rename', label, payload, (document) =>
      renameConfigurationRow(document, payload)
    );
  },
  deleteConfigurationRow(
    payload: ConfigurationRowDeleteInput,
    label = 'Delete configuration'
  ): CommandDefinition<ConfigurationRowDeleteInput> {
    return makeCommand('configuration.row.delete', label, payload, (document) =>
      deleteConfigurationRow(document, payload)
    );
  },
  addConfigurationColumn(
    payload: ConfigurationColumnAddInput,
    label = 'Add configuration column'
  ): CommandDefinition<ConfigurationColumnAddInput> {
    return makeCommand('configuration.column.add', label, payload, (document) =>
      addConfigurationColumn(document, payload)
    );
  },
  deleteConfigurationColumn(
    payload: ConfigurationColumnDeleteInput,
    label = 'Remove configuration column'
  ): CommandDefinition<ConfigurationColumnDeleteInput> {
    return makeCommand(
      'configuration.column.delete',
      label,
      payload,
      (document) => deleteConfigurationColumn(document, payload)
    );
  },
  setConfigurationCell(
    payload: ConfigurationCellSetInput,
    label = 'Edit configuration'
  ): CommandDefinition<ConfigurationCellSetInput> {
    return makeCommand('configuration.cell.set', label, payload, (document) =>
      setConfigurationCell(document, payload)
    );
  },
  activateConfiguration(
    payload: ConfigurationActivateInput,
    label = 'Switch configuration'
  ): CommandDefinition<ConfigurationActivateInput> {
    return makeCommand('configuration.activate', label, payload, (document) =>
      activateConfiguration(document, payload)
    );
  },
  setPrintClearance(
    payload: PrintClearanceSetInput,
    label = payload.value === null
      ? 'Clear print clearance'
      : 'Set print clearance'
  ): CommandDefinition<PrintClearanceSetInput> {
    return makeCommand('printClearance.set', label, payload, (document) =>
      setPrintClearance(document, payload)
    );
  },
  setDisplayUnits(
    payload: DisplayUnitsSetInput,
    label = payload.units === null
      ? 'Show lengths in project units'
      : `Show lengths in ${UNIT_SYSTEM_WORDS[payload.units]}`
  ): CommandDefinition<DisplayUnitsSetInput> {
    return makeCommand('displayUnits.set', label, payload, (document) =>
      setDisplayUnits(document, payload)
    );
  },
  /** F02 (schema v176): what the listed bodies are made of. */
  setBodyMaterial(
    payload: BodyMaterialSetInput,
    label = payload.material.kind === 'unit'
      ? 'Clear material'
      : `Set material to ${describeMassDensitySelection(payload.material)}`
  ): CommandDefinition<BodyMaterialSetInput> {
    return makeCommand('bodyMaterial.set', label, payload, (document) =>
      setBodyMaterial(document, payload)
    );
  },
  /**
   * I03 (schema v154): converts the stored units by a payload the kernel
   * authored (`prepareUnitsConversion`). Applying it needs no kernel: the
   * pure transform and the recorded reference map, exactly as replay does.
   * A refusal throws before anything is logged.
   */
  convertUnits(
    payload: UnitsConvertInput,
    label = unitsConvertLabel(payload.from, payload.to)
  ): CommandDefinition<UnitsConvertInput> {
    return makeCommand('units.convert', label, payload, (document) =>
      applyUnitsConversion(document, payload)
    );
  },
  addDrawingAnnotation(
    payload: DrawingAnnotationAddInput
  ): CommandDefinition<DrawingAnnotationAddInput> {
    return makeCommand(
      'drawing.annotation.add',
      payload.annotation.kind === 'note'
        ? 'Add note'
        : isDrawingGeometryAnnotation(payload.annotation)
          ? 'Add mark'
          : 'Add dimension',
      payload,
      (document) => addDrawingAnnotation(document, payload),
      // v156: a fresh edit states no tolerance finer than the floor; a
      // logged one replays as it was recorded.
      (document) => assertDrawingAnnotationToleranceFloor(document, payload)
    );
  },
  updateDrawingAnnotation(
    payload: DrawingAnnotationUpdateInput,
    label = payload.annotation.kind === 'note' ? 'Edit note' : 'Edit dimension'
  ): CommandDefinition<DrawingAnnotationUpdateInput> {
    return makeCommand(
      'drawing.annotation.update',
      label,
      payload,
      (document) => updateDrawingAnnotation(document, payload),
      (document) => assertDrawingAnnotationToleranceFloor(document, payload)
    );
  },
  deleteDrawingAnnotation(
    payload: DrawingAnnotationDeleteInput,
    label = 'Delete annotation'
  ): CommandDefinition<DrawingAnnotationDeleteInput> {
    return makeCommand(
      'drawing.annotation.delete',
      label,
      payload,
      (document) => deleteDrawingAnnotation(document, payload)
    );
  },
  addReferenceImage(
    payload: ReferenceImageAddInput
  ): CommandDefinition<ReferenceImageAddInput> {
    return makeCommand(
      'reference-image.add',
      `Insert image ${payload.image.name}`,
      payload,
      (document) => addReferenceImage(document, payload)
    );
  },
  updateReferenceImage(
    payload: ReferenceImageUpdateInput,
    label = 'Edit image'
  ): CommandDefinition<ReferenceImageUpdateInput> {
    return makeCommand('reference-image.update', label, payload, (document) =>
      updateReferenceImage(document, payload)
    );
  },
  deleteReferenceImage(
    payload: ReferenceImageDeleteInput
  ): CommandDefinition<ReferenceImageDeleteInput> {
    return makeCommand(
      'reference-image.delete',
      'Delete image',
      payload,
      (document) => deleteReferenceImage(document, payload)
    );
  },
  /** D07 (v106): a datum feature or feature control frame on the model. */
  addModelPmi(payload: ModelPmiAddInput): CommandDefinition<ModelPmiAddInput> {
    return makeCommand(
      'pmi.add',
      payload.annotation.kind === 'datum-feature'
        ? `Add datum ${payload.annotation.letter}`
        : 'Add feature control frame',
      payload,
      (document) => addModelPmi(document, payload)
    );
  },
  updateModelPmi(
    payload: ModelPmiUpdateInput,
    label = 'Edit PMI'
  ): CommandDefinition<ModelPmiUpdateInput> {
    return makeCommand('pmi.update', label, payload, (document) =>
      updateModelPmi(document, payload)
    );
  },
  deleteModelPmi(
    payload: ModelPmiDeleteInput
  ): CommandDefinition<ModelPmiDeleteInput> {
    return makeCommand('pmi.delete', 'Delete PMI', payload, (document) =>
      deleteModelPmi(document, payload)
    );
  },
  /** L16 (v178): how a part is held and loaded. */
  addSimulationStudy(
    payload: SimulationStudyAddInput
  ): CommandDefinition<SimulationStudyAddInput> {
    return makeCommand('study.add', 'Add study', payload, (document) =>
      addSimulationStudy(document, payload)
    );
  },
  /** The label names the part of the study that changed. */
  updateSimulationStudy(
    payload: SimulationStudyUpdateInput,
    label = 'Edit study'
  ): CommandDefinition<SimulationStudyUpdateInput> {
    return makeCommand('study.update', label, payload, (document) =>
      updateSimulationStudy(document, payload)
    );
  },
  deleteSimulationStudy(
    payload: SimulationStudyDeleteInput
  ): CommandDefinition<SimulationStudyDeleteInput> {
    return makeCommand('study.delete', 'Delete study', payload, (document) =>
      deleteSimulationStudy(document, payload)
    );
  }
};

function assertParameterName(name: string): void {
  // document-core also rejects the built-in identifiers (pi, min, round, ...),
  // which setParameter would otherwise throw on mid-transaction.
  if (!isValidParameterName(name)) {
    throw new Error(
      `Parameter name "${name}" is not usable: use letters, digits, and underscores, and avoid the built-in names.`
    );
  }
}

/**
 * Resolves the parameter values this proposal will produce, so the rest of the
 * patch can be checked against real numbers.
 *
 * `setParameter` stores any string verbatim, and a broken expression only
 * surfaces later as a non-fatal build warning whose body silently goes missing.
 * A proposal is machine-authored, so reject it at conversion time instead.
 *
 * Parameters may reference each other in any order, so this mirrors
 * getParameterScope's fixed-point pass over the proposal's own parameters
 * layered on the document's. Anything still unresolved afterwards is a genuine
 * fault — an unknown identifier, a non-finite result, or a reference cycle —
 * and re-evaluating it surfaces the real reason.
 */
function projectedParameterScope(
  document: ProjectDocument,
  proposal: CadPatchProposal
): Record<string, number> {
  const base = getParameterScope(document).scope;
  // A private copy of the kinds, renamed and deleted alongside the values,
  // so a renamed typed parameter keeps its quantity in the projection.
  const kinds: Record<string, ParameterKind> = { ...parameterKindsOf(base) };
  const scope = withParameterKinds({ ...base }, kinds);
  const pending = new Map<string, string>();
  for (const operation of proposal.operations) {
    if (operation.kind === 'set_parameter') {
      assertParameterName(operation.name);
      pending.set(operation.name, operation.expression);
    } else if (operation.kind === 'rename_parameter') {
      // Project the final name set: expressions elsewhere in the proposal must
      // read the post-rename name. A dimension bound to the old name before
      // the rename would be rewritten by the rename itself, but the projection
      // is order-free, so proposals are told to rename first, then bind.
      assertParameterName(operation.newName);
      const pendingExpression = pending.get(operation.name);
      if (pendingExpression !== undefined) {
        pending.delete(operation.name);
        pending.set(operation.newName, pendingExpression);
      }
      const renamedValue = ownEntry(scope, operation.name);
      if (renamedValue !== undefined) {
        scope[operation.newName] = renamedValue;
        delete scope[operation.name];
      }
      const renamedKind = ownEntry(kinds, operation.name);
      if (renamedKind !== undefined) {
        kinds[operation.newName] = renamedKind;
        delete kinds[operation.name];
      }
    } else if (operation.kind === 'delete_parameter') {
      pending.delete(operation.name);
      delete scope[operation.name];
      delete kinds[operation.name];
    }
  }

  let progressed = true;
  while (progressed && pending.size > 0) {
    progressed = false;
    for (const [name, expression] of [...pending]) {
      try {
        scope[name] = evaluateExpression(expression, scope, {
          documentUnits: document.units
        });
        pending.delete(name);
        progressed = true;
      } catch {
        // May depend on a parameter this proposal has not resolved yet.
      }
    }
  }

  for (const [name, expression] of pending) {
    let reason = 'evaluation failed.';
    try {
      evaluateExpression(expression, scope, {
        documentUnits: document.units
      });
    } catch (error) {
      reason = error instanceof Error ? error.message : reason;
    }
    // An identifier that is unresolved only because it is another stuck
    // parameter means the proposal's parameters reference each other in a loop,
    // which reads very differently from a name that simply does not exist.
    const cyclic = [...pending.keys()].some((other) =>
      reason.includes(`"${other}"`)
    );
    throw new Error(
      cyclic
        ? `Parameter "${name}" cannot be resolved: its expression "${expression}" depends on itself through another parameter.`
        : `Parameter "${name}" has an invalid expression "${expression}": ${reason}`
    );
  }
  return scope;
}

/**
 * Uses the same resolver the kernel uses, so the boundary check accepts exactly
 * what the build will accept — `evaluateExpression` alone would let a non-finite
 * result through and fail later with the body silently missing.
 */
function assertEvaluableExpression(
  scope: Record<string, number>,
  label: string,
  value: ParamValue,
  documentUnits: UnitSystem = 'mm'
): void {
  try {
    resolveParamValue(value, scope, label, documentUnits);
  } catch (error) {
    throw new Error(
      `${label} has an invalid expression "${String(value)}": ${
        error instanceof Error ? error.message : 'evaluation failed.'
      }`,
      { cause: error }
    );
  }
}

/**
 * Every ParamValue an operation carries may be an expression string, and an
 * unreadable one is accepted verbatim by document-core — the body then silently
 * fails to build and leaves only a warning. Check them all up front.
 */
function assertOperationExpressions(
  operation: CadPatchProposal['operations'][number],
  scope: Record<string, number>,
  documentUnits: UnitSystem = 'mm'
): void {
  const vector = (
    label: string,
    value: { x: ParamValue; y: ParamValue; z: ParamValue }
  ) => {
    assertEvaluableExpression(scope, `${label}.x`, value.x, documentUnits);
    assertEvaluableExpression(scope, `${label}.y`, value.y, documentUnits);
    assertEvaluableExpression(scope, `${label}.z`, value.z, documentUnits);
  };
  const datumSource = (label: string, source: CadDatumPlaneSourceV2) => {
    if (source.type === 'canonical')
      assertEvaluableExpression(
        scope,
        `${label} source offset`,
        source.offset,
        documentUnits
      );
  };
  const datumPoint = (label: string, point: CadDatumPointSource) => {
    if (point.type === 'point') vector(label, point.point);
  };
  const datumPlane = (label: string, definition: CadDatumPlaneDefinitionV2) => {
    switch (definition.kind) {
      case 'offset':
        datumSource(label, definition.source);
        assertEvaluableExpression(
          scope,
          `${label} offset`,
          definition.offset,
          documentUnits
        );
        break;
      case 'midplane':
        definition.sources.forEach((source) => datumSource(label, source));
        break;
      case 'three-point':
        definition.points.forEach((point, index) =>
          datumPoint(`${label} point ${index + 1}`, point)
        );
        break;
      case 'parallel-point':
        datumSource(label, definition.source);
        datumPoint(`${label} point`, definition.point);
        break;
    }
  };
  const datumAxis = (label: string, definition: CadDatumAxisDefinition) => {
    if (definition.kind === 'two-point')
      definition.points.forEach((point, index) =>
        datumPoint(`${label} point ${index + 1}`, point)
      );
    else if (definition.kind === 'plane-intersection')
      definition.sources.forEach((source) => datumSource(label, source));
  };
  // Text carries fields that are text, not dimensions — the string itself, a
  // font family id, a style, an alignment. Feeding those to the expression
  // evaluator would reject every valid text object, so they are named here
  // rather than guessed at from their runtime type.
  const nonDimensionKeys = new Set([
    'objectKind',
    'construction',
    'text',
    'fontFamily',
    'fontStyle',
    'align',
    // A spline's method is a word; its points are checked one by one below.
    'method'
  ]);
  const sketchObjects = (name: string, objects: SketchObjectData[]) => {
    objects.forEach((object, index) => {
      Object.entries(object).forEach(([key, value]) => {
        if (key === 'points' && Array.isArray(value)) {
          (value as { x: ParamValue; y: ParamValue }[]).forEach(
            (point, pointIndex) => {
              for (const axis of ['x', 'y'] as const) {
                assertEvaluableExpression(
                  scope,
                  `${name} objects[${index}].points[${pointIndex}].${axis}`,
                  point[axis],
                  documentUnits
                );
              }
            }
          );
          return;
        }
        if (!nonDimensionKeys.has(key) && typeof value !== 'boolean') {
          assertEvaluableExpression(
            scope,
            `${name} objects[${index}].${key}`,
            value as ParamValue,
            documentUnits
          );
        }
      });
    });
  };

  switch (operation.kind) {
    // set_parameter is already resolved and checked by projectedParameterScope.
    case 'add_imported_opening_recipe':
      assertEvaluableExpression(
        scope,
        'opening width',
        operation.width,
        documentUnits
      );
      evaluateExpression(
        `require_one_of((${operation.width}), ${operation.sourceWidth}, ${operation.editedWidth})`,
        scope,
        { documentUnits }
      );
      break;
    case 'set_feature_dimension':
      assertEvaluableExpression(
        scope,
        `${operation.field} on ${operation.featureId}`,
        operation.value,
        documentUnits
      );
      break;
    case 'set_sketch_dimension':
      assertEvaluableExpression(
        scope,
        `${operation.field} on ${operation.objectId}`,
        operation.value,
        documentUnits
      );
      break;
    case 'add_primitive':
      for (const [field, value] of Object.entries(operation.dimensions)) {
        if (value !== null) {
          assertEvaluableExpression(
            scope,
            `${operation.name} ${field}`,
            value,
            documentUnits
          );
        }
      }
      break;
    case 'add_sketch':
      assertEvaluableExpression(
        scope,
        `${operation.name} offset`,
        operation.offset,
        documentUnits
      );
      sketchObjects(operation.name, operation.objects);
      break;
    case 'add_extrude':
      assertEvaluableExpression(
        scope,
        `${operation.name} distance`,
        operation.distance,
        documentUnits
      );
      break;
    case 'add_revolve':
      // Optional: an omitted (or explicitly null) angle is a full turn.
      if (operation.angleDeg !== undefined && operation.angleDeg !== null) {
        assertEvaluableExpression(
          scope,
          `${operation.name} angleDeg`,
          operation.angleDeg,
          documentUnits
        );
      }
      break;
    case 'add_transform':
      vector(`${operation.name} translation`, operation.translation);
      vector(`${operation.name} rotationDeg`, operation.rotationDeg);
      break;
    case 'add_direct_edit':
      if (operation.operation.kind === 'resize-through-hole') {
        assertEvaluableExpression(
          scope,
          `${operation.name} diameter`,
          operation.operation.diameter,
          documentUnits
        );
      } else if (operation.operation.kind === 'resize-imported-blind-hole') {
        assertEvaluableExpression(
          scope,
          `${operation.name} diameter`,
          operation.operation.diameter,
          documentUnits
        );
        assertEvaluableExpression(
          scope,
          `${operation.name} depth`,
          operation.operation.depth,
          documentUnits
        );
      } else if (operation.operation.kind === 'resize-imported-counterbore') {
        assertEvaluableExpression(
          scope,
          `${operation.name} bore diameter`,
          operation.operation.boreDiameter,
          documentUnits
        );
        assertEvaluableExpression(
          scope,
          `${operation.name} counterbore diameter`,
          operation.operation.counterboreDiameter,
          documentUnits
        );
        assertEvaluableExpression(
          scope,
          `${operation.name} counterbore depth`,
          operation.operation.counterboreDepth,
          documentUnits
        );
      } else if (operation.operation.kind === 'resize-imported-countersink') {
        assertEvaluableExpression(
          scope,
          `${operation.name} bore diameter`,
          operation.operation.boreDiameter,
          documentUnits
        );
        assertEvaluableExpression(
          scope,
          `${operation.name} sink diameter`,
          operation.operation.sinkDiameter,
          documentUnits
        );
        assertEvaluableExpression(
          scope,
          `${operation.name} included angle`,
          operation.operation.angleRadians,
          documentUnits
        );
      } else if (
        operation.operation.kind === 'offset-face' ||
        operation.operation.kind === 'offset-faces'
      ) {
        assertEvaluableExpression(
          scope,
          `${operation.name} offset`,
          operation.operation.offset,
          documentUnits
        );
      } else if (operation.operation.kind === 'set-face-distance') {
        assertEvaluableExpression(
          scope,
          `${operation.name} distance`,
          operation.operation.distance,
          documentUnits
        );
      } else if (operation.operation.kind === 'resize-cylindrical-face') {
        assertEvaluableExpression(
          scope,
          `${operation.name} radius`,
          operation.operation.radius,
          documentUnits
        );
      }
      break;
    case 'add_face_sketch':
      sketchObjects(operation.name, operation.objects);
      break;
    case 'add_multi_profile_extrude':
      assertEvaluableExpression(
        scope,
        `${operation.name} distance`,
        operation.distance,
        documentUnits
      );
      break;
    case 'add_mirror':
      vector(`${operation.name} plane.origin`, operation.plane.origin);
      vector(`${operation.name} plane.normal`, operation.plane.normal);
      break;
    case 'add_datum_plane': {
      const { definition } = operation;
      if (definition.kind === 'offset')
        assertEvaluableExpression(
          scope,
          `${operation.name} offset`,
          definition.offset,
          documentUnits
        );
      const sources =
        definition.kind === 'offset' ? [definition.source] : definition.sources;
      for (const source of sources)
        if (source.type === 'canonical')
          assertEvaluableExpression(
            scope,
            `${operation.name} source offset`,
            source.offset,
            documentUnits
          );
      break;
    }
    case 'add_datum_plane_v2':
      datumPlane(operation.name, operation.definition);
      break;
    case 'update_datum_plane':
      datumPlane(`Datum ${operation.featureId}`, operation.definition);
      break;
    case 'add_datum_axis':
      datumAxis(operation.name, operation.definition);
      break;
    case 'update_datum_axis':
      datumAxis(`Datum ${operation.featureId}`, operation.definition);
      break;
    case 'add_datum_revolve':
      assertEvaluableExpression(
        scope,
        `${operation.name} angleDeg`,
        operation.angleDeg,
        documentUnits
      );
      break;
    case 'add_datum_pattern':
      assertEvaluableExpression(
        scope,
        `${operation.name} count`,
        operation.count,
        documentUnits
      );
      assertEvaluableExpression(
        scope,
        `${operation.name} angleDeg`,
        operation.angleDeg,
        documentUnits
      );
      break;
    case 'add_datum_transform':
      vector(`${operation.name} translation`, operation.translation);
      assertEvaluableExpression(
        scope,
        `${operation.name} angleDeg`,
        operation.angleDeg,
        documentUnits
      );
      break;
    case 'add_datum_sketch':
      sketchObjects(operation.name, operation.objects);
      break;
    case 'add_datum_mirror':
    case 'add_datum_split':
      break;
    case 'add_shell':
      assertEvaluableExpression(
        scope,
        `${operation.name} thickness`,
        operation.thickness,
        documentUnits
      );
      break;
    case 'add_hole':
      assertEvaluableExpression(
        scope,
        `${operation.name} diameter`,
        operation.diameter,
        documentUnits
      );
      if (operation.depthMode === 'blind' && operation.depth != null)
        assertEvaluableExpression(
          scope,
          `${operation.name} depth`,
          operation.depth,
          documentUnits
        );
      assertEvaluableExpression(
        scope,
        `${operation.name} position u`,
        operation.position.u,
        documentUnits
      );
      assertEvaluableExpression(
        scope,
        `${operation.name} position v`,
        operation.position.v,
        documentUnits
      );
      break;
    case 'add_solid_offset':
      assertEvaluableExpression(
        scope,
        `${operation.name} distance`,
        operation.distance,
        documentUnits
      );
      break;
    case 'add_edge_modifier':
      assertEvaluableExpression(
        scope,
        `${operation.name} size`,
        operation.size,
        documentUnits
      );
      break;
    case 'add_pattern':
      assertEvaluableExpression(
        scope,
        `${operation.name} count`,
        operation.count,
        documentUnits
      );
      assertEvaluableExpression(
        scope,
        `${operation.name} spacing`,
        operation.spacing,
        documentUnits
      );
      assertEvaluableExpression(
        scope,
        `${operation.name} angleDeg`,
        operation.angleDeg,
        documentUnits
      );
      break;
    default:
      break;
  }
}

/**
 * Resolves the `$localId` aliases an AI proposal uses to reference bodies it
 * creates within that same proposal.
 *
 * Body-creating factories accept pre-assigned ids, so the real `BodyId` is
 * known at command-construction time and can be handed to later operations.
 * Aliases are resolved here and never reach a serialized payload, which keeps
 * the command log, replay, and undo free of AI-only concepts.
 */
class LocalBodyScope {
  private readonly aliases = new Map<string, BodyId>();
  /** Body → phrase describing what consumed it, used in rejection messages. */
  private readonly consumed = new Map<BodyId, string>();

  constructor(private readonly document: ProjectDocument) {
    // Consumption is not limited to this proposal: a body an earlier turn's
    // boolean absorbed is still listed in bodyOrder and would otherwise pass
    // every check here. The canonical feature history is the primary source,
    // because derived state can be absent or stale — a document that was
    // loaded but not rebuilt yet — and this check must fail closed without
    // it. The kinds below mirror exactly which features the exact adapter
    // marks as consuming their target (hole and split included: both replace
    // their target, like every other arm here); an extrude whose stored operation the
    // kernel later refuses stays consumed here, which rejects rather than
    // risks targeting it.
    const consumedByHistory = 'feature in the document';
    for (const featureId of document.featureOrder) {
      const feature = findFeature(document, featureId);
      if (!feature) {
        continue;
      }
      const data = feature.data;
      switch (data.featureKind) {
        case 'boolean':
          // M11: a kept input stays live beside the result.
          for (const bodyId of booleanConsumedBodyIds(data)) {
            this.consumed.set(bodyId, consumedByHistory);
          }
          break;
        case 'extrude':
          if (data.targetBodyId) {
            this.consumed.set(data.targetBodyId, consumedByHistory);
          }
          break;
        case 'shell':
        case 'solid-offset':
        case 'rib':
        case 'wrap':
        case 'draft':
        case 'fillet':
        case 'chamfer':
        case 'pattern':
        case 'hole':
        case 'thread':
          this.consumed.set(data.targetBodyId, consumedByHistory);
          break;
        case 'gear':
          if (data.targetBodyId !== undefined) {
            this.consumed.set(data.targetBodyId, consumedByHistory);
          }
          break;
        case 'split':
          if (data.keepOriginal !== true) {
            this.consumed.set(data.targetBodyId, consumedByHistory);
          }
          break;
        default:
          break;
      }
    }
    for (const [bodyId, body] of Object.entries(
      document.derived?.bodyRepresentations ?? {}
    )) {
      if (body.consumed && !this.consumed.has(bodyId as BodyId)) {
        this.consumed.set(bodyId as BodyId, consumedByHistory);
      }
    }
  }

  declare(localId: string | null | undefined, bodyId: BodyId): void {
    if (typeof localId !== 'string') {
      return;
    }
    const alias = normalizeLocalId(localId);
    // The contract validator rejects duplicates too, but this function is also
    // called directly, and a silent last-writer-wins rebind would retarget an
    // already-resolved reference at the wrong body.
    if (this.aliases.has(alias)) {
      throw new Error(`Duplicate localId "${alias}" in proposal.`);
    }
    this.aliases.set(alias, bodyId);
  }

  /** Accepts an existing digest bodyId or a `$alias` declared earlier. */
  resolve(reference: string): BodyId {
    if (!isLocalBodyRef(reference)) {
      return reference as BodyId;
    }
    const alias = normalizeLocalId(reference);
    const bodyId = this.aliases.get(alias);
    if (!bodyId) {
      throw new Error(
        `Proposal references "${reference}" but no earlier operation creates that body.`
      );
    }
    return bodyId;
  }

  /**
   * Booleans, edge modifiers, and patterns all consume their target: the body
   * is gone from the result, so re-targeting it afterwards silently models the
   * wrong thing. Reject it up front and name the operation that consumed it.
   */
  assertLive(bodyId: BodyId, reference: string): void {
    const consumedBy = this.consumed.get(bodyId);
    if (consumedBy) {
      throw new Error(
        `Body "${reference}" was already consumed by an earlier ${consumedBy}.`
      );
    }
  }

  consume(bodyIds: BodyId[], operationKind: string): void {
    bodyIds.forEach((bodyId) =>
      this.consumed.set(bodyId, `${operationKind} in this proposal`)
    );
  }

  /** Guards against a reference to a body that is not in the document either. */
  assertKnown(bodyId: BodyId, reference: string): void {
    if (isLocalBodyRef(reference)) {
      return;
    }
    if (!this.document.bodyOrder.includes(bodyId)) {
      throw new Error(`Target body ${reference} not found in the document.`);
    }
  }
}

/**
 * Collapses repeated entity-wide references.
 *
 * Two sample points inside two glyphs of the same text object name the same
 * entity, and resolving that entity twice hands the extrude the same profiles
 * twice — which `resolveRegionProfiles` rejects as a duplicate. The
 * same-region guard upstream cannot see this: those are genuinely different
 * regions, they simply resolve through one reference.
 */
function dedupeProfileReferences(
  references: SketchProfileReference[]
): SketchProfileReference[] {
  const seen = new Set<string>();
  return references.filter((reference) => {
    if (reference.all !== true) {
      return true;
    }
    const key = [...reference.sourceEntityIds].sort().join('|');
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** Converts a reviewed AI proposal into normal undoable document commands. */
export function commandsForCadPatch(
  document: ProjectDocument,
  proposal: CadPatchProposal
): AnyCommand[] {
  // A sheet edit (D06 slice E) never touches the model: its commands are
  // the ones a person's picks make, run together as one undo step.
  const drawingOperations = proposal.operations.filter(isDrawingOperation);
  if (drawingOperations.length > 0) {
    if (drawingOperations.length !== proposal.operations.length)
      throw new Error(
        'A proposal changes either the model or a drawing sheet, not both.'
      );
    return drawingCommandInputs(document, drawingOperations).map((input) =>
      input.kind === 'add'
        ? commandFactories.addDrawingAnnotation({
            sheetId: input.sheetId,
            annotation: input.annotation
          })
        : commandFactories.deleteDrawingAnnotation({
            sheetId: input.sheetId,
            annotationId: input.annotationId
          })
    );
  }
  proposal = expandEditCandidateProposal(document, proposal);
  // Aliases share one namespace even when their targets have different types.
  // Keep this guard here too: direct typed callers need the parser's protection.
  const declaredAliases = new Set<string>();
  for (const operation of proposal.operations) {
    const aliases = [
      ...('localId' in operation ? [operation.localId] : []),
      ...('secondLocalId' in operation ? [operation.secondLocalId] : [])
    ];
    for (const localId of aliases) {
      if (typeof localId !== 'string') continue;
      const alias = normalizeLocalId(localId);
      if (declaredAliases.has(alias))
        throw new Error(`Duplicate localId "${alias}" in proposal.`);
      declaredAliases.add(alias);
    }
  }
  const scope = new LocalBodyScope(document);
  let projectedDocument = document;
  const originalSketchView = resolvedSketchDocument(document);
  const originalSketchDependencies = sketchReadDependencies(document);
  const invalidatedSketchReads = new Set<SketchId>();
  const sketchReadOnlyAppends = new Set([
    'add_primitive',
    'add_sketch',
    'add_face_sketch',
    'add_datum_sketch',
    'add_extrude',
    'add_multi_profile_extrude',
    'add_revolve',
    'rename_feature'
  ]);
  const parameterScope = projectedParameterScope(document, proposal);
  proposal.operations.forEach((operation) =>
    assertOperationExpressions(operation, parameterScope, document.units)
  );

  const resolveBody = (reference: string): BodyId => {
    const bodyId = scope.resolve(reference);
    scope.assertKnown(bodyId, reference);
    scope.assertLive(bodyId, reference);
    return bodyId;
  };

  /**
   * Sketches created earlier in this proposal, addressable by $alias.
   *
   * The object *ids* are carried alongside the data because a profile
   * reference may have to name them: a text object's regions are referenced by
   * entity id, not by geometry (see `SketchEntityProfileReference`). For a
   * sketch this proposal creates, the ids are the ones the `add_sketch`
   * command was minted with, so they are known before it executes.
   */
  const localSketches = new Map<
    string,
    { sketchId: SketchId; objects: SketchObjectData[]; objectIds: EntityId[] }
  >();
  const resolveSketch = (
    reference: string,
    needsProfileGeometry: boolean
  ): {
    sketchId: SketchId;
    objects: SketchObjectData[];
    objectIds: EntityId[];
  } => {
    if (isLocalBodyRef(reference)) {
      const local = localSketches.get(normalizeLocalId(reference));
      if (!local) {
        throw new Error(
          `Sketch alias ${reference} is not declared by an earlier add_sketch.`
        );
      }
      return local;
    }
    const sketch = findSketch(projectedDocument, reference as SketchId);
    if (!sketch) {
      throw new Error(`Sketch ${reference} not found in the document.`);
    }
    const objects: SketchObjectData[] = [];
    const objectIds: EntityId[] = [];
    let readDocument = needsProfileGeometry
      ? resolvedSketchDocument(projectedDocument)
      : projectedDocument;
    if (
      needsProfileGeometry &&
      readDocument === projectedDocument &&
      originalSketchView !== document &&
      sketch.objectIds.some(
        (id) =>
          ownEntry(originalSketchView.nodes, id) !==
          ownEntry(document.nodes, id)
      )
    ) {
      if (invalidatedSketchReads.has(sketch.sketchId)) {
        throw new Error(
          `Sketch ${reference} needs an exact rebuild after earlier edits before selecting a profile.`
        );
      }
      // Keep only this unaffected sketch's qualified read snapshot. Every
      // command still applies to the authored projectedDocument.
      readDocument = originalSketchView;
    }
    for (const objectId of sketch.objectIds) {
      const node = ownEntry(readDocument.nodes, objectId);
      if (node?.kind === 'sketch-object') {
        objects.push(node.data);
        objectIds.push(objectId);
      }
    }
    return { sketchId: sketch.sketchId, objects, objectIds };
  };

  /**
   * The profile reference to persist for one resolved region.
   *
   * A region bounded solely by objects that carry their own outlines — today
   * text — is referenced by entity id. Every geometry-derived field changes at
   * once when the string does, and partially: a letter that did not move keeps
   * resolving while one that vanished does not, which half-updates the model.
   * Everything else keeps the geometry reference and names the entities that
   * bound it, as the app's own Extrude does: fingerprint, area and sample
   * point all go stale when a dimension changes, and without the entities a
   * region drawn from lines could not be found again after its first resize.
   */
  const profileReferenceFor = (
    region: SketchRegion,
    samplePoint: { x: number; y: number },
    objects: SketchObjectData[],
    objectIds: EntityId[]
  ): SketchProfileReference => {
    const kindOf = (entityId: string): SketchObjectData | undefined =>
      objects[objectIds.indexOf(entityId as EntityId)];
    const entityWide =
      region.sourceEntityIds.length > 0 &&
      region.sourceEntityIds.every(
        (entityId) => kindOf(entityId)?.objectKind === 'text'
      );
    if (entityWide) {
      return {
        all: true,
        sourceEntityIds: [...region.sourceEntityIds].sort()
      };
    }
    return {
      regionFingerprint: region.regionFingerprint,
      samplePoint,
      sourceArea: region.area,
      ...(region.sourceBoundaryLoops
        ? { sourceBoundaryLoops: deepClone(region.sourceBoundaryLoops) }
        : {}),
      ...(region.sourceEntityIds.length > 0
        ? { sourceEntityIds: [...region.sourceEntityIds] }
        : {})
    };
  };

  const profileAnalysisOptions = (sketch: {
    sketchId: SketchId;
    objects: SketchObjectData[];
    objectIds: EntityId[];
  }) => ({
    promotionBoundaryTokens: resolveSketchPromotionBoundaryTokens(
      findSketch(projectedDocument, sketch.sketchId)?.promotions ?? [],
      new Map(
        sketch.objects.map((data, index) => [sketch.objectIds[index]!, data])
      )
    )
  });

  /** R01 datum planes created earlier in this proposal, by alias. */
  const localDatums = new Map<string, FeatureId>();
  const localAxes = new Map<string, FeatureId>();
  const resolveTypedDatum = (
    reference: string,
    kind: 'datum-plane' | 'datum-axis'
  ): FeatureId => {
    let featureId: FeatureId;
    if (isLocalBodyRef(reference)) {
      const local = (kind === 'datum-plane' ? localDatums : localAxes).get(
        normalizeLocalId(reference)
      );
      if (!local) {
        throw new Error(
          `Datum ${kind === 'datum-plane' ? 'plane' : 'axis'} alias ${reference} is not declared by an earlier ${kind === 'datum-plane' ? 'add_datum_plane or add_datum_plane_v2' : 'add_datum_axis'}.`
        );
      }
      featureId = local;
    } else featureId = reference as FeatureId;
    const feature = findFeature(projectedDocument, featureId);
    if (!feature || feature.data.featureKind !== kind)
      throw new Error(`Datum ${reference} is not a ${kind} in the document.`);
    if (isFeatureSuppressed(feature))
      throw new Error(`Datum "${feature.name}" is suppressed.`);
    return featureId;
  };
  const resolveDatum = (reference: string): FeatureId =>
    resolveTypedDatum(reference, 'datum-plane');
  const resolveDatumAxis = (reference: string): FeatureId =>
    resolveTypedDatum(reference, 'datum-axis');
  const datumSource = (source: CadDatumPlaneSource): DatumPlaneSource =>
    source.type === 'canonical'
      ? newCanonicalPlaneRef(source.plane, source.offset)
      : { type: 'datum', datumFeatureId: resolveDatum(source.datum) };

  const canonicalSource = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalSource);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalSource(entry)])
    );
  };
  const sameSource = (left: unknown, right: unknown) =>
    JSON.stringify(canonicalSource(left)) ===
    JSON.stringify(canonicalSource(right));
  const retainedSources = (featureId: FeatureId): unknown[] => {
    const data = findFeature(projectedDocument, featureId)!.data;
    return data.featureKind === 'datum-plane'
      ? [
          ...datumPlaneSources(data.definition),
          ...datumPointSources(data.definition)
        ]
      : data.featureKind === 'datum-axis'
        ? [
            ...datumAxisPlaneSources(data.definition),
            ...datumAxisPointSources(data.definition),
            ...(data.definition.kind === 'edge' ||
            data.definition.kind === 'cylinder'
              ? [data.definition.source]
              : [])
          ]
        : [];
  };
  const topologySourceBody = (
    source: { bodyId: string },
    reference: TopologyReferenceV5,
    retained: readonly unknown[]
  ): BodyId => {
    if (isLocalBodyRef(source.bodyId))
      throw new Error('Datum sources cannot target same-proposal topology.');
    // A datum may be earlier than the operation that consumed its source.
    // Updates may keep that exact authored source; they cannot invent another
    // source on a body omitted from the live digest. History and exact preflight
    // still judge the retained definition at the datum's own position.
    if (retained.some((previous) => sameSource(previous, source)))
      return source.bodyId as BodyId;
    const bodyId = resolveBody(source.bodyId);
    const topology = ownEntry(
      projectedDocument.derived.bodyRepresentations,
      bodyId
    )?.topology;
    const entries =
      reference.kind === 'face' ? topology?.faces : topology?.edges;
    if (
      reference.witnessVersion !== 1 ||
      !reference.producingFeatureId ||
      !reference.lineageName ||
      entries?.filter((entry) => entry.hash === reference.currentHash)
        .length !== 1 ||
      entries?.filter(
        (entry) =>
          entry.reference?.producingFeatureId ===
            reference.producingFeatureId &&
          entry.reference.lineageName === reference.lineageName
      ).length !== 1 ||
      !entries?.some(
        (entry) =>
          entry.hash === reference.currentHash &&
          sameSource(entry.reference, reference)
      )
    )
      throw new Error(
        'The datum source does not match one qualified current topology reference. Refresh the proposal.'
      );
    return bodyId;
  };
  const datumSourceV2 = (
    source: CadDatumPlaneSourceV2,
    retained: readonly unknown[] = [],
    sourceSlot = 0
  ): DatumPlaneSource => {
    if (source.type === 'canonical') {
      // The provider has no basis-revision field. Keep a retained canonical
      // source's authored frame (including unmarked legacy XZ) rather than
      // silently moving its consumers to the current Front convention.
      const previousRole = retained[sourceSlot] as DatumPlaneSource | undefined;
      if (
        previousRole?.type === 'canonical' &&
        previousRole.plane === source.plane
      )
        return { ...deepClone(previousRole), offset: source.offset };
      const matches = retained.filter((entry): entry is DatumPlaneSource => {
        if (!entry || typeof entry !== 'object' || !('type' in entry))
          return false;
        const previous = entry as DatumPlaneSource;
        return (
          previous.type === 'canonical' &&
          previous.plane === source.plane &&
          sameSource(previous.offset, source.offset)
        );
      });
      const distinct = new Map(
        matches.map((entry) => [JSON.stringify(canonicalSource(entry)), entry])
      );
      if (distinct.size === 1) return deepClone([...distinct.values()][0]!);
      if (distinct.size > 1)
        throw new Error(
          'The canonical datum source has ambiguous stored basis revisions. Keep its original source role.'
        );
    }
    if (source.type !== 'face') return datumSource(source);
    if (source.faceHash !== source.faceReference.currentHash)
      throw new Error('A datum face source must carry its current face hash.');
    const bodyId = topologySourceBody(source, source.faceReference, retained);
    if (!retained.some((previous) => sameSource(previous, source))) {
      // Reuse the shared exact snapshot/frame qualification for direct typed
      // callers as well as the JSON path. Prioritising this face keeps the
      // proof independent of the digest's bounded topology inventory.
      validateCadPatchProposalAgainstDigest(
        {
          proposalId: 'datum_source_proof',
          summary: 'Qualify a current datum face source.',
          assumptions: [],
          operations: [
            {
              kind: 'add_datum_plane_v2',
              name: 'Datum source',
              definition: { kind: 'offset', source, offset: 0 }
            }
          ]
        },
        createCadDocumentDigest(projectedDocument, {
          bodyId,
          kind: 'face',
          hash: source.faceHash
        })
      );
    }
    return {
      ...deepClone(source),
      bodyId
    };
  };
  const datumPoint = (
    point: CadDatumPointSource,
    retained: readonly unknown[] = []
  ): DatumPointSource =>
    point.type === 'point'
      ? deepClone(point)
      : {
          ...deepClone(point),
          bodyId: topologySourceBody(point, point.edgeReference, retained)
        };
  const datumPlaneDefinition = (
    definition: CadDatumPlaneDefinitionV2,
    retained: readonly unknown[] = []
  ): DatumPlaneDefinition => {
    switch (definition.kind) {
      case 'offset':
        return {
          ...deepClone(definition),
          source: datumSourceV2(definition.source, retained)
        };
      case 'parallel-point':
        return {
          ...deepClone(definition),
          source: datumSourceV2(definition.source, retained),
          point: datumPoint(definition.point, retained)
        };
      case 'midplane':
        return {
          ...deepClone(definition),
          sources: [
            datumSourceV2(definition.sources[0], retained),
            datumSourceV2(definition.sources[1], retained, 1)
          ]
        };
      case 'three-point':
        return {
          ...deepClone(definition),
          points: [
            datumPoint(definition.points[0], retained),
            datumPoint(definition.points[1], retained),
            datumPoint(definition.points[2], retained)
          ]
        };
    }
  };
  const datumAxisDefinition = (
    definition: CadDatumAxisDefinition,
    retained: readonly unknown[] = []
  ): DatumAxisDefinition => {
    switch (definition.kind) {
      case 'two-point':
        return {
          ...deepClone(definition),
          points: [
            datumPoint(definition.points[0], retained),
            datumPoint(definition.points[1], retained)
          ]
        };
      case 'plane-intersection':
        return {
          ...deepClone(definition),
          sources: [
            datumSourceV2(definition.sources[0], retained),
            datumSourceV2(definition.sources[1], retained, 1)
          ]
        };
      case 'edge':
        return {
          ...deepClone(definition),
          source: {
            ...deepClone(definition.source),
            bodyId: topologySourceBody(
              definition.source,
              definition.source.edgeReference,
              retained
            )
          }
        };
      case 'cylinder':
        return {
          ...deepClone(definition),
          source: {
            ...deepClone(definition.source),
            bodyId: topologySourceBody(
              definition.source,
              definition.source.faceReference,
              retained
            )
          }
        };
    }
  };

  const commandForOperation = (
    proposed: CadPatchProposal['operations'][number]
  ): AnyCommand => {
    // A feature the patch adds is numbered past any feature already carrying
    // its name ("Union", then "Union 2"), as one made in the app is. Resolved
    // against the projected document and stored in the command, so a replay
    // reproduces it. Body numbers still count from the name as proposed.
    const proposedName = 'name' in proposed ? proposed.name : '';
    const operation: CadPatchProposal['operations'][number] =
      proposed.kind.startsWith('add_') && 'name' in proposed
        ? {
            ...proposed,
            name: numberedFeatureName(projectedDocument, proposed.name)
          }
        : proposed;
    switch (operation.kind) {
      case 'add_raised_feature_control': {
        const bodyId = resolveBody(operation.targetBodyId);
        const source = unmodifiedImportedSource(projectedDocument, bodyId);
        if (!source || source.data.featureKind !== 'imported-step')
          throw new Error(
            'Raised-feature separation requires an unmodified imported source.'
          );
        const projected = ownEntry(
          projectedDocument.derived.bodyRepresentations,
          bodyId
        );
        // W01 S3: never validated against a body whose analysis has not
        // run; the caller rebuilds it exactly first.
        if (projected?.analysis === 'pending')
          throw new Error(
            'The body is still being analysed. Try again once it finishes.'
          );
        const measured = projected?.topology?.recognizedPlanarEmboss;
        if (
          !measured ||
          JSON.stringify(measured) !== JSON.stringify(operation.selection)
        )
          throw new Error(
            'Raised features no longer match the current measurement.'
          );
        const details = createBodyFeatureIds();
        return composeCommands('Separate measured raised features', [
          commandFactories.updateFeature({
            featureId: source.featureId,
            data: {
              ...source.data,
              planarEmboss: { part: 'base', selection: measured }
            }
          }),
          commandFactories.importStep({
            ...source.data,
            name: 'Raised features',
            ids: details,
            planarEmboss: { part: 'text', selection: measured }
          }),
          commandFactories.configureParameterToggle({
            name: operation.parameter,
            bodyIds: [details.bodyId]
          }),
          commandFactories.setParameterDescription({
            name: operation.parameter,
            description:
              'Show or hide the complete raised-feature group, including exports.'
          })
        ]);
      }
      case 'use_edit_candidate':
      case 'bind_dimension':
        throw new Error(
          'Measured edit candidates must be expanded before command compilation.'
        );
      case 'set_sketch_relation': {
        const sketch = findSketch(projectedDocument, operation.sketchId);
        if (!sketch) {
          throw new Error(`Sketch ${operation.sketchId} not found.`);
        }
        const constraint = deepClone(operation.relation);
        if (operation.constraintId === null) {
          return commandFactories.addSketchConstraint(
            { sketchId: operation.sketchId, constraint },
            'Add driving dimension'
          );
        }
        const existing = sketch.constraints?.find(
          (item) => String(item.constraintId) === operation.constraintId
        );
        if (
          !existing ||
          existing.data.constraintKind !== constraint.constraintKind
        ) {
          throw new Error(
            'The sketch dimension changed. Measure the part again and retry.'
          );
        }
        // As a typed edit does it: the same relation id with a new value.
        return composeCommands('Drive sketch dimension', [
          commandFactories.deleteSketchConstraint({
            sketchId: operation.sketchId,
            constraintId: existing.constraintId
          }),
          commandFactories.addSketchConstraint({
            sketchId: operation.sketchId,
            constraint,
            ids: { constraintId: existing.constraintId }
          })
        ]);
      }
      case 'set_parameter':
        return commandFactories.setParameter({
          name: operation.name,
          expression: operation.expression,
          ...(operation.quantity !== undefined
            ? { quantity: operation.quantity }
            : {})
        });
      case 'rename_parameter':
        return commandFactories.renameParameter({
          name: operation.name,
          newName: operation.newName
        });
      case 'delete_parameter':
        return commandFactories.deleteParameter({
          name: operation.name
        });
      case 'set_sketch_dimension': {
        const sketch = findSketch(projectedDocument, operation.sketchId);
        const objectId = toEntityId(operation.objectId);
        const object = sketch?.objectIds.includes(objectId)
          ? ownEntry(projectedDocument.nodes, objectId)
          : undefined;
        if (!sketch || !object || object.kind !== 'sketch-object') {
          throw new Error(
            `Sketch object ${operation.objectId} is not available on ${operation.sketchId}.`
          );
        }
        if (!sketchObjectExposesDimension(object.data, operation.field)) {
          throw new Error(
            `${object.data.objectKind} sketch object ${operation.objectId} does not expose an editable ${operation.field} dimension.`
          );
        }
        const data = {
          ...object.data,
          [operation.field]: operation.value
        };
        return commandFactories.updateSketchObject({
          sketchId: sketch.sketchId,
          objectId,
          data
        });
      }
      case 'add_primitive': {
        const dimensions = Object.fromEntries(
          Object.entries(operation.dimensions).filter(
            (entry) => entry[1] !== null
          )
        ) as Record<string, string | number>;
        const ids = createBodyFeatureIds();
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.addPrimitive({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          primitiveKind: operation.primitiveKind,
          dimensions,
          ids
        });
      }
      case 'delete_feature':
        return commandFactories.deleteFeature({
          featureId: operation.featureId
        });
      case 'rename_feature': {
        const feature = findFeature(projectedDocument, operation.featureId);
        if (!feature) {
          throw new Error(`Feature ${operation.featureId} not found.`);
        }
        return commandFactories.renameNode({
          nodeId: feature.id,
          name: operation.name
        });
      }
      case 'update_feature': {
        const target = findFeature(projectedDocument, operation.featureId);
        if (!target) {
          throw new Error(`Feature ${operation.featureId} not found.`);
        }
        // #2120: a coil wound in place takes its radius from its profile,
        // so a new stored one would be accepted and change nothing. A
        // record that no longer reads (it names a deleted parameter) may
        // still be replaced: nothing else repairs it.
        if (
          target.data.featureKind === 'helical-sweep' &&
          'radius' in operation.data &&
          operation.data.radius !== target.data.radius &&
          !operation.clearData.includes('construction') &&
          ('construction' in operation.data
            ? operation.data.construction
            : target.data.construction) === 'in-place'
        ) {
          if (recordedCoilRadiusReads(projectedDocument, target.data.radius)) {
            throw new Error(recordedCoilRadiusRefusal(target.name));
          }
          // The repair must itself read. `MissingR` in place of a deleted
          // `R` would leave the record as stranded as it was, and the coil,
          // which does not read it, would build and hide that. History as
          // text refuses the same expression at the step.
          resolveParamValue(
            operation.data.radius as ParamValue,
            getParameterScope(projectedDocument).scope,
            'radius',
            projectedDocument.units
          );
        }
        return commandFactories.updateFeature({
          featureId: operation.featureId,
          ...(Object.keys(operation.data).length > 0
            ? { data: deepClone(operation.data) }
            : {}),
          ...(operation.clearData.length > 0
            ? { clearData: [...operation.clearData] }
            : {})
        });
      }
      case 'reorder_feature':
        if (!findFeature(projectedDocument, operation.featureId)) {
          throw new Error(`Feature ${operation.featureId} not found.`);
        }
        return commandFactories.moveFeature({
          featureId: operation.featureId,
          toIndex: operation.toIndex
        });
      case 'update_sketch_object':
        return commandFactories.updateSketchObject({
          sketchId: operation.sketchId,
          objectId: operation.objectId as EntityId,
          data: deepClone(operation.data)
        });
      case 'add_sketch': {
        const ids = createSketchFeatureIds(operation.objects.length);
        const analysis = computeSketchProfileAnalysis(
          operation.objects.map((data, index) => ({
            id: ids.objectNodeIds[index] ?? `object_${index}`,
            data
          })),
          (value) =>
            resolveParamValue(
              value,
              parameterScope,
              'sketch dimension',
              document.units
            )
        );
        const blockingDiagnostic = analysis.diagnostics.find(
          (diagnostic) =>
            // Text outlines are expanded asynchronously by the browser
            // worker; this synchronous command layer has no font provider.
            diagnostic.code !== 'unresolved-outline' &&
            (diagnostic.severity === 'error' ||
              diagnostic.code === 'open-endpoint' ||
              diagnostic.code === 'gap-within-tolerance')
        );
        if (blockingDiagnostic) {
          throw new Error(
            `add_sketch requires closed, valid profile paths: ${blockingDiagnostic.message}`
          );
        }
        if (operation.localId) {
          localSketches.set(normalizeLocalId(operation.localId), {
            sketchId: ids.sketchId,
            objects: operation.objects,
            objectIds: [...ids.objectNodeIds]
          });
        }
        return commandFactories.addSketch({
          name: operation.name,
          planeRef: newCanonicalPlaneRef(operation.plane, operation.offset),
          objects: operation.objects,
          ids
        });
      }
      case 'add_extrude': {
        const sketch = resolveSketch(
          operation.sketchId,
          Boolean(operation.samplePoint)
        );
        let profile: ExtrudeInput['profile'];
        if (operation.samplePoint) {
          // Resolve the region reference now so the direct-manipulation and
          // AI paths store byte-identical features.
          const regions = computeSketchRegions(
            sketch.objects.map((data, index) => ({
              id: sketch.objectIds[index] ?? `object_${index}`,
              data
            })),
            (value) =>
              resolveParamValue(
                value,
                parameterScope,
                'sketch dimension',
                document.units
              ),
            undefined,
            profileAnalysisOptions(sketch)
          );
          const region = regionAtPoint(regions, operation.samplePoint);
          if (!region) {
            throw new Error(
              `add_extrude samplePoint (${operation.samplePoint.x}, ${operation.samplePoint.y}) is not inside any closed region of the sketch.`
            );
          }
          profile = profileReferenceFor(
            region,
            operation.samplePoint,
            sketch.objects,
            sketch.objectIds
          );
        }
        const ids = createBodyFeatureIds();
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.extrudeSketch({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          sketchId: sketch.sketchId,
          distance: operation.distance,
          profile,
          ids
        });
      }
      case 'add_revolve': {
        const ids = createBodyFeatureIds();
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.revolveSketch({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          sketchId: resolveSketch(operation.sketchId, false).sketchId,
          axis: operation.axis,
          // Null is the schema's way of saying "omitted"; a full turn.
          angleDeg: operation.angleDeg ?? undefined,
          ids
        });
      }
      case 'add_growing_holder_hole_control': {
        const targetBodyId = resolveBody(operation.targetBodyId);
        const history = growingHolderHistories(projectedDocument).find(
          (candidate) => candidate.resultBodyId === targetBodyId
        );
        if (!history)
          throw new Error(
            `add_growing_holder_hole_control targets ${targetBodyId}, which is not a growing holder.`
          );
        const match = matchGrowingHolderHoles(projectedDocument, history);
        if (match.status !== 'matched')
          throw new Error(`add_growing_holder_hole_control: ${match.reason}`);
        const canonical = (value: unknown) => JSON.stringify(value);
        if (
          canonical([match.pair.negative, match.pair.positive]) !==
          canonical(operation.holes)
        )
          throw new Error(
            'add_growing_holder_hole_control holes do not exactly match the bores measured on the holder. Refresh the proposal from the current document.'
          );
        return growingHolderHoleCommand(projectedDocument, match.pair, {
          name: operation.name,
          parameter: operation.parameter
        }).command;
      }
      case 'add_growing_holder_recipe': {
        const targetBodyId = resolveBody(operation.targetBodyId);
        const compiled = growingHolderCommand(
          projectedDocument,
          recipeFromRecognizedOpening(operation.opening, {
            name: operation.name,
            targetBodyId,
            parameter: operation.parameter,
            heightParameter: operation.heightParameter
          })
        );
        scope.declare(operation.localId, compiled.bodyId);
        scope.consume([targetBodyId], 'growing holder recipe');
        return compiled.command;
      }
      case 'add_imported_opening_recipe': {
        const targetBodyId = resolveBody(operation.targetBodyId);
        const compiled = importedOpeningCommand(projectedDocument, {
          ...operation,
          targetBodyId
        });
        scope.declare(operation.localId, compiled.bodyId);
        scope.consume([targetBodyId], 'opening recipe');
        return compiled.command;
      }
      case 'add_boolean': {
        const targetBodyIds = operation.targetBodyIds.map(resolveBody);
        const ids = createBodyFeatureIds();
        // Operands are resolved before the result is declared, so a boolean can
        // never reference itself, and they are marked consumed afterwards.
        scope.declare(operation.localId, ids.bodyId);
        scope.consume(targetBodyIds, 'boolean');
        return commandFactories.booleanBodies({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          operation: operation.operation,
          targetBodyIds,
          ids
        });
      }
      case 'add_transform':
        // transformBody mutates the target in place and returns the same body,
        // so the alias (if any) keeps pointing at the same BodyId.
        return commandFactories.transformBody({
          name: operation.name,
          targetBodyId: resolveBody(operation.targetBodyId),
          translation: operation.translation,
          rotationDeg: operation.rotationDeg
        });
      case 'add_direct_edit': {
        if (isLocalBodyRef(operation.targetBodyId)) {
          throw new Error(
            'add_direct_edit cannot target same-proposal topology.'
          );
        }
        const edit = operation.operation;
        if (
          edit.kind === 'offset-face' &&
          edit.ambiguousRim &&
          edit.ambiguousRim !== 'refuse'
        ) {
          throw new Error('Choose Chamfer or Draft in the Offset Face editor.');
        }
        return commandFactories.directEditBody({
          name: operation.name,
          targetBodyId: resolveBody(operation.targetBodyId),
          operation: operation.operation,
          ids: createFeatureOnlyIds()
        });
      }
      case 'add_face_sketch': {
        if (isLocalBodyRef(operation.planeRef.bodyId)) {
          throw new Error(
            'add_face_sketch cannot target same-proposal topology.'
          );
        }
        const ids = createSketchFeatureIds(operation.objects.length);
        const planeRef = {
          ...operation.planeRef,
          bodyId: resolveBody(operation.planeRef.bodyId)
        };
        if (operation.localId) {
          localSketches.set(normalizeLocalId(operation.localId), {
            sketchId: ids.sketchId,
            objects: operation.objects,
            objectIds: [...ids.objectNodeIds]
          });
        }
        return commandFactories.addSketch({
          name: operation.name,
          planeRef,
          objects: operation.objects,
          ids
        });
      }
      case 'add_multi_profile_extrude': {
        const sketch = resolveSketch(operation.sketchId, true);
        const regions = computeSketchRegions(
          sketch.objects.map((data, index) => ({
            id: sketch.objectIds[index] ?? `object_${index}`,
            data
          })),
          (value) =>
            resolveParamValue(
              value,
              parameterScope,
              'sketch dimension',
              document.units
            ),
          undefined,
          profileAnalysisOptions(sketch)
        );
        const selected = operation.samplePoints.map((samplePoint) => {
          const region = regionAtPoint(regions, samplePoint);
          if (!region) {
            throw new Error(
              `add_multi_profile_extrude samplePoint (${samplePoint.x}, ${samplePoint.y}) is not inside any closed region of the sketch.`
            );
          }
          return { region, samplePoint };
        });
        if (
          new Set(selected.map(({ region }) => region.profileId)).size !==
          selected.length
        ) {
          throw new Error(
            'add_multi_profile_extrude selects the same closed region more than once.'
          );
        }
        const ids = createBodyFeatureIds();
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.extrudeSketch({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          sketchId: sketch.sketchId,
          distance: operation.distance,
          profiles: dedupeProfileReferences(
            selected.map(({ region, samplePoint }) =>
              profileReferenceFor(
                region,
                samplePoint,
                sketch.objects,
                sketch.objectIds
              )
            )
          ),
          ids
        });
      }
      case 'add_mirror': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.mirrorBody({
          name: operation.name,
          targetBodyId,
          plane: operation.plane,
          ids
        });
      }
      case 'add_datum_plane': {
        // Minted now so a later operation can name the datum before it runs.
        const ids = createFeatureOnlyIds();
        const { definition } = operation;
        const datum = commandFactories.addDatumPlane({
          name: operation.name,
          definition:
            definition.kind === 'offset'
              ? {
                  kind: 'offset',
                  source: datumSource(definition.source),
                  offset: definition.offset,
                  ...(definition.reverseNormal ? { reverseNormal: true } : {})
                }
              : {
                  kind: 'midplane',
                  sources: [
                    datumSource(definition.sources[0]),
                    datumSource(definition.sources[1])
                  ],
                  ...(definition.reverseNormal ? { reverseNormal: true } : {})
                },
          ids
        });
        if (operation.localId) {
          localDatums.set(normalizeLocalId(operation.localId), ids.featureId);
        }
        return datum;
      }
      case 'add_datum_plane_v2': {
        const ids = createFeatureOnlyIds();
        const datum = commandFactories.addDatumPlane({
          name: operation.name,
          definition: datumPlaneDefinition(operation.definition),
          ids
        });
        if (operation.localId)
          localDatums.set(normalizeLocalId(operation.localId), ids.featureId);
        return datum;
      }
      case 'update_datum_plane': {
        const featureId = resolveDatum(operation.featureId);
        const feature = findFeature(projectedDocument, featureId)!;
        return commandFactories.updateFeature(
          {
            featureId,
            data: {
              featureKind: 'datum-plane',
              definition: datumPlaneDefinition(
                operation.definition,
                retainedSources(featureId)
              )
            }
          },
          `Edit datum plane ${feature.name}`
        );
      }
      case 'add_datum_axis': {
        const ids = createFeatureOnlyIds();
        const datum = commandFactories.addDatumAxis({
          name: operation.name,
          definition: datumAxisDefinition(operation.definition),
          ids
        });
        if (operation.localId)
          localAxes.set(normalizeLocalId(operation.localId), ids.featureId);
        return datum;
      }
      case 'update_datum_axis': {
        const featureId = resolveDatumAxis(operation.featureId);
        const feature = findFeature(projectedDocument, featureId)!;
        return commandFactories.updateFeature(
          {
            featureId,
            data: {
              featureKind: 'datum-axis',
              definition: datumAxisDefinition(
                operation.definition,
                retainedSources(featureId)
              )
            }
          },
          `Edit datum axis ${feature.name}`
        );
      }
      case 'add_datum_sketch': {
        const ids = createSketchFeatureIds(operation.objects.length);
        const planeRef = {
          type: 'datum' as const,
          datumFeatureId: resolveDatum(operation.datum)
        };
        if (operation.localId) {
          localSketches.set(normalizeLocalId(operation.localId), {
            sketchId: ids.sketchId,
            objects: operation.objects,
            objectIds: [...ids.objectNodeIds]
          });
        }
        return commandFactories.addSketch({
          name: operation.name,
          planeRef,
          objects: operation.objects,
          ids
        });
      }
      case 'add_datum_mirror': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        const datumFeatureId = resolveDatum(operation.datum);
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.mirrorBody({
          name: operation.name,
          targetBodyId,
          plane: { type: 'datum', datumFeatureId },
          ids
        });
      }
      case 'add_datum_split': {
        const ids = createSplitFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        const datumFeatureId = resolveDatum(operation.datum);
        scope.declare(operation.localId, ids.bodyId);
        scope.declare(operation.secondLocalId, ids.secondBodyId);
        scope.consume([targetBodyId], 'split');
        return commandFactories.splitBody({
          name: operation.name,
          targetBodyId,
          plane: { type: 'datum', datumFeatureId },
          ids
        });
      }
      case 'add_datum_revolve': {
        const ids = createBodyFeatureIds();
        const datumFeatureId = resolveDatumAxis(operation.datum);
        const sketchId = resolveSketch(operation.sketchId, false).sketchId;
        scope.declare(operation.localId, ids.bodyId);
        return commandFactories.revolveSketch({
          name: operation.name,
          bodyName: numberedBodyName(projectedDocument, proposedName),
          sketchId,
          // `axisRef` is authoritative. This legacy field is kept for the
          // existing schema and never stands in for a failed datum axis.
          axis: 'vertical',
          axisRef: { type: 'datum-axis', datumFeatureId },
          angleDeg: operation.angleDeg,
          ids
        });
      }
      case 'add_datum_pattern': {
        const ids = createBodyFeatureIds();
        const datumFeatureId = resolveDatumAxis(operation.datum);
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'pattern');
        return commandFactories.patternBody({
          name: operation.name,
          targetBodyId,
          patternKind: 'circular',
          axis: 'z',
          axisRef: { type: 'datum-axis', datumFeatureId },
          count: operation.count,
          angleDeg: operation.angleDeg,
          ids
        });
      }
      case 'add_datum_transform':
        return commandFactories.transformBody({
          name: operation.name,
          targetBodyId: resolveBody(operation.targetBodyId),
          translation: deepClone(operation.translation),
          axisRotation: {
            axis: {
              type: 'datum-axis',
              datumFeatureId: resolveDatumAxis(operation.datum)
            },
            angleDeg: operation.angleDeg
          }
        });
      case 'add_shell': {
        if (isLocalBodyRef(operation.targetBodyId)) {
          throw new Error('add_shell cannot target same-proposal topology.');
        }
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'shell');
        return commandFactories.shellBody({
          name: operation.name,
          targetBodyId,
          openingFaceHashes: operation.openingFaceHashes,
          openingFaceReferences: operation.openingFaceReferences,
          thickness: operation.thickness,
          ids
        });
      }
      case 'add_hole': {
        if (isLocalBodyRef(operation.targetBodyId)) {
          throw new Error('add_hole cannot target same-proposal topology.');
        }
        const targetBodyId = resolveBody(operation.targetBodyId);
        // The manual Hole command, with the payload the Hole tool builds:
        // a face that reports its outer boundary's centroid is drilled from
        // it (M01, schema v150), one that reports only an area centroid from
        // that, and any other from its vertex mean.
        const entry = ownEntry(
          projectedDocument.derived.bodyRepresentations,
          targetBodyId
        )?.topology?.faces.find((face) => face.hash === operation.faceHash);
        const ids = createBodyFeatureIds();
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'hole');
        return commandFactories.holeBody({
          name: operation.name,
          targetBodyId,
          faceHash: operation.faceHash,
          faceReference: deepClone(operation.faceReference),
          style: 'simple',
          diameter: operation.diameter,
          depthMode: operation.depthMode,
          ...(operation.depthMode === 'blind' && operation.depth != null
            ? { depth: operation.depth }
            : {}),
          position: { u: operation.position.u, v: operation.position.v },
          ...(entry?.geometry?.outerCentroid !== undefined
            ? { positionAnchor: 'outer-centroid' as const }
            : entry?.geometry?.centroid !== undefined
              ? { positionAnchor: 'centroid' as const }
              : {}),
          ids
        });
      }
      case 'add_custom_feature': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'custom-feature');
        return commandFactories.customFeature({
          name: operation.name,
          targetBodyId,
          script: deepClone(operation.script),
          inputs: { ...operation.inputs },
          ids
        });
      }
      case 'add_solid_offset': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'solid-offset');
        return commandFactories.offsetSolidBody({
          name: operation.name,
          targetBodyId,
          distance: operation.distance,
          ids
        });
      }
      case 'add_edge_modifier': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], operation.modifier);
        const payload = {
          name: operation.name,
          targetBodyId,
          edgeHashes: operation.edgeHashes,
          size: operation.size,
          ids
        };
        return operation.modifier === 'fillet'
          ? commandFactories.filletEdges(payload)
          : commandFactories.chamferEdges(payload);
      }
      case 'add_pattern': {
        const ids = createBodyFeatureIds();
        const targetBodyId = resolveBody(operation.targetBodyId);
        scope.declare(operation.localId, ids.bodyId);
        scope.consume([targetBodyId], 'pattern');
        return commandFactories.patternBody({
          name: operation.name,
          targetBodyId,
          patternKind: operation.patternKind,
          count: operation.count,
          axis: operation.axis,
          spacing: operation.spacing,
          angleDeg: operation.angleDeg,
          ids
        });
      }
      case 'set_feature_dimension': {
        const feature = findFeature(projectedDocument, operation.featureId);
        if (!feature) {
          throw new Error(`Feature ${operation.featureId} not found.`);
        }
        if (feature.data.featureKind === 'primitive') {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { dimensions: { [operation.field]: operation.value } }
          });
        }
        if (
          feature.data.featureKind === 'extrude' &&
          operation.field === 'distance'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { distance: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'revolve' &&
          operation.field === 'angleDeg'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { angleDeg: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'shell' &&
          operation.field === 'thickness'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { thickness: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'solid-offset' &&
          operation.field === 'distance'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { distance: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'fillet' &&
          operation.field === 'radius'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { radius: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'chamfer' &&
          operation.field === 'distance'
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { distance: operation.value }
          });
        }
        if (
          feature.data.featureKind === 'pattern' &&
          ['count', 'spacing', 'angleDeg'].includes(operation.field)
        ) {
          return commandFactories.updateFeature({
            featureId: feature.featureId,
            data: { [operation.field]: operation.value }
          });
        }
        if (feature.data.featureKind === 'transform') {
          const [group, axis] = operation.field.split('.');
          if (
            (group === 'translation' || group === 'rotationDeg') &&
            (axis === 'x' || axis === 'y' || axis === 'z')
          ) {
            const current = feature.data.transform;
            const transform = {
              ...current,
              [group]: {
                ...current[group],
                [axis]: operation.value
              }
            };
            return commandFactories.updateFeature({
              featureId: feature.featureId,
              data: { transform }
            });
          }
        }
        if (feature.data.featureKind === 'direct-edit') {
          const edit = feature.data.operation;
          // The digest shows direct-edit dimensions nested under `operation`,
          // so models spell the field "operation.offset"; accept that spelling
          // as the flat name this allowlist uses.
          const field = operation.field.startsWith('operation.')
            ? operation.field.slice('operation.'.length)
            : operation.field;
          const editable =
            (edit.kind === 'resize-through-hole' && field === 'diameter') ||
            (edit.kind === 'resize-imported-blind-hole' &&
              ['diameter', 'depth'].includes(field)) ||
            (edit.kind === 'resize-imported-counterbore' &&
              [
                'boreDiameter',
                'counterboreDiameter',
                'counterboreDepth'
              ].includes(field)) ||
            (edit.kind === 'resize-imported-countersink' &&
              ['boreDiameter', 'sinkDiameter', 'angleRadians'].includes(
                field
              )) ||
            (edit.kind === 'set-face-distance' && field === 'distance') ||
            (edit.kind === 'resize-cylindrical-face' && field === 'radius') ||
            (edit.kind === 'resize-blend' && field === 'newRadius') ||
            ((edit.kind === 'offset-face' || edit.kind === 'offset-faces') &&
              field === 'offset');
          if (editable) {
            return commandFactories.updateFeature({
              featureId: feature.featureId,
              data: {
                operation: { ...edit, [field]: operation.value }
              }
            });
          }
        }
        throw new Error(
          `Feature ${feature.name} does not expose an editable ${operation.field} dimension.`
        );
      }
      case 'add_drawing_annotations':
      case 'remove_drawing_annotations':
      case 'auto_dimension_drawing':
        // Compiled above, before any model operation is looked at.
        throw new Error(
          'A proposal changes either the model or a drawing sheet, not both.'
        );
    }
  };

  // Compile against the document state produced by every earlier operation.
  // A rename rewrites all current readers, so a later feature edit must copy
  // that rewritten payload rather than resurrecting names from the original
  // digest. Applying each command here is side-effect free; the real document
  // still changes only once, when CommandManager commits the reviewed list as
  // one transaction.
  const commands: AnyCommand[] = [];
  for (const operation of proposal.operations) {
    const previousParameter =
      operation.kind === 'set_parameter'
        ? listParameters(projectedDocument).find(
            (parameter) => parameter.name === operation.name.trim()
          )
        : undefined;
    const keepsOriginalSketchReads =
      sketchReadOnlyAppends.has(operation.kind) ||
      (operation.kind === 'set_parameter' &&
        (!previousParameter ||
          previousParameter.expression === operation.expression));
    const command = commandForOperation(operation);
    command.validate(projectedDocument);
    projectedDocument = command.apply(projectedDocument);
    if (!keepsOriginalSketchReads) {
      const editedSketch =
        operation.kind === 'set_sketch_dimension' ||
        operation.kind === 'set_sketch_relation'
          ? findSketch(document, operation.sketchId)
          : undefined;
      const editedFeatureId =
        operation.kind === 'set_feature_dimension'
          ? operation.featureId
          : editedSketch
            ? listFeaturesInOrder(document).find(
                (feature) =>
                  feature.data.featureKind === 'sketch' &&
                  feature.data.sketchId === editedSketch.sketchId
              )?.featureId
            : undefined;
      // Unknown or structural edits conservatively require a rebuild. Known
      // dimension edits invalidate only their own transitive history readers.
      for (const [sketchId, dependencies] of originalSketchDependencies) {
        if (!editedFeatureId || dependencies.has(editedFeatureId))
          invalidatedSketchReads.add(sketchId);
      }
    }
    commands.push(command);
  }
  return commands;
}

/**
 * The kind an undo entry records for a command. A `parameter.set` that sets
 * a type (F05) records `parameter.retype`: Tweak turns values and hides the
 * type picker, so its undo and redo must not retype a parameter either.
 */
function historyCommandKind(entry: {
  kind: string;
  payload?: unknown;
}): string {
  if (isParameterRetype(entry)) return 'parameter.retype';
  return entry.kind;
}

/**
 * F06: the history kind of a `sketch.object.update` the parameter re-solve
 * wrote: the solved geometry a value edit or row switch stores beside
 * itself. Only that kind, never a plain sketch update, rides along in a
 * Tweak entry.
 */
export { PARAMETER_RESOLVED_SKETCH_UPDATE_KIND } from '@openzcad/shared';

/**
 * The re-solve's own writes. Module-private and keyed by the command object,
 * so the mark never travels in a payload: nothing a patch, History text, a
 * stored log or a peer supplies can carry it, and replay sees an ordinary
 * `sketch.object.update`.
 */
const parameterResolvedUpdates = new WeakSet<object>();

/**
 * A `sketch.object.update` that stores geometry the parameter re-solve
 * solved for a change of values. Only the re-solve
 * (`resolveSketchesForValueChange`) builds these; every other sketch write
 * goes through `commandFactories.updateSketchObject`, which cannot mark.
 */
export function parameterResolvedSketchUpdate(
  payload: SketchObjectUpdateInput,
  label = 'Solve sketch'
): CommandDefinition<SketchObjectUpdateInput> {
  const command = commandFactories.updateSketchObject(payload, label);
  parameterResolvedUpdates.add(command);
  return command;
}

/** Whether a command is a sketch update the parameter re-solve wrote. */
export function isParameterResolvedSketchUpdate(command: object): boolean {
  return parameterResolvedUpdates.has(command);
}

/** The history kinds of a command's leaves, in serialized order. */
function leafHistoryKinds(command: AnyCommand): string[] {
  if (command.commands) return command.commands.flatMap(leafHistoryKinds);
  return [
    parameterResolvedUpdates.has(command)
      ? PARAMETER_RESOLVED_SKETCH_UPDATE_KIND
      : historyCommandKind(command)
  ];
}

/**
 * Whether a parameter command sets a type (F05). A retype is a Build edit:
 * Tweak's guards, undo and redo admit value edits only.
 */
export function isParameterRetype(command: {
  kind: string;
  payload?: unknown;
}): boolean {
  return (
    command.kind === 'parameter.set' &&
    (command.payload as ParameterSetInput | undefined)?.quantity !== undefined
  );
}

/**
 * Tweak's vocabulary: setting a parameter's value, and (F06) switching to
 * another configuration row the model's author defined. Both turn the
 * model's published knobs; neither edits its features.
 */
export function isTweakCommandKind(kind: string): boolean {
  return kind === 'parameter.set' || kind === 'configuration.activate';
}

/** Whether a command is one Tweak runs: a value edit or a row switch. */
export function isTweakCommand(command: {
  kind: string;
  payload?: unknown;
}): boolean {
  return isTweakCommandKind(command.kind) && !isParameterRetype(command);
}

/**
 * Tweak's own history entries: value edits and row switches, together with
 * the solved sketch geometry the re-solve stores for the sketches its new
 * values drive (`PARAMETER_RESOLVED_SKETCH_UPDATE_KIND`). A plain sketch
 * update, such as a History-text edit moving a circle beside a value edit,
 * is Build's; so is solved geometry without a value edit beside it.
 */
function parameterOnly(kinds: string[] | null): boolean {
  return (
    !!kinds?.length &&
    kinds.some(isTweakCommandKind) &&
    kinds.every(
      (kind) =>
        isTweakCommandKind(kind) ||
        kind === PARAMETER_RESOLVED_SKETCH_UPDATE_KIND
    )
  );
}

/** D01: a command that edits drawing sheets and never the model. */
export function isDrawingCommandKind(kind: string): boolean {
  return kind.startsWith('drawing.');
}

/**
 * Whether a command, or every command a composed one runs, edits drawing
 * sheets and nothing else: "Fit views to sheet" sets a scale and every view
 * centre as one undo step.
 */
export function isDrawingCommand(command: AnyCommand): boolean {
  return command.commands
    ? command.commands.length > 0 && command.commands.every(isDrawingCommand)
    : isDrawingCommandKind(command.kind);
}

/** U06: a command that organizes Objects folders and never the model. */
export function isObjectFolderCommandKind(kind: string): boolean {
  return kind.startsWith('objectFolder.');
}

/**
 * Whether a history entry edits drawing sheets and nothing else. Its kinds
 * are only a label — a document from disk, an account or a peer may carry
 * any — so the recorded changes decide: they may touch the drawing section
 * and append or remove drawing commands in the log, and nothing more.
 */
function drawingOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isDrawingCommandKind, 'drawings');
}

/** AS01: a command that edits the assembly and never the model. */
export function isAssemblyCommandKind(kind: string): boolean {
  return kind.startsWith('assembly.');
}

/**
 * Whether a command edits the assembly and never the model: an assembly
 * command, or a transaction made only of them (Place gears saves two joints
 * and their coupling as one step).
 */
export function isAssemblyOnlyCommand(command: AnyCommand): boolean {
  return command.commands
    ? command.commands.length > 0 &&
        command.commands.every(isAssemblyOnlyCommand)
    : isAssemblyCommandKind(command.kind);
}

/** Whether a history entry edits the assembly section and nothing else. */
function assemblyOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isAssemblyCommandKind, 'assembly');
}

/**
 * F06: a configuration command that edits only the table. Activating a row,
 * and setting a parameter or suppression cell of the active row, change the
 * model; body and material cells change what is shown and exported but not
 * the geometry, so they keep the ready geometry too.
 */
export function isConfigurationTableOnlyCommand(
  command: AnyCommand,
  document: ProjectDocument
): boolean {
  if (command.commands)
    return (
      command.commands.length > 0 &&
      command.commands.every((child) =>
        isConfigurationTableOnlyCommand(child, document)
      )
    );
  if (!command.kind.startsWith('configuration.')) return false;
  if (command.kind === 'configuration.activate') return false;
  if (command.kind === 'configuration.cell.set') {
    const payload = command.payload as ConfigurationCellSetInput;
    return (
      payload.rowId !== document.configurations?.activeRowId ||
      payload.column.kind === 'body' ||
      payload.column.kind === 'material'
    );
  }
  return true;
}

/** I05: a command that edits reference images and never the model. */
export function isReferenceImageCommandKind(kind: string): boolean {
  return kind.startsWith('reference-image.');
}

/** D07: a command that edits the model's PMI and never its geometry. */
export function isModelPmiCommandKind(kind: string): boolean {
  return kind.startsWith('pmi.');
}

function modelPmiOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isModelPmiCommandKind, 'pmi');
}

/** L16: a command that edits simulation studies and never the model. */
export function isSimulationStudyCommandKind(kind: string): boolean {
  return kind.startsWith('study.');
}

function simulationStudyOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isSimulationStudyCommandKind, 'simulation');
}

/** I03: a command that changes how lengths are shown, never a length. */
export function isDisplayUnitsCommandKind(kind: string): boolean {
  return kind === 'displayUnits.set';
}

function displayUnitsOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isDisplayUnitsCommandKind, 'displayUnits');
}

/** F02: a command that sets what bodies are made of, never their shape. */
export function isBodyMaterialCommandKind(kind: string): boolean {
  return kind === 'bodyMaterial.set';
}

function bodyMaterialOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isBodyMaterialCommandKind, 'bodyMaterials');
}

/**
 * A command that edits reference images (I05), the model's PMI (D07), the
 * display units (I03), body materials (F02) or simulation studies (L16),
 * never the geometry: the workspace keeps its ready geometry for it.
 */
export function isGeometryFreeCommandKind(kind: string): boolean {
  return (
    isReferenceImageCommandKind(kind) ||
    isModelPmiCommandKind(kind) ||
    isDisplayUnitsCommandKind(kind) ||
    isBodyMaterialCommandKind(kind) ||
    isSimulationStudyCommandKind(kind)
  );
}

/** Whether a history entry edits reference images and nothing else. */
function referenceImageOnly(entry: DocumentHistoryEntry | undefined): boolean {
  return sectionOnly(entry, isReferenceImageCommandKind, 'referenceImages');
}

function sectionOnly(
  entry: DocumentHistoryEntry | undefined,
  isSectionKind: (kind: string) => boolean,
  field:
    | 'drawings'
    | 'referenceImages'
    | 'assembly'
    | 'pmi'
    | 'displayUnits'
    | 'bodyMaterials'
    | 'simulation'
): boolean {
  if (!entry?.commandKinds?.length) return false;
  if (!entry.commandKinds.every(isSectionKind)) return false;
  return entry.changes.every((change) => {
    if (change.field === field) return true;
    if (change.field !== 'commandLog' || change.kind !== 'splice') return false;
    return [...change.before, ...change.after].every(
      (command) =>
        typeof command === 'object' &&
        command !== null &&
        isSectionKind(String((command as { kind?: unknown }).kind))
    );
  });
}

/**
 * Whether a history entry files Objects folders and nothing else: the
 * recorded changes touch the folder section and folder commands in the log.
 */
function objectFolderOnly(entry: DocumentHistoryEntry | undefined): boolean {
  if (!entry?.commandKinds?.length) return false;
  if (!entry.commandKinds.every(isObjectFolderCommandKind)) return false;
  return entry.changes.every((change) => {
    if (change.field === 'objectFolders') return true;
    if (change.field !== 'commandLog' || change.kind !== 'splice') return false;
    return [...change.before, ...change.after].every(
      (command) =>
        typeof command === 'object' &&
        command !== null &&
        isObjectFolderCommandKind(String((command as { kind?: unknown }).kind))
    );
  });
}

/** Owns the canonical document, including its durable undo/redo position. */
/**
 * ADR-017 amendment (November 2026): a feature added while History is rolled
 * back lands at the rollback marker, ahead of the paused tail, so resuming
 * rebuilds it against the model it was made on rather than after every
 * resumed step. Appended to the same edit as moves, an existing command
 * kind, so undo removes both together and a replay or older client reorders
 * the same way. A move the reorder rules refuse (the new feature reads
 * something the tail made) leaves the feature where it was added.
 */
export function rollbackPlacementCommands(
  previous: ProjectDocument,
  next: ProjectDocument
): AnyCommand[] {
  const known = new Set(
    listFeaturesInOrder(previous).map((feature) => feature.featureId)
  );
  const ordered = listFeaturesInOrder(next);
  const firstPaused = ordered.findIndex(
    (feature) =>
      known.has(feature.featureId) && isFeatureRollbackSuppressed(feature)
  );
  if (firstPaused < 0) return [];
  return ordered
    .slice(firstPaused)
    .filter(
      (feature) =>
        !known.has(feature.featureId) && !isFeatureSuppressed(feature)
    )
    .map((feature, offset) =>
      commandFactories.moveFeature(
        { featureId: feature.featureId, toIndex: firstPaused + offset },
        'Place at rollback marker'
      )
    );
}

/** @internal Validate new direct edits in the order execute will commit.
 * A checked append after the paused tail cannot seed the next edit's
 * checkpoint at the marker. Keep the moves out of the candidate's log. */
export function placeDirectEditCandidate(
  previous: ProjectDocument,
  candidate: ProjectDocument
): ProjectDocument {
  return candidate.featureOrder.length > previous.featureOrder.length
    ? applyRollbackPlacement(previous, candidate, [])
    : candidate;
}

/** Applies each placement move the reorder rules accept, in order. */
function applyRollbackPlacement(
  previous: ProjectDocument,
  next: ProjectDocument,
  serialized: SerializedCommand[]
): ProjectDocument {
  let placed = next;
  for (const move of rollbackPlacementCommands(previous, next)) {
    try {
      move.validate(placed);
    } catch {
      continue;
    }
    const moved = move.apply(placed);
    if (moved === placed) continue;
    placed = moved;
    serialized.push(...serializedLeaves(move));
  }
  return placed;
}

export class CommandManager {
  /**
   * Runs before every edit this manager commits (`execute`, transactions,
   * undo and redo, document edits, save-point renames, share-link sheets);
   * throwing refuses the edit with the document unchanged. The workspace
   * pauses edits with it while it leaves a project. Rebuild bookkeeping
   * (`commitDerivedState`, `normalize`) is not an edit and does not ask.
   */
  editGuard: (() => void) | null = null;

  constructor(
    public document: ProjectDocument,
    /** Whose undo history this manager records (the owner by default). */
    readonly actorUserId: UserId = document.ownerUserId
  ) {
    assertDocumentHistory(document);
    assertSketchProvenance(document);
    assertDocumentContentSchema(document);
    assertReferenceDocumentSchema(document);
  }

  private get history() {
    return this.document.editHistory?.actorUserId === this.actorUserId
      ? this.document.editHistory
      : undefined;
  }
  get canUndo(): boolean {
    return (this.history?.cursor ?? 0) > 0;
  }
  get canRedo(): boolean {
    return !!this.history && this.history.cursor < this.history.entries.length;
  }
  /**
   * Whether undo has reached the oldest kept step of a history that dropped
   * older ones to stay within its limits — so "nothing to undo" would be
   * wrong: there was more, it just was not kept.
   */
  get undoFloorTrimmed(): boolean {
    return (
      !!this.history && this.history.cursor === 0 && this.history.trimmed > 0
    );
  }
  get undoLabel(): string | null {
    return (
      this.history?.entries[(this.history?.cursor ?? 0) - 1]?.label ?? null
    );
  }
  /**
   * Command kinds of the entry Ctrl+Z would undo, or null when there is
   * nothing to undo. Lets Tweak mode allow undo when the top entry touched
   * parameters only — without it the workspace can only refuse every undo,
   * including a parameter typo made seconds ago.
   */
  get undoEntryKinds(): string[] | null {
    const entry = this.history?.entries[(this.history?.cursor ?? 0) - 1];
    if (!entry) return null;
    return entry.commandKinds ?? null;
  }
  get redoLabel(): string | null {
    return this.history?.entries[this.history.cursor]?.label ?? null;
  }
  /**
   * Command kinds of the entry Ctrl+Shift+Z would redo, or null when there is
   * nothing to redo. Redo applies this entry, not the one below the cursor, so
   * the Tweak-mode check for redo must read these.
   */
  get redoEntryKinds(): string[] | null {
    return this.history?.entries[this.history.cursor]?.commandKinds ?? null;
  }
  /**
   * Whether undo would revert parameter sets only — Tweak mode's own
   * vocabulary. Unknown kinds (an entry recorded before kinds were tracked,
   * or one whose kinds were left out) read as modeling.
   */
  get undoIsParameterOnly(): boolean {
    return parameterOnly(this.undoEntryKinds);
  }
  /** The same question for the entry redo would apply. */
  get redoIsParameterOnly(): boolean {
    return parameterOnly(this.redoEntryKinds);
  }
  /**
   * Whether undo would revert drawing-sheet edits only — the Drawing
   * workspace's vocabulary, which leaves the model alone.
   */
  get undoIsDrawingOnly(): boolean {
    return drawingOnly(this.history?.entries[(this.history?.cursor ?? 0) - 1]);
  }
  get redoIsDrawingOnly(): boolean {
    return drawingOnly(this.history?.entries[this.history.cursor]);
  }
  /** Whether undo would only re-file Objects folders: no geometry changes. */
  get undoIsObjectFolderOnly(): boolean {
    return objectFolderOnly(
      this.history?.entries[(this.history?.cursor ?? 0) - 1]
    );
  }
  get redoIsObjectFolderOnly(): boolean {
    return objectFolderOnly(this.history?.entries[this.history.cursor]);
  }
  /**
   * Whether undo would revert reference-image edits only, which leave the
   * model — and so its ready geometry — alone.
   */
  get undoIsReferenceImageOnly(): boolean {
    return referenceImageOnly(
      this.history?.entries[(this.history?.cursor ?? 0) - 1]
    );
  }
  get redoIsReferenceImageOnly(): boolean {
    return referenceImageOnly(this.history?.entries[this.history.cursor]);
  }
  /**
   * Whether undo would revert reference-image, PMI, display-unit, body
   * material or simulation study edits only, which leave the model's
   * geometry alone.
   */
  get undoIsGeometryFree(): boolean {
    return (
      this.undoIsReferenceImageOnly ||
      this.undoIsModelPmiOnly ||
      this.undoIsSimulationStudyOnly ||
      displayUnitsOnly(
        this.history?.entries[(this.history?.cursor ?? 0) - 1]
      ) ||
      bodyMaterialOnly(this.history?.entries[(this.history?.cursor ?? 0) - 1])
    );
  }
  get redoIsGeometryFree(): boolean {
    return (
      this.redoIsReferenceImageOnly ||
      this.redoIsModelPmiOnly ||
      this.redoIsSimulationStudyOnly ||
      displayUnitsOnly(this.history?.entries[this.history.cursor]) ||
      bodyMaterialOnly(this.history?.entries[this.history.cursor])
    );
  }
  /** I03: whether undo would only switch the display units back. */
  get undoIsDisplayUnitsOnly(): boolean {
    return displayUnitsOnly(
      this.history?.entries[(this.history?.cursor ?? 0) - 1]
    );
  }
  get redoIsDisplayUnitsOnly(): boolean {
    return displayUnitsOnly(this.history?.entries[this.history.cursor]);
  }
  /** D07: whether undo would revert PMI edits only, leaving the geometry. */
  get undoIsModelPmiOnly(): boolean {
    return modelPmiOnly(this.history?.entries[(this.history?.cursor ?? 0) - 1]);
  }
  get redoIsModelPmiOnly(): boolean {
    return modelPmiOnly(this.history?.entries[this.history.cursor]);
  }
  /** L16: whether undo would revert study edits only, leaving the model. */
  get undoIsSimulationStudyOnly(): boolean {
    return simulationStudyOnly(
      this.history?.entries[(this.history?.cursor ?? 0) - 1]
    );
  }
  get redoIsSimulationStudyOnly(): boolean {
    return simulationStudyOnly(this.history?.entries[this.history.cursor]);
  }
  /**
   * Whether undo would revert assembly edits only (placements, joints,
   * motion studies), which leave the model and its geometry alone.
   */
  get undoIsAssemblyOnly(): boolean {
    return assemblyOnly(this.history?.entries[(this.history?.cursor ?? 0) - 1]);
  }
  get redoIsAssemblyOnly(): boolean {
    return assemblyOnly(this.history?.entries[this.history.cursor]);
  }
  /**
   * Whether undo is available, in a workspace that allows parameter edits
   * only (Tweak) or one that allows anything (Build).
   */
  canUndoIn(parametersOnly: boolean): boolean {
    return parametersOnly ? this.undoIsParameterOnly : this.canUndo;
  }
  /** Redo's availability is decided by the entry redo applies. */
  canRedoIn(parametersOnly: boolean): boolean {
    return parametersOnly ? this.redoIsParameterOnly : this.canRedo;
  }

  execute(requested: AnyCommand): ProjectDocument {
    this.editGuard?.();
    const command = resolveCommand(requested, this.document);
    assertCommandIdentifiers(serializedLeaves(command), this.document);
    command.validate(this.document);
    const previous = this.document;
    let next = command.apply(this.document);
    // `runTransaction` and `applyDocumentEdit` both refuse a command that
    // changed nothing; this one did not, and a command that returns the same
    // document still appended a revision, pushed an undo entry, bumped the
    // version and — because the version is part of the geometry sync key —
    // posted a whole-document rebuild. `moveFeature` returns its input for an
    // out-of-range index, which ArrowUp on the first row produces, so holding
    // the key evicted the user's real undo history one dead entry at a time.
    if (next === this.document) {
      return this.document;
    }
    const serialized = serializedLeaves(command);
    next = applyRollbackPlacement(previous, next, serialized);
    assertDocumentTextBudget(next);
    assertNoNewTypedParameterMisuse(previous, next);
    // ADR-025: judged after rollback placement, where the feature lands.
    // `replayCommands` never runs it, so a stored forked log still replays.
    assertNoNewHistoryFork(previous, next);
    next.commandLog.push(...serialized);
    next = appendRevision(next, command.label);
    const recorded = recordDocumentEdit(
      previous,
      next,
      command.label,
      this.actorUserId,
      leafHistoryKinds(command)
    );
    assertDocumentTextBudget(recorded);
    this.document = recorded;
    return this.document;
  }

  commitDerivedState(derived: ProjectDocument['derived']): ProjectDocument {
    this.document = attachDerivedState(this.document, derived);
    return this.document;
  }

  /**
   * Executes a document normalization — a repair the rebuild proved, not a
   * user edit. It persists like any command (log entry, revision, version
   * bump) but creates no history entry, so undo/redo keep targeting the
   * user's own actions. Adjacent history endpoints absorb the repair so later
   * undo/redo still matches the document.
   */
  normalize(requested: AnyCommand): ProjectDocument {
    const command = resolveCommand(requested, this.document);
    assertCommandIdentifiers(serializedLeaves(command), this.document);
    command.validate(this.document);
    let next = command.apply(this.document);
    assertDocumentTextBudget(next);
    next.commandLog.push(...serializedLeaves(command));
    next = appendRevision(next, command.label);
    const normalized = normalizeDocumentHistory(this.document, next);
    assertDocumentTextBudget(normalized);
    this.document = normalized;
    return this.document;
  }

  archiveSource(
    /** The owning feature; null for a reference image, named by `source`. */
    featureId: string | null,
    artifactId: string,
    source?: ImportedSourceArchiveIdentity
  ): ProjectDocument {
    const next = archiveHistorySources(this.document, {
      featureId,
      artifactId,
      ...(source ? { source } : {})
    });
    if (next !== this.document)
      this.document = appendRevision(next, 'Archive imported source');
    return this.document;
  }

  /**
   * L08: chooses the drawing sheets share links show; a forward write with
   * no undo entry. See `setShareLinkSheets`.
   */
  setShareLinkSheets(sheetIds: readonly string[]): ProjectDocument {
    this.editGuard?.();
    const next = setShareLinkSheets(this.document, sheetIds);
    if (next === this.document) return this.document;
    assertDocumentTextBudget(next);
    this.document = next;
    return this.document;
  }

  /**
   * Renames a save point (L03): a forward write with no undo entry, since
   * undo never rewinds the save-point list. See `renameCheckpoint`.
   */
  renameCheckpoint(checkpointId: string, name: string): ProjectDocument {
    this.editGuard?.();
    const next = renameCheckpoint(this.document, checkpointId, name);
    if (next === this.document) return this.document;
    assertDocumentTextBudget(next);
    this.document = next;
    return this.document;
  }

  undo(): ProjectDocument {
    return this.moveHistory('undo');
  }
  redo(): ProjectDocument {
    return this.moveHistory('redo');
  }

  private moveHistory(direction: 'undo' | 'redo'): ProjectDocument {
    this.editGuard?.();
    const history = this.history;
    const entry =
      history?.entries[
        direction === 'undo' ? history.cursor - 1 : history.cursor
      ];
    if (!history || !entry) return this.document;
    const next = applyDocumentChanges(this.document, entry.changes, direction);
    // Validate before advancing the cursor or publishing a restored state.
    assertDocumentTextBudget(next);
    const identifiers = documentIdentifierError({
      ...next,
      editHistory: undefined
    });
    if (identifiers)
      throw new Error(
        `${direction === 'undo' ? 'Undo' : 'Redo'} refused: ${identifiers}`
      );
    this.document = appendRevision(
      {
        ...next,
        editHistory: {
          ...history,
          cursor: history.cursor + (direction === 'undo' ? -1 : 1)
        }
      },
      `${direction === 'undo' ? 'Undo' : 'Redo'} ${entry.label}`
    );
    return this.document;
  }

  runTransaction(label: string, requested: AnyCommand[]): ProjectDocument {
    this.editGuard?.();
    const previous = this.document;
    let next = this.document;
    const serialized: SerializedCommand[] = [];
    const commands: AnyCommand[] = [];
    assertCommandIdentifiers(
      requested.flatMap(serializedLeaves),
      this.document
    );
    for (const step of requested) {
      // Each step resolves on the document the steps before it produce.
      const command = resolveCommand(step, next);
      commands.push(command);
      command.validate(next);
      next = command.apply(next);
      serialized.push(...serializedLeaves(command));
    }
    if (requested.some((step) => step.resolve))
      assertCommandIdentifiers(serialized, this.document);
    if (next === this.document) {
      return this.document;
    }
    next = applyRollbackPlacement(previous, next, serialized);
    assertDocumentTextBudget(next);
    // Judged on the transaction's end state: a proposal may type a parameter
    // and use it in either order.
    assertNoNewTypedParameterMisuse(previous, next);
    assertNoNewHistoryFork(previous, next);
    next.commandLog.push(...serialized);
    next = appendRevision(next, label);
    const recorded = recordDocumentEdit(
      previous,
      next,
      label,
      this.actorUserId,
      commands.flatMap(leafHistoryKinds)
    );
    assertDocumentTextBudget(recorded);
    this.document = recorded;
    return this.document;
  }

  /**
   * Adopts `next` as the document, undoable in one step.
   *
   * Restoring a save state is the caller for this. It is a document-level
   * splice rather than a command: the replacement content is a whole stored
   * document, so there is nothing to validate against the current one and
   * nothing worth writing to `commandLog` — a log entry carrying an entire
   * document would be replayed on every future rebuild and would dwarf the
   * history it sits in. Exact before/after values restore the model the user
   * was looking at before it.
   *
   * `next` must already carry its own forward revision (see
   * `restoreFromSaveState`); this method does not append one, so the label here
   * names the step for undo alone.
   */
  applyDocumentEdit(next: ProjectDocument, label: string): ProjectDocument {
    this.editGuard?.();
    if (next === this.document) {
      return this.document;
    }
    assertDocumentTextBudget(next);
    const recorded = recordDocumentEdit(
      this.document,
      next,
      label,
      this.actorUserId
    );
    assertDocumentTextBudget(recorded);
    this.document = recorded;
    return this.document;
  }
}

/**
 * F05: refuses an edit that would make a typed parameter feed a field as the
 * wrong quantity, whatever authored it (a form, the assistant, the API).
 */
function assertNoNewTypedParameterMisuse(
  previous: ProjectDocument,
  next: ProjectDocument
): void {
  const misuse = newTypedParameterMisuse(previous, next);
  if (misuse) throw new Error(misuse);
}

export function replayCommands(
  initialDocument: ProjectDocument,
  serializedCommands: SerializedCommand[]
): ProjectDocument {
  assertDocumentHistory(initialDocument);
  assertSketchProvenance(initialDocument);
  assertDocumentContentSchema(initialDocument);
  assertReferenceDocumentSchema(initialDocument);
  assertSketchProvenance({
    ...initialDocument,
    commandLog: serializedCommands,
    editHistory: undefined
  });
  assertCommandIdentifiers(serializedCommands, initialDocument);
  const commandCarrier = {
    schemaVersion: initialDocument.schemaVersion,
    commandLog: serializedCommands,
    nodes: initialDocument.nodes
  };
  assertDocumentContentCommandSchema(commandCarrier);
  assertReferenceCommandSchema(commandCarrier);
  let next = deepClone(initialDocument);
  next.commandLog = [];
  next.revisions = initialDocument.revisions.slice(0, 1);

  const leaves = (commands: SerializedCommand[]): SerializedCommand[] =>
    commands.flatMap((command) =>
      command.kind === 'transaction'
        ? leaves(command.payload as SerializedCommand[])
        : [command]
    );
  for (const command of leaves(serializedCommands)) {
    switch (command.kind) {
      case 'primitive.add':
        next = addPrimitiveFeature(next, command.payload as PrimitiveInput);
        break;
      case 'sketch.add':
        next = addSketchFeature(next, command.payload as SketchInput).document;
        break;
      case 'sketch.translate':
        next = translateSketch(next, command.payload as SketchTranslateInput);
        break;
      case 'sketch.update':
        next = updateSketch(next, command.payload as SketchUpdateInput);
        break;
      case 'sketch.object.add':
        next = addSketchObjects(
          next,
          command.payload as SketchObjectAddInput
        ).document;
        break;
      case 'sketch.object.update':
        next = updateSketchObject(
          next,
          command.payload as SketchObjectUpdateInput
        );
        break;
      case 'sketch.object.delete':
        next = deleteSketchObject(
          next,
          command.payload as SketchObjectDeleteInput
        );
        break;
      case 'sketch.constraint.add':
        next = addSketchConstraint(
          next,
          command.payload as SketchConstraintAddInput
        ).document;
        break;
      case 'sketch.constraint.delete':
        next = deleteSketchConstraint(
          next,
          command.payload as SketchConstraintDeleteInput
        );
        break;
      case 'sketch.constraint.label-position':
        next = setSketchDimensionLabelPosition(
          next,
          command.payload as SketchDimensionLabelPositionInput
        );
        break;
      case 'sketch.composite.add':
        next = addSketchComposite(
          next,
          command.payload as SketchCompositeAddInput
        ).document;
        break;
      case 'feature.extrude':
        next = extrudeSketch(next, command.payload as ExtrudeInput).document;
        break;
      case 'sketch.legacy.convert':
        next = convertLegacySketchObject(
          next,
          command.payload as LegacySketchConversionInput
        );
        break;
      case 'sketch.promotion.release':
        next = releaseSketchPromotionStructure(
          next,
          command.payload as SketchPromotionReleaseInput
        );
        break;
      case 'reference-dimension.add':
        next = restoreSketchReferenceDimensionForReplay(
          next,
          command.payload as SketchReferenceDimensionAddInput
        ).document;
        break;
      case 'reference-dimension.delete':
        next = deleteSketchReferenceDimension(
          next,
          command.payload as SketchReferenceDimensionDeleteInput
        );
        break;
      case 'reference-dimension.label-position':
        next = setSketchReferenceLabelPosition(
          next,
          command.payload as SketchReferenceLabelPositionInput
        );
        break;
      case 'feature.revolve':
        next = revolveSketch(next, command.payload as RevolveInput).document;
        break;
      case 'feature.loft':
        next = loftSections(next, command.payload as LoftInput).document;
        break;
      case 'feature.sweep':
        next = sweepProfile(next, command.payload as SweepInput).document;
        break;
      case 'feature.helical-sweep':
        next = helicalSweepProfile(
          next,
          command.payload as HelicalSweepInput
        ).document;
        break;
      case 'feature.boolean':
        next = booleanBodies(next, command.payload as BooleanInput).document;
        break;
      case 'feature.transform':
        next = transformBody(next, command.payload as TransformInput).document;
        break;
      case 'feature.mirror':
        next = mirrorBody(next, command.payload as MirrorInput).document;
        break;
      case 'feature.split':
        next = addSplitFeature(next, command.payload as SplitInput).document;
        break;
      case 'feature.datum-plane':
        next = addDatumPlane(next, command.payload as DatumPlaneInput).document;
        break;
      case 'feature.datum-axis':
        next = addDatumAxis(next, command.payload as DatumAxisInput).document;
        break;
      case 'feature.datum-point':
        next = addDatumPoint(next, command.payload as DatumPointInput).document;
        break;
      case 'feature.datum-csys':
        next = addDatumCsys(next, command.payload as DatumCsysInput).document;
        break;
      case 'feature.hole':
        next = holeBody(next, command.payload as HoleInput).document;
        break;
      case 'feature.sheet-metal':
        next = sheetMetalBody(
          next,
          command.payload as SheetMetalInput
        ).document;
        break;
      case 'feature.gear':
        next = gearBody(next, command.payload as GearInput).document;
        break;
      case 'feature.thread':
        next = threadBody(next, command.payload as ThreadInput).document;
        break;
      case 'feature.standard-part':
        next = standardPartBody(
          next,
          command.payload as StandardPartInput
        ).document;
        break;
      case 'feature.shell':
        next = shellBody(next, command.payload as ShellInput).document;
        break;
      case 'feature.rib':
        next = ribBody(next, command.payload as RibInput).document;
        break;
      case 'feature.wrap':
        next = wrapBody(next, command.payload as WrapInput).document;
        break;
      case 'feature.solid-offset':
        next = offsetSolidBody(
          next,
          command.payload as SolidOffsetInput
        ).document;
        break;
      case 'feature.draft':
        next = draftBody(next, command.payload as DraftInput).document;
        break;
      case 'feature.thicken':
        next = thickenFace(next, command.payload as ThickenInput).document;
        break;
      case 'feature.direct-edit':
        next = directEditBody(
          next,
          command.payload as DirectEditInput,
          'replay'
        ).document;
        break;
      case 'feature.fillet':
        next = filletEdges(next, command.payload as EdgeModifierInput).document;
        break;
      case 'feature.chamfer':
        next = chamferEdges(
          next,
          command.payload as EdgeModifierInput
        ).document;
        break;
      case 'feature.pattern':
        next = patternBody(next, command.payload as PatternInput).document;
        break;
      case 'feature.custom-feature':
        next = customFeatureBody(
          next,
          command.payload as CustomFeatureInput
        ).document;
        break;
      case 'feature.update':
        next = updateFeature(next, command.payload as FeatureUpdateInput);
        break;
      case 'feature.delete':
        next = deleteFeature(next, command.payload as FeatureDeleteInput);
        break;
      case 'parameter.set':
        // Replay skips the retype refusal, as it skips
        // `validateParameterDelete`: a retype recorded before a field became
        // a typed reader still replays, and the build names the feature.
        next = setParameterForReplay(
          next,
          command.payload as ParameterSetInput
        );
        break;
      case 'parameter.configure-toggle':
        next = configureParameterToggle(
          next,
          command.payload as ParameterToggleInput
        );
        break;
      case 'parameter.expose':
        next = setParameterExposed(
          next,
          command.payload as ParameterExposeInput
        );
        break;
      case 'parameter.describe':
        next = setParameterDescription(
          next,
          command.payload as ParameterDescribeInput
        );
        break;
      case 'parameter.rename':
        next = renameParameter(next, command.payload as ParameterRenameInput);
        break;
      case 'parameter.delete':
        next = deleteParameter(next, command.payload as ParameterDeleteInput);
        break;
      case 'import.mesh':
        next = importMeshBody(
          next,
          command.payload as ImportedMeshInput
        ).document;
        break;
      case 'import.step':
        next = importStepBody(
          next,
          command.payload as ImportedStepInput
        ).document;
        break;
      case 'import.shapr-guided':
        next = importShaprGuided(
          next,
          command.payload as ShaprGuidedImportInput
        ).document;
        break;
      case 'feature.reorder':
        next = moveFeature(next, command.payload as FeatureMoveInput);
        break;
      case 'node.rename':
        next = renameNode(next, command.payload as NodeRenameInput);
        break;
      case 'node.metadata.set':
        next = setNodeMetadata(next, command.payload as NodeMetadataInput);
        break;
      case 'drawing.sheet.add':
        next = addDrawingSheet(next, command.payload as DrawingSheetAddInput);
        break;
      case 'drawing.sheet.update':
        next = updateDrawingSheet(
          next,
          command.payload as DrawingSheetUpdateInput
        );
        break;
      case 'drawing.sheet.delete':
        next = deleteDrawingSheet(
          next,
          command.payload as DrawingSheetDeleteInput
        );
        break;
      case 'drawing.view.add':
        next = addDrawingView(next, command.payload as DrawingViewAddInput);
        break;
      case 'drawing.view.update':
        next = updateDrawingView(
          next,
          command.payload as DrawingViewUpdateInput
        );
        break;
      case 'drawing.view.delete':
        next = deleteDrawingView(
          next,
          command.payload as DrawingViewDeleteInput
        );
        break;
      case 'objectFolder.create':
        next = createObjectFolder(
          next,
          command.payload as ObjectFolderCreateInput
        );
        break;
      case 'objectFolder.rename':
        next = renameObjectFolder(
          next,
          command.payload as ObjectFolderRenameInput
        );
        break;
      case 'objectFolder.delete':
        next = deleteObjectFolder(
          next,
          command.payload as ObjectFolderDeleteInput
        );
        break;
      case 'assembly.components.add':
        next = addAssemblyComponents(
          next,
          command.payload as AssemblyComponentsAddInput
        );
        break;
      case 'assembly.component.update':
        next = updateAssemblyComponent(
          next,
          command.payload as AssemblyComponentUpdateInput
        );
        break;
      case 'assembly.component.delete':
        next = deleteAssemblyComponent(
          next,
          command.payload as AssemblyComponentDeleteInput
        );
        break;
      case 'assembly.joint.add':
        next = addAssemblyJoint(next, command.payload as AssemblyJointAddInput);
        break;
      case 'assembly.joint.update':
        next = updateAssemblyJoint(
          next,
          command.payload as AssemblyJointUpdateInput
        );
        break;
      case 'assembly.joint.delete':
        next = deleteAssemblyJoint(
          next,
          command.payload as AssemblyJointDeleteInput
        );
        break;
      case 'assembly.pose.set':
        next = setAssemblyPose(next, command.payload as AssemblyPoseSetInput);
        break;
      case 'assembly.position.save':
        next = saveAssemblyPosition(
          next,
          command.payload as AssemblyPositionSaveInput
        );
        break;
      case 'assembly.position.delete':
        next = deleteAssemblyPosition(
          next,
          command.payload as AssemblyPositionDeleteInput
        );
        break;
      case 'assembly.study.set':
        next = setAssemblyStudy(next, command.payload as AssemblyStudySetInput);
        break;
      case 'assembly.study.delete':
        next = deleteAssemblyStudy(
          next,
          command.payload as AssemblyStudyDeleteInput
        );
        break;
      case 'assembly.coupling.add':
        next = addAssemblyCoupling(
          next,
          command.payload as AssemblyCouplingAddInput
        );
        break;
      case 'assembly.coupling.update':
        next = updateAssemblyCoupling(
          next,
          command.payload as AssemblyCouplingUpdateInput
        );
        break;
      case 'assembly.coupling.delete':
        next = deleteAssemblyCoupling(
          next,
          command.payload as AssemblyCouplingDeleteInput
        );
        break;
      case 'assembly.explode.set':
        next = setAssemblyExplode(
          next,
          command.payload as AssemblyExplodeSetInput
        );
        break;
      case 'objectFolder.move':
        next = moveToObjectFolder(
          next,
          command.payload as ObjectFolderMoveInput
        );
        break;
      case 'configuration.create':
        next = createConfigurations(
          next,
          command.payload as ConfigurationCreateInput
        );
        break;
      case 'configuration.delete':
        next = deleteConfigurations(next);
        break;
      case 'configuration.row.add':
        next = addConfigurationRow(
          next,
          command.payload as ConfigurationRowAddInput
        );
        break;
      case 'configuration.row.rename':
        next = renameConfigurationRow(
          next,
          command.payload as ConfigurationRowRenameInput
        );
        break;
      case 'configuration.row.delete':
        next = deleteConfigurationRow(
          next,
          command.payload as ConfigurationRowDeleteInput
        );
        break;
      case 'configuration.column.add':
        next = addConfigurationColumn(
          next,
          command.payload as ConfigurationColumnAddInput
        );
        break;
      case 'configuration.column.delete':
        next = deleteConfigurationColumn(
          next,
          command.payload as ConfigurationColumnDeleteInput
        );
        break;
      case 'configuration.cell.set':
        next = setConfigurationCell(
          next,
          command.payload as ConfigurationCellSetInput
        );
        break;
      case 'configuration.activate':
        next = activateConfiguration(
          next,
          command.payload as ConfigurationActivateInput
        );
        break;
      case 'printClearance.set':
        next = setPrintClearance(
          next,
          command.payload as PrintClearanceSetInput
        );
        break;
      case 'displayUnits.set':
        next = setDisplayUnits(next, command.payload as DisplayUnitsSetInput);
        break;
      case 'bodyMaterial.set':
        next = setBodyMaterial(next, command.payload as BodyMaterialSetInput);
        break;
      case 'units.convert':
        next = applyUnitsConversion(next, command.payload as UnitsConvertInput);
        break;
      case 'drawing.annotation.add':
        next = addDrawingAnnotation(
          next,
          command.payload as DrawingAnnotationAddInput
        );
        break;
      case 'drawing.annotation.update':
        next = updateDrawingAnnotation(
          next,
          command.payload as DrawingAnnotationUpdateInput
        );
        break;
      case 'drawing.annotation.delete':
        next = deleteDrawingAnnotation(
          next,
          command.payload as DrawingAnnotationDeleteInput
        );
        break;
      case 'reference-image.add':
        next = addReferenceImage(
          next,
          command.payload as ReferenceImageAddInput
        );
        break;
      case 'reference-image.update':
        next = updateReferenceImage(
          next,
          command.payload as ReferenceImageUpdateInput
        );
        break;
      case 'reference-image.delete':
        next = deleteReferenceImage(
          next,
          command.payload as ReferenceImageDeleteInput
        );
        break;
      case 'pmi.add':
        next = addModelPmi(next, command.payload as ModelPmiAddInput);
        break;
      case 'pmi.update':
        next = updateModelPmi(next, command.payload as ModelPmiUpdateInput);
        break;
      case 'pmi.delete':
        next = deleteModelPmi(next, command.payload as ModelPmiDeleteInput);
        break;
      case 'study.add':
        next = addSimulationStudy(
          next,
          command.payload as SimulationStudyAddInput
        );
        break;
      case 'study.update':
        next = updateSimulationStudy(
          next,
          command.payload as SimulationStudyUpdateInput
        );
        break;
      case 'study.delete':
        next = deleteSimulationStudy(
          next,
          command.payload as SimulationStudyDeleteInput
        );
        break;
      default:
        // Unknown kinds are skipped (not fatal) so documents written by newer
        // clients still load; the skip is surfaced for debuggability.
        console.warn(
          `replayCommands: skipping unknown command kind "${command.kind}".`
        );
        continue;
    }

    next.commandLog.push(command);
  }

  return appendRevision(next, 'Replay');
}

/** History steps Duplicate supports (U06, ZC-104). */
const DUPLICABLE_KINDS = ['transform', 'mirror'] as const;

const DUPLICABLE_KINDS_REFUSAL = 'Duplicate covers Move and Mirror steps only.';

/**
 * Why a history step cannot be duplicated, or null when it can. Duplicate
 * covers the steps that repeat cleanly — a transform, a mirror — and every
 * other kind says so rather than offering a copy that would fight over the
 * same faces or sketch.
 *
 * A Pattern was covered until ADR-025: it replaces its seed, so a copy read
 * the same seed and built a second patterned body over the first, a fork the
 * command layer now refuses (`assertNoNewHistoryFork`). It says so here, so
 * the menu item explains itself instead of failing on click.
 */
export function duplicateFeatureRefusal(
  document: ProjectDocument,
  featureId: FeatureId
): string | null {
  const feature = findFeature(document, featureId);
  if (!feature) return `Feature ${featureId} not found.`;
  if (feature.data.featureKind === 'pattern') {
    return 'A copy of a Pattern would pattern the same body again beside it, which branches the history. Add a Pattern to the patterned body instead.';
  }
  if (
    !(DUPLICABLE_KINDS as readonly string[]).includes(feature.data.featureKind)
  ) {
    return DUPLICABLE_KINDS_REFUSAL;
  }
  // A copy lands right after its source. Past the end of history it would
  // build active inside the paused tail, change the rolled-back model and
  // split the rollback suffix, so it waits for the full history.
  if (isFeatureRollbackSuppressed(feature)) {
    return 'This step is past the end of history; resume full history to duplicate it.';
  }
  return null;
}

/**
 * U06 (ZC-104): a duplicated history step. The copy reads exactly the
 * references the source reads (its target body, plane, counts and
 * expressions), takes new feature and body identities and the next free
 * name, and lands directly after the source, where those references are
 * known to resolve. The two commands are existing kinds, run by the caller
 * as one transaction, so one undo removes the copy and an older client
 * replays it.
 */
export function duplicateFeatureCommands(
  document: ProjectDocument,
  featureId: FeatureId
): { commands: AnyCommand[]; featureId: FeatureId; label: string } {
  const refusal = duplicateFeatureRefusal(document, featureId);
  if (refusal) throw new Error(refusal);
  const source = findFeature(document, featureId)!;
  const name = numberedFeatureName(document, source.name);
  const data = deepClone(source.data);
  let create: AnyCommand;
  let copyId: FeatureId;
  switch (data.featureKind) {
    case 'transform': {
      const ids =
        data.copy === true ? createBodyFeatureIds() : createFeatureOnlyIds();
      copyId = ids.featureId;
      create = commandFactories.transformBody({
        name,
        targetBodyId: data.targetBodyId,
        ...data.transform,
        ...(data.copy === true ? { copy: true } : {}),
        // M10: a duplicated linked copy stamps as many copies, as new bodies.
        ...(transformStampBodyIds(data).length
          ? { stamps: transformStampBodyIds(data).length + 1 }
          : {}),
        ids
      });
      break;
    }
    case 'mirror': {
      const ids = createBodyFeatureIds();
      copyId = ids.featureId;
      create = commandFactories.mirrorBody({
        name,
        targetBodyId: data.targetBodyId,
        plane: data.plane,
        ids
      });
      break;
    }
    default:
      throw new Error(DUPLICABLE_KINDS_REFUSAL);
  }
  const ordered = listFeaturesInOrder(document).map((entry) => entry.featureId);
  const after = ordered.indexOf(featureId) + 1;
  const commands: AnyCommand[] = [create];
  // A copy of the last step is already where it belongs.
  if (after < ordered.length) {
    commands.push(
      commandFactories.moveFeature({ featureId: copyId, toIndex: after })
    );
  }
  return { commands, featureId: copyId, label: `Duplicate ${source.name}` };
}
