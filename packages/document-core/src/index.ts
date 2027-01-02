import type { ProfileOperationData } from '@openzcad/shared';
import { listFeaturesInOrder } from './feature-order';
export { listFeaturesInOrder } from './feature-order';
export { withoutDerivedProjection } from './document-projection';
export { sharedProjectSnapshotDocument } from './shared-snapshot';
export * from './frozen-share';
import {
  findBodyNode,
  findFeature,
  findSketch,
  listNodesByKind
} from './node-queries';
import { isShareLinkSheetIds, withShareLinkSheets } from './share-link-sheets';
export {
  MAX_SHARE_LINK_SHEETS,
  isShareLinkSheetIds,
  shareLinkSheets,
  withShareLinkSheets
} from './share-link-sheets';
export {
  diffSaveStates,
  type SaveStateDiff,
  type SaveStateDiffGroup,
  type SaveStateDiffItem,
  type SaveStateChangedItem,
  type SaveStateParameterChange
} from './save-state-diff';
import { repairLegacyBracketModel } from './legacy-bracket';
export {
  repairLegacyBracketModel,
  repairLegacyBracketRecipe,
  BRACKET_BOSS_HEIGHT
} from './legacy-bracket';
import {
  rewriteNodeExpressions,
  type ExpressionFieldDimension
} from './parameter-expressions';
export type {
  ExpressionFieldDimension,
  ExpressionFieldSite
} from './parameter-expressions';
export { rewriteNodeExpressions } from './parameter-expressions';
import { localizeImportedSourceArtifacts } from './imported-source-artifacts';
export { localizeImportedSourceArtifacts } from './imported-source-artifacts';
import { mergeJsonRecords } from './collaboration-merge';
import { passThroughChosenBodyColor } from './body-consumption';
export { hasJsonPrefix, sameJson } from './collaboration-merge';
export {
  assertSafeDocumentIdentifiers,
  assertStorableDocument,
  documentIdentifierError,
  reservedDocumentIdentifierError,
  UnstorableDocumentError
} from './storable-document';
import {
  assertNoReferenceDimensionDependents,
  assertShapeReferenceTargetsPreserved,
  assertReferenceCommandSchema,
  assertSketchReferenceDimensions
} from './sketch-reference-dimensions';
export * from './sketch-reference-dimensions';
import { assertSketchComposites, compositesWithout } from './sketch-composites';
import {
  assertSketchProvenance,
  assertFeatureProfileProvenance
} from './sketch-provenance-validation';
export {
  assertFeatureProfileProvenance,
  assertSketchProvenance,
  assertLegacySketchConversionQualification,
  type LegacySketchConversionQualification,
  type LegacySketchNumericGeometry
} from './sketch-provenance-validation';
import {
  assertSketchBoundaryDeletion,
  assertSketchPromotionMemberUpdate,
  assertSketchBoundaryTopologyPreserved,
  dissolveSketchPromotion
} from './sketch-boundary-dependencies';
export { assertSketchBoundaryTopologyPreserved } from './sketch-boundary-dependencies';
import {
  assertDocumentContentSchema,
  assertOffsetRimPolicy,
  assertSheetMetalSchema,
  assertDatumPointCsysSchema,
  assertRibSchema,
  assertDatumReferenceConstructorSchema,
  assertWrapSchema,
  assertStandardPartSchema,
  assertPatternContentSchema,
  assertProfileOperationContentSchema,
  assertTransformStampsSchema,
  assertReferenceAlignSchema,
  assertSplitToolsSchema,
  assertHoleContentSchema,
  assertSketchObjectContentSchema,
  assertThreadContentSchema,
  assertThreadSchema,
  assertGearContentSchema,
  assertGearTeethSpanSchema,
  assertRevolveProfileSchema,
  assertMinimumProjectSchema,
  assertImportedMeshContentSchema,
  MESH_PAYLOAD_UNITS_SCHEMA_VERSION
} from './document-content-schema';
export * from './sketch-composites';
export * from './sketch-projections';
export * from './document-content-schema';
export * from './drawings';
export * from './object-folders';
export * from './assembly';
export * from './assembly-bom';
export * from './assembly-exploded';
export * from './assembly-interference';
export * from './assembly-interference-sweep';
export * from './model-content-hash';
export * from './gear-mesh';
export * from './hole-callout';
export * from './print-clearance';
export * from './display-units';
export * from './units-convert';
export * from './units-reference-map';
export * from './units-convert-command';
export * from './configurations';
export * from './body-materials';
export * from './configuration-row-build';
export * from './affected-feature-targets';
export * from './sketch-read-provenance';
export * from './reference-images';
export * from './model-pmi';
export * from './simulation-studies';
export * from './body-consumption';
export * from './boolean-repick-references';
export {
  constantRigidTransform,
  rigidImportedSource
} from './imported-source-placement';
export {
  archiveHistorySources,
  type ImportedSourceArchiveIdentity,
  applyDocumentChanges,
  recordDocumentEdit,
  normalizeDocumentHistory,
  documentHistoryBytes
} from './document-history';
import {
  configurationHiddenBodyIds,
  STEP_STRUCTURE_IMPORT_ID_KEY,
  STEP_STRUCTURE_REFUSAL_KEY,
  isDocumentHistory,
  isReservedRecordKey,
  ownEntry,
  patternMirrorProblem,
  patternOrientationProblem,
  patternSpacingModeProblem,
  patternThirdAxisProblem,
  filletVertexRadiiProblem,
  filletRadiusStationsProblem,
  patternPathProblem,
  patternPointsProblem,
  holePointsProblem,
  holeStandardDiameter,
  holeStandardProblem,
  standardPartProblem,
  holeTappedProblem,
  importedMeshPayloadUnitsProblem,
  patternSourceProblem,
  skippedInstancesProblem,
  suppliedIds,
  type PatternPath,
  type PatternPoints,
  type HolePoints,
  type HoleStandard,
  type HoleTapped,
  type SplitPiece,
  MAX_TRANSFORM_COPY_STAMPS,
  splitOtherBodyIds,
  splitPieceNodeId,
  splitPiecesProblem
} from '@openzcad/shared';
import {
  BODY_COLOR_CHOSEN_METADATA_KEY,
  BODY_COLOR_METADATA_KEY,
  BODY_OPACITY_METADATA_KEY,
  MAX_CHECKPOINT_AUTHOR_DEVICE_LENGTH,
  MAX_CHECKPOINT_AUTHOR_NAME_LENGTH,
  MAX_CHECKPOINT_NAME_LENGTH,
  MAX_CHECKPOINT_REASON_LENGTH,
  millimetresPerUnit,
  documentNodesWithHistory,
  type ProjectId,
  type CustomFeatureScript,
  createId,
  deepClone,
  assertDrawingSet,
  assertObjectFolderSet,
  assertAssemblySet,
  assertModelPmiSet,
  assertSimulationStudySet,
  assertReferenceImageSet,
  featureColor,
  isProjectCheckpoint,
  isProjectCheckpointAuthor,
  isRevisionRecord,
  MAX_PROJECT_CHECKPOINTS,
  MAX_PROJECT_REVISION_RECORDS,
  nowIso,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toArtifactId,
  toBodyId,
  toEntityId,
  toFeatureId,
  toParameterId,
  toProjectId,
  toRevisionId,
  toShaprImportId,
  toSketchId,
  datumAxisPlaneSources,
  datumAxisPointSources,
  datumCsysPlaneSources,
  datumCsysPointSources,
  datumPlaneSources,
  datumPointDefinitionPlaneSources,
  datumPointDefinitionPointSources,
  datumPointSources,
  featureDatumAxisRefs,
  featureDatumCsysRefs,
  featureDatumPointRefs,
  featureDatumPlaneRefs,
  datumSourceBodyIds,
  datumAxisSourceBodyIds,
  datumPointSourceBodyIds,
  transformStampBodyIds,
  type DatumAxisEdgeSource,
  type DatumCsysDefinition,
  type DatumCsysRef,
  type TransformReferenceAlign,
  type DatumPointDefinition,
  isDatumPlaneRef,
  type BodyId,
  type DatumAxisDefinition,
  type DatumAxisRef,
  type BodyNode,
  type ParametricTransform3D,
  type DatumPlaneDefinition,
  type DatumPlaneSource,
  type DatumPointSource,
  type AxisId,
  type BooleanKeepOriginals,
  type BooleanOperation,
  type DocumentNode,
  type DirectEditOperation,
  type EdgeTopologyReferenceV5,
  type FaceTopologyReferenceV5,
  type EntityId,
  type FeatureData,
  type ExtrudeEndCondition,
  type ExtrudeOperation,
  type ThroughAllSide,
  type ExtrudeToFaceTarget,
  type ExtrudeToSurfaceTarget,
  type ExtrudeStartPlane,
  type FeatureWarning,
  type FeatureId,
  type FeatureKind,
  type FeatureNode,
  type ImportedSourceReference,
  type ParameterId,
  type ParameterKind,
  type ParameterNode,
  type ParametricVector3,
  type ModelingPlaneReference,
  type ParamValue,
  type PatternKind,
  type PatternOrientation,
  type PlaneId,
  type PrimitiveKind,
  type ProjectDocument,
  type ProjectBranchPoint,
  type ProjectCheckpoint,
  type ProjectCheckpointAuthor,
  type RevisionRecord,
  type ShaprImportId,
  type ShaprMigrationRecord,
  type RevolveAxis,
  type RevolveAxisCorners,
  toSketchConstraintId,
  type SketchConstraint,
  type SketchConstraintData,
  type SketchConstraintId,
  type SketchDimensionLabelPosition,
  type SketchId,
  type SketchNode,
  type SketchObjectData,
  type SketchObjectNode,
  type SketchPointRef,
  type SketchPlaneRef,
  type SketchProfileReference,
  type SketchSectionReference,
  type LoftConnectionVertex,
  type SketchPathReference,
  type UnitSystem,
  type UserId,
  type FilletVertexRadius,
  type FilletRadiusStation,
  type VariableFilletLaw
} from '@openzcad/shared';

// Documents are treated as immutable values: every mutating operation in this
// module deep-clones the incoming document before touching it and returns the
// clone. Callers (CommandManager, UI state) may therefore hold references to
// previous documents — including sharing untouched sub-objects produced by the
// shallow-copy helpers below — without risk of aliasing bugs.

/**
 * Pre-generated identifiers for operations that create a feature plus a body.
 * Command factories assign these when the command is created so that the
 * serialized payload replays to the exact same entity graph.
 */
export interface BodyFeatureIds {
  featureId: FeatureId;
  featureNodeId: EntityId;
  bodyId: BodyId;
  bodyNodeId: EntityId;
}

export interface SketchFeatureIds {
  featureId: FeatureId;
  featureNodeId: EntityId;
  sketchId: SketchId;
  sketchNodeId: EntityId;
  /** @deprecated Alias of `objectNodeIds[0]`, retained so v3 command logs replay. */
  objectNodeId: EntityId;
  objectNodeIds: EntityId[];
}

export interface FeatureOnlyIds {
  featureId: FeatureId;
  featureNodeId: EntityId;
}

export interface ParameterIds {
  parameterId: ParameterId;
  parameterNodeId: EntityId;
}

export function createBodyFeatureIds(): BodyFeatureIds {
  return {
    featureId: toFeatureId(createId('feat')),
    featureNodeId: toEntityId(createId('ent')),
    bodyId: toBodyId(createId('body')),
    bodyNodeId: toEntityId(createId('ent'))
  };
}

/**
 * A split replaces one body with two, so its command payload has to carry
 * both result bodies' identities for deterministic replay.
 */
export interface SplitFeatureIds extends BodyFeatureIds {
  secondBodyId: BodyId;
  secondBodyNodeId: EntityId;
  /**
   * M11 (schema v170): the bodies of a Split's pieces past its first two, in
   * piece order. Each body node's id is {@link splitPieceNodeId} of it.
   */
  moreBodyIds?: BodyId[];
}

/** `pieceCount` is how many pieces the Split makes (two for one plane). */
export function createSplitFeatureIds(pieceCount = 2): SplitFeatureIds {
  const more = Array.from({ length: Math.max(pieceCount - 2, 0) }, () =>
    toBodyId(createId('body'))
  );
  return {
    ...createBodyFeatureIds(),
    secondBodyId: toBodyId(createId('body')),
    secondBodyNodeId: toEntityId(createId('ent')),
    ...(more.length ? { moreBodyIds: more } : {})
  };
}

/**
 * M11 (schema v170): the stored pieces for `sides`, reusing a Split's piece
 * bodies by position (so the pieces an edit keeps keep their ids and names)
 * and taking a fresh id from `fresh` for each piece past the ones it had.
 * `bodyId` and `secondBodyId` are always the first two.
 */
export function splitPiecesFor(
  sides: readonly string[],
  bodyId: BodyId,
  existing: Extract<FeatureData, { featureKind: 'split' }>,
  fresh: () => BodyId = () => toBodyId(createId('body'))
): SplitPiece[] {
  const had = [bodyId, ...splitOtherBodyIds(existing)];
  return sides.map((side, index) => ({
    sides: side,
    bodyId: had[index] ?? fresh()
  }));
}

export function createSketchFeatureIds(objectCount = 1): SketchFeatureIds {
  const objectNodeIds = Array.from({ length: Math.max(objectCount, 0) }, () =>
    toEntityId(createId('ent'))
  );
  return {
    featureId: toFeatureId(createId('feat')),
    featureNodeId: toEntityId(createId('ent')),
    sketchId: toSketchId(createId('sketch')),
    sketchNodeId: toEntityId(createId('ent')),
    objectNodeId: objectNodeIds[0] ?? toEntityId(createId('ent')),
    objectNodeIds
  };
}

/** Fills gaps in ids from v3 command payloads, which predate `objectNodeIds`. */
function normalizeSketchFeatureIds(ids: SketchFeatureIds): SketchFeatureIds {
  if (ids.objectNodeIds && ids.objectNodeIds.length > 0) {
    return { ...ids, objectNodeId: ids.objectNodeId ?? ids.objectNodeIds[0]! };
  }
  return { ...ids, objectNodeIds: ids.objectNodeId ? [ids.objectNodeId] : [] };
}

export function createFeatureOnlyIds(): FeatureOnlyIds {
  return {
    featureId: toFeatureId(createId('feat')),
    featureNodeId: toEntityId(createId('ent'))
  };
}

export function createParameterIds(): ParameterIds {
  return {
    parameterId: toParameterId(createId('param')),
    parameterNodeId: toEntityId(createId('ent'))
  };
}

export interface PrimitiveInput {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  primitiveKind: PrimitiveKind;
  dimensions: Record<string, ParamValue>;
  ids?: BodyFeatureIds;
}

export interface SketchInput {
  name: string;
  planeRef?: SketchPlaneRef;
  objects?: SketchObjectData[];
  /** @deprecated v3 payload field; still honored so old command logs replay. */
  plane?: PlaneId;
  /** @deprecated v3 payload field; still honored so old command logs replay. */
  offset?: ParamValue;
  /** @deprecated v3 payload field; still honored so old command logs replay. */
  object?: SketchObjectData;
  ids?: SketchFeatureIds;
}

/** Resolves the v4/v3 dual shape of a sketch payload to its v4 form. */
export function resolveSketchInput(input: SketchInput): {
  planeRef: SketchPlaneRef;
  objects: SketchObjectData[];
} {
  const planeRef: SketchPlaneRef = input.planeRef ?? {
    type: 'canonical',
    plane: input.plane ?? 'XY',
    offset: input.offset ?? 0
  };
  const objects = input.objects ?? (input.object ? [input.object] : []);
  return { planeRef, objects };
}

export interface SketchUpdateInput {
  sketchId: SketchId;
  planeRef?: SketchPlaneRef;
  /** @deprecated v3 payload field; rewrites the canonical planeRef on replay. */
  plane?: PlaneId;
  /** @deprecated v3 payload field; rewrites the canonical planeRef on replay. */
  offset?: ParamValue;
  /** @deprecated v3 payload field; replaces the first object, as v3 did. */
  object?: SketchObjectData;
}

export interface SketchObjectAddInput {
  sketchId: SketchId;
  objects: SketchObjectData[];
  ids?: { objectNodeIds: EntityId[] };
}

export interface SketchObjectUpdateInput {
  sketchId: SketchId;
  objectId: EntityId;
  data: SketchObjectData;
}

export interface SketchObjectDeleteInput {
  sketchId: SketchId;
  objectId: EntityId;
}

export interface SketchConstraintAddInput {
  sketchId: SketchId;
  constraint: SketchConstraintData;
  ids?: { constraintId: SketchConstraintId };
}

export interface SketchConstraintDeleteInput {
  sketchId: SketchId;
  constraintId: SketchConstraintId;
}

export interface SketchDimensionLabelPositionInput {
  sketchId: SketchId;
  constraintId: SketchConstraintId;
  position: SketchDimensionLabelPosition;
}

export interface ExtrudeInput {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  sketchId: SketchId;
  distance: ParamValue;
  /** Half the distance to each side of the sketch plane; absent = one-sided. */
  symmetric?: boolean;
  /**
   * Additional depth behind the sketch plane, opposite the `distance`
   * direction; absent = one-sided. Mutually exclusive with `symmetric`.
   */
  backDistance?: ParamValue;
  /** Explicitly stored by new clients; absent reads as the legacy new body. */
  operation?: ExtrudeOperation;
  /** Existing live body consumed by an add or cut extrusion. */
  targetBodyId?: BodyId;
  /** Extrude one detected region of the sketch instead of the whole profile. */
  profile?: SketchProfileReference;
  /** Extrude one or more explicitly selected bounded cells. */
  profiles?: SketchProfileReference[];
  /** F01: absent is blind; see the stored feature's `endCondition`. */
  endCondition?: ExtrudeEndCondition;
  throughAllSide?: ThroughAllSide;
  /** F01 (v29): required with `to-face`; see the stored feature's `toFace`. */
  toFace?: ExtrudeToFaceTarget;
  /** F01 (v131): with `to-face`, a curved face instead of `toFace`. */
  toSurface?: ExtrudeToSurfaceTarget;
  /**
   * F01 (v113): with `to-face` only; positive stops short of the face,
   * negative passes it. Absent or zero ends on the face.
   */
  toFaceOffset?: ParamValue;
  /**
   * F01 (v121): where the extrusion starts, along the sketch normal from the
   * sketch plane; blind or to-face only. Absent or zero starts on the plane.
   */
  startOffset?: ParamValue;
  /**
   * F01 (v172): the datum plane or planar face the extrusion starts at,
   * parallel to the sketch; never beside a start offset or through all.
   */
  startPlane?: ExtrudeStartPlane;
  /** F01 (v29): wall draft in degrees; absent or zero is straight walls. */
  draftAngleDeg?: ParamValue;
  /**
   * F01 (v126): the draft of the side behind the start plane, on a
   * symmetric or two-sided blind extrude; absent or zero is straight walls.
   */
  backDraftAngleDeg?: ParamValue;
  ids?: BodyFeatureIds;
}

export interface RevolveInput extends ProfileOperationData {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  sketchId: SketchId;
  axis: RevolveAxis;
  /** Sweep angle in degrees, `(0, 360]`. Omitted means a full turn. */
  angleDeg?: ParamValue;
  /** R01 (schema v28): turn about this earlier datum axis instead of `axis`. */
  axisRef?: DatumAxisRef;
  /** U09 (schema v38): the region to turn instead of the first object. */
  profile?: SketchProfileReference;
  /**
   * Schema v175: see the revolve `FeatureData`; omitted is the layout of
   * every revolve saved before. `commandFactories.revolveSketch` gives it; a
   * replayed command without it replays as it was recorded.
   */
  axisCorners?: RevolveAxisCorners;
  ids?: BodyFeatureIds;
}

export interface LoftInput extends ProfileOperationData {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  sections: SketchSectionReference[];
  mode: 'ruled' | 'smooth';
  /** Apex point closing the loft after its last section; omitted by default. */
  endPoint?: ParametricVector3;
  /** M04 (v133): see the loft `FeatureData`; omitted keeps section starts. */
  connections?: LoftConnectionVertex[];
  /** M04 (v133): see the loft `FeatureData`; at most one straight guide. */
  guides?: SketchPathReference[];
  ids?: BodyFeatureIds;
}

export interface SweepInput extends ProfileOperationData {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  profile: SketchSectionReference;
  path: SketchPathReference;
  mode: 'standard' | 'smooth';
  /** Rail the profile's up-vector tracks along the path; omitted by default. */
  guide?: SketchPathReference;
  /** See the sweep `FeatureData`; omitted is the legacy sampled sweep. */
  construction?: 'in-place';
  /** M04 (v132): see the sweep `FeatureData`; omitted or zero turns nothing. */
  twistDeg?: ParamValue;
  /** M04 (v132): see the sweep `FeatureData`; omitted or one scales nothing. */
  endScale?: ParamValue;
  /** M04 (v134): see the sweep `FeatureData`; omitted turns with the path. */
  orientation?: 'parallel';
  /** M04 (v135): see the sweep `FeatureData`; omitted mitres the corners. */
  cornerRadius?: ParamValue;
  /** M04 (v136): see the sweep `FeatureData`; omitted starts from an end. */
  profilePosition?:
    'auto' | 'intersection' | 'closest-point' | 'closest-endpoint';
  /**
   * #2841 (v173): see the sweep `FeatureData`; omitted takes the path's
   * curves as stored. Callers creating or editing a sampled sweep give it;
   * a replayed command without it replays as it was recorded.
   */
  pathOrder?: 'chained';
  ids?: BodyFeatureIds;
}

export interface HelicalSweepInput {
  name: string;
  /**
   * The new body's name, resolved by the caller from the document it is
   * created in (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Absent is the legacy naming every command recorded before
   * numbering replays to.
   */
  bodyName?: string;
  profile: SketchSectionReference;
  axisOrigin: ParametricVector3;
  axisDirection: ParametricVector3;
  radius: ParamValue;
  pitch: ParamValue;
  turns: ParamValue;
  /** See the helical-sweep `FeatureData`; omitted is the legacy faceted helix. */
  construction?: 'in-place';
  ids?: BodyFeatureIds;
}

export interface BooleanInput {
  /** Zero passes through the first operand unchanged; omitted means active. */
  activeWhen?: ParamValue;
  name: string;
  /**
   * The result body's name for a union or an intersect, resolved by the
   * caller (see `numberedBodyName`) and stored in the command so a replay
   * reproduces it. Both treat their operands alike, so the merged bracket is
   * "Union 1", not still "Box 1". A subtract ignores it: the base body with
   * material cut away is still that body. Absent is the legacy naming, the
   * base body's name, that every command recorded before this replays to.
   */
  bodyName?: string;
  operation: BooleanOperation;
  targetBodyIds: BodyId[];
  /** M11: inputs left live beside the result; absent consumes them all. */
  keepOriginals?: BooleanKeepOriginals;
  ids?: BodyFeatureIds;
}

export interface TransformInput {
  name: string;
  targetBodyId: BodyId;
  translation: ParametricVector3;
  rotationDeg?: ParametricVector3;
  /** Uniform scale about the pivot; omitted means 1. */
  scale?: ParamValue;
  /** M10: rotation and scale turn about this point; omitted is the origin. */
  pivot?: ParametricVector3;
  /**
   * M10 (schema v23): add a moved copy as a new body and leave the target
   * live. A copy needs body ids; an in-place Move needs only feature ids.
   */
  copy?: boolean;
  /** Name of the copy's body; defaults to a numbered "<source> copy" name. */
  bodyName?: string;
  /**
   * M10 (schema v137), copies only: how many copies one step stamps, each
   * the same transform on from the one before. Omitted or 1 is one copy.
   */
  stamps?: number;
  /**
   * The identities of the stamps after the first, in order; one per extra
   * stamp. The command fills them so replay recreates the same BodyIds.
   */
  stampIds?: TransformStampIds[];
  /** R01 (schema v28): first turn the body about an earlier datum axis. */
  axisRotation?: { axis: DatumAxisRef; angleDeg: ParamValue };
  /** R01 (schema v99): see the transform `FeatureData`. */
  csysAlign?: { from?: DatumCsysRef; to: DatumCsysRef };
  /** M10 (schema v168): see the transform `FeatureData`. */
  referenceAlign?: TransformReferenceAlign;
  ids?: FeatureOnlyIds | BodyFeatureIds;
}

/** M10: one further stamp of a linked transform copy. */
export interface TransformStampIds {
  bodyId: BodyId;
  bodyNodeId: EntityId;
}

/** Fresh identities for the `count - 1` stamps after a copy's first. */
export function createTransformStampIds(count: number): TransformStampIds[] {
  return Array.from({ length: Math.max(0, count - 1) }, () => ({
    bodyId: toBodyId(createId('body')),
    bodyNodeId: toEntityId(createId('ent'))
  }));
}

/**
 * Why a stamp count cannot be stored, or null. Counted with the first copy,
 * as a whole number from 1 to `MAX_TRANSFORM_COPY_STAMPS`; more than one
 * only on a copy, since an in-place Move has no copies to repeat.
 */
export function transformStampsProblem(
  stamps: number | undefined,
  copy: boolean | undefined
): string | null {
  if (stamps === undefined) return null;
  if (
    !Number.isInteger(stamps) ||
    stamps < 1 ||
    stamps > MAX_TRANSFORM_COPY_STAMPS
  )
    return `Copies must be a whole number from 1 to ${MAX_TRANSFORM_COPY_STAMPS}.`;
  if (stamps > 1 && copy !== true)
    return 'Only a copy can stamp repeated copies.';
  return null;
}

export interface MirrorInput {
  name: string;
  targetBodyId: BodyId;
  plane: ModelingPlaneReference;
  ids?: BodyFeatureIds;
}

export interface DatumPlaneInput {
  name: string;
  definition: DatumPlaneDefinition;
  ids?: FeatureOnlyIds;
}

export interface DatumAxisInput {
  name: string;
  definition: DatumAxisDefinition;
  ids?: FeatureOnlyIds;
}

/** R01 (schema v99): a datum point. */
export interface DatumPointInput {
  name: string;
  definition: DatumPointDefinition;
  ids?: FeatureOnlyIds;
}

/** R01 (schema v99): a named coordinate system. */
export interface DatumCsysInput {
  name: string;
  definition: DatumCsysDefinition;
  ids?: FeatureOnlyIds;
}

export interface HoleInput {
  name: string;
  /** Consumed: the drilled body replaces it. */
  targetBodyId: BodyId;
  faceHash: number;
  faceReference?: FaceTopologyReferenceV5;
  style: 'simple' | 'counterbore' | 'countersink';
  diameter: ParamValue;
  depthMode: 'blind' | 'through';
  depth?: ParamValue;
  counterboreDiameter?: ParamValue;
  counterboreDepth?: ParamValue;
  countersinkDiameter?: ParamValue;
  countersinkAngleDeg?: ParamValue;
  position: { u: ParamValue; v: ParamValue };
  /** Anchor `position` is measured from; see the `hole` feature data. */
  positionAnchor?: 'centroid' | 'outer-centroid';
  /** M01 (schema v64): one bore at each of these sketch points. */
  points?: HolePoints;
  /** M01 (schema v65): the standard size whose table gives the diameter. */
  standard?: HoleStandard;
  /** M01 (schema v66): tapped with the standard's thread. */
  tapped?: HoleTapped;
  ids?: BodyFeatureIds;
}

/**
 * M14: a gear feature's input — its {@link FeatureData} fields plus the
 * command's name, optional preallocated ids and the new body's name.
 */
export type GearInput = Omit<
  Extract<FeatureData, { featureKind: 'gear' }>,
  'featureKind'
> & {
  name: string;
  ids?: BodyFeatureIds;
  bodyName?: string;
};

/**
 * Schema v53: a thread feature's input — its {@link FeatureData} fields plus
 * the command's name and optional preallocated ids.
 */
export type ThreadInput = Omit<
  Extract<FeatureData, { featureKind: 'thread' }>,
  'featureKind'
> & {
  name: string;
  ids?: BodyFeatureIds;
};

/**
 * M16 (schema v58): a sheet-metal feature's input — its {@link FeatureData}
 * fields plus the command's name, optional preallocated ids and the new
 * body's name.
 */
export type SheetMetalInput = Omit<
  Extract<FeatureData, { featureKind: 'sheet-metal' }>,
  'featureKind'
> & {
  name: string;
  ids?: BodyFeatureIds;
  bodyName?: string;
};

/**
 * M17 (schema v69): a standard part's input — its {@link FeatureData}
 * fields plus the command's name, optional preallocated ids and the new
 * body's name.
 */
export type StandardPartInput = Omit<
  Extract<FeatureData, { featureKind: 'standard-part' }>,
  'featureKind'
> & {
  name: string;
  ids?: BodyFeatureIds;
  bodyName?: string;
};

export interface SplitInput {
  name: string;
  /** Consumed, unless `keepOriginal`: the two halves replace it. */
  targetBodyId: BodyId;
  plane: ModelingPlaneReference;
  /** M11: leave the input body live beside the two halves. */
  keepOriginal?: true;
  /**
   * M11 (schema v170): further cutting tools after `plane`, in order. With
   * them, `pieceSides` names every piece the tools cut the body into.
   */
  tools?: ModelingPlaneReference[];
  /**
   * M11 (schema v170), with `tools`: each piece's sides, in piece order (see
   * {@link SplitPiece}). The first two are `bodyId` and `secondBodyId`; one
   * more body is made for each further entry.
   */
  pieceSides?: string[];
  ids?: SplitFeatureIds;
}

export interface ShellInput {
  name: string;
  targetBodyId: BodyId;
  openingFaceHashes: number[];
  openingFaceReferences?: FaceTopologyReferenceV5[];
  thickness: ParamValue;
  ids?: BodyFeatureIds;
}

/** M06 (schema v106): a rib from an open profile, joined to its body. */
export interface RibInput {
  name: string;
  targetBodyId: BodyId;
  profile: SketchPathReference;
  thickness: ParamValue;
  thicknessSide: 'symmetric' | 'first' | 'second';
  direction: 'parallel' | 'normal';
  flip?: boolean;
  ids?: BodyFeatureIds;
}

/** M12 (schema v111): regions wrapped onto a cylinder, embossed or engraved. */
export interface WrapInput {
  name: string;
  targetBodyId: BodyId;
  faceReference: FaceTopologyReferenceV5;
  sketchId: SketchId;
  profiles: SketchProfileReference[];
  depth: ParamValue;
  mode: 'emboss' | 'engrave';
  rotationDeg?: ParamValue;
  axialOffset?: ParamValue;
  ids?: BodyFeatureIds;
}

export interface SolidOffsetInput {
  name: string;
  targetBodyId: BodyId;
  distance: ParamValue;
  ids?: BodyFeatureIds;
}

export interface DraftInput {
  name: string;
  targetBodyId: BodyId;
  faceHashes: number[];
  faceReferences?: FaceTopologyReferenceV5[];
  pullDirection: ParametricVector3;
  neutralPoint: ParametricVector3;
  angleDeg: ParamValue;
  ids?: BodyFeatureIds;
}

export interface ThickenInput {
  name: string;
  targetBodyId: BodyId;
  faceHash: number;
  faceReference?: FaceTopologyReferenceV5;
  thickness: ParamValue;
  ids?: BodyFeatureIds;
}

export interface DirectEditInput {
  name: string;
  targetBodyId: BodyId;
  operation: DirectEditOperation;
  ids?: FeatureOnlyIds;
}

export interface EdgeModifierInput {
  name: string;
  targetBodyId: BodyId;
  edgeHashes: number[];
  edgeReferences?: EdgeTopologyReferenceV5[];
  size: ParamValue;
  /** Chamfer only: bevel angle in degrees; absent means symmetric 45°. */
  angleDeg?: ParamValue;
  /**
   * Fillet only: the radius at the far end of each selected edge. Absent
   * means the constant-radius fillet.
   */
  endRadius?: ParamValue;
  /** Fillet only: read only with `endRadius`; absent reads as 'linear'. */
  radiusLaw?: VariableFilletLaw;
  /**
   * Fillet only (M03, schema v151): the radius at named ends of the selected
   * edges; see `FilletVertexRadius`. Needs `endRadius` and `edgeReferences`.
   */
  vertexRadii?: FilletVertexRadius[];
  /**
   * Fillet only (M03, schema v152): interior radius stations along every
   * selected edge; see `FilletRadiusStation`. Needs `endRadius` and
   * `edgeReferences`.
   */
  radiusStations?: FilletRadiusStation[];
  /**
   * Fillet only (M03, schema v151), with `vertexRadii` or `radiusStations`:
   * whether each selected edge ran from its witness end 0 to end 1 when they
   * were set.
   */
  edgeRuns?: boolean[];
  /**
   * Chamfer only: the setback on the second face each selected edge borders,
   * `size` landing on the first. Absent means the symmetric chamfer.
   */
  distance2?: ParamValue;
  ids?: BodyFeatureIds;
}

export interface PatternInput {
  name: string;
  targetBodyId: BodyId;
  patternKind: PatternKind;
  count: ParamValue;
  axis: AxisId;
  spacing?: ParamValue;
  angleDeg?: ParamValue;
  /** Linear only: arbitrary repeat direction overriding `axis`. */
  direction?: ParametricVector3;
  /** Grid only: second repeat axis; absent reads as 'y'. */
  axis2?: AxisId;
  /** Grid only: spacing along `axis2`; absent reads as `spacing`. */
  spacing2?: ParamValue;
  /** Grid only: instance count along `axis2`; absent reads as `count`. */
  count2?: ParamValue;
  /** R01 (schema v28), circular only: turn about this earlier datum axis. */
  axisRef?: DatumAxisRef;
  /** M02 (schema v62): repeat these earlier features, not the whole body. */
  sourceFeatureIds?: FeatureId[];
  /** M02 (schema v62): the copies left out, by instance label. */
  skippedInstances?: string[];
  /** M02 (schema v63): required on a `points` pattern, absent otherwise. */
  points?: PatternPoints;
  /** M02 (schema v112): required on a `path` pattern, absent otherwise. */
  path?: PatternPath;
  /** M02 (schema v119): required on a `mirror` pattern, absent otherwise. */
  mirrorPlane?: ModelingPlaneReference;
  /** M02 (schema v120): a linear pattern's spacing is its total length. */
  spacingMode?: 'total';
  /** M02 (schema v163), circular only: turn the copies or keep them square. */
  orientation?: PatternOrientation;
  /** M02 (schema v163), grid only: a third repeat axis, with its count and spacing. */
  axis3?: AxisId;
  spacing3?: ParamValue;
  count3?: ParamValue;
  /** M02 (schema v163), with `axis3`: `spacing3` is the layers' total depth. */
  spacingMode3?: 'total';
  ids?: BodyFeatureIds;
}

export interface ImportedMeshInput {
  name: string;
  artifactId: string;
  sourceName: string;
  triangleCount: number;
  /**
   * Embedded form, still written when blob storage is unavailable rather than
   * only by old imports. Exactly one of `vertices`+`indices` and
   * `meshPayloadRef`.
   */
  vertices?: number[];
  indices?: number[];
  /**
   * Content-addressed form; the encoded triangles live in the source blob
   * store. This is also what the `import.mesh` command log entry carries.
   */
  meshPayloadRef?: ImportedSourceReference;
  /** The unit a file that stated none was read in (v52); see the feature. */
  assumedUnits?: UnitSystem;
  /**
   * I03 (v153): the unit the referenced payload is stored in; see the
   * feature. Only beside `meshPayloadRef`.
   */
  payloadUnits?: UnitSystem;
  ids?: BodyFeatureIds;
}

export interface ImportedStepInput {
  name: string;
  artifactId: string;
  sourceName: string;
  /**
   * Embedded form, still written when blob storage is unavailable rather than
   * only by old imports. Exactly one of `stepText`/`stepSourceRef`.
   */
  stepText?: string;
  /** Content-addressed form; the bytes live in the source blob store. */
  stepSourceRef?: ImportedSourceReference;
  /** Partial import: declared-order solid indices to keep; absent = all. */
  solidIndices?: number[];
  /** I02: number `solidIndices` by the product-structure reader. */
  stepReader?: 'structure';
  /** The reason and shared import id for a flat fallback after a structure read. */
  structureFallback?: { importId: string; reason: string };
  planarEmboss?: Extract<
    FeatureData,
    { featureKind: 'imported-step' }
  >['planarEmboss'];
  ids?: BodyFeatureIds;
}

export interface ShaprGuidedImportInput {
  importId?: ShaprImportId;
  step: ImportedStepInput;
  migration: Omit<ShaprMigrationRecord, 'importId' | 'exactGeometry'>;
}

export interface ParameterSetInput {
  name: string;
  expression: string;
  /**
   * F05: the parameter's quantity. Absent leaves it as it is (a new
   * parameter is unitless); `null` clears it. A change is refused when it
   * would break an expression that uses the parameter.
   */
  quantity?: ParameterKind | null;
  /** Inline definitions must refuse a name added while validation awaited. */
  addOnly?: boolean;
  ids?: ParameterIds;
}

export interface ParameterToggleInput {
  name: string;
  bodyIds: BodyId[];
  ids?: ParameterIds;
}

export interface ParameterDeleteInput {
  name: string;
}

export interface ParameterRenameInput {
  name: string;
  newName: string;
}

export interface ParameterExposeInput {
  name: string;
  exposed: boolean;
}

export interface ParameterDescribeInput {
  name: string;
  description: string;
}

export interface FeatureUpdateInput {
  featureId: FeatureId;
  name?: string;
  /**
   * Partial patch of the feature's data variant. `featureKind` cannot change;
   * `dimensions` patches merge key-by-key, every other field replaces.
   */
  data?: Partial<FeatureData> & { dimensions?: Record<string, ParamValue> };
  /**
   * Optional data keys to REMOVE, applied after `data`.
   *
   * A patch cannot express a removal: an `undefined` value is skipped, which
   * is what keeps a partial patch from wiping fields it does not mention. An
   * optional field whose absence is its own meaning — a fillet with no end
   * radius is the constant blend, not a variable one with the same radius
   * twice — therefore cannot be switched off through `data` at all.
   *
   * Only the keys in {@link FEATURE_DATA_CLEARABLE_KEYS} may be named, so a
   * removal can never leave a feature without a field its builder requires.
   */
  clearData?: readonly string[];
}

export interface FeatureDeleteInput {
  featureId: FeatureId;
  /** Bypass a removed hole/edge modifier's result with its input body.
   * Callers must exact-preflight all dependents; topology is never rebound.
   * Omitted on legacy commands to preserve their replay semantics.
   */
  reconnectInput?: boolean;
}

export interface NodeRenameInput {
  nodeId: string;
  name: string;
}

export function createProjectDocument(
  name: string,
  ownerUserId: UserId,
  units: UnitSystem = 'mm'
): ProjectDocument {
  const projectId = toProjectId(createId('proj'));
  const rootNodeId = toEntityId(createId('ent'));
  const rootAssemblyId = toEntityId(createId('ent'));
  const activePartId = toEntityId(createId('ent'));
  const createdAt = nowIso();

  const nodes: Record<string, DocumentNode> = {
    [rootNodeId]: {
      id: rootNodeId,
      kind: 'project',
      name,
      parentId: null,
      revisionId: null,
      projectId,
      units,
      activePartId
    },
    [rootAssemblyId]: {
      id: rootAssemblyId,
      kind: 'assembly',
      name: 'Root Assembly',
      parentId: rootNodeId,
      revisionId: null,
      childIds: [activePartId]
    },
    [activePartId]: {
      id: activePartId,
      kind: 'part',
      name: 'Part 1',
      parentId: rootAssemblyId,
      revisionId: null,
      childIds: []
    }
  };

  const initialRevision: RevisionRecord = {
    revisionId: toRevisionId(createId('rev')),
    createdAt,
    reason: 'Initial document',
    commandCount: 0
  };
  const initialCheckpoint: ProjectCheckpoint = {
    checkpointId: createId('checkpoint'),
    revisionId: initialRevision.revisionId,
    documentVersion: 1,
    createdAt,
    reason: 'Initial document'
  };

  return {
    schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION,
    projectId,
    ownerUserId,
    rootNodeId,
    rootAssemblyId,
    activePartId,
    name,
    units,
    version: 1,
    nodes,
    featureOrder: [],
    bodyOrder: [],
    sketchOrder: [],
    parameterOrder: [],
    revisions: [initialRevision],
    checkpoints: [initialCheckpoint],
    commandLog: [],
    assets: {},
    shaprImports: {},
    shaprImportOrder: [],
    derived: {
      bodyRepresentations: {},
      exportableBodyIds: [],
      warnings: [],
      updatedAt: createdAt
    }
  };
}

/**
 * `document` without an undo history this code cannot read.
 *
 * The history is a convenience on top of the model, so an unreadable one costs
 * the undo stack, not the project. Refusing the whole document instead left a
 * model whose only fault was an entry an older writer recorded unopenable on
 * every device, with every account save refused as well. Nothing traverses a
 * dropped history, so dropping it is as safe as refusing it; the validators of
 * incoming writes (the Worker, the room, `CommandManager`) stay strict.
 */
function withReadableHistory(document: ProjectDocument): ProjectDocument {
  if (
    document.editHistory === undefined ||
    isDocumentHistory(document.editHistory, document.projectId)
  ) {
    return document;
  }
  const { editHistory: _unreadable, ...readable } = document;
  return readable;
}

const KNOWN_PARAMETER_KINDS: readonly ParameterKind[] = [
  'length',
  'angle',
  'number'
];

/**
 * F05: a stored `quantity` must be one this client knows. The type union is
 * no protection for a document from collaboration, a backup or the API, and
 * an unknown kind would otherwise reach the scope and the Parameters panel,
 * so it is refused like any other malformed field rather than guessed at.
 */
function assertParameterQuantity(node: ParameterNode): void {
  const quantity: unknown = node.quantity;
  if (
    quantity !== undefined &&
    !(KNOWN_PARAMETER_KINDS as readonly unknown[]).includes(quantity)
  ) {
    throw new Error(
      `Parameter "${node.name}" has an unknown type ${JSON.stringify(quantity)}.`
    );
  }
}

/**
 * Three-way merge of two room documents that both descend from `base`, or
 * null when they conflict. The submitting browser runs it on the base and
 * latest documents the room returns with a conflict (ADR-024 Phase 1), then
 * resubmits the result against the latest version.
 */
export function mergeCollaborationDocuments(
  base: ProjectDocument,
  latest: ProjectDocument,
  incoming: ProjectDocument
): ProjectDocument | null {
  const withoutVolatileState = (document: ProjectDocument) => {
    const { version: _version, derived: _derived, ...stable } = document;
    return stable;
  };
  if (
    !Number.isSafeInteger(latest.version) ||
    !Number.isSafeInteger(incoming.version) ||
    Math.max(latest.version, incoming.version) >= Number.MAX_SAFE_INTEGER
  )
    return null;
  const merged = mergeJsonRecords(
    withoutVolatileState(base),
    withoutVolatileState(latest),
    withoutVolatileState(incoming)
  );
  if (!merged) return null;
  // Concurrent first adds of a source are still a conflict. Only deliberate
  // additions to an existing source can merge as distinct instances.
  const baseSources = new Set(
    base.assembly?.components.map((part) => part.bodyId)
  );
  const firstAdds = (document: ProjectDocument) => {
    const sources = new Map<BodyId, string>();
    for (const part of document.assembly?.components ?? []) {
      if (!baseSources.has(part.bodyId) && !sources.has(part.bodyId))
        sources.set(part.bodyId, part.id);
    }
    return sources;
  };
  const latestAdds = firstAdds(latest);
  for (const [bodyId, instanceId] of firstAdds(incoming)) {
    const other = latestAdds.get(bodyId);
    if (other !== undefined && other !== instanceId) return null;
  }
  // Each side is valid on its own, but a field-by-field merge can still
  // compose an invalid document: one fork deletes an Objects folder while
  // the other files a body in it. That is a conflict the submitter resolves,
  // so a merge that does not validate is no merge.
  try {
    return normalizeDocument({
      ...merged,
      version: Math.max(latest.version, incoming.version) + 1,
      derived: {
        bodyRepresentations: {},
        exportableBodyIds: [],
        warnings: [],
        updatedAt: nowIso()
      }
    } as unknown as ProjectDocument);
  } catch {
    return null;
  }
}

/**
 * Fills in collections that older saved documents may lack, so loading a
 * pre-parametric document does not crash newer code paths.
 *
 * Fails closed on documents from a newer client: stamping the current version
 * and silently skipping unknown feature kinds would show and export a quietly
 * incomplete model, so a newer schema is refused instead.
 */
export function normalizeDocument(input: ProjectDocument): ProjectDocument {
  if (input.schemaVersion > PROJECT_DOCUMENT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported project schema (v${input.schemaVersion}). Update OpenZCAD to open it.`
    );
  }
  const document = withReadableHistory(input);
  assertDocumentContentSchema(document);
  assertSketchProvenance(document);
  assertReferenceCommandSchema(document);
  // Schema v30 drawings (v31 annotations): validated as written, never
  // synthesized or rewritten.
  assertDrawingSet(document.drawings);
  // Schema v32 reference images: the same — validated, never rewritten.
  assertReferenceImageSet(document.referenceImages);
  // Schema v34 Objects folders: validated as written, never synthesized.
  assertObjectFolderSet(document.objectFolders);
  // Schema v54 assemblies: the same.
  assertAssemblySet(document.assembly);
  // Schema v106 model PMI: the same.
  assertModelPmiSet(document.pmi);
  // Schema v178 simulation studies: the same.
  assertSimulationStudySet(document.simulation);
  assertDocumentContentSchema(document);
  for (const node of documentNodesWithHistory(document)) {
    if (node.kind === 'sketch') {
      assertSketchReferenceDimensions(node, document.schemaVersion);
      assertSketchComposites(node);
    }
    if (node.kind === 'parameter') assertParameterQuantity(node);
  }
  const revisions = Array.isArray(document.revisions)
    ? document.revisions
        .filter(isRevisionRecord)
        .slice(-MAX_PROJECT_REVISION_RECORDS)
    : [];
  const fallbackRevision = revisions.at(-1);
  const checkpoints = Array.isArray(document.checkpoints)
    ? document.checkpoints
        .slice(-MAX_PROJECT_CHECKPOINTS)
        .map(storedCheckpoint)
        .filter((checkpoint) => checkpoint !== null)
    : fallbackRevision
      ? [
          {
            // Derived, not random: a copy that is normalized on every open
            // (an unsaved legacy copy, or two copies of one project compared
            // for a conflict) must yield the same save point each time, or
            // identical copies never compare equal. The bound is the
            // checkpoint id limit `isProjectCheckpoint` enforces.
            checkpointId:
              `checkpoint_migrated_${fallbackRevision.revisionId}`.slice(
                0,
                200
              ),
            revisionId: fallbackRevision.revisionId,
            documentVersion: document.version ?? 1,
            createdAt: fallbackRevision.createdAt,
            reason: 'Migrated save point'
          }
        ]
      : [];
  let nodes = document.nodes;
  // Node ids are record keys; a reserved one would be written to the
  // prototype instead of the map below.
  const reservedNodeId = Object.keys(document.nodes).find(isReservedRecordKey);
  if (reservedNodeId !== undefined) {
    throw new Error(`Project uses the reserved node id "${reservedNodeId}".`);
  }
  // Schema v3 -> v4: sketches gain planeRef; the legacy plane/offset pair
  // becomes a canonical reference. Additive, so a missed migration degrades
  // (old fields linger) rather than corrupts.
  for (const [nodeId, node] of Object.entries(document.nodes)) {
    if (node.kind !== 'sketch' || node.planeRef !== undefined) {
      continue;
    }
    if (nodes === document.nodes) {
      nodes = { ...document.nodes };
    }
    nodes[nodeId] = {
      ...node,
      planeRef: {
        type: 'canonical',
        plane: node.plane ?? 'XY',
        offset: node.offset ?? 0
      }
    } satisfies SketchNode;
  }
  // Session geometry is never trusted on load, even if its saved clock matches.
  let persistedDerived = document.derived;
  if (persistedDerived && Object.hasOwn(persistedDerived, 'sketchGeometry')) {
    const { sketchGeometry: _sessionGeometry, ...persisted } = persistedDerived;
    persistedDerived = persisted;
  }
  // Schema v4 -> v5 topology references, v5 -> v6 modeling feature kinds,
  // v6 -> v7 text sketch objects plus entity-wide profile references,
  // v7 -> v8 advanced modeling feature kinds, and v8 -> v9 sketch
  // constraints are all
  // additive. Existing hashes and exact source geometry remain the fail-closed
  // fallback until a feature writes a lineage reference; a v6 document has no
  // text objects and no `all: true` reference, and a v8 sketch simply has no
  // `constraints`, so nothing needs rewriting.
  // Schema v15 -> v16 adds the canonical-plane basis marker. Never synthesize
  // it while migrating: unmarked saved sketches must retain revision 1 geometry.
  // Schema v26 adds S04 sketch composites. Never synthesize one:
  // a saved rectangle or polygon object stays the parametric object it was.
  // Schema v35 reference-distance modes are optional. Never fill one in:
  // an absent mode remains the saved absolute distance without rewriting it.
  // Schema v36 composite reference targets are explicit snapshots. Never
  // derive them from a legacy object or promote an older carrier silently.
  // Schema v125 shape-centre and legacy-shape targets are authored too: opening
  // older content never synthesizes one from a rectangle or polygon object.
  // Schema v37 boundary provenance and conversion ownership are authored.
  // Opening older content never converts it or invents source witnesses.
  // Schema v56 -> v57 thread runouts and pipe threads are optional fields on
  // a thread; absent keeps the v53 thread, so nothing is rewritten.
  // Schema v60 adds the optional document print clearance. Never fill one in:
  // absent keeps every thread and gear as it was built.
  // Schema v16 -> v17 allows reference-form mesh payloads. Keep existing
  // embedded triangles and pre-release references as written; the version
  // boundary prevents older clients from accepting meshes they cannot rebuild.
  // L08: a malformed share-link sheet list shares nothing rather than
  // failing the document.
  const { shareLinkSheetIds, ...unshared } = document;
  const sheetChoice =
    shareLinkSheetIds === undefined || isShareLinkSheetIds(shareLinkSheetIds)
      ? document
      : unshared;
  return {
    ...sheetChoice,
    schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION,
    ...(persistedDerived !== document.derived
      ? { derived: persistedDerived }
      : {}),
    nodes,
    parameterOrder: document.parameterOrder ?? [],
    featureOrder: document.featureOrder ?? [],
    bodyOrder: document.bodyOrder ?? [],
    sketchOrder: document.sketchOrder ?? [],
    revisions,
    checkpoints,
    assets: document.assets ?? {},
    shaprImports: document.shaprImports ?? {},
    shaprImportOrder: document.shaprImportOrder ?? []
  };
}

export function cloneDocument(document: ProjectDocument): ProjectDocument {
  // Derived state is a disposable projection the geometry worker rebuilds,
  // and nothing mutates it in place — `attachDerivedState` replaces the whole
  // field. It also carries every body's mesh arrays, so deep-copying it here
  // was the single largest main-thread allocation per command and multiplied
  // through history. Derived state and immutable undo entries share references.
  const { derived, editHistory, ...content } = document;
  return {
    ...deepClone(content),
    derived,
    ...(editHistory ? { editHistory } : {})
  };
}

/**
 * An independent copy of `source` under a new project id. The feature tree,
 * parameters, and command log remain editable and replayable. A recognized
 * legacy bracket recipe receives its bounded placement repair before copying.
 * A duplicate is a branching-off point for a variant. Node ids are document-scoped
 * and are therefore kept, preserving every intra-document reference.
 */
export function duplicateProjectDocument(
  source: ProjectDocument,
  name: string,
  ownerUserId: UserId,
  branchedFrom?: ProjectBranchPoint
): ProjectDocument {
  const copy = cloneDocument(
    repairLegacyBracketModel(normalizeDocument(source))
  );
  delete copy.editHistory;
  const projectId = toProjectId(createId('proj'));
  const rootNode = getNode(copy, copy.rootNodeId);
  if (rootNode?.kind === 'project') {
    copy.nodes[copy.rootNodeId] = { ...rootNode, projectId, name };
  }
  // A branch says which save it started from, because that is the thing the
  // user picked; a plain duplicate has only the project to name.
  const reason = branchedFrom
    ? `Branched from ${branchedFrom.projectName} · ${branchedFrom.checkpointReason}`
    : `Duplicated from ${source.name}`;
  return localizeImportedSourceArtifacts(
    createCheckpoint(
      appendRevision(
        {
          ...copy,
          projectId,
          ownerUserId,
          name,
          // A branch of a branch records where it actually came from, not where
          // its parent did.
          ...(branchedFrom ? { branchedFrom } : {}),
          derived: { ...copy.derived, updatedAt: nowIso() }
        },
        reason
      ),
      reason
    )
  );
}

/**
 * One of the source's save states, re-homed in its duplicate `copy`.
 *
 * `duplicateProjectDocument` keeps every checkpoint of the source, so the
 * copy lists the saves it was made from; without their documents those rows
 * are only a record (F018). This is the document such a row opens: the same
 * model at the same checkpoint, under the copy's id, owner and name, with
 * archived imports made device-local exactly as the copy's own are, so a
 * restore in the copy brings back that model and never the source project.
 */
export function duplicateSaveStateDocument(
  snapshot: ProjectDocument,
  copy: ProjectDocument
): ProjectDocument {
  const {
    editHistory: _history,
    branchedFrom: _branchedFrom,
    ...model
  } = cloneDocument(normalizeDocument(snapshot));
  const rootNode = getNode(model, model.rootNodeId);
  if (rootNode?.kind === 'project') {
    model.nodes[model.rootNodeId] = {
      ...rootNode,
      projectId: copy.projectId,
      name: copy.name
    };
  }
  return localizeImportedSourceArtifacts({
    ...model,
    projectId: copy.projectId,
    ownerUserId: copy.ownerUserId,
    name: copy.name,
    ...(copy.branchedFrom ? { branchedFrom: copy.branchedFrom } : {})
  });
}

/**
 * `current` rewound to the model `snapshot` held, as a forward edit.
 *
 * Restoring an old save is not a rewind of the project's timeline, and this is
 * the whole subtlety of the operation. `version` is a monotonic clock that
 * collaboration and every fenced cloud write compare against, and the
 * revision/checkpoint lists are the record of moments the user marked. Moving
 * any of them backwards would make an old save look like an unsaved edit to
 * the account, invite a conflict against a room that has already moved on, and
 * quietly delete the save points made after the one being restored — including
 * the one this restore is about to create, which is what makes a restore
 * escapable. So the model content comes from the snapshot and the timeline
 * keeps running: exactly the rule `restoreHistorySnapshot` already applies to
 * undo, for the same reasons.
 *
 * `branchedFrom` follows the timeline rather than the content: this project's
 * origin is a fact about the project, not about which save is currently loaded.
 */
export function restoreFromSaveState(
  current: ProjectDocument,
  snapshot: ProjectDocument,
  reason: string
): ProjectDocument {
  // The snapshot's undo stack belongs to the moment it was saved. The undo
  // stack of this document is the caller's to record (`applyDocumentEdit`);
  // carrying the snapshot's would persist a history that matches neither.
  const { editHistory: _snapshotHistory, ...restored } = cloneDocument(
    normalizeDocument(snapshot)
  );
  return appendRevision(
    {
      ...restored,
      projectId: current.projectId,
      ownerUserId: current.ownerUserId,
      version: current.version,
      revisions: current.revisions,
      checkpoints: current.checkpoints,
      ...(current.branchedFrom ? { branchedFrom: current.branchedFrom } : {}),
      // The restored model is not the geometry currently on screen. Keep the
      // stored `warnings` and stamp the edit time; the rebuild attaches meshes.
      derived: { ...restored.derived, updatedAt: nowIso() }
    },
    reason
  );
}

/** Changes only the identity of this document and its undo/redo snapshots. */
export function reidentifyProjectDocument(
  source: ProjectDocument,
  projectId: ProjectId
): ProjectDocument {
  if (source.projectId === projectId) return source;
  const copy = cloneDocument(source);
  copy.projectId = projectId;
  if (copy.editHistory) {
    copy.editHistory = deepClone(copy.editHistory);
    copy.editHistory.projectId = projectId;
  }
  for (const node of documentNodesWithHistory(copy)) {
    if (node.kind === 'project') node.projectId = projectId;
  }
  return copy;
}

/** Prepares the existing model and history for its account owner. */
export function adoptProjectDocument(
  source: ProjectDocument,
  ownerUserId: UserId,
  name = source.name
): ProjectDocument {
  // An adopted project receives a new account home. Archived source IDs are
  // owned by its old project; keep their checksum bytes available for upload
  // rather than claiming those foreign IDs belong to the new account copy.
  const copy = localizeImportedSourceArtifacts(
    cloneDocument(normalizeDocument(source))
  );
  const rootNode = getNode(copy, copy.rootNodeId);
  if (rootNode?.kind === 'project') {
    copy.nodes[copy.rootNodeId] = { ...rootNode, name };
  }
  // Adoption is a change of home, not an edit: `updatedAt` stays the device's
  // last edit so the shelf keeps its order after a bulk save to the account.
  const adopted: ProjectDocument = {
    ...copy,
    ownerUserId,
    name,
    ...(copy.editHistory
      ? { editHistory: { ...copy.editHistory, actorUserId: ownerUserId } }
      : {})
  };
  // A document with no revision at all cannot carry a checkpoint. That should
  // not happen, but adoption is a rescue path for documents this code has never
  // seen, so it declines to be the thing that refuses them.
  return adopted.revisions.length === 0
    ? adopted
    : createCheckpoint(adopted, 'Saved to account');
}

/** The document's own node by id; never an inherited or reserved member. */
export function getNode<TNode extends DocumentNode>(
  document: Pick<ProjectDocument, 'nodes'>,
  nodeId: string
): TNode | undefined {
  return ownEntry(document.nodes, nodeId) as TNode | undefined;
}

export { findBodyNode, findFeature, findSketch, listNodesByKind };

/**
 * The name a body keeps through the features that reshape it. A fillet, a
 * hole or a pattern does not turn "Box Body" into a body called "Hole": the
 * feature is named in History, the body stays the thing the user made. Only
 * a body with no single source (a primitive, an extrude, a loft) takes its
 * name from its feature.
 */
export function derivedBodyName(
  document: ProjectDocument,
  sourceBodyId: BodyId | undefined,
  fallback: string
): string {
  const source = sourceBodyId ? findBodyNode(document, sourceBodyId) : null;
  return source?.name ?? fallback;
}

/**
 * The name a newly made body takes: its feature's name and the next number
 * no body in the document carries — "Box 1", "Box 2", "Extrude 1". Two boxes
 * both called "Box Body" could not be told apart in the body list, the
 * Union card or a face name. Consumed bodies keep their numbers, so a number
 * is never handed out twice while its body is still in history.
 *
 * Only for bodies being made now: the caller stores the result in the
 * command (`bodyName`), and nothing renames a body already in a document.
 * A name that already ends in a free number ("Bracket 2") is used as is.
 */
export function numberedBodyName(
  document: ProjectDocument,
  featureName: string
): string {
  const stem = featureName.trim() || 'Body';
  const names = listNodesByKind(document, 'body').map((body) => body.name);
  if (/\s[1-9]\d*$/.test(stem) && !names.includes(stem)) {
    return stem;
  }
  const prefix = `${stem} `;
  let highest = 0;
  for (const name of names) {
    const suffix = name.startsWith(prefix) ? name.slice(prefix.length) : '';
    if (/^[1-9]\d*$/.test(suffix)) {
      highest = Math.max(highest, Number(suffix));
    }
  }
  return `${stem} ${highest + 1}`;
}

/**
 * The name a feature made now takes in History: the name it was given, or,
 * when another feature already carries that name, the next free number —
 * "Hole", then "Hole 2", "Hole 3". Two rows both reading "Hole" could not be
 * told apart in History or in the delete dialog. The first of a kind stays
 * unnumbered, so a single Hole is still just "Hole".
 *
 * Only for features being made now: the caller puts the result in the
 * command, and nothing renames a feature already in a document.
 */
export function numberedFeatureName(
  document: ProjectDocument,
  name: string
): string {
  const trimmed = name.trim();
  const names = new Set(
    listNodesByKind(document, 'feature').map((feature) => feature.name.trim())
  );
  if (trimmed.length === 0 || !names.has(trimmed)) {
    return name;
  }
  // "Hole 2" taken again counts on from "Hole", not to "Hole 2 2".
  const stem = /^(.*\S)\s+[1-9]\d*$/.exec(trimmed)?.[1] ?? trimmed;
  const prefix = `${stem} `;
  let highest = names.has(stem) ? 1 : 0;
  for (const existing of names) {
    const suffix = existing.startsWith(prefix)
      ? existing.slice(prefix.length)
      : '';
    if (/^[1-9]\d*$/.test(suffix)) {
      highest = Math.max(highest, Number(suffix));
    }
  }
  return `${stem} ${Math.max(highest, 1) + 1}`;
}

/**
 * An extrude that joins or cuts a target is still that body, so with a
 * numbered command it keeps the target's name, as a boolean does; a new body
 * takes the command's numbered name. A command without one keeps the legacy
 * "<feature> Body" whatever its operation, so old logs replay unchanged.
 */
function extrudeBodyName(
  document: ProjectDocument,
  input: ExtrudeInput
): string {
  if (input.bodyName === undefined) {
    return `${input.name} Body`;
  }
  return input.targetBodyId !== undefined && input.operation !== 'new-body'
    ? derivedBodyName(document, input.targetBodyId, input.bodyName)
    : input.bodyName;
}

function attachToPart(document: ProjectDocument, ...nodeIds: EntityId[]): void {
  const part = getNode(document, document.activePartId);
  if (part && (part.kind === 'part' || part.kind === 'assembly')) {
    part.childIds.push(...nodeIds);
  }
}

export function addPrimitiveFeature(
  document: ProjectDocument,
  input: PrimitiveInput
): ProjectDocument {
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  const feature: FeatureNode = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'primitive',
    data: {
      featureKind: 'primitive',
      primitiveKind: input.primitiveKind,
      dimensions: input.dimensions
    }
  };

  const body: BodyNode = {
    id: bodyNodeId,
    kind: 'body',
    name: input.bodyName ?? `${input.name} Body`,
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor('primitive') }
  };

  next.nodes[feature.id] = feature;
  next.nodes[body.id] = body;
  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, feature.id, body.id);
  next.version += 1;
  return next;
}

export function addSketchFeature(
  document: ProjectDocument,
  input: SketchInput
): { document: ProjectDocument; sketchId: SketchId } {
  const next = cloneDocument(document);
  const { planeRef, objects } = resolveSketchInput(input);
  if (planeRef.type === 'datum') {
    // A new sketch lands last, so every datum already in history is earlier.
    requireEarlierDatum(document, planeRef.datumFeatureId, null);
  }
  const ids = normalizeSketchFeatureIds(
    suppliedIds(input.ids) ?? createSketchFeatureIds(objects.length)
  );
  const { featureId, featureNodeId, sketchId, sketchNodeId } = ids;
  const objectNodeIds = objects.map(
    (_, index) => ids.objectNodeIds[index] ?? toEntityId(createId('ent'))
  );

  const sketchNode: SketchNode = {
    id: sketchNodeId,
    kind: 'sketch',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    sketchId,
    planeRef,
    objectIds: objectNodeIds
  };

  objects.forEach((object) =>
    assertSketchObjectContentSchema(object, document.schemaVersion)
  );
  objects.forEach((object, index) => {
    const objectNodeId = objectNodeIds[index]!;
    next.nodes[objectNodeId] = {
      id: objectNodeId,
      kind: 'sketch-object',
      name: `${object.objectKind} profile`,
      parentId: sketchNodeId,
      revisionId: null,
      objectKind: object.objectKind,
      data: object
    };
  });

  next.nodes[sketchNode.id] = sketchNode;
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: 'sketch',
    data: {
      featureKind: 'sketch',
      sketchId
    }
  };

  next.featureOrder.push(featureId);
  next.sketchOrder.push(sketchId);
  attachToPart(next, featureNodeId, sketchNodeId);
  next.version += 1;
  return { document: next, sketchId };
}

export function updateSketch(
  document: ProjectDocument,
  input: SketchUpdateInput
): ProjectDocument {
  if (input.object !== undefined)
    assertSketchObjectContentSchema(input.object, document.schemaVersion);
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  if (input.planeRef !== undefined) {
    if (input.planeRef.type === 'datum') {
      const owner = listFeaturesInOrder(document).find(
        (feature) =>
          feature.data.featureKind === 'sketch' &&
          feature.data.sketchId === input.sketchId
      );
      requireEarlierDatum(
        document,
        input.planeRef.datumFeatureId,
        owner?.featureId ?? null
      );
    }
    sketch.planeRef = input.planeRef;
  } else if (input.plane !== undefined || input.offset !== undefined) {
    // v3 payloads patch the canonical plane fields piecemeal.
    const previous =
      sketch.planeRef.type === 'canonical'
        ? sketch.planeRef
        : { type: 'canonical' as const, plane: 'XY' as const, offset: 0 };
    // Keep the basis revision: the sketch's stored coordinates were drawn
    // against it, and dropping it would mirror a Front (XZ) sketch in place.
    sketch.planeRef = {
      type: 'canonical',
      plane: input.plane ?? previous.plane,
      offset: input.offset ?? previous.offset,
      ...('basisRevision' in previous && previous.basisRevision !== undefined
        ? { basisRevision: previous.basisRevision }
        : {})
    };
  }
  if (input.object !== undefined) {
    const objectId = sketch.objectIds[0];
    const objectNode = objectId ? getNode(next, objectId) : undefined;
    if (!objectNode || objectNode.kind !== 'sketch-object') {
      throw new Error(`Sketch ${input.sketchId} has no profile object.`);
    }
    assertSketchPromotionMemberUpdate(
      document,
      sketch,
      objectNode.id,
      input.object
    );
    objectNode.name = keptSketchObjectName(objectNode, input.object.objectKind);
    objectNode.objectKind = input.object.objectKind;
    objectNode.data = input.object;
  }
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += 1;
  return next;
}

export interface SketchTranslateInput {
  sketchId: SketchId;
  /** In-plane translation along the sketch plane's U axis. */
  du: number;
  /** In-plane translation along the sketch plane's V axis. */
  dv: number;
  /**
   * Translation along the plane normal. Only a canonical-plane sketch can
   * carry it (as a plane offset change); a frame- or face-attached sketch is
   * bound to its surface, so a non-zero `dn` on one is an error rather than
   * a silently dropped component.
   */
  dn?: number;
}

/**
 * Translates every object of a sketch in plane coordinates, as one edit.
 *
 * This is the document half of dragging a sketch with the move gizmo. Object
 * coordinates may be parameter expressions; a translated axis bakes the
 * resolved number (the same contract as every other direct manipulation),
 * while a zero-delta axis leaves the stored value — expression or number —
 * untouched, so dragging along X does not destroy a `w / 2` on Y.
 *
 * Downstream extrudes survive because profile resolution falls back to
 * source-entity matching when fingerprints move, and text extrudes reference
 * their entity directly.
 */
export function translateSketch(
  document: ProjectDocument,
  input: SketchTranslateInput
): ProjectDocument {
  const { du, dv } = input;
  const dn = input.dn ?? 0;
  if (![du, dv, dn].every(Number.isFinite)) {
    throw new Error('Sketch translation must be finite.');
  }
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  if (dn !== 0) {
    if (sketch.planeRef.type !== 'canonical') {
      throw new Error(
        'A face-attached sketch cannot move along its normal; it is bound to its surface.'
      );
    }
    const { scope } = getParameterScope(next);
    sketch.planeRef = {
      ...sketch.planeRef,
      offset:
        resolveParamValue(
          sketch.planeRef.offset,
          scope,
          'sketch offset',
          next.units
        ) + dn
    };
  }
  if (du !== 0 || dv !== 0) {
    const { scope } = getParameterScope(next);
    const shift = (
      value: ParamValue,
      delta: number,
      label: string
    ): ParamValue =>
      delta === 0
        ? value
        : resolveParamValue(value, scope, label, next.units) + delta;
    for (const objectId of sketch.objectIds) {
      const node = getNode(next, objectId);
      // A linked projection belongs to its model edge, not to the sketch's
      // placement: the next rebuild would project it back regardless.
      if (
        node?.kind !== 'sketch-object' ||
        node.data.projection?.mode === 'linked'
      ) {
        continue;
      }
      const data = node.data;
      switch (data.objectKind) {
        case 'line':
          node.data = {
            ...data,
            x1: shift(data.x1, du, 'line x1'),
            y1: shift(data.y1, dv, 'line y1'),
            x2: shift(data.x2, du, 'line x2'),
            y2: shift(data.y2, dv, 'line y2')
          };
          break;
        case 'rectangle':
        case 'circle':
        case 'polygon':
        case 'arc':
        case 'ellipse':
          node.data = {
            ...data,
            centerX: shift(data.centerX, du, 'center X'),
            centerY: shift(data.centerY, dv, 'center Y')
          };
          break;
        case 'spline':
          node.data = {
            ...data,
            points: data.points.map((point) => ({
              x: shift(point.x, du, 'spline point X'),
              y: shift(point.y, dv, 'spline point Y')
            }))
          };
          break;
        case 'text':
        case 'point':
          node.data = {
            ...data,
            x: shift(data.x, du, `${data.objectKind} X`),
            y: shift(data.y, dv, `${data.objectKind} Y`)
          };
          break;
        default:
          data satisfies never;
      }
    }
  }
  next.version += 1;
  return next;
}

export function addSketchObjects(
  document: ProjectDocument,
  input: SketchObjectAddInput
): { document: ProjectDocument; objectNodeIds: EntityId[] } {
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  const supplied = suppliedIds(input.ids);
  const objectNodeIds = input.objects.map(
    (_, index) => supplied?.objectNodeIds[index] ?? toEntityId(createId('ent'))
  );
  input.objects.forEach((object) =>
    assertSketchObjectContentSchema(object, document.schemaVersion)
  );
  input.objects.forEach((object, index) => {
    const objectNodeId = objectNodeIds[index]!;
    next.nodes[objectNodeId] = {
      id: objectNodeId,
      kind: 'sketch-object',
      name: `${object.objectKind} profile`,
      parentId: sketch.id,
      revisionId: null,
      objectKind: object.objectKind,
      data: object
    };
    sketch.objectIds.push(objectNodeId);
  });
  next.version += 1;
  return { document: next, objectNodeIds };
}

/**
 * #2126: the name a sketch object keeps when its geometry changes. A name
 * the person gave it (rename) is theirs and survives any edit of its values
 * (History text, the solver, the inspector); only the default
 * `${objectKind} profile` follows a change of kind. A geometry update
 * carries no name, so nothing but a rename sets one.
 */
function keptSketchObjectName(
  node: SketchObjectNode,
  nextKind: SketchObjectData['objectKind']
): string {
  return node.name === '' || node.name === `${node.objectKind} profile`
    ? `${nextKind} profile`
    : node.name;
}

function requireSketchObject(
  document: ProjectDocument,
  sketchId: SketchId,
  objectId: EntityId
): { sketch: SketchNode; objectNode: SketchObjectNode } {
  const sketch = findSketch(document, sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${sketchId} not found.`);
  }
  const objectNode = sketch.objectIds.includes(objectId)
    ? getNode(document, objectId)
    : undefined;
  if (!objectNode || objectNode.kind !== 'sketch-object') {
    throw new Error(`Sketch ${sketchId} has no object ${objectId}.`);
  }
  return { sketch, objectNode };
}

export function updateSketchObject(
  document: ProjectDocument,
  input: SketchObjectUpdateInput
): ProjectDocument {
  assertSketchObjectContentSchema(
    input.data,
    document.schemaVersion,
    input.objectId
  );
  const next = cloneDocument(document);
  const { sketch, objectNode } = requireSketchObject(
    next,
    input.sketchId,
    input.objectId
  );
  assertSketchPromotionMemberUpdate(
    document,
    sketch,
    input.objectId,
    input.data
  );
  assertShapeReferenceTargetsPreserved(
    document,
    sketch,
    input.objectId,
    input.data
  );
  objectNode.name = keptSketchObjectName(objectNode, input.data.objectKind);
  objectNode.objectKind = input.data.objectKind;
  objectNode.data = input.data;
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += 1;
  return next;
}

/**
 * F06 (#2464): `updateSketchObject` for each of `updates` in turn, with one
 * clone of the document instead of one per update. The result is the
 * document applying them one by one makes, version included. A re-solve of
 * a patterned sketch moves every instance; cloning the whole document per
 * instance made another row's build cost one clone per instance.
 *
 * Each update names a different object, so each is checked against the
 * document as it was: no update moves what another one's checks read.
 */
export function updateSketchObjects(
  document: ProjectDocument,
  updates: readonly SketchObjectUpdateInput[]
): ProjectDocument {
  if (updates.length === 0) return document;
  const seen = new Set<string>();
  for (const update of updates) {
    if (seen.has(update.objectId))
      throw new Error(
        `Sketch object ${update.objectId} is updated more than once.`
      );
    seen.add(update.objectId);
    assertSketchObjectContentSchema(
      update.data,
      document.schemaVersion,
      update.objectId
    );
  }
  const next = cloneDocument(document);
  for (const update of updates) {
    const { sketch, objectNode } = requireSketchObject(
      next,
      update.sketchId,
      update.objectId
    );
    assertSketchPromotionMemberUpdate(
      document,
      sketch,
      update.objectId,
      update.data
    );
    assertShapeReferenceTargetsPreserved(
      document,
      sketch,
      update.objectId,
      update.data
    );
    objectNode.objectKind = update.data.objectKind;
    objectNode.data = update.data;
    objectNode.name = `${update.data.objectKind} profile`;
  }
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += updates.length;
  return next;
}

export function deleteSketchObject(
  document: ProjectDocument,
  input: SketchObjectDeleteInput
): ProjectDocument {
  const original = requireSketchObject(
    document,
    input.sketchId,
    input.objectId
  );
  assertNoReferenceDimensionDependents(original.sketch, input.objectId);
  assertSketchBoundaryDeletion(document, original.sketch, input.objectId);
  const next = cloneDocument(document);
  const { sketch } = requireSketchObject(next, input.sketchId, input.objectId);
  dissolveSketchPromotion(sketch, input.objectId);
  sketch.objectIds = sketch.objectIds.filter((id) => id !== input.objectId);
  // Constraints referencing the deleted object go with it: a dangling
  // reference would fail every later solve rather than one delete.
  // A pattern loses only the deleted instance.
  if (sketch.constraints && sketch.constraints.length > 0) {
    sketch.constraints = sketch.constraints.flatMap((constraint) => {
      if (!constraintObjectIds(constraint.data).includes(input.objectId)) {
        return [constraint];
      }
      // An offset loses only the pairs the deleted curve belongs to.
      if (constraint.data.constraintKind === 'offset') {
        const pairs = constraint.data.pairs.filter(
          ({ source, copy }) =>
            source !== input.objectId && copy !== input.objectId
        );
        return pairs.length > 0
          ? [{ ...constraint, data: { ...constraint.data, pairs } }]
          : [];
      }
      if (constraint.data.constraintKind !== 'pattern') return [];
      const data = patternWithout(constraint.data, input.objectId);
      return data ? [{ ...constraint, data }] : [];
    });
  }
  // A composite missing a side or helper is no longer the shape it names, so
  // it dissolves; its other lines and relations stay as ordinary geometry.
  const composites = compositesWithout(sketch, input.objectId);
  if (composites) sketch.composites = composites;
  else delete sketch.composites;
  delete next.nodes[input.objectId];
  next.version += 1;
  return next;
}

/** Every sketch object a constraint references, in declaration order. */
function constraintObjectIds(data: SketchConstraintData): EntityId[] {
  switch (data.constraintKind) {
    case 'coincident':
      return [data.a.objectId, data.b.objectId];
    case 'horizontal':
    case 'vertical':
    case 'radius':
      return [data.objectId];
    case 'parallel':
    case 'perpendicular':
    case 'equal':
    case 'tangent':
    case 'concentric':
    case 'angle':
      return [data.a, data.b];
    case 'midpoint':
      return [data.point.objectId, data.line];
    case 'distance':
      return [data.a.objectId, data.b.objectId];
    case 'symmetric':
      return [data.a.objectId, data.b.objectId, data.axis];
    case 'point-on-object':
      return [data.point.objectId, data.objectId];
    case 'lock':
      return [data.point.objectId];
    case 'lock-entity':
      return [data.objectId];
    case 'pattern':
      return [
        data.source,
        ...data.instances.map(({ objectId }) => objectId),
        data.layout.kind === 'linear'
          ? data.layout.direction
          : data.layout.pivot.objectId
      ];
    case 'offset':
      return data.pairs.flatMap(({ source, copy }) => [source, copy]);
  }
}

/**
 * A pattern relation with one instance deleted: the others stay held at
 * their own steps. Null when nothing would be left to hold, or when the
 * deleted object is the source, the direction line or the pivot's owner.
 */
function patternWithout(
  data: Extract<SketchConstraintData, { constraintKind: 'pattern' }>,
  objectId: EntityId
): SketchConstraintData | null {
  if (
    data.source === objectId ||
    (data.layout.kind === 'linear'
      ? data.layout.direction === objectId
      : data.layout.pivot.objectId === objectId)
  ) {
    return null;
  }
  const instances = data.instances.filter(
    (instance) => instance.objectId !== objectId
  );
  return instances.length > 0 ? { ...data, instances } : null;
}

type ConstrainableKind =
  'line' | 'arc' | 'circle' | 'ellipse' | 'spline' | 'point';

function requireConstrainableObject(
  document: ProjectDocument,
  sketch: SketchNode,
  objectId: EntityId,
  allowed: readonly ConstrainableKind[]
): ConstrainableKind {
  const node = sketch.objectIds.includes(objectId)
    ? getNode(document, objectId)
    : undefined;
  if (!node || node.kind !== 'sketch-object') {
    throw new Error(`Sketch ${sketch.sketchId} has no object ${objectId}.`);
  }
  const kind = node.objectKind;
  if (!(allowed as readonly string[]).includes(kind)) {
    // v1 constraints attach to point-addressable objects only; rectangles,
    // polygons, and text have no point identity to constrain.
    throw new Error(
      `A ${kind} object cannot carry this constraint; expected ${allowed.join(' or ')}.`
    );
  }
  return kind as ConstrainableKind;
}

function requireConstraintPoint(
  document: ProjectDocument,
  sketch: SketchNode,
  ref: SketchPointRef
): void {
  // The point names a solver handle, so only the three point names are
  // accepted; checked before the object, whose kind rules assume one of them.
  const point: unknown = ref?.point;
  if (point !== 'start' && point !== 'end' && point !== 'center') {
    throw new Error('A constraint point is a start, end or center point.');
  }
  const kind = requireConstrainableObject(document, sketch, ref.objectId, [
    'line',
    'arc',
    'circle',
    'ellipse',
    'spline',
    'point'
  ]);
  // I01: an ellipse (or elliptical arc) is held by its centre; an open
  // spline by its two end points, which the curve passes through. A closed
  // spline has no end to hold.
  const node = getNode(document, ref.objectId);
  const closedSpline =
    node?.kind === 'sketch-object' &&
    node.data.objectKind === 'spline' &&
    node.data.closed === true;
  const legal =
    kind === 'line'
      ? ref.point === 'start' || ref.point === 'end'
      : kind === 'circle' || kind === 'ellipse' || kind === 'point'
        ? ref.point === 'center'
        : kind === 'spline'
          ? !closedSpline && (ref.point === 'start' || ref.point === 'end')
          : true; // arcs expose center, start, and end
  if (!legal) {
    throw new Error(`A ${kind} object has no '${ref.point}' point.`);
  }
}

function requireLiteralPositive(value: unknown, label: string): void {
  if (typeof value === 'number' && (!Number.isFinite(value) || value <= 0)) {
    throw new Error(`${label} must be a positive number.`);
  }
}

/**
 * Structural validation for a constraint against its sketch: every referenced
 * object exists, is a constrainable kind, and exposes the named points.
 * Expression values are validated at solve time, when parameters resolve.
 */
export function validateSketchConstraint(
  document: ProjectDocument,
  sketch: SketchNode,
  data: SketchConstraintData
): void {
  switch (data.constraintKind) {
    case 'coincident':
      requireConstraintPoint(document, sketch, data.a);
      requireConstraintPoint(document, sketch, data.b);
      break;
    case 'horizontal':
    case 'vertical':
      requireConstrainableObject(document, sketch, data.objectId, ['line']);
      break;
    case 'parallel':
    case 'perpendicular':
      requireConstrainableObject(document, sketch, data.a, ['line']);
      requireConstrainableObject(document, sketch, data.b, ['line']);
      break;
    case 'equal': {
      const a = requireConstrainableObject(document, sketch, data.a, [
        'line',
        'arc',
        'circle',
        'ellipse'
      ]);
      const b = requireConstrainableObject(document, sketch, data.b, [
        'line',
        'arc',
        'circle',
        'ellipse'
      ]);
      // Equal ellipses match both semi-axes, which only another ellipse has.
      if ((a === 'ellipse') !== (b === 'ellipse')) {
        throw new Error(
          'An equal constraint pairs an ellipse with an ellipse.'
        );
      }
      // Equal length pairs lines; equal radius pairs curves. Mixing the two
      // has no meaning the solver could satisfy.
      if ((a === 'line') !== (b === 'line')) {
        throw new Error(
          'An equal constraint pairs two lines or two circles/arcs.'
        );
      }
      break;
    }
    case 'tangent': {
      // Line↔circle is point-free (a centre-to-line distance). Line↔arc is
      // stated at a named arc end (`at`, what a fillet records) or, S07
      // (v164), point-free against the arc's circle. Two curves touch at an
      // arc end (S05, v141) or, S07 (v164), anywhere along them, with the
      // recorded `side` saying which way.
      const a = requireConstrainableObject(document, sketch, data.a, [
        'line',
        'arc',
        'circle'
      ]);
      const b = requireConstrainableObject(document, sketch, data.b, [
        'line',
        'arc',
        'circle'
      ]);
      if (a === 'line' && b === 'line') {
        throw new Error(
          'A tangent constraint pairs one line with one circle or arc, or two circles or arcs.'
        );
      }
      if (data.a === data.b) {
        throw new Error('A tangent constraint pairs two different entities.');
      }
      if (
        data.side !== undefined &&
        data.side !== 'external' &&
        data.side !== 'internal'
      ) {
        throw new Error('A tangent side is external or internal.');
      }
      if (a !== 'line' && b !== 'line') {
        if (!data.at) {
          // S07: anywhere along both curves; only the side names the touch.
          if (!data.side) {
            throw new Error(
              'A tangent between curves with no contact point must say whether they touch from outside or inside.'
            );
          }
          break;
        }
        // S05 (v141): curve to curve, at an end of an arc in the pair.
        if (a === 'circle' && b === 'circle') {
          throw new Error('Two circles touch at no named point; use an arc.');
        }
        const owners = [
          a === 'arc' ? data.a : null,
          b === 'arc' ? data.b : null
        ];
        if (!owners.includes(data.at.objectId)) {
          throw new Error(
            'A tangent contact point must belong to an arc it constrains.'
          );
        }
        if (data.at.point !== 'start' && data.at.point !== 'end') {
          throw new Error('A tangent contact point is an arc start or end.');
        }
        requireConstraintPoint(document, sketch, data.at);
        if (a === 'arc' && b === 'arc') {
          // Two arcs touch where they are joined end to end.
          const other = data.at.objectId === data.a ? data.b : data.a;
          const at = data.at;
          const joined = (sketch.constraints ?? []).some(
            ({ data: existing }) =>
              existing.constraintKind === 'coincident' &&
              [
                [existing.a, existing.b],
                [existing.b, existing.a]
              ].some(
                ([mine, theirs]) =>
                  samePointRef(mine!, at) &&
                  theirs!.objectId === other &&
                  theirs!.point !== 'center'
              )
          );
          if (!joined) {
            throw new Error(
              'Two arcs are tangent where they join: join the contact point to an end of the other arc first.'
            );
          }
        }
        break;
      }
      if (data.side !== undefined) {
        throw new Error(
          'A tangent with a line has no side: a line touches a curve one way.'
        );
      }
      const arcSide = a === 'arc' ? data.a : b === 'arc' ? data.b : null;
      if (arcSide === null) {
        if (data.at) {
          throw new Error(
            'A line-to-circle tangent constraint has no contact point.'
          );
        }
        break;
      }
      // S07 (v164): no `at` holds the line on the arc's circle anywhere.
      if (!data.at) break;
      if (data.at.objectId !== arcSide) {
        throw new Error(
          'A tangent contact point must belong to the arc it constrains.'
        );
      }
      if (data.at.point !== 'start' && data.at.point !== 'end') {
        throw new Error('A tangent contact point is an arc start or end.');
      }
      requireConstraintPoint(document, sketch, data.at);
      break;
    }
    case 'concentric':
      requireConstrainableObject(document, sketch, data.a, [
        'arc',
        'circle',
        'ellipse'
      ]);
      requireConstrainableObject(document, sketch, data.b, [
        'arc',
        'circle',
        'ellipse'
      ]);
      break;
    case 'midpoint':
      requireConstraintPoint(document, sketch, data.point);
      requireConstrainableObject(document, sketch, data.line, ['line']);
      break;
    case 'distance':
      requireConstraintPoint(document, sketch, data.a);
      requireConstraintPoint(document, sketch, data.b);
      requireLiteralPositive(data.value, 'Distance');
      break;
    case 'radius':
      requireConstrainableObject(document, sketch, data.objectId, [
        'arc',
        'circle'
      ]);
      if (data.diameter !== undefined && data.diameter !== true) {
        throw new Error('A radius dimension is a diameter or not at all.');
      }
      requireLiteralPositive(data.value, data.diameter ? 'Diameter' : 'Radius');
      break;
    case 'angle':
      requireConstrainableObject(document, sketch, data.a, ['line']);
      requireConstrainableObject(document, sketch, data.b, ['line']);
      if (
        typeof data.valueDeg === 'number' &&
        !Number.isFinite(data.valueDeg)
      ) {
        throw new Error('Angle must be a finite number of degrees.');
      }
      break;
    case 'symmetric':
      requireConstraintPoint(document, sketch, data.a);
      requireConstraintPoint(document, sketch, data.b);
      requireConstrainableObject(document, sketch, data.axis, ['line']);
      if (samePointRef(data.a, data.b)) {
        throw new Error('A symmetric constraint mirrors two different points.');
      }
      // A line's own endpoint cannot be mirrored about that line: the only
      // solution collapses the axis onto the point.
      if (data.a.objectId === data.axis || data.b.objectId === data.axis) {
        throw new Error(
          'A symmetry axis cannot be one of the lines it mirrors.'
        );
      }
      break;
    case 'point-on-object':
      requireConstraintPoint(document, sketch, data.point);
      requireConstrainableObject(document, sketch, data.objectId, [
        'line',
        'arc',
        'circle',
        'ellipse'
      ]);
      if (data.point.objectId === data.objectId) {
        throw new Error(
          'A point cannot be held on the object it already belongs to.'
        );
      }
      break;
    case 'lock':
      requireConstraintPoint(document, sketch, data.point);
      if (!Number.isFinite(data.x) || !Number.isFinite(data.y)) {
        throw new Error('A locked point needs a finite position.');
      }
      if (
        (sketch.constraints ?? []).some(
          (existing) =>
            existing.data.constraintKind === 'lock' &&
            samePointRef(existing.data.point, data.point)
        )
      ) {
        throw new Error('That point is already locked.');
      }
      if (entityLocked(sketch, data.point.objectId)) {
        throw new Error(
          'That point belongs to a locked entity. Unlock the entity first.'
        );
      }
      break;
    case 'lock-entity': {
      const kind = requireConstrainableObject(document, sketch, data.objectId, [
        'line',
        'circle',
        'arc'
      ]);
      const length = kind === 'line' ? 4 : kind === 'circle' ? 3 : 5;
      if (
        !Array.isArray(data.at) ||
        data.at.length !== length ||
        !data.at.every(Number.isFinite)
      ) {
        throw new Error(
          `A locked ${kind} needs its ${length} recorded finite values.`
        );
      }
      if (kind !== 'line' && !(data.at[2]! > 0)) {
        throw new Error(`A locked ${kind} needs a positive radius.`);
      }
      if (entityLocked(sketch, data.objectId)) {
        throw new Error('That entity is already locked.');
      }
      // A linked projection already follows its model edge; a lock at
      // today's position would fight the edge the next time it moves.
      const lockedNode = getNode(document, data.objectId);
      if (
        lockedNode?.kind === 'sketch-object' &&
        lockedNode.data.projection?.mode === 'linked'
      ) {
        throw new Error(
          'A linked projection follows its model edge. Unlink it to lock it.'
        );
      }
      // A whole lock fixes every point; a point lock beside it would be a
      // second, redundant hold on the same point.
      if (
        (sketch.constraints ?? []).some(
          (existing) =>
            existing.data.constraintKind === 'lock' &&
            existing.data.point.objectId === data.objectId
        )
      ) {
        throw new Error(
          'That entity has a locked point. Remove the point lock in the same edit, or unlock it first.'
        );
      }
      break;
    }
    case 'pattern': {
      const kind = requireConstrainableObject(document, sketch, data.source, [
        'line',
        'circle',
        'arc'
      ]);
      if (
        data.instances.length === 0 ||
        data.instances.length > MAX_SKETCH_PATTERN_INSTANCES
      ) {
        throw new Error(
          `A sketch pattern holds 1 to ${MAX_SKETCH_PATTERN_INSTANCES} instances besides its source.`
        );
      }
      const seen = new Set<string>([data.source]);
      const steps = new Set<number>();
      for (const { objectId, step } of data.instances) {
        if (seen.has(objectId)) {
          throw new Error('A sketch pattern names each entity once.');
        }
        seen.add(objectId);
        if (!Number.isSafeInteger(step) || step < 1 || steps.has(step)) {
          throw new Error(
            'Each pattern instance sits at its own whole step, 1 or more.'
          );
        }
        steps.add(step);
        if (
          requireConstrainableObject(document, sketch, objectId, [
            'line',
            'circle',
            'arc'
          ]) !== kind
        ) {
          throw new Error(
            `Every instance of a ${kind} pattern is a ${kind} too.`
          );
        }
      }
      if (data.layout.kind === 'linear') {
        requireConstrainableObject(document, sketch, data.layout.direction, [
          'line'
        ]);
      } else {
        requireConstraintPoint(document, sketch, data.layout.pivot);
        // The solver reads the pivot's place from a stored point; a
        // spline's ends have none it can turn about.
        requireConstrainableObject(
          document,
          sketch,
          data.layout.pivot.objectId,
          ['line', 'arc', 'circle', 'ellipse', 'point']
        );
        if (
          data.layout.orientation !== 'rotate' &&
          data.layout.orientation !== 'uniform'
        ) {
          throw new Error('A circular pattern rotates or keeps orientation.');
        }
      }
      break;
    }
    case 'offset': {
      if (data.pairs.length === 0) {
        throw new Error('An offset dimension holds at least one copy.');
      }
      const copies = new Set<string>();
      for (const { source, copy, side } of data.pairs) {
        const sourceKind = requireConstrainableObject(
          document,
          sketch,
          source,
          ['line', 'circle', 'arc']
        );
        const copyKind = requireConstrainableObject(document, sketch, copy, [
          'line',
          'circle',
          'arc'
        ]);
        if (source === copy || copies.has(copy)) {
          throw new Error('Each offset copy is a separate curve, held once.');
        }
        copies.add(copy);
        // A round pairs with a round: a full-turn arc offsets to a circle.
        if ((sourceKind === 'line') !== (copyKind === 'line')) {
          throw new Error(
            sourceKind === 'line'
              ? 'An offset of a line is a line too.'
              : `An offset of a ${sourceKind} is a circle or an arc.`
          );
        }
        if (side !== 1 && side !== -1) {
          throw new Error('An offset copy lies on one side of its source.');
        }
      }
      break;
    }
  }
}

function entityLocked(sketch: SketchNode, objectId: EntityId): boolean {
  return (sketch.constraints ?? []).some(
    (existing) =>
      existing.data.constraintKind === 'lock-entity' &&
      existing.data.objectId === objectId
  );
}
/** The most instances one sketch pattern relation holds (the source aside). */
export const MAX_SKETCH_PATTERN_INSTANCES = 99;

function samePointRef(a: SketchPointRef, b: SketchPointRef): boolean {
  return a.objectId === b.objectId && a.point === b.point;
}

export function addSketchConstraint(
  document: ProjectDocument,
  input: SketchConstraintAddInput
): { document: ProjectDocument; constraintId: SketchConstraintId } {
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  validateSketchConstraint(next, sketch, input.constraint);
  const constraintId =
    suppliedIds(input.ids)?.constraintId ??
    toSketchConstraintId(createId('scon'));
  const constraint: SketchConstraint = {
    constraintId,
    data: input.constraint
  };
  sketch.constraints = [...(sketch.constraints ?? []), constraint];
  next.version += 1;
  return { document: next, constraintId };
}

/**
 * S05: two arcs are tangent where they are joined, so a curve-to-curve
 * tangent goes with the coincidence that joined its contact point to the
 * other arc — unless another coincidence still joins them there.
 */
function withoutUnjoinedArcTangents(
  document: ProjectDocument,
  constraints: SketchConstraint[],
  removed: SketchConstraintData
): SketchConstraint[] {
  if (removed.constraintKind !== 'coincident') return constraints;
  const isArc = (id: EntityId) => {
    const node = getNode(document, id);
    return node?.kind === 'sketch-object' && node.objectKind === 'arc';
  };
  const joins = (at: SketchPointRef, other: EntityId) =>
    constraints.some(
      ({ data }) =>
        data.constraintKind === 'coincident' &&
        ((samePointRef(data.a, at) && data.b.objectId === other) ||
          (samePointRef(data.b, at) && data.a.objectId === other))
    );
  return constraints.filter(({ data }) => {
    if (
      data.constraintKind !== 'tangent' ||
      !data.at ||
      !isArc(data.a) ||
      !isArc(data.b)
    ) {
      return true;
    }
    const other = data.at.objectId === data.a ? data.b : data.a;
    const unjoinedNow =
      [removed.a, removed.b].some((ref) => samePointRef(ref, data.at!)) &&
      [removed.a, removed.b].some((ref) => ref.objectId === other);
    return !unjoinedNow || joins(data.at, other);
  });
}

export function deleteSketchConstraint(
  document: ProjectDocument,
  input: SketchConstraintDeleteInput
): ProjectDocument {
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  if (
    sketch.constraints?.some(
      (constraint) =>
        constraint.constraintId === input.constraintId &&
        constraint.origin === 'promotion-structure'
    )
  )
    throw new Error(
      'Release the converted shape constraints explicitly before deleting conversion structure.'
    );
  const remaining = (sketch.constraints ?? []).filter(
    (constraint) => constraint.constraintId !== input.constraintId
  );
  if (remaining.length === (sketch.constraints ?? []).length) {
    throw new Error(
      `Sketch ${input.sketchId} has no constraint ${input.constraintId}.`
    );
  }
  const removed = (sketch.constraints ?? []).find(
    (constraint) => constraint.constraintId === input.constraintId
  )!;
  sketch.constraints = withoutUnjoinedArcTangents(
    next,
    remaining,
    removed.data
  );
  // Keep an orphaned position in the additive map. Replacing a driving
  // constraint during value editing deletes and re-adds the same identity in
  // one transaction; retaining it preserves the user's label placement.
  next.version += 1;
  return next;
}

/**
 * Stores a driving-dimension label's plane-local decluttering offset. This is
 * presentation state attached to the sketch, not a constraint value: it
 * cannot alter solved geometry and replays independently through history.
 */
export function setSketchDimensionLabelPosition(
  document: ProjectDocument,
  input: SketchDimensionLabelPositionInput
): ProjectDocument {
  const { x, y } = input.position;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Dimension label position must be finite.');
  }
  if (Math.max(Math.abs(x), Math.abs(y)) > 1e6) {
    throw new Error('Dimension label position is outside the supported range.');
  }
  const next = cloneDocument(document);
  const sketch = findSketch(next, input.sketchId);
  if (!sketch) {
    throw new Error(`Sketch ${input.sketchId} not found.`);
  }
  const constraint = sketch.constraints?.find(
    (candidate) => candidate.constraintId === input.constraintId
  );
  if (!constraint) {
    throw new Error(
      `Sketch ${input.sketchId} has no constraint ${input.constraintId}.`
    );
  }
  const positions = { ...(sketch.dimensionLabelPositions ?? {}) };
  // Zero is the canonical default, so omit it and keep legacy documents as
  // compact as possible after a label is returned to its derived anchor.
  if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) {
    delete positions[String(input.constraintId)];
  } else {
    positions[String(input.constraintId)] = { x, y };
  }
  sketch.dimensionLabelPositions =
    Object.keys(positions).length > 0 ? positions : undefined;
  next.version += 1;
  return next;
}

const EXTRUDE_OPERATIONS: readonly ExtrudeOperation[] = [
  'new-body',
  'add',
  'cut',
  'intersect'
];

const BOOLEAN_KEEP_ORIGINALS: readonly BooleanKeepOriginals[] = [
  'all',
  'target',
  'tools'
];

/**
 * M11: a Boolean's `keepOriginals` is absent or one of all/target/tools, and
 * a Split's `keepOriginal` is absent or `true`. Only an absent field is the
 * legacy consume-everything feature: a stored `false` or `null` is malformed.
 */
export function validateKeepOriginals(
  data:
    | { featureKind: 'boolean'; keepOriginals?: unknown }
    | { featureKind: 'split'; keepOriginal?: unknown }
): void {
  if (data.featureKind === 'boolean') {
    if (
      data.keepOriginals !== undefined &&
      !BOOLEAN_KEEP_ORIGINALS.includes(
        data.keepOriginals as BooleanKeepOriginals
      )
    ) {
      throw new Error(
        `Unknown Boolean keep-originals choice ${JSON.stringify(data.keepOriginals)}.`
      );
    }
    return;
  }
  if (data.keepOriginal !== undefined && data.keepOriginal !== true) {
    throw new Error(
      'A split keeps its original only as `keepOriginal: true`; clear the field to consume it.'
    );
  }
}

/**
 * M11: the inputs a Boolean consumes, in operand order. The target is the
 * first body and the tools the rest; whatever is kept stays live beside the
 * result. Absent `keepOriginals` consumes every input, as before v24.
 */
export function booleanConsumedBodyIds(data: {
  targetBodyIds: readonly BodyId[];
  keepOriginals?: BooleanKeepOriginals;
}): BodyId[] {
  switch (data.keepOriginals) {
    case 'all':
      return [];
    case 'target':
      return data.targetBodyIds.slice(1);
    case 'tools':
      return data.targetBodyIds.slice(0, 1);
    default:
      return [...data.targetBodyIds];
  }
}

/**
 * M11: whether this feature names `bodyId` only as an input it keeps — a
 * Boolean that does not consume it, or a Split with `keepOriginal`. Such a
 * feature leaves the body live and unchanged under its own id, so a
 * classifier asking "was this body edited after it was made?" skips it.
 */
export function featureKeepsInputBody(
  data: FeatureData,
  bodyId: BodyId
): boolean {
  if (data.featureKind === 'boolean') {
    return (
      data.targetBodyIds.includes(bodyId) &&
      !booleanConsumedBodyIds(data).includes(bodyId)
    );
  }
  return (
    data.featureKind === 'split' &&
    data.targetBodyId === bodyId &&
    data.keepOriginal === true
  );
}

/** A stored zero (literal or the text "0") is the absent one-sided default. */
function isZeroParam(value: unknown): boolean {
  return value === undefined || value === 0 || value === '0';
}

/**
 * A value that resolves to zero (`0 mm`, or a parameter at 0) is the absent
 * default too; without a resolver only a literal zero is.
 */
function resolvedZero(
  resolve: ParamZeroResolver | undefined
): (value: unknown) => boolean {
  return (value) =>
    isZeroParam(value) ||
    (resolve !== undefined &&
      (typeof value === 'string' || typeof value === 'number') &&
      resolve(value) === 0);
}

/**
 * The one rule every layer applies to an extrude's sides: `symmetric` and a
 * back distance conflict only when the back distance is non-zero. A back
 * distance that is absent or resolves to zero (`0`, `0 mm`, a parameter at
 * 0) is the one-sided default, so it means nothing beside `symmetric: true`.
 * Document entry passes a resolver; the build passes the resolved number.
 */
export function extrudeSidesConflict(
  data: { symmetric?: unknown; backDistance?: unknown },
  resolve?: ParamZeroResolver
): boolean {
  return data.symmetric === true && !resolvedZero(resolve)(data.backDistance);
}

/** Why `extrudeSidesConflict` refuses an extrude. */
export const EXTRUDE_SIDES_CONFLICT_MESSAGE =
  'An extrude cannot be both symmetric and two-sided; set symmetric or backDistance, not both.';

/**
 * F01 (v29): the structure of a `to-face` target. Whether the face still
 * resolves, is planar and is parallel to the sketch needs the exact build,
 * which refuses by name at the feature's history position.
 */
function validateToFaceTarget(target: unknown): void {
  const face = target as Partial<ExtrudeToFaceTarget> | undefined;
  const finite = (value: unknown) =>
    typeof value === 'object' &&
    value !== null &&
    ['x', 'y', 'z'].every((axis) =>
      Number.isFinite((value as Record<string, unknown>)[axis])
    );
  if (
    !face ||
    face.type !== 'face' ||
    typeof face.bodyId !== 'string' ||
    !face.bodyId ||
    face.faceReference?.kind !== 'face' ||
    !finite(face.sourceCentroid) ||
    !finite(face.sourceNormal) ||
    !finite(face.sourceCenter) ||
    !face.frame
  ) {
    throw new Error(
      'An extrude to a face needs a planar face with a qualified lineage reference; pick an exact planar face.'
    );
  }
}

/**
 * F01 (v172): a start plane is a datum plane by reference, or a planar face
 * in the to-face target's lineage-qualified shape. Whether it is parallel to
 * the sketch, and still resolves, is decided at each rebuild.
 */
function validateExtrudeStartPlane(plane: unknown): void {
  const value = plane as Partial<ExtrudeStartPlane> | undefined;
  if (value?.type === 'datum') {
    if (typeof value.datumFeatureId !== 'string' || !value.datumFeatureId) {
      throw new Error('A start plane names the datum plane it starts at.');
    }
    return;
  }
  try {
    validateToFaceTarget(value);
  } catch {
    throw new Error(
      'A start plane is a datum plane or a planar face with a qualified lineage reference; pick an exact planar face.'
    );
  }
}

/**
 * F01 (v131): a curved to-face target names its body and a lineage face
 * reference; the build re-finds the face and checks its kind there.
 */
function validateToSurfaceTarget(target: unknown): void {
  const face = target as Partial<ExtrudeToSurfaceTarget> | undefined;
  const finite = (value: unknown) =>
    !!value &&
    typeof value === 'object' &&
    ['x', 'y', 'z'].every((axis) =>
      Number.isFinite((value as Record<string, unknown>)[axis])
    );
  if (
    !face ||
    face.type !== 'surface' ||
    typeof face.bodyId !== 'string' ||
    !face.bodyId ||
    face.faceReference?.kind !== 'face' ||
    !finite(face.sourceCentroid)
  ) {
    throw new Error(
      'An extrude to a curved face needs a face with a qualified lineage reference; pick an exact cylindrical face.'
    );
  }
}

/** A stored draft literal is finite and inside a right angle. */
function validateDraftValue(angle: unknown, label: string): void {
  if (angle === undefined) return;
  if (typeof angle === 'number') {
    if (!Number.isFinite(angle) || Math.abs(angle) >= MAX_EXTRUDE_DRAFT_DEG) {
      throw new Error(
        `${label} must be between -${MAX_EXTRUDE_DRAFT_DEG} and ${MAX_EXTRUDE_DRAFT_DEG} degrees.`
      );
    }
  } else if (typeof angle !== 'string' || !angle.trim()) {
    throw new Error(`${label} must be a number or an expression.`);
  }
}

/**
 * F01 draft: finite and inside a right angle when it is a literal (an
 * expression is checked where it resolves, in the build). `draftAngleDeg`
 * (v29) tapers the side the distance runs to; from v126 a symmetric or
 * two-sided blind extrusion takes it too, and `backDraftAngleDeg` tapers
 * its other side. Through all takes neither, and a back draft needs a back
 * side to taper.
 */
function validateExtrudeDraft(
  data: {
    draftAngleDeg?: unknown;
    backDraftAngleDeg?: unknown;
    endCondition?: unknown;
    symmetric?: unknown;
    backDistance?: unknown;
  },
  resolve?: ParamZeroResolver
): void {
  const zero = resolvedZero(resolve);
  validateDraftValue(data.draftAngleDeg, 'Draft angle');
  validateDraftValue(data.backDraftAngleDeg, 'Back draft angle');
  const front = !zero(data.draftAngleDeg);
  const back = !zero(data.backDraftAngleDeg);
  if (!front && !back) return;
  if (data.endCondition === 'through-all') {
    throw new Error(
      'A through-all extrude has no draft yet; use a distance or a face.'
    );
  }
  // A back side is symmetric, or a back distance that is positive (or an
  // expression not resolvable here, which the build checks): a negative
  // one is refused at rebuild, so it is no back side to draft.
  const backValue =
    typeof data.backDistance === 'number'
      ? data.backDistance
      : ((data.backDistance !== undefined &&
          resolve?.(data.backDistance as ParamValue)) ??
        undefined);
  const backSide =
    data.symmetric === true ||
    (!zero(data.backDistance) &&
      (typeof backValue !== 'number' || backValue > 0));
  if (back && !backSide) {
    throw new Error(
      'Back draft tapers the side behind the sketch plane; make the extrusion symmetric or give it a back distance first.'
    );
  }
}

/**
 * Resolves a stored value against the document's parameters, or null when it
 * does not resolve; see `extrudeParamResolver`.
 */
export type ParamZeroResolver = (value: ParamValue) => number | null;

/**
 * The resolver `validateExtrudeExtent` reads zeroes through, for `document`.
 * Entry and rebuild both use one, so a `0 mm` back distance or a draft
 * parameter at 0 is the absent default in both places.
 */
export function extrudeParamResolver(
  document: ProjectDocument,
  scope: Record<string, number> = getParameterScope(document).scope
): ParamZeroResolver {
  return (value) => {
    try {
      return resolveParamValue(value, scope, undefined, document.units);
    } catch {
      return null;
    }
  };
}

/**
 * The largest draft, in degrees, a stored literal may carry. The build
 * refuses a taper that closes the profile up long before this, by name; this
 * bound only keeps the tangent finite.
 */
export const MAX_EXTRUDE_DRAFT_DEG = 89;

/**
 * F01 extents: blind, through-all (a cut through exactly one explicit target,
 * with an explicit side) and, from v29, to-face (any operation, up to one
 * lineage-named planar face, one-sided). Everything else fails closed rather
 * than guessing a target, an operation, a face, or which side was meant.
 */
export function validateExtrudeExtent(
  data: {
    endCondition?: unknown;
    throughAllSide?: unknown;
    toFace?: unknown;
    toSurface?: unknown;
    toFaceOffset?: unknown;
    startOffset?: unknown;
    startPlane?: unknown;
    draftAngleDeg?: unknown;
    backDraftAngleDeg?: unknown;
    operation?: unknown;
    targetBodyId?: unknown;
    symmetric?: unknown;
    backDistance?: unknown;
  },
  resolve?: ParamZeroResolver
): void {
  // Every caller of this check reads the operation next, and an unknown one
  // must not fall through to whichever arm a builder happens to default to.
  if (
    data.operation !== undefined &&
    !EXTRUDE_OPERATIONS.includes(data.operation as ExtrudeOperation)
  ) {
    throw new Error(
      `Unknown extrude operation ${JSON.stringify(data.operation)}.`
    );
  }
  // Entry, an edit and the build all refuse the same sides here.
  if (extrudeSidesConflict(data, resolve)) {
    throw new Error(EXTRUDE_SIDES_CONFLICT_MESSAGE);
  }
  validateExtrudeDraft(data, resolve);
  // Only an absent field is blind: a stored `null` is malformed, not legacy.
  const condition =
    data.endCondition === undefined ? 'blind' : data.endCondition;
  if (
    condition !== 'to-face' &&
    (data.toFace !== undefined || data.toSurface !== undefined)
  ) {
    throw new Error('Only an extrude to a face names a target face.');
  }
  if (condition !== 'to-face' && data.toFaceOffset !== undefined) {
    throw new Error('Only an extrude to a face has an offset from the face.');
  }
  validateExtrudeLengthValue(data.startOffset, 'Start offset');
  if (condition === 'through-all' && !resolvedZero(resolve)(data.startOffset)) {
    throw new Error(
      'A through-all extrude runs through the whole target, so it has no start offset.'
    );
  }
  if (data.startPlane !== undefined) {
    // F01 (v172): one start, never two; through all spans its target.
    validateExtrudeStartPlane(data.startPlane);
    if (condition === 'through-all') {
      throw new Error(
        'A through-all extrude runs through the whole target, so it has no start plane.'
      );
    }
    if (!resolvedZero(resolve)(data.startOffset)) {
      throw new Error(
        'An extrude starts at a start plane or at a start offset, not both; clear one.'
      );
    }
  }
  if (condition === 'blind') {
    if (data.throughAllSide !== undefined) {
      throw new Error('A blind extrude has no through-all side.');
    }
    return;
  }
  if (condition === 'to-face') {
    if (data.throughAllSide !== undefined) {
      throw new Error('An extrude to a face has no through-all side.');
    }
    if (data.toSurface !== undefined) {
      // F01 (v131): a curved face instead of a planar one, never both.
      if (data.toFace !== undefined) {
        throw new Error(
          'An extrude to a face names one face: a planar face or a curved one, not both.'
        );
      }
      validateToSurfaceTarget(data.toSurface);
    } else {
      validateToFaceTarget(data.toFace);
    }
    validateToFaceOffsetValue(data.toFaceOffset);
    if (data.symmetric === true || !resolvedZero(resolve)(data.backDistance)) {
      throw new Error(
        'An extrude to a face runs one way, from the sketch plane to the face; it is not symmetric or two-sided.'
      );
    }
    return;
  }
  if (condition === 'to-next') {
    if (data.throughAllSide !== undefined) {
      throw new Error(
        'An extrude up to the next face has no through-all side.'
      );
    }
    if (data.operation !== 'add' && data.operation !== 'cut') {
      throw new Error('Up to next is available for an add or a cut only.');
    }
    if (typeof data.targetBodyId !== 'string' || !data.targetBodyId) {
      throw new Error(
        'An extrude up to the next face needs one explicit target body.'
      );
    }
    if (data.symmetric === true || !resolvedZero(resolve)(data.backDistance)) {
      throw new Error(
        'An extrude up to the next face runs one way, from its start to the next face; it is not symmetric or two-sided.'
      );
    }
    return;
  }
  if (condition !== 'through-all') {
    throw new Error(
      `Unknown extrude end condition ${JSON.stringify(condition)}.`
    );
  }
  // F01: an add through all fills the target's whole span along the
  // sketch normal and joins it; new-body and intersect have no target to
  // span (or would only keep what is already there).
  if (data.operation !== 'cut' && data.operation !== 'add') {
    throw new Error('Through all is available for a cut or an add only.');
  }
  if (typeof data.targetBodyId !== 'string' || !data.targetBodyId) {
    throw new Error('A through-all extrude needs one explicit target body.');
  }
  if (
    typeof data.throughAllSide !== 'string' ||
    !['forward', 'backward', 'both'].includes(data.throughAllSide)
  ) {
    throw new Error(
      'A through-all extrude needs a side: forward, backward or both.'
    );
  }
  if (data.symmetric === true) {
    throw new Error(
      'A through-all extrude is not symmetric; choose the side "both" instead.'
    );
  }
  if (
    data.backDistance !== undefined &&
    data.backDistance !== 0 &&
    data.backDistance !== '0'
  ) {
    throw new Error(
      'A through-all extrude has no back distance; choose the side "both" instead.'
    );
  }
}

/**
 * F01 (v113): a stored offset from the face is a finite literal or a
 * non-empty expression (which resolves, and is checked, in the build).
 */
function validateToFaceOffsetValue(offset: unknown): void {
  validateExtrudeLengthValue(offset, 'Offset from face');
}

/**
 * A stored optional extrude length (an offset from the face, a start
 * offset) is a finite literal or a non-empty expression, which resolves,
 * and is checked, in the build.
 */
function validateExtrudeLengthValue(value: unknown, label: string): void {
  if (value === undefined) return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`${label} must be a finite length.`);
    }
  } else if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a number or an expression.`);
  }
}

/**
 * F01 (v121): the signed length a to-face extrude sweeps from its start
 * plane, `start` along the normal from the sketch plane, to the face at
 * `face` (its signed distance from the sketch plane), less `offset` from
 * the face (positive stops short of it, toward the start; negative passes
 * it). The extrusion runs whichever way the face lies from the start, so a
 * face on the sketch plane, or a start beyond the face, is fine. Null when
 * the start lies on the face, or the offset carries the end onto or past
 * the start. With no start offset it is exactly {@link toFaceOffsetEnd}.
 * The exact build and the extrude card both decide with this.
 */
export function toFaceExtent(
  face: number,
  start: number,
  offset: number
): number | null {
  if (![face, start, offset].every(Number.isFinite)) return null;
  // Scaled by the planes only, as `toFaceOffsetEnd` scales by the face, so
  // with no start offset the two rules agree exactly, offset or not.
  const tolerance = 1e-9 * Math.max(1, Math.abs(face), Math.abs(start));
  const reach = face - start;
  if (!(Math.abs(reach) > tolerance)) return null;
  const direction = Math.sign(reach);
  const span = reach - direction * offset;
  return Math.sign(span) === direction && Math.abs(span) > tolerance
    ? span
    : null;
}

/** The refusal {@link toFaceExtent} stands for, in document words. */
export function toFaceExtentRefusal(
  face: number,
  start: number,
  offset: number
): string {
  if (start === 0) return toFaceOffsetReachesSketchMessage(face, offset);
  const reach = Math.round(Math.abs(face - start) * 1e6) / 1e6;
  return reach === 0
    ? `Start offset ${start} reaches the face, so nothing is left to extrude; move the start off the face.`
    : `Offset from face ${offset} reaches where the extrusion starts: the face is only ${reach} from the start (start offset ${start}), so the offset must be less than that.`;
}

/**
 * F01 (v121): the signed distance from the sketch plane to a face parallel
 * to it, zero when it lies on the sketch plane, or null when it is not
 * parallel. Unlike {@link toFaceSignedDistance} it keeps a face on the
 * sketch plane, which a start offset can still reach.
 */
export function toFaceParallelHeight(
  sketch: { origin: ToFacePoint; normal: ToFacePoint },
  face: { point: ToFacePoint; normal: ToFacePoint }
): number | null {
  const alignment =
    face.normal.x * sketch.normal.x +
    face.normal.y * sketch.normal.y +
    face.normal.z * sketch.normal.z;
  if (
    !Number.isFinite(alignment) ||
    Math.sqrt(Math.max(0, 1 - alignment * alignment)) >
      TO_FACE_PARALLEL_SINE_LIMIT
  ) {
    return null;
  }
  const height =
    (face.point.x - sketch.origin.x) * sketch.normal.x +
    (face.point.y - sketch.origin.y) * sketch.normal.y +
    (face.point.z - sketch.origin.z) * sketch.normal.z;
  if (!Number.isFinite(height)) return null;
  return Math.abs(height) > 1e-9 * Math.max(1, Math.abs(height)) ? height : 0;
}

/**
 * F01 (v113): where an extrude to a face ends once its offset is applied,
 * as a signed distance from the sketch plane along its normal, or null when
 * the offset reaches or crosses the sketch plane (nothing, or the wrong
 * side, would be extruded). `faceDistance` is the signed distance to the
 * face ({@link toFaceSignedDistance}); a positive `offset` stops that far
 * short of it, a negative one carries the end that far past. The exact
 * build and the extrude card both decide with this.
 */
export function toFaceOffsetEnd(
  faceDistance: number,
  offset: number
): number | null {
  if (!Number.isFinite(faceDistance) || !Number.isFinite(offset)) return null;
  const end = faceDistance - Math.sign(faceDistance) * offset;
  return Math.sign(end) === Math.sign(faceDistance) &&
    Math.abs(end) > 1e-9 * Math.max(1, Math.abs(faceDistance))
    ? end
    : null;
}

/** The refusal {@link toFaceOffsetEnd} stands for, in document words. */
export function toFaceOffsetReachesSketchMessage(
  faceDistance: number,
  offset: number
): string {
  const reach = Math.abs(faceDistance);
  return `Offset from face ${offset} reaches the sketch plane: the face is only ${Math.round(reach * 1e6) / 1e6} away, so the offset must be less than that.`;
}

export function extrudeSketch(
  document: ProjectDocument,
  input: ExtrudeInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertFeatureProfileProvenance(input, document);
  validateExtrudeExtent(input, extrudeParamResolver(document));
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'extrude',
    data: {
      featureKind: 'extrude',
      sketchId: input.sketchId,
      distance: input.distance,
      ...(input.symmetric ? { symmetric: true } : {}),
      // A symmetric extrude stores no back distance: beside it a zero is
      // only the one-sided default (anything else was refused above).
      ...(input.backDistance === undefined || input.symmetric
        ? {}
        : { backDistance: input.backDistance }),
      ...(input.operation === undefined ? {} : { operation: input.operation }),
      ...(input.targetBodyId === undefined
        ? {}
        : { targetBodyId: input.targetBodyId }),
      ...(input.profile ? { profile: deepClone(input.profile) } : {}),
      ...(input.profiles && input.profiles.length > 0
        ? { profiles: deepClone(input.profiles) }
        : {}),
      ...(input.endCondition === 'through-all'
        ? {
            endCondition: 'through-all' as const,
            throughAllSide: input.throughAllSide!
          }
        : {}),
      ...(input.endCondition === 'to-next'
        ? { endCondition: 'to-next' as const }
        : {}),
      ...(input.endCondition === 'to-face'
        ? {
            endCondition: 'to-face' as const,
            ...(input.toSurface
              ? { toSurface: deepClone(input.toSurface) }
              : { toFace: deepClone(input.toFace!) }),
            // A literal zero ends on the face, the absent default.
            ...(isZeroParam(input.toFaceOffset)
              ? {}
              : { toFaceOffset: input.toFaceOffset! })
          }
        : {}),
      // A literal zero starts on the sketch plane, the absent default.
      ...(isZeroParam(input.startOffset)
        ? {}
        : { startOffset: input.startOffset! }),
      // F01 (v172): absent starts on the sketch plane, byte for byte.
      ...(input.startPlane ? { startPlane: deepClone(input.startPlane) } : {}),
      // A literal zero is the absent default, so it is never written.
      ...(isZeroParam(input.draftAngleDeg)
        ? {}
        : { draftAngleDeg: input.draftAngleDeg! }),
      ...(isZeroParam(input.backDraftAngleDeg)
        ? {}
        : { backDraftAngleDeg: input.backDraftAngleDeg! })
    }
  };

  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    name: extrudeBodyName(document, input),
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor('extrude') }
  };

  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

/** A profile operation only consumes an existing, earlier solid body. */
export function validateProfileOperation(
  document: ProjectDocument,
  input: ProfileOperationData,
  featureId?: FeatureId
): void {
  const { operation, targetBodyId } = input;
  if (operation === undefined || operation === 'new-body') {
    if (targetBodyId !== undefined)
      throw new Error('New body takes no target body.');
    return;
  }
  if (operation !== 'add' && operation !== 'cut')
    throw new Error('Choose New body, Add or Cut.');
  const target = targetBodyId && findBodyNode(document, targetBodyId);
  const position = featureId
    ? document.featureOrder.indexOf(featureId)
    : document.featureOrder.length;
  if (
    !target ||
    target.bodyType !== 'solid' ||
    document.featureOrder.indexOf(target.featureId) >= position
  ) {
    throw new Error('Select an earlier solid body for Add or Cut.');
  }
}

function storedProfileOperation(
  input: ProfileOperationData
): ProfileOperationData {
  return input.operation === 'add' || input.operation === 'cut'
    ? { operation: input.operation, targetBodyId: input.targetBodyId! }
    : {};
}

export function revolveSketch(
  document: ProjectDocument,
  input: RevolveInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertProfileOperationContentSchema('revolve', input, document.schemaVersion);
  assertRevolveProfileSchema('revolve', input, document.schemaVersion);
  validateProfileOperation(document, input);
  assertFeatureProfileProvenance(input, document);
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'revolve',
    data: {
      featureKind: 'revolve',
      ...storedProfileOperation(input),
      sketchId: input.sketchId,
      axis: input.axis,
      // Written only when asked for. An absent field is a full turn, so a
      // full revolve stays byte-identical to one authored before partial
      // revolve existed — including its ADR-013 semantic lineage.
      ...(input.angleDeg === undefined ? {} : { angleDeg: input.angleDeg }),
      ...(input.axisRef ? { axisRef: datumAxisRefOnly(input.axisRef) } : {}),
      ...(input.profile ? { profile: deepClone(input.profile) } : {}),
      // Never filled in here: a command recorded without it built the old
      // layout, and has to again.
      ...(input.axisCorners === undefined
        ? {}
        : { axisCorners: input.axisCorners })
    }
  };

  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    name:
      input.targetBodyId === undefined
        ? (input.bodyName ?? `${input.name} Body`)
        : derivedBodyName(
            document,
            input.targetBodyId,
            input.bodyName ?? `${input.name} Body`
          ),
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor('revolve') }
  };

  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

/**
 * M04 (v133): a loft's connections name one vertex per section, and its
 * guides are at most one (a line, arc or spline); neither goes with an apex point,
 * and the two are not given together (a guide fixes the connections).
 */
export function validateLoftOptions(data: {
  sections?: readonly unknown[];
  mode?: unknown;
  endPoint?: unknown;
  connections?: unknown;
  guides?: unknown;
}): void {
  const { connections, guides } = data;
  if (connections === undefined && guides === undefined) return;
  if (data.endPoint !== undefined) {
    throw new Error(
      'A loft with an apex point takes no connections or guides; clear one of them.'
    );
  }
  if (connections !== undefined && guides !== undefined) {
    throw new Error(
      'A loft guide fixes its connections; give the guide or the connections, not both.'
    );
  }
  if (connections !== undefined) {
    if (
      !Array.isArray(connections) ||
      connections.length !== (data.sections?.length ?? -1)
    ) {
      throw new Error('Loft connections name one vertex for every section.');
    }
    for (const vertex of connections as unknown[]) {
      const v = vertex as Record<string, unknown> | null;
      const curveEnd =
        v?.kind === 'curve-end' &&
        typeof v.entityId === 'string' &&
        (v.end === 'start' || v.end === 'end');
      const corner =
        v?.kind === 'shape-corner' &&
        typeof v.objectId === 'string' &&
        Number.isInteger(v.index) &&
        Number.isInteger(v.count);
      if (!curveEnd && !corner) {
        throw new Error(
          'A loft connection names a curve end or a shape corner.'
        );
      }
    }
  }
  if (guides !== undefined) {
    if (!Array.isArray(guides) || guides.length !== 1) {
      throw new Error(
        'A loft takes one guide curve: a line, an arc or a spline through a corner of every section.'
      );
    }
  }
}

export function loftSections(
  document: ProjectDocument,
  input: LoftInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertProfileOperationContentSchema('loft', input, document.schemaVersion);
  validateProfileOperation(document, input);
  assertFeatureProfileProvenance(input, document);
  validateLoftOptions(input);
  return addBodyResultFeature(
    document,
    input.name,
    'loft',
    {
      featureKind: 'loft',
      ...storedProfileOperation(input),
      sections: deepClone(input.sections),
      mode: input.mode,
      // Written only when asked for. An absent apex point is a flat cap, so a
      // loft stays byte-identical to one authored before apex points existed.
      ...(input.endPoint === undefined
        ? {}
        : { endPoint: deepClone(input.endPoint) }),
      ...(input.connections === undefined
        ? {}
        : { connections: deepClone(input.connections) }),
      ...(input.guides === undefined ? {} : { guides: deepClone(input.guides) })
    },
    suppliedIds(input.ids),
    input.targetBodyId === undefined
      ? input.bodyName
      : derivedBodyName(
          document,
          input.targetBodyId,
          input.bodyName ?? `${input.name} Body`
        )
  );
}

/** A stored literal 1, or absent: the identity scale. */
function isUnitParam(value: unknown): boolean {
  return value === undefined || value === 1 || value === '1';
}

/**
 * M04 (v132): a sweep's twist and end scale are literals that are finite
 * (and positive, for the scale) or non-empty expressions, which the build
 * resolves and checks. Either needs the exact in-place construction: the
 * sampled sweep has no twist or scale of its own.
 */
export function validateSweepOptions(data: {
  construction?: unknown;
  twistDeg?: unknown;
  endScale?: unknown;
  guide?: unknown;
  orientation?: unknown;
  cornerRadius?: unknown;
  profilePosition?: unknown;
  pathOrder?: unknown;
}): void {
  if (data.pathOrder !== undefined) {
    if (data.pathOrder !== 'chained') {
      throw new Error('Sweep path order must be chained or absent.');
    }
    if (data.construction === 'in-place') {
      throw new Error(
        'An exact sweep chains its path itself and takes no path order.'
      );
    }
  }
  const position = data.profilePosition;
  if (position !== undefined) {
    if (
      !['auto', 'intersection', 'closest-point', 'closest-endpoint'].includes(
        position as string
      )
    ) {
      throw new Error('Unknown sweep profile position.');
    }
    if (data.construction !== 'in-place') {
      throw new Error(
        'A sweep profile position needs the exact sweep; build it as Exact.'
      );
    }
    const twisted = !isZeroParam(data.twistDeg);
    const scaled = !isUnitParam(data.endScale);
    if (
      data.orientation !== undefined ||
      data.guide !== undefined ||
      twisted ||
      scaled
    ) {
      throw new Error(
        'A sweep profile position applies to a sweep that turns with its path, with no rail, twist or scale.'
      );
    }
  }
  const radius = data.cornerRadius;
  if (radius !== undefined) {
    if (typeof radius === 'number') {
      if (!Number.isFinite(radius) || radius <= 0) {
        throw new Error(
          'A round sweep corner needs a radius greater than zero.'
        );
      }
    } else if (typeof radius !== 'string' || !radius.trim()) {
      throw new Error(
        'A sweep corner radius must be a number or an expression.'
      );
    }
    if (data.construction !== 'in-place') {
      throw new Error(
        'Round sweep corners need the exact sweep; build it as Exact.'
      );
    }
    const twisted = !isZeroParam(data.twistDeg);
    const scaled = !isUnitParam(data.endScale);
    if (
      data.orientation !== undefined ||
      data.guide !== undefined ||
      twisted ||
      scaled
    ) {
      throw new Error(
        'Round sweep corners apply to a sweep that turns with its path, with no rail, twist or scale.'
      );
    }
  }
  if (data.orientation !== undefined) {
    if (data.orientation !== 'parallel') {
      throw new Error('Sweep orientation must be parallel or absent.');
    }
    if (data.construction !== 'in-place') {
      throw new Error(
        'Keeping the profile parallel needs the exact sweep; build it as Exact.'
      );
    }
    if (data.guide !== undefined) {
      throw new Error(
        'A sweep that keeps the profile parallel takes no guide rail; clear the rail or the orientation.'
      );
    }
  }
  const { twistDeg, endScale } = data;
  if (twistDeg !== undefined) {
    if (typeof twistDeg === 'number') {
      if (!Number.isFinite(twistDeg)) {
        throw new Error('Sweep twist must be a finite angle.');
      }
    } else if (typeof twistDeg !== 'string' || !twistDeg.trim()) {
      throw new Error('Sweep twist must be a number or an expression.');
    }
  }
  if (endScale !== undefined) {
    if (typeof endScale === 'number') {
      if (!Number.isFinite(endScale) || endScale <= 0) {
        throw new Error('Sweep end scale must be greater than zero.');
      }
      // The kernel builds end scales from 1/1000 to 1000.
      if (endScale < 0.001 || endScale > 1000) {
        throw new Error('Sweep end scale must be between 0.001 and 1000.');
      }
    } else if (typeof endScale !== 'string' || !endScale.trim()) {
      throw new Error('Sweep end scale must be a number or an expression.');
    }
  }
  const twisted = !isZeroParam(twistDeg);
  const scaled = !isUnitParam(endScale);
  if ((twisted || scaled) && data.orientation !== undefined) {
    throw new Error(
      'A sweep that keeps the profile parallel neither turns nor scales it; clear the twist and end scale, or the orientation.'
    );
  }
  if ((twisted || scaled) && data.guide !== undefined) {
    throw new Error(
      'A guide rail sets the sweep’s end scale itself; clear the twist and end scale, or the rail.'
    );
  }
  if ((twisted || scaled) && data.construction !== 'in-place') {
    throw new Error(
      'Twist and scale along the path need the exact sweep; build it as Exact.'
    );
  }
}

export function sweepProfile(
  document: ProjectDocument,
  input: SweepInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertProfileOperationContentSchema('sweep', input, document.schemaVersion);
  validateProfileOperation(document, input);
  assertFeatureProfileProvenance(input, document);
  validateSweepOptions(input);
  return addBodyResultFeature(
    document,
    input.name,
    'sweep',
    {
      featureKind: 'sweep',
      ...storedProfileOperation(input),
      profile: deepClone(input.profile),
      path: deepClone(input.path),
      mode: input.mode,
      // Written only when asked for; an absent rail is the rotation-minimizing
      // frame every sweep authored before guide rails existed swept with.
      ...(input.guide === undefined ? {} : { guide: deepClone(input.guide) }),
      // Written only when asked for; absent is the sampled sweep every one
      // authored before the exact in-place construction existed was built as.
      ...(input.construction === undefined
        ? {}
        : { construction: input.construction }),
      // M04 (v132): a literal zero twist or unit scale is the absent
      // default, so it is never written.
      ...(isZeroParam(input.twistDeg) ? {} : { twistDeg: input.twistDeg! }),
      ...(isUnitParam(input.endScale) ? {} : { endScale: input.endScale! }),
      ...(input.orientation === undefined
        ? {}
        : { orientation: input.orientation }),
      ...(input.cornerRadius === undefined
        ? {}
        : { cornerRadius: input.cornerRadius }),
      ...(input.profilePosition === undefined
        ? {}
        : { profilePosition: input.profilePosition }),
      // #2841 (v173): written only when asked for; absent takes the path as
      // stored, as every sampled sweep before it was built.
      ...(input.pathOrder === undefined ? {} : { pathOrder: input.pathOrder })
    },
    suppliedIds(input.ids),
    input.targetBodyId === undefined
      ? input.bodyName
      : derivedBodyName(
          document,
          input.targetBodyId,
          input.bodyName ?? `${input.name} Body`
        )
  );
}

/**
 * Why an edit to the stored `radius` of a coil wound in place is refused
 * (#2120). That coil runs through its profile: the kernel reads its radius
 * from where the profile sits, and the field only records the distance when
 * the coil was made. An edit to it used to apply, as one undo step, and
 * change nothing. A faceted helix is built at its `radius` and takes one.
 *
 * The refusal holds only while the record reads
 * (`recordedCoilRadiusReads`): one left naming a deleted parameter is put
 * right by the same edit, and nothing else can do it.
 */
export function recordedCoilRadiusRefusal(name: string): string {
  return `${name} is wound through its profile, so its radius is the profile's distance from the axis and \`radius\` only records it. Move the profile in its sketch, or the axis, to change the coil's radius.`;
}

/**
 * Whether a coil's recorded `radius` reads as a number against the
 * document's parameters. A coil wound in place builds without it, so a
 * record such as `R`, with R since deleted, can outlive what it names.
 */
export function recordedCoilRadiusReads(
  document: ProjectDocument,
  radius: ParamValue
): boolean {
  try {
    resolveParamValue(
      radius,
      getParameterScope(document).scope,
      'radius',
      document.units
    );
    return true;
  } catch {
    return false;
  }
}

export function helicalSweepProfile(
  document: ProjectDocument,
  input: HelicalSweepInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertFeatureProfileProvenance(input, document);
  return addBodyResultFeature(
    document,
    input.name,
    'helical-sweep',
    {
      featureKind: 'helical-sweep',
      profile: deepClone(input.profile),
      axisOrigin: deepClone(input.axisOrigin),
      axisDirection: deepClone(input.axisDirection),
      radius: input.radius,
      pitch: input.pitch,
      turns: input.turns,
      // Written only when asked for; absent is the faceted helix every one
      // authored before the in-place construction existed was built as.
      ...(input.construction === undefined
        ? {}
        : { construction: input.construction })
    },
    suppliedIds(input.ids),
    input.bodyName
  );
}

export function booleanBodies(
  document: ProjectDocument,
  input: BooleanInput
): { document: ProjectDocument; bodyId: BodyId } {
  if (input.targetBodyIds.length < 2) {
    throw new Error('Boolean operations need at least two target bodies.');
  }
  if (new Set(input.targetBodyIds).size !== input.targetBodyIds.length) {
    throw new Error('Boolean operations cannot target the same body twice.');
  }
  validateKeepOriginals({
    featureKind: 'boolean',
    keepOriginals: input.keepOriginals
  });
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'boolean',
    data: {
      featureKind: 'boolean',
      ...(input.activeWhen !== undefined
        ? { activeWhen: input.activeWhen }
        : {}),
      operation: input.operation,
      targetBodyIds: input.targetBodyIds,
      ...(input.keepOriginals !== undefined
        ? { keepOriginals: input.keepOriginals }
        : {})
    }
  };

  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    // A subtract's result is still the base body with material cut away, so
    // it keeps the base body's name. A union or intersect made with a
    // numbered name is a body of its own; one recorded without one keeps the
    // base body's name, as it always did. When the base is kept (M11) it is
    // still on screen under that name, so the result never borrows it: it
    // takes the numbered name, or `<feature> Body` when none was recorded.
    name: booleanConsumedBodyIds(input).includes(input.targetBodyIds[0]!)
      ? input.bodyName !== undefined && input.operation !== 'subtract'
        ? input.bodyName
        : derivedBodyName(
            document,
            input.targetBodyIds[0],
            `${input.name} Body`
          )
      : (input.bodyName ?? `${input.name} Body`),
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor('boolean') }
  };

  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

/**
 * The datum features defined before `beforeFeatureId` (all of them when it is
 * null, which is where a new feature lands). A reference may only point
 * backward in history: the datum resolves at its own position, and nothing
 * after it can change what an earlier consumer saw.
 */
function datumFeaturesBefore(
  document: ProjectDocument,
  beforeFeatureId: FeatureId | null,
  kind:
    'datum-plane' | 'datum-axis' | 'datum-point' | 'datum-csys' = 'datum-plane'
): Set<FeatureId> {
  const datums = new Set<FeatureId>();
  for (const feature of listFeaturesInOrder(document)) {
    if (feature.featureId === beforeFeatureId) break;
    if (feature.data.featureKind === kind) datums.add(feature.featureId);
  }
  return datums;
}

function requireEarlierDatum(
  document: ProjectDocument,
  datumFeatureId: FeatureId,
  beforeFeatureId: FeatureId | null
): void {
  const node = listFeaturesInOrder(document).find(
    (feature) => feature.featureId === datumFeatureId
  );
  if (!node || node.data.featureKind !== 'datum-plane') {
    throw new Error(`No datum plane ${datumFeatureId} exists.`);
  }
  if (!datumFeaturesBefore(document, beforeFeatureId).has(datumFeatureId)) {
    throw new Error(
      `Datum plane "${node.name}" comes later in history; a plane can only use an earlier one.`
    );
  }
}

/** A Split or Mirror plane: finite numbers, or an earlier datum. */
export function validateModelingPlane(
  document: ProjectDocument,
  plane: ModelingPlaneReference,
  ownFeatureId: FeatureId | null
): void {
  if (isDatumPlaneRef(plane)) {
    requireEarlierDatum(document, plane.datumFeatureId, ownFeatureId);
    if (
      Object.keys(plane).some(
        (key) => key !== 'type' && key !== 'datumFeatureId'
      )
    ) {
      throw new Error('A datum plane reference carries only the datum id.');
    }
  }
}

function sameSource(a: DatumPlaneSource, b: DatumPlaneSource): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'datum' && b.type === 'datum')
    return a.datumFeatureId === b.datumFeatureId;
  if (a.type === 'face' && b.type === 'face')
    return (
      a.bodyId === b.bodyId &&
      a.faceReference.lineageName === b.faceReference.lineageName &&
      a.faceReference.producingFeatureId === b.faceReference.producingFeatureId
    );
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * R01 (schema v99): a datum point or coordinate system reference names an
 * existing datum of that kind defined earlier in history, and nothing else.
 */
function requireEarlierDatumOf(
  document: ProjectDocument,
  kind: 'datum-point' | 'datum-csys',
  datumFeatureId: FeatureId,
  ownFeatureId: FeatureId | null
): void {
  const label = kind === 'datum-point' ? 'datum point' : 'coordinate system';
  if (datumFeatureId === ownFeatureId) {
    throw new Error(`A ${label} cannot be built from itself.`);
  }
  const node = listFeaturesInOrder(document).find(
    (feature) => feature.featureId === datumFeatureId
  );
  if (!node || node.data.featureKind !== kind) {
    throw new Error(`No ${label} ${datumFeatureId} exists.`);
  }
  if (!datumFeaturesBefore(document, ownFeatureId, kind).has(datumFeatureId)) {
    throw new Error(
      `${label[0]!.toUpperCase()}${label.slice(1)} "${node.name}" comes later in history; a feature can only use an earlier one.`
    );
  }
}

function requireRefOnly(ref: object, extra: readonly string[] = []): void {
  if (
    Object.keys(ref).some(
      (key) =>
        key !== 'type' && key !== 'datumFeatureId' && !extra.includes(key)
    )
  ) {
    throw new Error('A datum reference carries only the datum id.');
  }
}

function samePoint(a: DatumPointSource, b: DatumPointSource): boolean {
  if (a.type === 'edge-vertex' && b.type === 'edge-vertex')
    return (
      a.bodyId === b.bodyId &&
      a.end === b.end &&
      a.edgeReference.lineageName === b.edgeReference.lineageName &&
      a.edgeReference.producingFeatureId === b.edgeReference.producingFeatureId
    );
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Schema v108: an open model edge named by a qualified lineage reference. */
function requireOpenEdgeSource(
  document: ProjectDocument,
  source: DatumAxisEdgeSource | undefined,
  label: string
): void {
  if (
    source?.type !== 'edge' ||
    source.edgeReference?.kind !== 'edge' ||
    source.edgeReference.witness?.closed !== false
  ) {
    throw new Error(
      `${label} needs an open edge with a qualified lineage reference.`
    );
  }
  if (!document.bodyOrder.includes(source.bodyId)) {
    throw new Error(`The edge's body ${source.bodyId} does not exist.`);
  }
}

function requireFiniteLiteral(value: ParamValue, label: string): void {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite distance.`);
  }
}

/**
 * Structural checks on a datum definition at its history position. Geometric
 * ones (parallel, separated, a resolvable face) need the exact build and are
 * refused there, by name, with the datum's authored definition kept.
 */
export function validateDatumPlaneDefinition(
  document: ProjectDocument,
  definition: DatumPlaneDefinition,
  ownFeatureId: FeatureId | null
): void {
  const sources = datumPlaneSources(definition);
  const points = datumPointSources(definition);
  switch (definition.kind) {
    case 'offset':
      requireFiniteLiteral(definition.offset, 'The plane offset');
      break;
    case 'midplane':
      if (sources.length !== 2)
        throw new Error('A midplane needs two source planes.');
      break;
    case 'three-point':
      if (points.length !== 3)
        throw new Error('A three-point plane needs three points.');
      break;
    case 'parallel-point':
      if (!definition.source || !definition.point)
        throw new Error('A parallel plane needs a plane and a point.');
      break;
    case 'normal-to-edge': {
      assertDatumReferenceConstructorSchema(document.schemaVersion);
      requireOpenEdgeSource(
        document,
        definition.edge,
        'A plane square to an edge'
      );
      const at: unknown = definition.at;
      const fraction =
        typeof at === 'object' && at !== null && 'fraction' in at;
      const point = typeof at === 'object' && at !== null && 'point' in at;
      if (fraction === point || Object.keys(at as object).length !== 1) {
        throw new Error(
          'A plane square to an edge is placed at a fraction along it or through a point.'
        );
      }
      if ('fraction' in definition.at) {
        const value = definition.at.fraction;
        if (typeof value === 'number' && !(value >= 0 && value <= 1)) {
          throw new Error(
            'A plane square to an edge sits at a fraction from 0 to 1 along it.'
          );
        }
      }
      break;
    }
    case 'edge-angle':
      assertDatumReferenceConstructorSchema(document.schemaVersion);
      requireOpenEdgeSource(
        document,
        definition.edge,
        'A plane through an edge'
      );
      if (!definition.reference)
        throw new Error(
          'A plane through an edge at an angle needs a reference plane.'
        );
      if (
        typeof definition.angleDeg === 'number' &&
        !Number.isFinite(definition.angleDeg)
      ) {
        throw new Error('The plane angle must be a finite number of degrees.');
      }
      break;
    default:
      throw new Error(
        'A datum plane is an offset plane, a midplane, a three-point plane, a parallel plane through a point, a plane square to an edge or a plane through an edge at an angle.'
      );
  }
  validateDatumPlaneSources(document, sources, ownFeatureId);
  validateDatumPointSources(document, points, ownFeatureId);
  if (definition.kind === 'midplane' && sameSource(sources[0]!, sources[1]!)) {
    throw new Error('A midplane needs two different source planes.');
  }
  if (definition.kind === 'three-point') {
    for (const [a, b] of [
      [0, 1],
      [0, 2],
      [1, 2]
    ] as const) {
      if (samePoint(points[a]!, points[b]!)) {
        throw new Error('A three-point plane needs three different points.');
      }
    }
  }
}

function validateDatumPlaneSources(
  document: ProjectDocument,
  sources: readonly DatumPlaneSource[],
  ownFeatureId: FeatureId | null
): void {
  for (const source of sources) {
    switch (source?.type) {
      case 'canonical':
        if (!['XY', 'XZ', 'YZ'].includes(source.plane)) {
          throw new Error(`Unknown canonical plane "${String(source.plane)}".`);
        }
        requireFiniteLiteral(source.offset, 'The source plane offset');
        break;
      case 'datum':
        if (source.datumFeatureId === ownFeatureId) {
          throw new Error('A datum plane cannot be its own source.');
        }
        requireEarlierDatum(document, source.datumFeatureId, ownFeatureId);
        break;
      case 'face':
        if (!source.faceReference || !source.sourceCentroid) {
          throw new Error(
            'A face source needs a qualified lineage reference; pick an exact planar face.'
          );
        }
        if (!document.bodyOrder.includes(source.bodyId)) {
          throw new Error(
            `The source face's body ${source.bodyId} does not exist.`
          );
        }
        break;
      case 'datum-csys':
        if (!['XY', 'YZ', 'ZX'].includes(source.plane)) {
          throw new Error(
            `A coordinate system plane is XY, YZ or ZX, not "${String(source.plane)}".`
          );
        }
        requireRefOnly(source, ['plane']);
        requireEarlierDatumOf(
          document,
          'datum-csys',
          source.datumFeatureId,
          ownFeatureId
        );
        break;
      default:
        throw new Error(
          'A datum plane source is a plane, a datum, a face or a coordinate system plane.'
        );
    }
  }
}

function validateDatumPointSources(
  document: ProjectDocument,
  points: readonly DatumPointSource[],
  ownFeatureId: FeatureId | null
): void {
  for (const point of points) {
    switch (point?.type) {
      case 'point':
        for (const axis of ['x', 'y', 'z'] as const)
          requireFiniteLiteral(
            point.point?.[axis] ?? Number.NaN,
            `The point's ${axis.toUpperCase()} coordinate`
          );
        break;
      case 'edge-vertex':
        if (
          point.edgeReference?.kind !== 'edge' ||
          point.edgeReference.witness?.closed !== false ||
          (point.end !== 0 && point.end !== 1)
        ) {
          throw new Error(
            'A vertex source needs one end of an open edge with a qualified lineage reference.'
          );
        }
        if (!document.bodyOrder.includes(point.bodyId)) {
          throw new Error(`The vertex's body ${point.bodyId} does not exist.`);
        }
        break;
      case 'datum-point':
        requireRefOnly(point);
        requireEarlierDatumOf(
          document,
          'datum-point',
          point.datumFeatureId,
          ownFeatureId
        );
        break;
      default:
        throw new Error(
          'A datum point source is a position, a vertex or an earlier datum point.'
        );
    }
  }
}

/** The stored form of a datum axis reference: the id and nothing else. */
function datumAxisRefOnly(ref: DatumAxisRef): DatumAxisRef {
  return { type: 'datum-axis', datumFeatureId: ref.datumFeatureId };
}

/**
 * R01: a revolve, circular pattern or Move may turn only about a datum axis
 * that exists and comes earlier in history. A reference carrying anything
 * besides the id is refused, so no stored line can stand in for the datum.
 */
export function validateDatumAxisRef(
  document: ProjectDocument,
  ref: DatumAxisRef,
  ownFeatureId: FeatureId | null
): void {
  if (
    ref?.type !== 'datum-axis' ||
    Object.keys(ref).some((key) => key !== 'type' && key !== 'datumFeatureId')
  ) {
    throw new Error('A datum axis reference carries only the datum id.');
  }
  const node = listFeaturesInOrder(document).find(
    (feature) => feature.featureId === ref.datumFeatureId
  );
  if (!node || node.data.featureKind !== 'datum-axis') {
    throw new Error(`No datum axis ${ref.datumFeatureId} exists.`);
  }
  if (
    !datumFeaturesBefore(document, ownFeatureId, 'datum-axis').has(
      ref.datumFeatureId
    )
  ) {
    throw new Error(
      `Datum axis "${node.name}" comes later in history; a feature can only turn about an earlier one.`
    );
  }
}

/** Checks every datum axis a feature's data turns about (R01). */
export function validateFeatureDatumAxisRefs(
  document: ProjectDocument,
  data: FeatureData,
  ownFeatureId: FeatureId | null
): void {
  for (const ref of featureDatumAxisRefs(data))
    validateDatumAxisRef(document, ref, ownFeatureId);
  if (data.featureKind === 'pattern' && data.axisRef) {
    if (data.patternKind !== 'circular') {
      throw new Error('Only a circular pattern turns about a datum axis.');
    }
  }
  if (data.featureKind === 'transform' && data.axisRotation) {
    requireFiniteLiteral(data.axisRotation.angleDeg, 'The axis rotation angle');
  }
}

/**
 * Structural checks on a datum axis definition at its history position.
 * Geometric ones (coincident points, a straight edge, a cylinder or cone,
 * parallel planes, a resolvable source) need the exact build and are refused
 * there, by name, with the authored definition kept.
 */
export function validateDatumAxisDefinition(
  document: ProjectDocument,
  definition: DatumAxisDefinition,
  ownFeatureId: FeatureId | null
): void {
  const sources = datumAxisPlaneSources(definition);
  const points = datumAxisPointSources(definition);
  switch (definition?.kind) {
    case 'two-point':
      if (points.length !== 2)
        throw new Error('An axis through two points needs two points.');
      break;
    case 'edge':
      if (
        definition.source?.type !== 'edge' ||
        definition.source.edgeReference?.kind !== 'edge' ||
        definition.source.edgeReference.witness?.closed !== false
      ) {
        throw new Error(
          'An axis along an edge needs an open edge with a qualified lineage reference.'
        );
      }
      if (!document.bodyOrder.includes(definition.source.bodyId)) {
        throw new Error(
          `The edge's body ${definition.source.bodyId} does not exist.`
        );
      }
      break;
    case 'cylinder':
      if (
        definition.source?.type !== 'face' ||
        definition.source.faceReference?.kind !== 'face'
      ) {
        throw new Error(
          'A cylinder axis needs a face with a qualified lineage reference.'
        );
      }
      if (!document.bodyOrder.includes(definition.source.bodyId)) {
        throw new Error(
          `The face's body ${definition.source.bodyId} does not exist.`
        );
      }
      break;
    case 'plane-intersection':
      if (sources.length !== 2)
        throw new Error('An axis where two planes meet needs two planes.');
      break;
    case 'face-normal':
      assertDatumReferenceConstructorSchema(document.schemaVersion);
      if (
        definition.source?.type !== 'face' ||
        definition.source.faceReference?.kind !== 'face'
      ) {
        throw new Error(
          'An axis square to a face needs a face with a qualified lineage reference.'
        );
      }
      if (!document.bodyOrder.includes(definition.source.bodyId)) {
        throw new Error(
          `The face's body ${definition.source.bodyId} does not exist.`
        );
      }
      if (!definition.point)
        throw new Error('An axis square to a face needs a point.');
      break;
    case 'csys-axis':
      if (!['X', 'Y', 'Z'].includes(definition.axis))
        throw new Error('A coordinate system axis is X, Y or Z.');
      if (definition.csys?.type !== 'datum-csys')
        throw new Error('An axis along a coordinate system names the system.');
      requireRefOnly(definition.csys);
      requireEarlierDatumOf(
        document,
        'datum-csys',
        definition.csys.datumFeatureId,
        ownFeatureId
      );
      break;
    default:
      throw new Error(
        'A datum axis runs through two points, along an edge, along a cylinder or cone, where two planes meet, along a coordinate system axis, or square to a face at a point.'
      );
  }
  validateDatumPlaneSources(document, sources, ownFeatureId);
  validateDatumPointSources(document, points, ownFeatureId);
  if (definition.kind === 'two-point' && samePoint(points[0]!, points[1]!)) {
    throw new Error('An axis through two points needs two different points.');
  }
  if (
    definition.kind === 'plane-intersection' &&
    sameSource(sources[0]!, sources[1]!)
  ) {
    throw new Error(
      'An axis where two planes meet needs two different planes.'
    );
  }
}

/**
 * The names of everything that resolves through datum `datumFeatureId`: later
 * datums built from it, Mirror and Split features cutting on it, and sketches
 * drawn on it. Suppressed entries count; their references are still live.
 */
export function datumPlaneDependents(
  document: ProjectDocument,
  datumFeatureId: FeatureId
): string[] {
  const names: string[] = [];
  const usesDatum = (source: DatumPlaneSource | ModelingPlaneReference) =>
    'type' in source &&
    source.type === 'datum' &&
    source.datumFeatureId === datumFeatureId;
  for (const feature of listFeaturesInOrder(document)) {
    const { data } = feature;
    let uses = false;
    if (data.featureKind === 'datum-plane') {
      uses = datumPlaneSources(data.definition).some(usesDatum);
    } else if (data.featureKind === 'datum-axis') {
      uses = datumAxisPlaneSources(data.definition).some(usesDatum);
    } else if (data.featureKind === 'datum-point') {
      // R01 (schema v99): a point where an axis pierces this plane.
      uses = datumPointDefinitionPlaneSources(data.definition).some(usesDatum);
    } else if (data.featureKind === 'datum-csys') {
      // R01 (schema v99): a system on this plane's frame.
      uses = datumCsysPlaneSources(data.definition).some(usesDatum);
    } else if (data.featureKind === 'mirror') {
      uses = usesDatum(data.plane);
    } else if (data.featureKind === 'split') {
      // M11 (v170): any of a Split's tools.
      uses = [data.plane, ...(data.tools ?? [])].some(usesDatum);
    } else if (data.featureKind === 'pattern' && data.mirrorPlane) {
      // M02 (schema v119): a mirror pattern's plane.
      uses = usesDatum(data.mirrorPlane);
    } else if (data.featureKind === 'sketch') {
      const planeRef = findSketch(document, data.sketchId)?.planeRef;
      uses =
        planeRef?.type === 'datum' &&
        planeRef.datumFeatureId === datumFeatureId;
    }
    // M10 (schema v168): a Move aligned by the plane.
    if (featureDatumPlaneRefs(data).includes(datumFeatureId)) uses = true;
    if (uses) names.push(feature.name);
  }
  return names;
}

/**
 * The names of everything that turns about datum axis `datumFeatureId`:
 * revolves, circular patterns and Moves. Suppressed entries count.
 */
export function datumAxisDependents(
  document: ProjectDocument,
  datumFeatureId: FeatureId
): string[] {
  return listFeaturesInOrder(document)
    .filter((feature) =>
      featureDatumAxisRefs(feature.data).some(
        (ref) => ref.datumFeatureId === datumFeatureId
      )
    )
    .map((feature) => feature.name);
}

function validateEdgeSource(
  document: ProjectDocument,
  source: DatumAxisEdgeSource,
  what: string
): void {
  if (source?.type !== 'edge' || source.edgeReference?.kind !== 'edge') {
    throw new Error(
      `${what} needs an edge with a qualified lineage reference.`
    );
  }
  if (!document.bodyOrder.includes(source.bodyId)) {
    throw new Error(`The edge's body ${String(source.bodyId)} does not exist.`);
  }
}

/**
 * Structural checks on a datum point definition at its history position.
 * Geometric ones (a straight or circular edge, an axis that pierces the
 * plane, a resolvable source) need the exact build and are refused there.
 */
export function validateDatumPointDefinition(
  document: ProjectDocument,
  definition: DatumPointDefinition,
  ownFeatureId: FeatureId | null
): void {
  switch (definition?.kind) {
    case 'offset':
      for (const axis of ['x', 'y', 'z'] as const)
        requireFiniteLiteral(
          definition.offset?.[axis] ?? Number.NaN,
          `The point's ${axis.toUpperCase()} offset`
        );
      break;
    case 'edge-midpoint':
      validateEdgeSource(document, definition.source, 'A midpoint');
      if (definition.source.edgeReference.witness?.closed !== false)
        throw new Error('A midpoint needs an open edge.');
      break;
    case 'arc-center':
      validateEdgeSource(document, definition.source, 'A centre point');
      break;
    case 'axis-plane':
      validateDatumAxisRef(document, definition.axis, ownFeatureId);
      break;
    default:
      throw new Error(
        'A datum point sits at an offset from a point, at an edge midpoint, at an arc centre, or where an axis meets a plane.'
      );
  }
  validateDatumPointSources(
    document,
    datumPointDefinitionPointSources(definition),
    ownFeatureId
  );
  validateDatumPlaneSources(
    document,
    datumPointDefinitionPlaneSources(definition),
    ownFeatureId
  );
}

/**
 * Structural checks on a coordinate system definition at its history
 * position; degenerate geometry (collinear points) is refused by the build.
 */
export function validateDatumCsysDefinition(
  document: ProjectDocument,
  definition: DatumCsysDefinition,
  ownFeatureId: FeatureId | null
): void {
  const points = datumCsysPointSources(definition ?? ({} as never));
  switch (definition?.kind) {
    case 'three-point':
      if (points.length !== 3)
        throw new Error(
          'A coordinate system through three points needs three points.'
        );
      for (const [a, b] of [
        [0, 1],
        [0, 2],
        [1, 2]
      ] as const)
        if (samePoint(points[a]!, points[b]!))
          throw new Error(
            'A coordinate system through three points needs three different points.'
          );
      break;
    case 'plane':
      if (!definition.source)
        throw new Error('A coordinate system on a plane needs the plane.');
      break;
    case 'placement':
      for (const axis of ['x', 'y', 'z'] as const)
        requireFiniteLiteral(
          definition.rotationDeg?.[axis] ?? Number.NaN,
          `The ${axis.toUpperCase()} rotation`
        );
      break;
    default:
      throw new Error(
        'A coordinate system is placed through three points, on a plane, or at a point with a rotation.'
      );
  }
  validateDatumPointSources(document, points, ownFeatureId);
  validateDatumPlaneSources(
    document,
    datumCsysPlaneSources(definition),
    ownFeatureId
  );
}

/** A Move's coordinate-system alignment names earlier systems only. */
export function validateCsysAlign(
  document: ProjectDocument,
  align: { from?: DatumCsysRef; to: DatumCsysRef } | undefined,
  ownFeatureId: FeatureId | null
): void {
  if (!align) return;
  const refs = align.from === undefined ? [align.to] : [align.from, align.to];
  for (const ref of refs) {
    if (ref?.type !== 'datum-csys')
      throw new Error('A Move aligns from and to coordinate systems.');
    requireRefOnly(ref);
    requireEarlierDatumOf(
      document,
      'datum-csys',
      ref.datumFeatureId,
      ownFeatureId
    );
  }
  if (align.from && align.from.datumFeatureId === align.to.datumFeatureId)
    throw new Error('A Move aligns between two different coordinate systems.');
}

/**
 * M10 (schema v168): a Move's reference Align names two different earlier
 * datums of the kind it aligns, and nothing else. Whether they resolve, and
 * where, is the exact build's to say, by name.
 */
export function validateReferenceAlign(
  document: ProjectDocument,
  align: TransformReferenceAlign | undefined,
  ownFeatureId: FeatureId | null,
  targetBodyId?: BodyId
): void {
  if (align === undefined) return;
  if (typeof align !== 'object' || align === null)
    throw new Error('An Align names the datums it brings together.');
  const allowed: Record<string, readonly string[]> = {
    plane: ['kind', 'moving', 'target', 'flip', 'offset'],
    axis: ['kind', 'moving', 'target', 'flip'],
    point: ['kind', 'moving', 'target']
  };
  const keys = allowed[align.kind as string];
  if (!keys)
    throw new Error(
      'An Align brings together two planes, two axes or two points.'
    );
  if (Object.keys(align).some((key) => !keys.includes(key)))
    throw new Error(
      `An Align of ${align.kind}s carries only its datums${align.kind === 'point' ? '' : ', flip'}${align.kind === 'plane' ? ' and offset' : ''}.`
    );
  if ('flip' in align && align.flip !== undefined && align.flip !== true)
    throw new Error('An Align is flipped or not.');
  if (align.kind === 'plane' && align.offset !== undefined)
    requireFiniteLiteral(align.offset, 'The Align offset');
  const refs = [align.moving, align.target];
  for (const ref of refs) {
    if (typeof ref !== 'object' || ref === null)
      throw new Error('An Align names the datums it brings together.');
    requireRefOnly(ref);
  }
  switch (align.kind) {
    case 'plane':
      for (const ref of [align.moving, align.target]) {
        if (ref.type !== 'datum')
          throw new Error('A plane Align brings together two datum planes.');
        requireEarlierDatum(document, ref.datumFeatureId, ownFeatureId);
      }
      break;
    case 'axis':
      for (const ref of [align.moving, align.target]) {
        if (ref.type !== 'datum-axis')
          throw new Error('An axis Align brings together two datum axes.');
        validateDatumAxisRef(document, ref, ownFeatureId);
      }
      break;
    case 'point':
      for (const ref of [align.moving, align.target]) {
        if (ref.type !== 'datum-point')
          throw new Error('A point Align brings together two datum points.');
        requireEarlierDatumOf(
          document,
          'datum-point',
          ref.datumFeatureId,
          ownFeatureId
        );
      }
      break;
  }
  if (align.moving.datumFeatureId === align.target.datumFeatureId)
    throw new Error('An Align brings together two different datums.');
  if (targetBodyId === undefined) return;
  // The moving datum is read from the body the Align moves, and the target
  // from anything else: an Align retargeted to another body would carry
  // that body by datums on the first.
  const bodiesOf = (datumFeatureId: FeatureId): BodyId[] => {
    const data = listFeaturesInOrder(document).find(
      (feature) => feature.featureId === datumFeatureId
    )?.data;
    switch (data?.featureKind) {
      case 'datum-plane':
        return datumSourceBodyIds(data.definition);
      case 'datum-axis':
        return datumAxisSourceBodyIds(data.definition);
      case 'datum-point':
        return datumPointSourceBodyIds(data.definition);
      default:
        return [];
    }
  };
  if (!bodiesOf(align.moving.datumFeatureId).includes(targetBodyId))
    throw new Error(
      'An Align moves the body its first datum is built on; pick that datum on the body to move.'
    );
  if (bodiesOf(align.target.datumFeatureId).includes(targetBodyId))
    throw new Error(
      "An Align's target cannot be on the body it moves; pick it on another body or a datum."
    );
}

/** The names of everything built on datum point `datumFeatureId`. */
export function datumPointDependents(
  document: ProjectDocument,
  datumFeatureId: FeatureId
): string[] {
  return listFeaturesInOrder(document)
    .filter((feature) =>
      featureDatumPointRefs(feature.data).includes(datumFeatureId)
    )
    .map((feature) => feature.name);
}

/** The names of everything built on coordinate system `datumFeatureId`. */
export function datumCsysDependents(
  document: ProjectDocument,
  datumFeatureId: FeatureId
): string[] {
  return listFeaturesInOrder(document)
    .filter((feature) =>
      featureDatumCsysRefs(feature.data).includes(datumFeatureId)
    )
    .map((feature) => feature.name);
}

function addDatumFeature(
  document: ProjectDocument,
  name: string,
  data: Extract<FeatureData, { featureKind: 'datum-point' | 'datum-csys' }>,
  ids: FeatureOnlyIds | undefined
): { document: ProjectDocument; featureId: FeatureId } {
  assertDatumPointCsysSchema(document.schemaVersion);
  const next = cloneDocument(document);
  const { featureId, featureNodeId } =
    suppliedIds(ids) ?? createFeatureOnlyIds();
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: data.featureKind,
    data: deepClone(data)
  };
  next.featureOrder.push(featureId);
  attachToPart(next, featureNodeId);
  next.version += 1;
  return { document: next, featureId };
}

/** Adds an R01 datum point (schema v99) at the end of history; it owns no body. */
export function addDatumPoint(
  document: ProjectDocument,
  input: DatumPointInput
): { document: ProjectDocument; featureId: FeatureId } {
  validateDatumPointDefinition(document, input.definition, null);
  return addDatumFeature(
    document,
    input.name,
    { featureKind: 'datum-point', definition: input.definition },
    input.ids
  );
}

/** Adds an R01 coordinate system (schema v99) at the end of history; it owns no body. */
export function addDatumCsys(
  document: ProjectDocument,
  input: DatumCsysInput
): { document: ProjectDocument; featureId: FeatureId } {
  validateDatumCsysDefinition(document, input.definition, null);
  return addDatumFeature(
    document,
    input.name,
    { featureKind: 'datum-csys', definition: input.definition },
    input.ids
  );
}

/** Adds an R01 datum axis at the end of history; it owns no body. */
export function addDatumAxis(
  document: ProjectDocument,
  input: DatumAxisInput
): { document: ProjectDocument; featureId: FeatureId } {
  validateDatumAxisDefinition(document, input.definition, null);
  const next = cloneDocument(document);
  const { featureId, featureNodeId } =
    suppliedIds(input.ids) ?? createFeatureOnlyIds();
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: 'datum-axis',
    data: {
      featureKind: 'datum-axis',
      definition: deepClone(input.definition)
    }
  };
  next.featureOrder.push(featureId);
  attachToPart(next, featureNodeId);
  next.version += 1;
  return { document: next, featureId };
}

/** Adds an R01 datum plane at the end of history; it owns no body. */
export function addDatumPlane(
  document: ProjectDocument,
  input: DatumPlaneInput
): { document: ProjectDocument; featureId: FeatureId } {
  validateDatumPlaneDefinition(document, input.definition, null);
  const next = cloneDocument(document);
  const { featureId, featureNodeId } =
    suppliedIds(input.ids) ?? createFeatureOnlyIds();
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: 'datum-plane',
    data: {
      featureKind: 'datum-plane',
      definition: deepClone(input.definition)
    }
  };
  next.featureOrder.push(featureId);
  attachToPart(next, featureNodeId);
  next.version += 1;
  return { document: next, featureId };
}

export function transformBody(
  document: ProjectDocument,
  input: TransformInput
): { document: ProjectDocument; bodyId: BodyId } {
  // Preserve expression-valued parameters while refusing numeric values that
  // would turn into null when the document or command log is serialized.
  const values = [
    input.translation.x,
    input.translation.y,
    input.translation.z,
    input.rotationDeg?.x,
    input.rotationDeg?.y,
    input.rotationDeg?.z,
    input.scale,
    input.pivot?.x,
    input.pivot?.y,
    input.pivot?.z,
    input.axisRotation?.angleDeg,
    input.referenceAlign?.kind === 'plane'
      ? input.referenceAlign.offset
      : undefined
  ];
  if (
    values.some((value) => typeof value === 'number' && !Number.isFinite(value))
  ) {
    throw new Error('Body transform values must be finite.');
  }
  const transform = {
    translation: input.translation,
    rotationDeg: input.rotationDeg ?? { x: 0, y: 0, z: 0 },
    ...(input.scale !== undefined ? { scale: input.scale } : {}),
    ...(input.pivot !== undefined ? { pivot: deepClone(input.pivot) } : {})
  };
  validateCsysAlign(document, input.csysAlign, null);
  // An older document cannot hold the field at all: say so first.
  assertReferenceAlignSchema(input, document.schemaVersion);
  validateReferenceAlign(
    document,
    input.referenceAlign,
    null,
    input.targetBodyId
  );
  const stampsProblem = transformStampsProblem(input.stamps, input.copy);
  if (stampsProblem) throw new Error(stampsProblem);
  if (input.referenceAlign && (input.stamps ?? 1) > 1)
    throw new Error(
      'An Align places one copy; it cannot stamp repeated copies.'
    );
  // A document that declares an older schema cannot hold stamps: it would
  // be refused the next time it opened.
  assertTransformStampsSchema(input, document.schemaVersion);
  assertReferenceAlignSchema(input, document.schemaVersion);
  if (input.copy) {
    return transformCopyBody(document, input, transform);
  }
  const next = cloneDocument(document);
  const { featureId, featureNodeId } =
    suppliedIds(input.ids) ?? createFeatureOnlyIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: 'transform',
    data: {
      featureKind: 'transform',
      targetBodyId: input.targetBodyId,
      transform,
      ...axisRotationField(input),
      ...csysAlignField(input),
      ...referenceAlignField(input)
    }
  };

  next.featureOrder.push(featureId);
  attachToPart(next, featureNodeId);
  next.version += 1;
  return { document: next, bodyId: input.targetBodyId };
}

/** M10 (schema v168): a Move's reference Align, written only when asked for. */
function referenceAlignField(input: TransformInput): {
  referenceAlign?: TransformReferenceAlign;
} {
  const align = input.referenceAlign;
  if (!align) return {};
  switch (align.kind) {
    case 'plane':
      return {
        referenceAlign: {
          kind: 'plane',
          moving: {
            type: 'datum',
            datumFeatureId: align.moving.datumFeatureId
          },
          target: {
            type: 'datum',
            datumFeatureId: align.target.datumFeatureId
          },
          ...(align.flip ? { flip: true as const } : {}),
          ...(align.offset !== undefined && align.offset !== 0
            ? { offset: deepClone(align.offset) }
            : {})
        }
      };
    case 'axis':
      return {
        referenceAlign: {
          kind: 'axis',
          moving: datumAxisRefOnly(align.moving),
          target: datumAxisRefOnly(align.target),
          ...(align.flip ? { flip: true as const } : {})
        }
      };
    case 'point':
      return {
        referenceAlign: {
          kind: 'point',
          moving: {
            type: 'datum-point',
            datumFeatureId: align.moving.datumFeatureId
          },
          target: {
            type: 'datum-point',
            datumFeatureId: align.target.datumFeatureId
          }
        }
      };
  }
}

/** R01 (schema v99): a Move's stored alignment, written only when asked for. */
function csysAlignField(input: TransformInput): {
  csysAlign?: { from?: DatumCsysRef; to: DatumCsysRef };
} {
  if (!input.csysAlign) return {};
  const ref = (r: DatumCsysRef): DatumCsysRef => ({
    type: 'datum-csys',
    datumFeatureId: r.datumFeatureId
  });
  return {
    csysAlign: {
      ...(input.csysAlign.from ? { from: ref(input.csysAlign.from) } : {}),
      to: ref(input.csysAlign.to)
    }
  };
}

/** R01: the stored axis rotation of a Move, written only when asked for. */
function axisRotationField(input: TransformInput): {
  axisRotation?: { axis: DatumAxisRef; angleDeg: ParamValue };
} {
  return input.axisRotation
    ? {
        axisRotation: {
          axis: datumAxisRefOnly(input.axisRotation.axis),
          angleDeg: deepClone(input.axisRotation.angleDeg)
        }
      }
    : {};
}

/**
 * M10: a Move/Rotate/Scale that adds a moved copy. Like a Mirror, the
 * feature owns a body of its own and the target stays live and unmoved; the
 * copy takes the source's colour so it reads as the same part, placed again.
 */
function transformCopyBody(
  document: ProjectDocument,
  input: TransformInput,
  transform: ParametricTransform3D
): { document: ProjectDocument; bodyId: BodyId } {
  if (!document.bodyOrder.includes(input.targetBodyId)) {
    throw new Error(`Copy source body ${input.targetBodyId} not found.`);
  }
  const supplied = suppliedIds(input.ids);
  const ids =
    supplied && 'bodyId' in supplied
      ? supplied
      : { ...createBodyFeatureIds(), ...supplied };
  const { featureId, featureNodeId, bodyId, bodyNodeId } = ids;
  const stampCount = input.stamps ?? 1;
  // Supplied identities (a command, a replay) must name every stamp, or each
  // replay would mint different BodyIds for stamps a later feature targets.
  if (supplied && stampCount > 1 && !input.stampIds) {
    throw new Error('A copy needs one identity for each further stamp.');
  }
  const stampIds = input.stampIds ?? createTransformStampIds(stampCount);
  if (stampIds.length !== stampCount - 1) {
    throw new Error('A copy needs one identity for each further stamp.');
  }
  const bodyIds = [bodyId, ...stampIds.map((stamp) => stamp.bodyId)];
  const nodeIds = [
    featureNodeId,
    bodyNodeId,
    ...stampIds.map((stamp) => stamp.bodyNodeId)
  ];
  for (const id of bodyIds) {
    if (document.bodyOrder.includes(id)) {
      throw new Error(`Copy result body ${id} already exists.`);
    }
  }
  if (
    document.featureOrder.includes(featureId) ||
    nodeIds.some((id) => ownEntry(document.nodes, id) !== undefined) ||
    new Set(nodeIds).size !== nodeIds.length ||
    new Set(bodyIds).size !== bodyIds.length
  ) {
    throw new Error('Copy identifiers must be new and distinct.');
  }
  const next = cloneDocument(document);
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'transform',
    data: {
      featureKind: 'transform',
      targetBodyId: input.targetBodyId,
      transform,
      copy: true,
      ...(stampIds.length
        ? { stampBodyIds: stampIds.map((stamp) => stamp.bodyId) }
        : {}),
      ...axisRotationField(input),
      ...csysAlignField(input),
      ...referenceAlignField(input)
    }
  };
  const source = findBodyNode(document, input.targetBodyId);
  // As the source is drawn: a colour chosen on an earlier body it replaced
  // (a fillet after a pick) carries to the copy too.
  const sourceColor = source
    ? passThroughChosenBodyColor(
        source,
        (id) => findFeature(document, id),
        (id) => findBodyNode(document, id)
      )
    : null;
  const sourceOpacity = source?.metadata?.[BODY_OPACITY_METADATA_KEY];
  const copyNode = (
    id: EntityId,
    ownBodyId: BodyId,
    name: string
  ): BodyNode => ({
    id,
    kind: 'body',
    name,
    parentId: next.activePartId,
    revisionId: null,
    bodyId: ownBodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: {
      [BODY_COLOR_METADATA_KEY]: sourceColor ?? featureColor('transform'),
      ...(sourceColor !== null
        ? { [BODY_COLOR_CHOSEN_METADATA_KEY]: true }
        : {}),
      ...(typeof sourceOpacity === 'number'
        ? { [BODY_OPACITY_METADATA_KEY]: sourceOpacity }
        : {})
    }
  });
  const firstName =
    input.bodyName ??
    numberedBodyName(
      document,
      `${derivedBodyName(document, input.targetBodyId, input.name)} copy`
    );
  next.nodes[bodyNodeId] = copyNode(bodyNodeId, bodyId, firstName);
  // Each further stamp takes the next free number on the first copy's stem,
  // so "Box copy 1", "Box copy 2", "Box copy 3" read in stamp order.
  const stem = firstName.replace(/\s[1-9]\d*$/, '');
  for (const stamp of stampIds) {
    next.nodes[stamp.bodyNodeId] = copyNode(
      stamp.bodyNodeId,
      stamp.bodyId,
      numberedBodyName(next, stem)
    );
  }
  next.featureOrder.push(featureId);
  next.bodyOrder.push(...bodyIds);
  attachToPart(
    next,
    featureNodeId,
    bodyNodeId,
    ...stampIds.map((stamp) => stamp.bodyNodeId)
  );
  next.version += 1;
  return { document: next, bodyId };
}

/** Mark newly authored offsets so an unrecorded rim requires a decision. */
export function authoredDirectEdit(input: DirectEditInput): DirectEditInput {
  const operation = input.operation;
  assertOffsetRimPolicy(operation, PROJECT_DOCUMENT_SCHEMA_VERSION);
  if (
    (operation.kind === 'offset-face' || operation.kind === 'offset-faces') &&
    operation.ambiguousRim === undefined
  ) {
    return { ...input, operation: { ...operation, ambiguousRim: 'refuse' } };
  }
  return input;
}

/**
 * Append an in-place exact-topology edit. Like a transform, this keeps the
 * target BodyId stable while preserving the imported STEP source earlier in
 * history for deterministic rebuild, undo, and collaboration replay.
 */
export function directEditBody(
  document: ProjectDocument,
  input: DirectEditInput,
  source: 'author' | 'replay' = 'author'
): { document: ProjectDocument; bodyId: BodyId } {
  const next = cloneDocument(document);
  const { featureId, featureNodeId } =
    suppliedIds(input.ids) ?? createFeatureOnlyIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    featureKind: 'direct-edit',
    data: {
      featureKind: 'direct-edit',
      targetBodyId: input.targetBodyId,
      operation:
        source === 'replay'
          ? input.operation
          : authoredDirectEdit(input).operation
    }
  };

  next.featureOrder.push(featureId);
  attachToPart(next, featureNodeId);
  next.version += 1;
  return { document: next, bodyId: input.targetBodyId };
}

function addBodyResultFeature(
  document: ProjectDocument,
  name: string,
  featureKind:
    | 'fillet'
    | 'chamfer'
    | 'pattern'
    | 'mirror'
    | 'hole'
    | 'gear'
    | 'thread'
    | 'sheet-metal'
    | 'standard-part'
    | 'shell'
    | 'solid-offset'
    | 'rib'
    | 'wrap'
    | 'loft'
    | 'sweep'
    | 'helical-sweep'
    | 'draft'
    | 'thicken'
    | 'custom-feature',
  data: Extract<
    FeatureData,
    {
      featureKind:
        | 'fillet'
        | 'chamfer'
        | 'pattern'
        | 'mirror'
        | 'hole'
        | 'gear'
        | 'thread'
        | 'sheet-metal'
        | 'standard-part'
        | 'shell'
        | 'solid-offset'
        | 'rib'
        | 'wrap'
        | 'loft'
        | 'sweep'
        | 'helical-sweep'
        | 'draft'
        | 'thicken'
        | 'custom-feature';
    }
  >,
  ids?: BodyFeatureIds,
  bodyName?: string
): { document: ProjectDocument; bodyId: BodyId } {
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(ids) ?? createBodyFeatureIds();
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind,
    data
  };
  const sourceBodyId = 'targetBodyId' in data ? data.targetBodyId : undefined;
  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    // A mirror leaves its source in place, so the copy needs a name of its
    // own; every other kind replaces its source and keeps the source's name.
    // A body with no source (a loft, a sweep) takes the numbered name its
    // command carries, when it carries one.
    name:
      featureKind === 'mirror'
        ? `${derivedBodyName(document, sourceBodyId, name)} mirror`
        : derivedBodyName(document, sourceBodyId, bodyName ?? name),
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor(featureKind) }
  };
  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

/**
 * Splits one body by a plane into two: the feature's own `bodyId` is the
 * half on the side the plane normal points toward, `secondBodyId` the other.
 * Unlike every `addBodyResultFeature` kind this writes TWO body nodes, which
 * is why it is its own function rather than a wrapper.
 */
export function addSplitFeature(
  document: ProjectDocument,
  input: SplitInput
): { document: ProjectDocument; bodyId: BodyId; secondBodyId: BodyId } {
  validateModelingPlane(document, input.plane, null);
  for (const tool of input.tools ?? []) {
    validateModelingPlane(document, tool, null);
  }
  validateKeepOriginals({
    featureKind: 'split',
    keepOriginal: input.keepOriginal
  });
  const next = cloneDocument(document);
  const ids =
    suppliedIds(input.ids) ??
    createSplitFeatureIds(input.pieceSides?.length ?? 2);
  const { featureId, featureNodeId, bodyId, bodyNodeId } = ids;
  // M11 (schema v170): a Split by several tools lists every piece it cuts.
  const several = input.tools !== undefined || input.pieceSides !== undefined;
  const pieceBodies = [bodyId, ids.secondBodyId, ...(ids.moreBodyIds ?? [])];
  const pieces: SplitPiece[] | undefined = several
    ? (input.pieceSides ?? []).map((sides, index) => ({
        sides,
        bodyId: pieceBodies[index]!
      }))
    : undefined;
  if (several) {
    if ((input.pieceSides?.length ?? 0) !== pieceBodies.length) {
      throw new Error('A Split by several tools needs one body per piece.');
    }
    const problem = splitPiecesProblem({
      tools: input.tools,
      pieces,
      secondBodyId: ids.secondBodyId
    });
    if (problem) throw new Error(problem);
  }
  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'split',
    data: {
      featureKind: 'split',
      targetBodyId: input.targetBodyId,
      plane: deepClone(input.plane),
      secondBodyId: ids.secondBodyId,
      ...(input.keepOriginal === true ? { keepOriginal: true as const } : {}),
      ...(several
        ? { tools: deepClone(input.tools ?? []), pieces: pieces! }
        : {})
    }
  };
  const bodyNode = (
    id: EntityId,
    ownBodyId: BodyId,
    name: string
  ): BodyNode => ({
    id,
    kind: 'body',
    name,
    parentId: next.activePartId,
    revisionId: null,
    bodyId: ownBodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'brep',
    exportableStep: true,
    metadata: { color: featureColor('split') }
  });
  const sourceName = derivedBodyName(document, input.targetBodyId, input.name);
  if (several) {
    // M11 (schema v170): every piece is numbered in piece order, a name it
    // keeps through each rebuild.
    const nodeIds = [
      bodyNodeId,
      ids.secondBodyNodeId,
      ...(ids.moreBodyIds ?? []).map(splitPieceNodeId)
    ];
    pieceBodies.forEach((pieceBodyId, index) => {
      next.nodes[nodeIds[index]!] = bodyNode(
        nodeIds[index]!,
        pieceBodyId,
        splitPieceName(sourceName, index)
      );
    });
    next.featureOrder.push(featureId);
    next.bodyOrder.push(...pieceBodies);
    attachToPart(next, featureNodeId, ...nodeIds);
    next.version += 1;
    return { document: next, bodyId, secondBodyId: ids.secondBodyId };
  }
  // M11: a kept original is still on screen under its own name, so the
  // positive half is labelled as a half rather than borrowing it.
  next.nodes[bodyNodeId] = bodyNode(
    bodyNodeId,
    bodyId,
    input.keepOriginal === true ? `${sourceName} (front)` : sourceName
  );
  next.nodes[ids.secondBodyNodeId] = bodyNode(
    ids.secondBodyNodeId,
    ids.secondBodyId,
    `${sourceName} (back)`
  );
  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId, ids.secondBodyId);
  attachToPart(next, featureNodeId, bodyNodeId, ids.secondBodyNodeId);
  next.version += 1;
  return { document: next, bodyId, secondBodyId: ids.secondBodyId };
}

/** M11 (schema v170): the name of a Split's piece `index` (from 0). */
export function splitPieceName(sourceName: string, index: number): string {
  return `${sourceName} (piece ${index + 1})`;
}

/** Drills a hole feature; the target body is consumed by its drilled result. */
export function holeBody(
  document: ProjectDocument,
  input: HoleInput
): { document: ProjectDocument; bodyId: BodyId } {
  const { name, targetBodyId, ids: _ids, ...parameters } = input;
  // Schema v64 sketch points are refused on a document that declares an
  // older schema: written there, the document would no longer open.
  assertHoleContentSchema(parameters, document.schemaVersion);
  validateHolePoints(document, parameters.points, null);
  validateHoleStandard(parameters.standard, parameters.tapped);
  return addBodyResultFeature(
    document,
    name,
    'hole',
    deepClone({
      featureKind: 'hole',
      targetBodyId,
      ...parameters,
      // M01 (schema v65): a standard hole stores its table's diameter, so
      // clearing the standard later keeps the bore it was drilled to.
      ...(parameters.standard
        ? {
            diameter: holeStandardDiameter(parameters.standard, document.units)
          }
        : {})
    }),
    suppliedIds(input.ids)
  );
}

/**
 * Adds an M14 gear: a new gear body, or teeth cut into `targetBodyId`'s
 * cylindrical face, which consumes that body.
 */
export function gearBody(
  document: ProjectDocument,
  input: GearInput
): { document: ProjectDocument; bodyId: BodyId } {
  const { name, ids, bodyName, ...parameters } = input;
  // M14: a gear, or a later gear kind, only in a schema that holds it.
  assertGearContentSchema(parameters, document.schemaVersion, true);
  assertGearTeethSpanSchema(
    parameters,
    document.schemaVersion,
    parameters.targetBodyId !== undefined
  );
  return addBodyResultFeature(
    document,
    name,
    'gear',
    deepClone({ featureKind: 'gear', ...parameters }),
    ids,
    bodyName
  );
}

/**
 * Schema v53: adds a screw thread on `targetBodyId`'s cylindrical face, which
 * consumes that body.
 */
export function threadBody(
  document: ProjectDocument,
  input: ThreadInput
): { document: ProjectDocument; bodyId: BodyId } {
  const { name, ids, ...parameters } = input;
  // Schema v57 runouts and pipe threads are refused on a document that
  // declares an older schema, as v56 couplings are: written there, the
  // document would no longer open. So is the thread itself below v53.
  assertThreadSchema(document.schemaVersion);
  assertThreadContentSchema(parameters, document.schemaVersion);
  return addBodyResultFeature(
    document,
    name,
    'thread',
    deepClone({ featureKind: 'thread', ...parameters }),
    ids
  );
}

/**
 * Adds an M16 sheet-metal part: one new body, the blank's sketch cells
 * `thickness` thick, folded by every bend in `bends`. No body is consumed.
 */
export function sheetMetalBody(
  document: ProjectDocument,
  input: SheetMetalInput
): { document: ProjectDocument; bodyId: BodyId } {
  const { name, ids, bodyName, ...parameters } = input;
  // Written to a document that declares an older schema, the feature would
  // be dropped by the readers that schema admits.
  assertSheetMetalSchema(document.schemaVersion);
  assertFeatureProfileProvenance(parameters, document);
  return addBodyResultFeature(
    document,
    name,
    'sheet-metal',
    deepClone({ featureKind: 'sheet-metal', ...parameters }),
    ids,
    bodyName
  );
}

/**
 * Adds an M17 standard part: one new body generated from its standard's
 * table at `origin` along `axis`. No body is consumed.
 */
export function standardPartBody(
  document: ProjectDocument,
  input: StandardPartInput
): { document: ProjectDocument; bodyId: BodyId } {
  const { name, ids, bodyName, ...parameters } = input;
  // Written to a document that declares an older schema, the feature would
  // be dropped by the readers that schema admits.
  assertStandardPartSchema(document.schemaVersion, parameters);
  const problem = standardPartProblem(parameters);
  if (problem) throw new Error(problem);
  return addBodyResultFeature(
    document,
    name,
    'standard-part',
    deepClone({ featureKind: 'standard-part', ...parameters }),
    ids,
    bodyName
  );
}

/** Adds an independent mirrored copy; the source body is not consumed. */
export function mirrorBody(
  document: ProjectDocument,
  input: MirrorInput
): { document: ProjectDocument; bodyId: BodyId } {
  validateModelingPlane(document, input.plane, null);
  return addBodyResultFeature(
    document,
    input.name,
    'mirror',
    {
      featureKind: 'mirror',
      targetBodyId: input.targetBodyId,
      plane: deepClone(input.plane)
    },
    suppliedIds(input.ids)
  );
}

export function shellBody(
  document: ProjectDocument,
  input: ShellInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'shell',
    {
      featureKind: 'shell',
      targetBodyId: input.targetBodyId,
      openingFaceHashes: [...new Set(input.openingFaceHashes)],
      ...(input.openingFaceReferences
        ? { openingFaceReferences: deepClone(input.openingFaceReferences) }
        : {}),
      thickness: input.thickness
    },
    suppliedIds(input.ids)
  );
}

/** Adds an M06 rib (schema v106); it replaces the body it braces. */
export function ribBody(
  document: ProjectDocument,
  input: RibInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertRibSchema(document.schemaVersion);
  if (input.profile.entityIds.length === 0) {
    throw new Error('A rib needs a profile of at least one sketch curve.');
  }
  return addBodyResultFeature(
    document,
    input.name,
    'rib',
    {
      featureKind: 'rib',
      targetBodyId: input.targetBodyId,
      profile: deepClone(input.profile),
      thickness: input.thickness,
      thicknessSide: input.thicknessSide,
      direction: input.direction,
      ...(input.flip ? { flip: true } : {})
    },
    suppliedIds(input.ids)
  );
}

/** Adds an M12 wrap (schema v111); it replaces the body it is wrapped on. */
export function wrapBody(
  document: ProjectDocument,
  input: WrapInput
): { document: ProjectDocument; bodyId: BodyId } {
  assertWrapSchema(document.schemaVersion);
  if (input.profiles.length === 0) {
    throw new Error('A wrap needs at least one sketch region.');
  }
  return addBodyResultFeature(
    document,
    input.name,
    'wrap',
    {
      featureKind: 'wrap',
      targetBodyId: input.targetBodyId,
      faceReference: deepClone(input.faceReference),
      sketchId: input.sketchId,
      profiles: deepClone(input.profiles),
      depth: input.depth,
      mode: input.mode,
      ...(input.rotationDeg === undefined
        ? {}
        : { rotationDeg: input.rotationDeg }),
      ...(input.axialOffset === undefined
        ? {}
        : { axialOffset: input.axialOffset })
    },
    suppliedIds(input.ids)
  );
}

export function offsetSolidBody(
  document: ProjectDocument,
  input: SolidOffsetInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'solid-offset',
    {
      featureKind: 'solid-offset',
      targetBodyId: input.targetBodyId,
      distance: input.distance
    },
    suppliedIds(input.ids)
  );
}

export function draftBody(
  document: ProjectDocument,
  input: DraftInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'draft',
    {
      featureKind: 'draft',
      targetBodyId: input.targetBodyId,
      faceHashes: [...new Set(input.faceHashes)],
      ...(input.faceReferences
        ? { faceReferences: deepClone(input.faceReferences) }
        : {}),
      pullDirection: deepClone(input.pullDirection),
      neutralPoint: deepClone(input.neutralPoint),
      angleDeg: input.angleDeg
    },
    suppliedIds(input.ids)
  );
}

export function thickenFace(
  document: ProjectDocument,
  input: ThickenInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'thicken',
    {
      featureKind: 'thicken',
      targetBodyId: input.targetBodyId,
      faceHash: input.faceHash,
      ...(input.faceReference
        ? { faceReference: deepClone(input.faceReference) }
        : {}),
      thickness: input.thickness
    },
    suppliedIds(input.ids)
  );
}

/** L15: a custom feature on one body (see `customFeatureBody`). */
export interface CustomFeatureInput {
  name: string;
  targetBodyId: BodyId;
  script: CustomFeatureScript;
  inputs: Record<string, ParamValue>;
  ids?: BodyFeatureIds;
}

/**
 * L15: adds a custom feature that runs `script` on the target body and
 * replaces it, like an edge modifier. The script is embedded as given; the
 * command system checks its pin and inputs before this runs.
 */
export function customFeatureBody(
  document: ProjectDocument,
  input: CustomFeatureInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'custom-feature',
    {
      featureKind: 'custom-feature',
      targetBodyId: input.targetBodyId,
      script: deepClone(input.script),
      inputs: { ...input.inputs }
    },
    suppliedIds(input.ids)
  );
}

export function filletEdges(
  document: ProjectDocument,
  input: EdgeModifierInput
): { document: ProjectDocument; bodyId: BodyId } {
  const edgeHashes = [...new Set(input.edgeHashes)];
  if (input.radiusStations !== undefined) {
    const problem = filletRadiusStationsProblem({ ...input, edgeHashes });
    if (problem) throw new Error(problem);
    assertMinimumProjectSchema(
      document.schemaVersion,
      152,
      'Fillet radius stations'
    );
  }
  // Edge runs alone mean nothing; refused rather than dropped (review).
  if (input.vertexRadii === undefined && input.edgeRuns !== undefined) {
    const problem = filletVertexRadiiProblem({ ...input, edgeHashes });
    if (problem) throw new Error(problem);
  }
  if (input.vertexRadii !== undefined) {
    if (edgeHashes.length !== input.edgeHashes.length)
      throw new Error(
        'Per-vertex fillet radii name edges by position; the selection must not repeat an edge.'
      );
    const problem = filletVertexRadiiProblem({ ...input, edgeHashes });
    if (problem) throw new Error(problem);
    assertMinimumProjectSchema(
      document.schemaVersion,
      151,
      'Per-vertex fillet radii'
    );
  }
  return addBodyResultFeature(
    document,
    input.name,
    'fillet',
    {
      featureKind: 'fillet',
      targetBodyId: input.targetBodyId,
      edgeHashes: [...new Set(input.edgeHashes)],
      ...(input.edgeReferences
        ? { edgeReferences: deepClone(input.edgeReferences) }
        : {}),
      radius: input.size,
      ...(input.endRadius !== undefined
        ? {
            endRadius: input.endRadius,
            ...(input.radiusLaw !== undefined
              ? { radiusLaw: input.radiusLaw }
              : {}),
            ...(input.vertexRadii !== undefined
              ? { vertexRadii: deepClone(input.vertexRadii) }
              : {}),
            ...(input.edgeRuns !== undefined
              ? { edgeRuns: [...input.edgeRuns] }
              : {}),
            ...(input.radiusStations !== undefined
              ? { radiusStations: deepClone(input.radiusStations) }
              : {})
          }
        : {})
    },
    suppliedIds(input.ids)
  );
}

export function chamferEdges(
  document: ProjectDocument,
  input: EdgeModifierInput
): { document: ProjectDocument; bodyId: BodyId } {
  return addBodyResultFeature(
    document,
    input.name,
    'chamfer',
    {
      featureKind: 'chamfer',
      targetBodyId: input.targetBodyId,
      edgeHashes: [...new Set(input.edgeHashes)],
      ...(input.edgeReferences
        ? { edgeReferences: deepClone(input.edgeReferences) }
        : {}),
      distance: input.size,
      ...(input.angleDeg !== undefined ? { angleDeg: input.angleDeg } : {}),
      ...(input.distance2 !== undefined ? { distance2: input.distance2 } : {})
    },
    suppliedIds(input.ids)
  );
}

export function patternBody(
  document: ProjectDocument,
  input: PatternInput
): { document: ProjectDocument; bodyId: BodyId } {
  // Schema v62 fields are refused on a document that declares an older
  // schema, as thread runouts are: written there, it would no longer open.
  assertPatternContentSchema(input, document.schemaVersion);
  validatePatternDefinition(document, input, null);
  return addBodyResultFeature(
    document,
    input.name,
    'pattern',
    {
      featureKind: 'pattern',
      targetBodyId: input.targetBodyId,
      patternKind: input.patternKind,
      count: input.count,
      axis: input.axis,
      spacing: input.spacing ?? 10,
      angleDeg: input.angleDeg ?? 360,
      ...(input.direction ? { direction: input.direction } : {}),
      ...(input.axis2 ? { axis2: input.axis2 } : {}),
      ...(input.spacing2 !== undefined ? { spacing2: input.spacing2 } : {}),
      ...(input.count2 !== undefined ? { count2: input.count2 } : {}),
      ...(input.axisRef ? { axisRef: datumAxisRefOnly(input.axisRef) } : {}),
      ...(input.sourceFeatureIds
        ? { sourceFeatureIds: [...input.sourceFeatureIds] }
        : {}),
      ...(input.skippedInstances
        ? { skippedInstances: [...input.skippedInstances] }
        : {}),
      ...(input.points
        ? {
            points: {
              sketchId: input.points.sketchId,
              pointIds: [...input.points.pointIds],
              referencePointId: input.points.referencePointId
            }
          }
        : {}),
      ...(input.path ? { path: patternPathOnly(input.path) } : {}),
      ...(input.mirrorPlane
        ? { mirrorPlane: deepClone(input.mirrorPlane) }
        : {}),
      ...(input.spacingMode ? { spacingMode: input.spacingMode } : {}),
      ...(input.orientation ? { orientation: input.orientation } : {}),
      ...(input.axis3 ? { axis3: input.axis3 } : {}),
      ...(input.spacing3 !== undefined ? { spacing3: input.spacing3 } : {}),
      ...(input.count3 !== undefined ? { count3: input.count3 } : {}),
      ...(input.spacingMode3 ? { spacingMode3: input.spacingMode3 } : {})
    },
    suppliedIds(input.ids)
  );
}

/** A pattern path as stored: its own fields, the optional ones when set. */
function patternPathOnly(path: PatternPath): PatternPath {
  return {
    sketchId: path.sketchId,
    entityIds: [...path.entityIds],
    ...(path.reversed ? { reversed: true } : {}),
    ...(path.orientation ? { orientation: path.orientation } : {})
  };
}

/**
 * M02 (schema v112): a path pattern's sketch is an earlier one, and each of
 * its curves is a line or arc of that sketch. Whether they join in one
 * chain long enough for the copies is the build's to read, at the
 * pattern's history position.
 */
function validatePatternPath(
  document: ProjectDocument,
  path: PatternPath,
  ownFeatureId: FeatureId | null
): void {
  const sketch = findSketch(document, path.sketchId);
  if (!sketch) {
    throw new Error('The sketch this pattern runs along is no longer there.');
  }
  requireEarlierSketch(document, sketch, ownFeatureId, 'run along');
  for (const entityId of path.entityIds) {
    const node = ownEntry(document.nodes, entityId);
    if (
      !(sketch.objectIds as readonly string[]).includes(entityId) ||
      node?.kind !== 'sketch-object' ||
      (node.data.objectKind !== 'line' && node.data.objectKind !== 'arc')
    ) {
      throw new Error(
        `A curve this pattern runs along is no longer a line or arc of ${sketch.name}.`
      );
    }
  }
}

/** A pattern reads only a sketch made before it in History. */
function requireEarlierSketch(
  document: ProjectDocument,
  sketch: SketchNode,
  ownFeatureId: FeatureId | null,
  verb: string
): void {
  const sketchFeature = listFeaturesInOrder(document).find(
    (feature) =>
      feature.data.featureKind === 'sketch' &&
      feature.data.sketchId === sketch.sketchId
  );
  const ownIndex =
    ownFeatureId === null
      ? document.featureOrder.length
      : document.featureOrder.indexOf(ownFeatureId);
  if (
    !sketchFeature ||
    document.featureOrder.indexOf(sketchFeature.featureId) >= ownIndex
  ) {
    throw new Error(
      `${sketch.name} comes later in History; a pattern can only ${verb} an earlier sketch.`
    );
  }
}

/**
 * M02 (schema v63): a points pattern's sketch is an earlier one, and each of
 * its points is a point entity of that sketch. Where the points stand is the
 * build's to read, at the pattern's history position.
 */
function validatePatternPoints(
  document: ProjectDocument,
  points: PatternPoints,
  ownFeatureId: FeatureId | null
): void {
  const sketch = findSketch(document, points.sketchId);
  if (!sketch) {
    throw new Error('The sketch this pattern stands on is no longer there.');
  }
  requireEarlierSketch(document, sketch, ownFeatureId, 'stand on');
  for (const pointId of points.pointIds) {
    const node = ownEntry(document.nodes, pointId);
    if (
      !(sketch.objectIds as readonly string[]).includes(pointId) ||
      node?.kind !== 'sketch-object' ||
      node.data.objectKind !== 'point'
    ) {
      throw new Error(
        `A point this pattern stands on is no longer a point of ${sketch.name}.`
      );
    }
  }
}

/**
 * M01 (schema v64): a hole's sketch points are point entities of an earlier
 * sketch, at the hole's history position (`ownFeatureId`, or the end for a
 * new hole). Where they stand, and whether they meet the entry face, is the
 * build's to read.
 */
export function validateHolePoints(
  document: ProjectDocument,
  points: HolePoints | undefined,
  ownFeatureId: FeatureId | null
): void {
  if (points === undefined) return;
  const problem = holePointsProblem(points);
  if (problem) throw new Error(problem);
  const sketch = findSketch(document, points.sketchId);
  if (!sketch) {
    throw new Error('The sketch this hole is drilled at is no longer there.');
  }
  const sketchFeature = listFeaturesInOrder(document).find(
    (feature) =>
      feature.data.featureKind === 'sketch' &&
      feature.data.sketchId === points.sketchId
  );
  const ownIndex =
    ownFeatureId === null
      ? document.featureOrder.length
      : document.featureOrder.indexOf(ownFeatureId);
  if (
    !sketchFeature ||
    document.featureOrder.indexOf(sketchFeature.featureId) >= ownIndex
  ) {
    throw new Error(
      `${sketch.name} comes later in History; a hole can only be drilled at an earlier sketch's points.`
    );
  }
  for (const pointId of points.pointIds) {
    const node = ownEntry(document.nodes, pointId);
    if (
      !(sketch.objectIds as readonly string[]).includes(pointId) ||
      node?.kind !== 'sketch-object' ||
      node.data.objectKind !== 'point'
    ) {
      throw new Error(
        `A point this hole is drilled at is no longer a point of ${sketch.name}.`
      );
    }
  }
}

/**
 * M01: a hole's standard names a size its table has (schema v65), and only a
 * standard tap drill is tapped (schema v66).
 */
export function validateHoleStandard(
  standard: HoleStandard | undefined,
  tapped?: HoleTapped
): void {
  const problem =
    holeStandardProblem(standard) ?? holeTappedProblem({ standard, tapped });
  if (problem) throw new Error(problem);
}

/**
 * M02 (schema v62) structural checks on a pattern's repeated features and
 * skipped copies, at its history position (`ownFeatureId`, or the end for a
 * new pattern). Whether each feature lies on the target's body chain, and
 * whether a skipped copy is one the counts reach, need the build and are
 * refused there by name.
 */
export function validatePatternDefinition(
  document: ProjectDocument,
  data: Pick<
    PatternInput,
    | 'patternKind'
    | 'sourceFeatureIds'
    | 'skippedInstances'
    | 'points'
    | 'path'
    | 'mirrorPlane'
    | 'spacingMode'
    | 'orientation'
    | 'axis'
    | 'axis2'
    | 'direction'
    | 'axis3'
    | 'count3'
    | 'spacing3'
    | 'spacingMode3'
  >,
  ownFeatureId: FeatureId | null
): void {
  const skipProblem = skippedInstancesProblem(
    data.patternKind,
    data.skippedInstances
  );
  if (skipProblem) throw new Error(skipProblem);
  const pointsProblem = patternPointsProblem(data);
  if (pointsProblem) throw new Error(pointsProblem);
  if (data.points) validatePatternPoints(document, data.points, ownFeatureId);
  const pathProblem = patternPathProblem(data);
  if (pathProblem) throw new Error(pathProblem);
  if (data.path) validatePatternPath(document, data.path, ownFeatureId);
  const spacingModeProblem = patternSpacingModeProblem(data);
  if (spacingModeProblem) throw new Error(spacingModeProblem);
  // M02 (schema v163).
  const orientationProblem = patternOrientationProblem(data);
  if (orientationProblem) throw new Error(orientationProblem);
  const thirdAxisProblem = patternThirdAxisProblem(data);
  if (thirdAxisProblem) throw new Error(thirdAxisProblem);
  const mirrorProblem = patternMirrorProblem(data);
  if (mirrorProblem) throw new Error(mirrorProblem);
  if (data.mirrorPlane) {
    validateModelingPlane(document, data.mirrorPlane, ownFeatureId);
  }
  const sources = data.sourceFeatureIds;
  if (sources === undefined) return;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new Error('A feature pattern repeats at least one feature.');
  }
  if (new Set(sources).size !== sources.length) {
    throw new Error('A feature pattern names each feature it repeats once.');
  }
  const ownIndex =
    ownFeatureId === null
      ? document.featureOrder.length
      : document.featureOrder.indexOf(ownFeatureId);
  for (const featureId of sources) {
    const source = findFeature(document, featureId);
    if (!source || featureId === ownFeatureId) {
      throw new Error(
        'A feature this pattern repeats is no longer in History.'
      );
    }
    const problem = patternSourceProblem(source.data, source.name);
    if (problem) throw new Error(problem);
    if (document.featureOrder.indexOf(featureId) >= ownIndex) {
      throw new Error(
        `${source.name} comes later in History; a pattern can only repeat an earlier feature.`
      );
    }
  }
}

export function importMeshBody(
  document: ProjectDocument,
  input: ImportedMeshInput
): { document: ProjectDocument; bodyId: BodyId } {
  const embedded = input.vertices !== undefined && input.indices !== undefined;
  if (
    embedded === (input.meshPayloadRef !== undefined) ||
    (!embedded && (input.vertices ?? input.indices) !== undefined)
  ) {
    throw new Error(
      'A mesh import needs exactly one of vertices+indices and meshPayloadRef.'
    );
  }
  // I03 (v153): an import may state its payload's units, but only on a
  // document that declares them, and only beside a payload reference. Both
  // checks run before anything is built, so a refused import leaves neither
  // a node nor a command log entry behind.
  assertImportedMeshContentSchema(input, document.schemaVersion);
  const payloadUnitsProblem = importedMeshPayloadUnitsProblem(input);
  if (payloadUnitsProblem) throw new Error(payloadUnitsProblem);
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'imported-mesh',
    data: {
      featureKind: 'imported-mesh',
      artifactId: toArtifactId(input.artifactId),
      sourceName: input.sourceName,
      triangleCount: input.triangleCount,
      ...(input.meshPayloadRef
        ? { meshPayloadRef: { ...input.meshPayloadRef } }
        : { vertices: input.vertices!, indices: input.indices! }),
      ...(input.assumedUnits ? { assumedUnits: input.assumedUnits } : {}),
      ...(input.payloadUnits ? { payloadUnits: input.payloadUnits } : {})
    }
  };

  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'mesh-reference',
    representationSource: 'mesh-import',
    exportableStep: true,
    metadata: { color: featureColor('imported-mesh') }
  };

  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

export function importStepBody(
  document: ProjectDocument,
  input: ImportedStepInput
): { document: ProjectDocument; bodyId: BodyId } {
  if ((input.stepText === undefined) === (input.stepSourceRef === undefined)) {
    throw new Error(
      'A STEP import needs exactly one of stepText and stepSourceRef.'
    );
  }
  const next = cloneDocument(document);
  const { featureId, featureNodeId, bodyId, bodyNodeId } =
    suppliedIds(input.ids) ?? createBodyFeatureIds();

  next.nodes[featureNodeId] = {
    id: featureNodeId,
    kind: 'feature',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    featureId,
    bodyId,
    featureKind: 'imported-step',
    ...(input.structureFallback
      ? {
          metadata: {
            [STEP_STRUCTURE_REFUSAL_KEY]: input.structureFallback.reason,
            [STEP_STRUCTURE_IMPORT_ID_KEY]: input.structureFallback.importId
          }
        }
      : {}),
    data: {
      featureKind: 'imported-step',
      artifactId: toArtifactId(input.artifactId),
      sourceName: input.sourceName,
      ...(input.stepText !== undefined
        ? { stepText: input.stepText }
        : { stepSourceRef: input.stepSourceRef }),
      ...(input.solidIndices !== undefined
        ? { solidIndices: [...input.solidIndices] }
        : {}),
      ...(input.stepReader ? { stepReader: input.stepReader } : {}),
      ...(input.planarEmboss
        ? { planarEmboss: deepClone(input.planarEmboss) }
        : {})
    }
  };

  next.nodes[bodyNodeId] = {
    id: bodyNodeId,
    kind: 'body',
    name: input.name,
    parentId: next.activePartId,
    revisionId: null,
    bodyId,
    featureId,
    bodyType: 'solid',
    representationSource: 'step-import',
    exportableStep: true,
    metadata: { color: featureColor('imported-step') }
  };

  next.featureOrder.push(featureId);
  next.bodyOrder.push(bodyId);
  attachToPart(next, featureNodeId, bodyNodeId);
  next.version += 1;
  return { document: next, bodyId };
}

/**
 * Atomically imports the exact STEP witness and its sanitized Shapr migration
 * evidence. Candidate operations stay non-operative until a later adapter can
 * prove units, operands, coordinate frames, and topology correspondence.
 */
export function importShaprGuided(
  document: ProjectDocument,
  input: ShaprGuidedImportInput
): { document: ProjectDocument; bodyId: BodyId; importId: ShaprImportId } {
  const stepIds = suppliedIds(input.step.ids);
  if (!stepIds) {
    throw new Error('A guided SHAPR import requires deterministic STEP ids.');
  }
  const importId =
    suppliedIds({ importId: input.importId }).importId ??
    toShaprImportId(createId('shapr'));
  if (document.shaprImports[importId]) {
    throw new Error(`SHAPR import ${importId} already exists.`);
  }
  const imported = importStepBody(document, input.step);
  imported.document.shaprImports[importId] = {
    ...deepClone(input.migration),
    importId,
    exactGeometry: {
      featureId: stepIds.featureId,
      bodyId: stepIds.bodyId,
      stepChecksumSha256: input.migration.companionStepChecksumSha256,
      validation: 'exact-kernel-preflight'
    }
  };
  imported.document.shaprImportOrder.push(importId);
  return { document: imported.document, bodyId: imported.bodyId, importId };
}

// ---------------------------------------------------------------------------
// Parameters.
// ---------------------------------------------------------------------------

export const PARAMETER_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function isValidParameterName(name: string): boolean {
  return (
    PARAMETER_NAME_PATTERN.test(name) &&
    !RESERVED_IDENTIFIERS.has(name) &&
    // A parameter name is a key of the expression scope.
    !isReservedRecordKey(name)
  );
}

export function listParameters(document: ProjectDocument): ParameterNode[] {
  const parameters = listNodesByKind(document, 'parameter');
  const byId = new Map(
    parameters.map((parameter) => [parameter.parameterId, parameter])
  );
  const ordered: ParameterNode[] = [];
  const seen = new Set<ParameterId>();
  for (const parameterId of document.parameterOrder) {
    const parameter = byId.get(parameterId);
    if (parameter && !seen.has(parameterId)) {
      ordered.push(parameter);
      seen.add(parameterId);
    }
  }
  for (const parameter of parameters) {
    if (!seen.has(parameter.parameterId)) {
      ordered.push(parameter);
    }
  }
  return ordered;
}

export function setParameter(
  document: ProjectDocument,
  input: ParameterSetInput
): ProjectDocument {
  return applyParameterSet(document, input, true);
}

/**
 * Replays a recorded `parameter.set` without the retype refusal
 * (`parameterQuantityRefusal`). A log written before a field became a typed
 * reader (I03 added a tapped hole's thread length and clearance and a sketch
 * pattern's spacing and step angle) may hold a retype that field now
 * refuses. Replay keeps the recorded edit; the build then refuses the
 * feature that reads it by name (`typedParameterMisuse`), as for any stored
 * mix-up. Authoring still refuses the retype through `setParameter`.
 */
export function setParameterForReplay(
  document: ProjectDocument,
  input: ParameterSetInput
): ProjectDocument {
  return applyParameterSet(document, input, false);
}

function applyParameterSet(
  document: ProjectDocument,
  input: ParameterSetInput,
  refuseRetypedReaders: boolean
): ProjectDocument {
  const name = input.name.trim();
  if (!isValidParameterName(name)) {
    throw new Error(
      `"${name}" is not a valid parameter name (letters, digits, underscore; must not be a built-in).`
    );
  }
  if (input.expression.trim().length === 0) {
    throw new Error('Parameter expression must not be empty.');
  }
  // A replayed or API payload is not type-checked: refuse a type this client
  // does not know before it is stored and the document can no longer load.
  if (
    input.quantity !== undefined &&
    input.quantity !== null &&
    !(KNOWN_PARAMETER_KINDS as readonly unknown[]).includes(input.quantity)
  ) {
    throw new Error(
      `Parameter "${name}" cannot take the unknown type ${JSON.stringify(input.quantity)}.`
    );
  }
  const next = cloneDocument(document);
  const parameters = listParameters(next);
  const existing = parameters.find((parameter) => parameter.name === name);
  if (existing) {
    if (input.addOnly) {
      throw new Error(
        `${name} already exists. Change it in the Parameters panel.`
      );
    }
    if (existing.toggle && !['0', '1'].includes(input.expression.trim())) {
      throw new Error('An on/off parameter must be 0 (off) or 1 (on).');
    }
    existing.expression = input.expression;
    if (
      input.quantity !== undefined &&
      (input.quantity ?? undefined) !== existing.quantity
    ) {
      const refusal = refuseRetypedReaders
        ? parameterQuantityRefusal(next, name, input.quantity)
        : null;
      if (refusal) throw new Error(refusal);
      if (input.quantity) existing.quantity = input.quantity;
      else delete existing.quantity;
    }
  } else {
    const { parameterId, parameterNodeId } =
      suppliedIds(input.ids) ?? createParameterIds();
    next.nodes[parameterNodeId] = {
      id: parameterNodeId,
      kind: 'parameter',
      name,
      parentId: next.rootNodeId,
      revisionId: null,
      parameterId,
      expression: input.expression,
      value: 0,
      ...(input.quantity ? { quantity: input.quantity } : {}),
      // Once the owner has curated Tweak, a newly-created parameter stays out
      // of that public surface until its own eye is explicitly enabled.
      ...(parameters.some((parameter) => parameter.exposed !== undefined)
        ? { exposed: false }
        : {})
    };
    next.parameterOrder.push(parameterId);
  }
  // A typed parameter's own expression must hold its quantity: a length
  // that evaluates to an angle is refused here rather than stored broken.
  const typed = listParameters(next).find((entry) => entry.name === name);
  if (typed?.quantity) {
    const mismatch = getParameterScope(next).errors.find((error) =>
      error.startsWith(`Parameter "${name}": Incompatible dimensions`)
    );
    if (mismatch) throw new Error(mismatch);
  }
  refreshParameterValues(next);
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += 1;
  return next;
}

/** Configure an on/off control separately from scalar edits: Tweak may turn
 * an existing switch, but only Build may create it or change its body binding. */
export function configureParameterToggle(
  document: ProjectDocument,
  input: ParameterToggleInput
): ProjectDocument {
  const name = input.name.trim();
  const existing = listParameters(document).find((p) => p.name === name);
  if (existing && !existing.toggle) {
    throw new Error(`A numeric parameter named "${name}" already exists.`);
  }
  const bodyIds = [...new Set(input.bodyIds)];
  for (const bodyId of bodyIds) {
    if (!findBodyNode(document, bodyId)) {
      throw new Error(`Body "${bodyId}" does not exist.`);
    }
    if (ownEntry(document.derived.bodyRepresentations, bodyId)?.consumed) {
      throw new Error(
        'Choose a separate result body, not a consumed source body.'
      );
    }
    const owner = listParameters(document).find(
      (p) => p.name !== name && p.toggle?.bodyIds.includes(bodyId)
    );
    if (owner)
      throw new Error(`This body is already controlled by "${owner.name}".`);
  }
  const next = existing
    ? cloneDocument(document)
    : setParameter(document, { name, expression: '1', ids: input.ids });
  listParameters(next).find((p) => p.name === name)!.toggle = { bodyIds };
  if (existing) next.version += 1;
  return next;
}

/** Canonical visibility, independent of the local eye/isolate view settings.
 * Invalid imported toggle values fail closed rather than exporting a body
 * whose switch does not have a defined state. */
export function getParameterHiddenBodyIds(
  document: ProjectDocument
): Set<BodyId> {
  const hidden = new Set<BodyId>();
  for (const parameter of listParameters(document)) {
    if (parameter.toggle && parameter.expression.trim() !== '1') {
      for (const bodyId of parameter.toggle.bodyIds) hidden.add(bodyId);
    }
  }
  // F06: a body the active configuration hides is hidden the same way.
  for (const bodyId of configurationHiddenBodyIds(document.configurations))
    hidden.add(bodyId);
  return hidden;
}

export function deleteParameter(
  document: ProjectDocument,
  input: ParameterDeleteInput
): ProjectDocument {
  const next = cloneDocument(document);
  const parameter = listParameters(next).find(
    (entry) => entry.name === input.name
  );
  if (!parameter) {
    throw new Error(`Parameter "${input.name}" not found.`);
  }
  delete next.nodes[parameter.id];
  next.parameterOrder = next.parameterOrder.filter(
    (id) => id !== parameter.parameterId
  );
  refreshParameterValues(next);
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += 1;
  return next;
}

/**
 * Renames a parameter and rewrites every stored expression that reads it, in
 * one step, so no reader is ever stranded on the old name.
 *
 * Only authored expression fields are rewritten. Literal text, enums, ids
 * and topology witnesses never become readers just because they happen to
 * match a parameter name. A typo in another identifier does not prevent a
 * known expression field from retaining its reference through the rename.
 */
export function renameParameter(
  document: ProjectDocument,
  input: ParameterRenameInput
): ProjectDocument {
  const newName = input.newName.trim();
  if (!isValidParameterName(newName)) {
    throw new Error(
      `"${newName}" is not a valid parameter name (letters, digits, underscore; must not be a built-in).`
    );
  }
  const next = cloneDocument(document);
  const parameter = listParameters(next).find(
    (entry) => entry.name === input.name
  );
  if (!parameter) {
    throw new Error(`Parameter "${input.name}" not found.`);
  }
  if (newName !== input.name) {
    const collision = listParameters(next).find(
      (entry) => entry.name === newName
    );
    if (collision) {
      throw new Error(`A parameter named "${newName}" already exists.`);
    }
  }
  const rewrite = (candidate: string): string =>
    expressionIdentifiers(candidate).includes(input.name)
      ? renameIdentifierInExpression(candidate, input.name, newName)
      : candidate;
  for (const node of Object.values(next.nodes)) {
    if (node.kind !== 'parameter' || node.name !== input.name) {
      rewriteNodeExpressions(node, rewrite);
    }
  }
  // L09: the document's print clearance is an expression too.
  if (typeof next.printClearance === 'string') {
    next.printClearance = rewrite(next.printClearance);
  }
  parameter.name = newName;
  refreshParameterValues(next);
  assertSketchBoundaryTopologyPreserved(document, next);
  next.version += 1;
  return next;
}

/**
 * Chooses whether a parameter is offered in Tweak mode and through a share
 * link. Deliberately its own command rather than a field on `setParameter`:
 * Tweak mode admits `parameter.set` so a visitor can turn the published
 * knobs, and folding curation into that command would let the same visitor
 * publish knobs the owner never offered.
 */
export function setParameterExposed(
  document: ProjectDocument,
  input: ParameterExposeInput
): ProjectDocument {
  const next = cloneDocument(document);
  const parameters = listParameters(next);
  const parameter = parameters.find(
    (candidate) => candidate.name === input.name
  );
  if (!parameter) {
    throw new Error(`Parameter "${input.name}" does not exist.`);
  }

  // Legacy and never-curated documents omit this field. Materialize their
  // current effective state before changing one row so toggling an eye never
  // changes the exposure of its neighbours as a side effect.
  if (parameters.some((candidate) => candidate.exposed === undefined)) {
    const currentlyExposed = new Set(
      listExposedParameters(next).map((candidate) => candidate.parameterId)
    );
    for (const candidate of parameters) {
      candidate.exposed = currentlyExposed.has(candidate.parameterId);
    }
  }
  parameter.exposed = input.exposed;
  next.version += 1;
  return next;
}

/**
 * Sets the gloss shown beside a parameter in Tweak mode and share links.
 *
 * Its own command for the same reason curation is: Tweak admits
 * `parameter.set` so a visitor can turn the published knobs, and a visitor
 * must not be able to rewrite what the owner said those knobs mean. Blank
 * clears it rather than storing an empty string, so "no description" has one
 * representation.
 */
export function setParameterDescription(
  document: ProjectDocument,
  input: ParameterDescribeInput
): ProjectDocument {
  const next = cloneDocument(document);
  const parameter = listParameters(next).find(
    (candidate) => candidate.name === input.name
  );
  if (!parameter) {
    throw new Error(`Parameter "${input.name}" does not exist.`);
  }
  const description = input.description.trim();
  if (description.length > 0) {
    parameter.description = description;
  } else {
    delete parameter.description;
  }
  next.version += 1;
  return next;
}

/**
 * The parameters a Tweak-mode workspace offers, in `parameterOrder`.
 *
 * An uncurated document offers every parameter for backwards compatibility.
 * Explicit `true` values are an older curated allow-list. A false-only legacy
 * state came from the previously inert eye toggle, so it hides those rows and
 * keeps still-absent neighbours visible. The next curation command normalizes
 * every row to an explicit boolean.
 */
export function listExposedParameters(
  document: ProjectDocument
): ParameterNode[] {
  const parameters = listParameters(document);
  const exposed = parameters.filter((parameter) => parameter.exposed === true);
  if (exposed.length > 0) return exposed;
  if (parameters.some((parameter) => parameter.exposed === false)) {
    return parameters.filter((parameter) => parameter.exposed !== false);
  }
  return parameters;
}

export interface ParameterScopeResult {
  /** Successfully evaluated parameter values by name. */
  scope: Record<string, number>;
  /** Human-readable evaluation failures, one per broken parameter. */
  errors: string[];
}

/**
 * Evaluates one parameter's expression against `scope`, checking a typed
 * parameter (F05) against its own quantity: a length parameter may not
 * evaluate to an angle or an area, a number may not carry units. A unitless
 * parameter evaluates exactly as before v21.
 */
function evaluateParameter(
  parameter: ParameterNode,
  scope: Record<string, number>,
  documentUnits: UnitSystem
): number {
  if (!parameter.quantity) {
    return evaluateExpression(parameter.expression, scope, { documentUnits });
  }
  const result = parseExpressionQuantity(
    parameter.expression,
    scope,
    documentUnits
  );
  if (!Number.isFinite(result.value)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }
  requireFieldDimension(result, parameter.quantity);
  return result.value;
}

/**
 * The reference cycles among the still-unresolved parameters, found in one
 * iterative pass (Tarjan's strongly connected components), so a long chain of
 * broken parameters costs linear time and no recursion depth. Each parameter
 * on a cycle maps to a path that names it (`a → b → a`); a large component is
 * named by its members rather than walked parameter by parameter.
 */
function parameterCycles(
  pending: ReadonlyMap<string, ParameterNode>
): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  for (const [name, parameter] of pending) {
    edges.set(
      name,
      expressionIdentifiers(parameter.expression).filter((next) =>
        pending.has(next)
      )
    );
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;
  for (const root of edges.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ node: string; next: number }> = [
      { node: root, next: 0 }
    ];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const out = edges.get(frame.node)!;
      if (frame.next < out.length) {
        const next = out[frame.next]!;
        frame.next += 1;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter += 1;
          stack.push(next);
          onStack.add(next);
          work.push({ node: next, next: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(next)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) {
        low.set(
          parent.node,
          Math.min(low.get(parent.node)!, low.get(frame.node)!)
        );
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.node);
        components.push(component);
      }
    }
  }
  const cycles = new Map<string, string[]>();
  for (const component of components) {
    const members = new Set(component);
    const selfLoop =
      component.length === 1 &&
      edges.get(component[0]!)!.includes(component[0]!);
    if (component.length === 1 && !selfLoop) continue;
    for (const name of component) {
      cycles.set(
        name,
        component.length <= 32
          ? shortestCycle(name, edges, members)
          : [name, '…', name]
      );
    }
  }
  return cycles;
}

/** The shortest path from `name` back to itself inside one small component. */
function shortestCycle(
  name: string,
  edges: ReadonlyMap<string, readonly string[]>,
  members: ReadonlySet<string>
): string[] {
  const previous = new Map<string, string>();
  const queue = [name];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    for (const next of edges.get(current) ?? []) {
      if (!members.has(next)) continue;
      if (next === name) {
        const path = [name];
        for (let step = current; step !== name; step = previous.get(step)!) {
          path.push(step);
        }
        return [name, ...path.slice(1).reverse(), name];
      }
      if (!previous.has(next) && next !== name) {
        previous.set(next, current);
        queue.push(next);
      }
    }
  }
  return [name, name];
}

/**
 * Evaluates the whole parameter table. Parameters may reference each other in
 * any declaration order; evaluation follows the dependency order, so cycles
 * and unknown identifiers surface as per-parameter errors instead of crashes.
 * A cycle is named as one (`a → b → a`) rather than as the unknown
 * identifier it looks like from inside. The scope carries each typed
 * parameter's quantity (see {@link withParameterKinds}).
 */
export function getParameterScope(
  document: ProjectDocument
): ParameterScopeResult {
  const parameters = listParameters(document);
  const kinds: Record<string, ParameterKind> = {};
  for (const parameter of parameters) {
    if (parameter.quantity) kinds[parameter.name] = parameter.quantity;
  }
  const scope = withParameterKinds({}, kinds);
  const pending = new Map(
    parameters.map((parameter) => [parameter.name, parameter])
  );
  const errors: string[] = [];

  // Evaluate in dependency order (Kahn): each parameter once its reads are
  // done, so a long chain declared in reverse stays linear rather than one
  // resolution per pass. A failure, a cycle or anything downstream of one
  // stays pending and is reported below.
  const waiting = new Map<string, number>();
  const readers = new Map<string, string[]>();
  for (const [name, parameter] of pending) {
    const reads = new Set(
      expressionIdentifiers(parameter.expression).filter((read) =>
        pending.has(read)
      )
    );
    waiting.set(name, reads.size);
    for (const read of reads) {
      let list = readers.get(read);
      if (!list) readers.set(read, (list = []));
      list.push(name);
    }
  }
  const ready = [...pending.keys()].filter((name) => waiting.get(name) === 0);
  while (ready.length > 0) {
    const name = ready.pop()!;
    try {
      scope[name] = evaluateParameter(
        pending.get(name)!,
        scope,
        document.units
      );
      pending.delete(name);
    } catch {
      // Reported below; its readers then fail on the missing name.
    }
    for (const reader of readers.get(name) ?? []) {
      const left = waiting.get(reader)! - 1;
      waiting.set(reader, left);
      if (left === 0) ready.push(reader);
    }
  }

  const cycles = parameterCycles(pending);
  for (const [name, parameter] of pending) {
    const cycle = cycles.get(name);
    if (cycle) {
      errors.push(
        `Parameter "${name}": its expression refers back to itself (${cycle.join(' → ')}).`
      );
      continue;
    }
    try {
      evaluateParameter(parameter, scope, document.units);
    } catch (error) {
      errors.push(
        `Parameter "${name}": ${error instanceof Error ? error.message : 'evaluation failed.'}`
      );
    }
  }
  return { scope, errors };
}

/** Recomputes the cached `value` field of every parameter node. */
export function refreshParameterValues(document: ProjectDocument): void {
  const { scope } = getParameterScope(document);
  for (const parameter of listParameters(document)) {
    const value = ownEntry(scope, parameter.name);
    if (value !== undefined) {
      parameter.value = value;
    }
  }
}

/**
 * Resolves a parametric scalar to a number: literals pass through, strings
 * are evaluated against the parameter scope. Throws with a labelled message
 * on failure so the kernel can attribute errors to a feature input.
 * Length-suffixed quantities convert into `documentUnits`; a caller that
 * does not pass them refuses a length suffix rather than guessing a unit,
 * so every legacy call keeps its meaning and no call site can silently
 * read `5 mm` in an inch document as millimetres.
 */
export function resolveParamValue(
  value: ParamValue,
  scope: Record<string, number>,
  label?: string,
  documentUnits?: UnitSystem
): number {
  try {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error('value is not finite.');
      }
      return value;
    }
    return evaluateExpression(value, scope, { documentUnits });
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : 'evaluation failed.';
    throw new Error(label ? `${label}: ${reason}` : reason, { cause: error });
  }
}

/**
 * {@link resolveParamValue} held to a field's dimension: an expression
 * whose quantity the field cannot hold (`90 deg` for a unit-free ratio, a
 * length for an angle) is refused with a labelled message instead of being
 * read as its bare number.
 */
export function resolveDimensionedParam(
  value: ParamValue,
  scope: Record<string, number>,
  dimension: 'length' | 'angle' | 'number',
  label: string,
  documentUnits?: UnitSystem
): number {
  if (typeof value === 'string') {
    try {
      requireFieldDimension(
        parseExpressionQuantity(value, scope, documentUnits),
        dimension
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : 'evaluation failed.';
      throw new Error(`${label}: ${reason}`, { cause: error });
    }
  }
  return resolveParamValue(value, scope, label, documentUnits);
}

/** Normalizes raw form input: plain numerics become numbers, otherwise the expression string is kept. */
export function coerceParamValue(raw: string): ParamValue {
  const trimmed = raw.trim();
  const numeric = Number(trimmed);
  return trimmed.length > 0 && Number.isFinite(numeric) ? numeric : trimmed;
}

// ---------------------------------------------------------------------------
// Feature editing.
// ---------------------------------------------------------------------------

/**
 * Keys a data patch may write, per feature kind — exactly the fields of the
 * corresponding `FeatureData` variant. `featureKind` itself is handled (and
 * rejected on change) separately. Anything else is a payload bug: an
 * unrecognized key written here would persist in the document and replay
 * forever, so it is rejected instead.
 */
const FEATURE_DATA_KEYS: Record<FeatureKind, readonly string[]> = {
  primitive: ['primitiveKind', 'dimensions'],
  sketch: ['sketchId'],
  extrude: [
    'sketchId',
    'distance',
    'symmetric',
    'backDistance',
    'operation',
    'targetBodyId',
    'profile',
    'profiles',
    'endCondition',
    'throughAllSide',
    'toFace',
    'toSurface',
    'toFaceOffset',
    'startOffset',
    'startPlane',
    'draftAngleDeg',
    'backDraftAngleDeg'
  ],
  revolve: [
    'sketchId',
    'axis',
    'angleDeg',
    'axisRef',
    'profile',
    'axisCorners',
    'operation',
    'targetBodyId'
  ],
  loft: [
    'sections',
    'mode',
    'endPoint',
    'connections',
    'guides',
    'operation',
    'targetBodyId'
  ],
  sweep: [
    'operation',
    'targetBodyId',
    'profile',
    'path',
    'mode',
    'guide',
    'construction',
    'twistDeg',
    'endScale',
    'orientation',
    'cornerRadius',
    'profilePosition',
    'pathOrder'
  ],
  'helical-sweep': [
    'profile',
    'axisOrigin',
    'axisDirection',
    'radius',
    'pitch',
    'turns',
    'construction'
  ],
  boolean: ['operation', 'targetBodyIds', 'keepOriginals'],
  transform: [
    'targetBodyId',
    'transform',
    'axisRotation',
    'csysAlign',
    'referenceAlign'
  ],
  mirror: ['targetBodyId', 'plane'],
  'datum-plane': ['definition'],
  'datum-axis': ['definition'],
  'datum-point': ['definition'],
  'datum-csys': ['definition'],
  'sheet-metal': [
    'sketchId',
    'profiles',
    'thickness',
    'thicknessSide',
    'bendRadius',
    'kFactor',
    'kFactorMethod',
    'relief',
    'materialPresetId',
    'gaugeId',
    'fixedPoint',
    'bends'
  ],
  thread: [
    'targetBodyId',
    'faceHash',
    'faceReference',
    'profile',
    'majorDiameter',
    'pitch',
    'depth',
    'crestWidth',
    'upperFlankAngleDeg',
    'lowerFlankAngleDeg',
    'clearance',
    'starts',
    'hand',
    'length',
    'offset',
    'anchor',
    'phaseDeg',
    'chamferStart',
    'chamferEnd',
    'chamferAngleDeg',
    'runoutStart',
    'runoutEnd',
    'pipeSize'
  ],
  'standard-part': [
    'partKind',
    'system',
    'size',
    'head',
    'length',
    'origin',
    'axis',
    'xDirection',
    'hole',
    'thread'
  ],
  // `secondBodyId` is body wiring, not a parameter: never patchable.
  split: ['targetBodyId', 'plane', 'keepOriginal', 'tools', 'pieces'],
  hole: [
    'targetBodyId',
    'faceHash',
    'faceReference',
    'style',
    'diameter',
    'depthMode',
    'depth',
    'counterboreDiameter',
    'counterboreDepth',
    'countersinkDiameter',
    'countersinkAngleDeg',
    'position',
    'points',
    'standard',
    'tapped'
  ],
  shell: [
    'targetBodyId',
    'openingFaceHashes',
    'openingFaceReferences',
    'thickness'
  ],
  'solid-offset': ['targetBodyId', 'distance'],
  rib: [
    'targetBodyId',
    'profile',
    'thickness',
    'thicknessSide',
    'direction',
    'flip'
  ],
  wrap: [
    'targetBodyId',
    'faceReference',
    'sketchId',
    'profiles',
    'depth',
    'mode',
    'rotationDeg',
    'axialOffset'
  ],
  draft: [
    'targetBodyId',
    'faceHashes',
    'faceReferences',
    'pullDirection',
    'neutralPoint',
    'angleDeg'
  ],
  thicken: ['targetBodyId', 'faceHash', 'faceReference', 'thickness'],
  fillet: [
    'targetBodyId',
    'edgeHashes',
    'edgeReferences',
    'radius',
    'endRadius',
    'radiusLaw',
    'vertexRadii',
    'radiusStations',
    'edgeRuns'
  ],
  'custom-feature': ['targetBodyId', 'script', 'inputs'],
  chamfer: [
    'targetBodyId',
    'edgeHashes',
    'edgeReferences',
    'distance',
    'angleDeg',
    'distance2'
  ],
  pattern: [
    'targetBodyId',
    'patternKind',
    'count',
    'axis',
    'spacing',
    'angleDeg',
    'direction',
    'axis2',
    'spacing2',
    'count2',
    'axisRef',
    'sourceFeatureIds',
    'skippedInstances',
    'points',
    'path',
    'mirrorPlane',
    'spacingMode',
    'orientation',
    'axis3',
    'spacing3',
    'count3',
    'spacingMode3'
  ],
  gear: [
    'gearType',
    'sizing',
    'pitch',
    'teeth',
    'faceWidth',
    'pressureAngleDeg',
    'profileShift',
    'backlash',
    'addendum',
    'dedendum',
    'rootFillet',
    'phaseDeg',
    'helixAngleDeg',
    'hand',
    'herringbone',
    'mateTeeth',
    'shaftAngleDeg',
    'diameterFactor',
    'throated',
    'outsideDiameter',
    'wormLength',
    'origin',
    'axis',
    'xDirection',
    'boreDiameter',
    'rimDiameter',
    'backDepth',
    'targetBodyId',
    'faceHash',
    'faceReference',
    'fit',
    'offset',
    'anchor'
  ],
  'direct-edit': ['targetBodyId', 'operation'],
  'imported-step': [
    'artifactId',
    'sourceName',
    'stepText',
    'stepSourceRef',
    'solidIndices',
    'stepReader',
    'planarEmboss'
  ],
  'imported-mesh': [
    'artifactId',
    'sourceName',
    'triangleCount',
    'vertices',
    'indices',
    'meshPayloadRef',
    'assumedUnits',
    'payloadUnits'
  ]
};

/**
 * Keys `FeatureUpdateInput.clearData` may remove, per feature kind.
 *
 * Every entry is an optional field whose absence is a distinct, buildable
 * state — a loft with no apex point, a sweep with no guide rail, a fillet
 * with no end radius — never one a builder reads unconditionally. Kinds with
 * no clearable field are simply absent, so naming a key on one of those is
 * rejected the same way an unknown key is.
 */
const FEATURE_DATA_CLEARABLE_KEYS: Partial<
  Record<FeatureKind, readonly string[]>
> = {
  extrude: [
    'endCondition',
    'throughAllSide',
    'toFace',
    'toSurface',
    'toFaceOffset',
    'startOffset',
    'startPlane',
    'draftAngleDeg',
    'backDraftAngleDeg'
  ],
  // M16: each falls back to its documented default (positive side, a
  // K-factor value, a rectangular relief, no preset, the largest region).
  'sheet-metal': [
    'thicknessSide',
    'kFactorMethod',
    'relief',
    'materialPresetId',
    'gaugeId',
    'fixedPoint'
  ],
  boolean: ['keepOriginals'],
  // M11 (v170): a Split cut back to one plane drops its further tools.
  split: ['keepOriginal', 'tools', 'pieces'],
  // M04 (v133): a cleared connection list or guide keeps section starts.
  loft: ['endPoint', 'connections', 'guides'],
  // M04 (v132): a cleared twist or scale is none.
  sweep: [
    'guide',
    'twistDeg',
    'endScale',
    'orientation',
    'cornerRadius',
    'profilePosition',
    // #2841: an exact sweep takes none.
    'pathOrder'
  ],
  fillet: [
    'endRadius',
    'radiusLaw',
    'vertexRadii',
    'radiusStations',
    'edgeRuns'
  ],
  chamfer: ['angleDeg', 'distance2'],
  // R01: clearing a datum axis returns to the sketch or world axis.
  // U09: clearing a revolve's region returns it to the first-object profile.
  revolve: ['axisRef', 'profile'],
  // M02 (schema v163): clearing the orientation turns the copies again, and
  // clearing the third axis's four fields returns to one layer.
  pattern: [
    'axisRef',
    'sourceFeatureIds',
    'skippedInstances',
    'spacingMode',
    'orientation',
    'axis3',
    'spacing3',
    'count3',
    'spacingMode3'
  ],
  transform: ['axisRotation', 'referenceAlign'],
  // #2336: a rib without `flip` closes on the side or way that meets the
  // body, so clearing it restores that default.
  rib: ['flip'],
  // M01: clearing a hole's sketch points (schema v64) drills it at its one
  // stored position again; clearing its standard (schema v65) drills its
  // stored diameter. A face picked again without a lineage name drops the
  // old face's reference (#3245, #3264), as on a Shell, Draft or Thicken.
  hole: ['points', 'standard', 'tapped', 'faceReference'],
  // #3245, #3264: replay binds a face set's references by `currentHash`, so
  // an edit's set replaces them, and a set with none clears them: a stale
  // one would hold a hash only a newly clicked face now carries.
  shell: ['openingFaceReferences'],
  draft: ['faceReferences'],
  thicken: ['faceReference'],
  // M17: a screw's head goes off a part that is no longer a screw, a length
  // off a part that has none (or, in a hole, is matched again), the
  // x-direction back to the default, the hole when the part is placed on a
  // face instead (schema v77), and a simplified thread when it is modeled
  // again (schema v83).
  'standard-part': ['head', 'length', 'xDirection', 'hole', 'thread'],
  // Schema v53: every size and placement field falls back to the face or its
  // documented default; the custom-profile fields may go only off a custom
  // profile, which the thread validation enforces. A face picked again
  // without a lineage name drops the old face's reference.
  thread: [
    'faceReference',
    'majorDiameter',
    'pitch',
    'depth',
    'crestWidth',
    'upperFlankAngleDeg',
    'lowerFlankAngleDeg',
    'clearance',
    'starts',
    'hand',
    'length',
    'offset',
    'anchor',
    'phaseDeg',
    'chamferStart',
    'chamferEnd',
    'chamferAngleDeg',
    'runoutStart',
    'runoutEnd',
    'pipeSize'
  ],
  // M14: every tooth-form override falls back to its documented default;
  // `pitch` may go only where the gear keeps a cylinder's diameter, and
  // `mateTeeth` and `diameterFactor` only off the gear kinds that need them,
  // and `outsideDiameter` only with `throated`, and `wormLength` only off an
  // enveloping wheel, which the gear validation enforces. Teeth on a body
  // return to the whole face by clearing `faceWidth`, `offset` and `anchor`.
  gear: [
    'pitch',
    'faceWidth',
    'offset',
    'anchor',
    'pressureAngleDeg',
    'profileShift',
    'backlash',
    'addendum',
    'dedendum',
    'rootFillet',
    'phaseDeg',
    'helixAngleDeg',
    'hand',
    'herringbone',
    'mateTeeth',
    'shaftAngleDeg',
    'diameterFactor',
    'throated',
    'outsideDiameter',
    'wormLength',
    'xDirection',
    'boreDiameter',
    'rimDiameter',
    'backDepth',
    'fit'
  ]
};

/**
 * M11: once a Boolean or Split keeps its target, the target is on screen
 * beside the result, so a result still carrying the target's name (which a
 * consume-all subtract or split takes at creation) is renamed the way
 * creation names it when keeping: `<feature> Body`, or `<source> (front)`.
 * A result the user has named differently is left alone.
 */
function separateKeptResultName(
  document: ProjectDocument,
  feature: FeatureNode
): void {
  const data = feature.data;
  const targetBodyId =
    data.featureKind === 'boolean'
      ? data.targetBodyIds[0]
      : data.featureKind === 'split'
        ? data.targetBodyId
        : undefined;
  if (
    !targetBodyId ||
    !feature.bodyId ||
    !featureKeepsInputBody(data, targetBodyId)
  ) {
    return;
  }
  const target = findBodyNode(document, targetBodyId);
  const result = findBodyNode(document, feature.bodyId);
  if (!target || !result || result.name !== target.name) return;
  result.name =
    data.featureKind === 'split'
      ? `${target.name} (front)`
      : `${feature.name} Body`;
}

function splitMoreBodyIdsOf(feature: FeatureNode): BodyId[] {
  return feature.data.featureKind === 'split' && feature.data.pieces
    ? feature.data.pieces.slice(2).map((piece) => piece.bodyId)
    : [];
}

/**
 * M11 (v170): after a patch of a Split's tools, its body nodes match its
 * pieces again. A piece the patch keeps keeps its node, id and name; one it
 * adds gets a node of its own (id from {@link splitPieceNodeId}, so replay
 * makes the same one) named by its position; one it drops loses its node.
 * The first two pieces are always the feature's `bodyId` and `secondBodyId`,
 * which no patch may move, and while they still carry the names a one-plane
 * Split gave them they take piece names beside the new pieces.
 */
function reconcileSplitPieces(
  document: ProjectDocument,
  feature: FeatureNode,
  before: { second: BodyId; more: BodyId[] }
): void {
  const data = feature.data;
  if (data.featureKind !== 'split') return;
  if (data.secondBodyId !== before.second) {
    throw new Error("A Split's second body cannot be changed.");
  }
  if ((data.tools === undefined) !== (data.pieces === undefined)) {
    throw new Error(
      'A Split by several tools stores its tools and its pieces together.'
    );
  }
  const problem = splitPiecesProblem(data);
  if (problem) throw new Error(problem);
  if (data.pieces && data.pieces[0]!.bodyId !== feature.bodyId) {
    throw new Error("A Split's first piece must be its own body.");
  }
  const after = splitMoreBodyIdsOf(feature);
  // A piece the patch adds is a body of its own: never one the document
  // already has (another feature's, or one of this Split's own).
  const had0 = new Set(before.more);
  const taken = new Set<string>([
    ...document.bodyOrder,
    ...Object.values(document.nodes).flatMap((node) =>
      node.kind === 'body' ? [node.bodyId] : []
    )
  ]);
  for (const bodyId of after) {
    if (!had0.has(bodyId) && taken.has(bodyId)) {
      throw new Error(
        `A new Split piece cannot take body ${String(bodyId)}, which already exists.`
      );
    }
  }
  const kept = new Set(after);
  const dropped = before.more.filter((bodyId) => !kept.has(bodyId));
  const had = new Set(before.more);
  const partIds = new Set(
    Object.values(document.nodes)
      .filter((node) => node.kind === 'part' || node.kind === 'assembly')
      .map((node) => node.id)
  );
  for (const bodyId of dropped) {
    const node = findBodyNode(document, bodyId);
    if (!node) continue;
    delete document.nodes[node.id];
    for (const partId of partIds) {
      const part = document.nodes[partId];
      if (part && (part.kind === 'part' || part.kind === 'assembly')) {
        part.childIds = part.childIds.filter((id) => id !== node.id);
      }
    }
  }
  document.bodyOrder = document.bodyOrder.filter(
    (bodyId) => !dropped.includes(bodyId)
  );
  const target = findBodyNode(document, data.targetBodyId);
  const sourceName = target?.name ?? feature.name;
  if (after.length > 0 && before.more.length === 0) {
    // A one-plane Split's halves, still named as halves, become pieces 1
    // and 2 beside the new ones; a name the user gave is left alone.
    for (const [index, bodyId] of [
      feature.bodyId,
      data.secondBodyId
    ].entries()) {
      const node = bodyId ? findBodyNode(document, bodyId) : null;
      if (
        node &&
        [sourceName, `${sourceName} (front)`, `${sourceName} (back)`].includes(
          node.name
        )
      ) {
        node.name = splitPieceName(sourceName, index);
      }
    }
  }
  const secondNode = findBodyNode(document, data.secondBodyId);
  let anchor = document.bodyOrder.indexOf(data.secondBodyId);
  after.forEach((bodyId, offset) => {
    if (had.has(bodyId)) {
      anchor = Math.max(anchor, document.bodyOrder.indexOf(bodyId));
      return;
    }
    const nodeId = splitPieceNodeId(bodyId);
    if (document.nodes[nodeId]) {
      throw new Error(`Body node ${nodeId} already exists.`);
    }
    document.nodes[nodeId] = {
      id: nodeId,
      kind: 'body',
      name: splitPieceName(sourceName, offset + 2),
      parentId: secondNode?.parentId ?? document.activePartId,
      revisionId: null,
      bodyId,
      featureId: feature.featureId,
      bodyType: 'solid',
      representationSource: 'brep',
      exportableStep: true,
      metadata: { color: featureColor('split') }
    };
    const parent = getNode(
      document,
      secondNode?.parentId ?? document.activePartId
    );
    if (parent && (parent.kind === 'part' || parent.kind === 'assembly')) {
      const at = secondNode ? parent.childIds.indexOf(secondNode.id) : -1;
      const lastPiece = Math.max(
        at,
        ...parent.childIds.map((id, index) => {
          const child = document.nodes[id];
          return child?.kind === 'body' && child.featureId === feature.featureId
            ? index
            : -1;
        })
      );
      parent.childIds.splice(
        lastPiece >= 0 ? lastPiece + 1 : parent.childIds.length,
        0,
        nodeId
      );
    }
    anchor = anchor >= 0 ? anchor + 1 : document.bodyOrder.length;
    document.bodyOrder.splice(anchor, 0, bodyId);
  });
}

export function updateFeature(
  document: ProjectDocument,
  input: FeatureUpdateInput
): ProjectDocument {
  const next = cloneDocument(document);
  const feature = findFeature(next, input.featureId);
  if (!feature) {
    throw new Error(`Feature ${input.featureId} not found.`);
  }
  if (input.name !== undefined && input.name.trim().length > 0) {
    feature.name = input.name.trim();
  }
  // M11 (v170): the piece bodies a Split had before this patch.
  const splitBodiesBefore =
    feature.data.featureKind === 'split'
      ? { second: feature.data.secondBodyId, more: splitMoreBodyIdsOf(feature) }
      : null;
  if (input.data) {
    assertProfileOperationContentSchema(
      feature.featureKind,
      input.data,
      document.schemaVersion
    );
    assertFeatureProfileProvenance(input.data, document);
    assertRevolveProfileSchema(
      feature.featureKind,
      input.data,
      document.schemaVersion
    );
    if (feature.featureKind === 'thread') {
      assertThreadContentSchema(input.data, document.schemaVersion);
    }
    if (feature.featureKind === 'pattern') {
      assertPatternContentSchema(input.data, document.schemaVersion, true);
    }
    if (feature.featureKind === 'gear') {
      assertGearContentSchema(input.data, document.schemaVersion);
      // The patch as logged, which a load judges: its own fields too.
      assertGearTeethSpanSchema(
        input.data,
        document.schemaVersion,
        feature.data.featureKind === 'gear' &&
          (feature.data.targetBodyId !== undefined ||
            (input.data as { targetBodyId?: unknown }).targetBodyId !==
              undefined)
      );
    }
    if (feature.featureKind === 'hole') {
      assertHoleContentSchema(input.data, document.schemaVersion);
    }
    // M03 (v152): nor radius stations.
    if (
      feature.featureKind === 'fillet' &&
      (input.data as { radiusStations?: unknown }).radiusStations !== undefined
    ) {
      assertMinimumProjectSchema(
        document.schemaVersion,
        152,
        'Fillet radius stations'
      );
    }
    // M03 (v151): a patch may not add per-vertex radii to an older document.
    if (
      feature.featureKind === 'fillet' &&
      (input.data as { vertexRadii?: unknown }).vertexRadii !== undefined
    ) {
      assertMinimumProjectSchema(
        document.schemaVersion,
        151,
        'Per-vertex fillet radii'
      );
    }
    // I03 (v153): nor state a mesh payload's units.
    if (
      feature.featureKind === 'imported-mesh' &&
      (input.data as { payloadUnits?: unknown }).payloadUnits !== undefined
    ) {
      assertMinimumProjectSchema(
        document.schemaVersion,
        MESH_PAYLOAD_UNITS_SCHEMA_VERSION,
        'Mesh payload units'
      );
    }
    const patch = { ...input.data } as Record<string, unknown>;
    if (
      'featureKind' in patch &&
      patch.featureKind !== undefined &&
      patch.featureKind !== feature.featureKind
    ) {
      throw new Error(
        'A feature cannot change kind; delete and recreate it instead.'
      );
    }
    delete patch.featureKind;
    // v175: the layout a revolve was made with is what its saved face hashes
    // measure, so no edit gives it another. A patch of the whole data repeats
    // the stored one.
    if (
      feature.data.featureKind === 'revolve' &&
      patch.axisCorners !== undefined &&
      patch.axisCorners !== feature.data.axisCorners
    ) {
      throw new Error(
        `"${feature.name}" keeps the axis corner layout it was made with; make a new revolve to change it.`
      );
    }

    const allowedKeys = FEATURE_DATA_KEYS[feature.data.featureKind];
    const data = feature.data as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }
      if (!allowedKeys.includes(key)) {
        throw new Error(
          `Feature data key "${key}" is not valid for a ${feature.data.featureKind} feature.`
        );
      }
      if (key === 'dimensions' && feature.data.featureKind === 'primitive') {
        feature.data.dimensions = {
          ...feature.data.dimensions,
          ...(value as Record<string, ParamValue>)
        };
      } else {
        data[key] = ['profile', 'profiles', 'sections'].includes(key)
          ? deepClone(value)
          : value;
      }
    }
  }
  if (input.clearData?.length) {
    const clearableKeys =
      FEATURE_DATA_CLEARABLE_KEYS[feature.data.featureKind] ?? [];
    const data = feature.data as unknown as Record<string, unknown>;
    for (const key of input.clearData) {
      if (!clearableKeys.includes(key)) {
        throw new Error(
          `Feature data key "${key}" cannot be cleared on a ${feature.data.featureKind} feature.`
        );
      }
      delete data[key];
    }
  }
  if (feature.data.featureKind === 'gear' && input.data) {
    // M14 (v55): judged on the merged data, so a patch giving a gear a
    // target body cannot leave a face width it held beside it.
    assertGearTeethSpanSchema(
      feature.data,
      document.schemaVersion,
      feature.data.targetBodyId !== undefined
    );
  }
  if (feature.data.featureKind === 'imported-mesh') {
    // I03 (v153): judged on the merged data, so a patch cannot put payload
    // units beside embedded triangles (or remove the reference they
    // describe) and leave a document storage would refuse.
    const problem = importedMeshPayloadUnitsProblem(feature.data);
    if (problem) throw new Error(problem);
  }
  if (
    feature.data.featureKind === 'revolve' ||
    feature.data.featureKind === 'loft' ||
    feature.data.featureKind === 'sweep'
  ) {
    if (feature.data.operation === 'new-body') {
      delete feature.data.operation;
      delete feature.data.targetBodyId;
    }
    validateProfileOperation(next, feature.data, feature.featureId);
  }
  if (feature.data.featureKind === 'extrude') {
    validateExtrudeExtent(feature.data, extrudeParamResolver(next));
  } else if (feature.data.featureKind === 'loft') {
    validateLoftOptions(feature.data);
  } else if (feature.data.featureKind === 'sweep') {
    // M04 (v132): a literal zero twist or unit scale is the absent default,
    // as on creation, so a patch never writes one.
    const sweep = feature.data as unknown as Record<string, unknown>;
    if (isZeroParam(sweep.twistDeg)) delete sweep.twistDeg;
    if (isUnitParam(sweep.endScale)) delete sweep.endScale;
    validateSweepOptions(feature.data);
  } else if (
    feature.data.featureKind === 'boolean' ||
    feature.data.featureKind === 'split'
  ) {
    validateKeepOriginals(feature.data);
    if (feature.data.featureKind === 'split' && splitBodiesBefore) {
      // M11 (v170): judged on the merged data, so a patch that does not
      // name its kind cannot add tools to an older document.
      assertSplitToolsSchema(feature.data, document.schemaVersion);
      reconcileSplitPieces(next, feature, splitBodiesBefore);
    }
    separateKeptResultName(next, feature);
  } else if (feature.data.featureKind === 'fillet') {
    // M03 (v151): per-vertex radii go with the variable law; a patch that
    // returns the fillet to a constant radius drops them.
    if (feature.data.endRadius === undefined) {
      delete feature.data.vertexRadii;
      delete feature.data.radiusStations;
    }
    if (
      feature.data.vertexRadii === undefined &&
      feature.data.radiusStations === undefined
    )
      delete feature.data.edgeRuns;
    const problem =
      filletVertexRadiiProblem(feature.data) ??
      filletRadiusStationsProblem(feature.data);
    if (problem) throw new Error(problem);
  }
  // R01: a datum may only read earlier datums, and Mirror/Split only an
  // existing earlier one, whichever path edited them.
  if (feature.data.featureKind === 'datum-plane') {
    validateDatumPlaneDefinition(
      next,
      feature.data.definition,
      feature.featureId
    );
  } else if (feature.data.featureKind === 'datum-axis') {
    validateDatumAxisDefinition(
      next,
      feature.data.definition,
      feature.featureId
    );
  } else if (feature.data.featureKind === 'datum-point') {
    validateDatumPointDefinition(
      next,
      feature.data.definition,
      feature.featureId
    );
  } else if (feature.data.featureKind === 'datum-csys') {
    validateDatumCsysDefinition(
      next,
      feature.data.definition,
      feature.featureId
    );
  } else if (feature.data.featureKind === 'transform') {
    validateCsysAlign(next, feature.data.csysAlign, feature.featureId);
    validateReferenceAlign(
      next,
      feature.data.referenceAlign,
      feature.featureId,
      feature.data.targetBodyId
    );
    assertReferenceAlignSchema(feature.data, next.schemaVersion);
    if (
      feature.data.referenceAlign &&
      transformStampBodyIds(feature.data).length > 0
    )
      throw new Error(
        'An Align places one copy; it cannot stamp repeated copies.'
      );
  } else if (
    feature.data.featureKind === 'mirror' ||
    feature.data.featureKind === 'split'
  ) {
    validateModelingPlane(next, feature.data.plane, feature.featureId);
    if (feature.data.featureKind === 'split') {
      for (const tool of feature.data.tools ?? []) {
        validateModelingPlane(next, tool, feature.featureId);
      }
    }
  }
  validateFeatureDatumAxisRefs(next, feature.data, feature.featureId);
  if (feature.data.featureKind === 'pattern') {
    // The merged pattern, whole: a patch may add a third layer's skipped
    // copy to a grid without naming its kind (M02, schema v163).
    assertPatternContentSchema(feature.data, next.schemaVersion);
    validatePatternDefinition(next, feature.data, feature.featureId);
  }
  if (feature.data.featureKind === 'hole') {
    validateHolePoints(next, feature.data.points, feature.featureId);
    validateHoleStandard(feature.data.standard, feature.data.tapped);
    // M01 (schema v65): whatever the patch said, a standard hole stores its
    // table's diameter (see `holeBody`).
    if (feature.data.standard) {
      feature.data.diameter = holeStandardDiameter(
        feature.data.standard,
        next.units
      );
    }
  }
  // New Body has no dependency on the previous Add/Cut target. Undefined
  // patch values are normally ignored, so clear this semantic dependency here.
  if (
    feature.data.featureKind === 'extrude' &&
    input.data &&
    'operation' in input.data &&
    input.data.operation === 'new-body'
  ) {
    delete feature.data.targetBodyId;
  }
  // A fillet or chamfer whose edge set changes cannot keep references that
  // only covered the previous set: the commit refuses a partial list, and a
  // hash-only selection resolves by fingerprint until the lineage proves a
  // fresh list. Clear them unless the patch supplies the matching list.
  if (
    (feature.data.featureKind === 'fillet' ||
      feature.data.featureKind === 'chamfer') &&
    input.data &&
    'edgeHashes' in input.data &&
    input.data.edgeHashes !== undefined &&
    input.data.edgeReferences === undefined
  ) {
    delete feature.data.edgeReferences;
  }
  // Per-vertex radii and stations name their edges by lineage reference,
  // so they are checked again once the references are final (review).
  if (feature.data.featureKind === 'fillet') {
    const problem =
      filletVertexRadiiProblem(feature.data) ??
      filletRadiusStationsProblem(feature.data);
    if (problem) throw new Error(problem);
  }
  next.version += 1;
  return next;
}

/**
 * F01 (v29): how the exact build words every refusal of a to-face target —
 * the face was deleted, turned ambiguous, lost its lineage or its planarity,
 * stopped being parallel to the sketch, or its body is not available at the
 * extrude's history position. Each is something picking another face fixes,
 * and all of them read as one explicit state: the extent is unresolved.
 */
export const EXTRUDE_TO_FACE_UNRESOLVED = 'Target face is unresolved:';

/**
 * F01 (v172): the refusal for an extrude whose start plane (a datum plane
 * or planar face) no longer resolves at the extrude's history position.
 */
export const EXTRUDE_START_PLANE_UNRESOLVED = 'Start plane is unresolved:';

/** F01 (v172): the refusal for a start plane that is not parallel. */
export const EXTRUDE_START_PLANE_NOT_PARALLEL =
  'Start plane is not parallel to the sketch:';

/**
 * F01 (v172): where a start plane puts the extrusion's start, as the signed
 * length along the sketch normal from the sketch plane (the start offset it
 * stands for), or null when the plane is not parallel to the sketch. The
 * exact build and the extrude card both decide with this.
 */
export function extrudeStartPlaneOffset(
  sketch: { origin: ToFacePoint; normal: ToFacePoint },
  plane: { origin: ToFacePoint; normal: ToFacePoint }
): number | null {
  return toFaceParallelHeight(sketch, {
    point: plane.origin,
    normal: plane.normal
  });
}

/**
 * How far from parallel a to-face target may lean, as the sine of the angle
 * between its normal and the sketch normal (about 0.2 arc seconds). A face
 * leaning more meets the profile's walls at different heights — a different
 * extent (up to a slanted face) than this slice builds.
 */
export const TO_FACE_PARALLEL_SINE_LIMIT = 1e-6;

type ToFacePoint = { x: number; y: number; z: number };

/**
 * The signed distance from the sketch plane to a to-face target along the
 * unit sketch normal, or null when the face is not parallel to the sketch or
 * lies on it. The exact build and the extrude card both decide with this, so
 * the card never offers a face the build refuses. Normals must be unit.
 */
export function toFaceSignedDistance(
  sketch: { origin: ToFacePoint; normal: ToFacePoint },
  face: { point: ToFacePoint; normal: ToFacePoint }
): number | null {
  const height = toFaceParallelHeight(sketch, face);
  return height === 0 ? null : height;
}

/**
 * F01 (slanted to-face): how steeply a to-face target may lean and still be reached:
 * the cosine between its normal and the sketch normal must be at least this
 * (the face within about 84° of parallel). A steeper face meets the
 * extrusion at a grazing angle, along walls far longer than the profile.
 */
export const TO_FACE_SLANT_COSINE_LIMIT = 0.1;

/**
 * F01 (slanted to-face): which way a to-face target lies from the sketch plane and how
 * far, as the signed height of the face's own point along the unit sketch
 * normal, for a parallel or a slanted face; null when the face is steeper
 * than {@link TO_FACE_SLANT_COSINE_LIMIT}. `slanted` is false exactly when
 * the face is parallel ({@link toFaceParallelHeight}), in which case
 * `height` is that distance (zero on the sketch plane). For a slanted face the height is only where the face's point
 * is; the build finds where it meets each part of the profile.
 */
export function toFaceReach(
  sketch: { origin: ToFacePoint; normal: ToFacePoint },
  face: { point: ToFacePoint; normal: ToFacePoint }
): { height: number; slanted: boolean } | null {
  // A parallel face on the sketch plane reads as 0: a start offset can
  // still reach it (the build refuses it without one).
  const parallel = toFaceParallelHeight(sketch, face);
  if (parallel !== null) return { height: parallel, slanted: false };
  const alignment =
    face.normal.x * sketch.normal.x +
    face.normal.y * sketch.normal.y +
    face.normal.z * sketch.normal.z;
  if (!(Math.abs(alignment) >= TO_FACE_SLANT_COSINE_LIMIT)) return null;
  const sine = Math.sqrt(Math.max(0, 1 - alignment * alignment));
  if (sine <= TO_FACE_PARALLEL_SINE_LIMIT) return null;
  const height =
    (face.point.x - sketch.origin.x) * sketch.normal.x +
    (face.point.y - sketch.origin.y) * sketch.normal.y +
    (face.point.z - sketch.origin.z) * sketch.normal.z;
  // A slanted face's middle may sit level with the sketch: which way it is
  // reached is read from the profile in the build, never guessed here.
  return Number.isFinite(height) ? { height, slanted: true } : null;
}

/**
 * Whether `feature` is a to-face extrude whose target face no longer
 * resolves, judged from the derived per-feature warnings. Attribution is by
 * feature id, never the display name: two extrudes may share a name. The
 * feature is skipped by the fail-soft replay until a re-pick replaces its
 * `toFace`.
 */
export function extrudeToFaceUnresolved(
  feature: FeatureNode,
  featureWarnings: readonly FeatureWarning[]
): boolean {
  if (
    feature.data.featureKind !== 'extrude' ||
    feature.data.endCondition !== 'to-face'
  ) {
    return false;
  }
  const reason = `: ${EXTRUDE_TO_FACE_UNRESOLVED}`;
  return featureWarnings.some(
    (warning) =>
      warning.featureId === feature.featureId &&
      warning.message.includes(reason)
  );
}

/** Direct-edit kinds whose source pins a re-picked face can fully refresh. */
export type RepairableDirectEditKind =
  | 'offset-face'
  | 'offset-faces'
  | 'resize-cylindrical-face'
  | 'resize-through-hole';

const REPAIRABLE_DIRECT_EDIT_KINDS: readonly RepairableDirectEditKind[] = [
  'offset-face',
  'offset-faces',
  'resize-cylindrical-face',
  'resize-through-hole'
];

/** A broken direct edit the user can fix by picking its face again. */
export interface StaleDirectEditFaceRepair {
  featureId: FeatureId;
  featureName: string;
  targetBodyId: BodyId;
  operationKind: RepairableDirectEditKind;
}

/**
 * Adapter warnings that mean the stored face IDENTITY failed to resolve —
 * the class of failure a re-pick fixes. Post-resolution failures (an edit
 * whose boolean produced an invalid solid, say) are deliberately excluded:
 * those are about the edit's own geometry, not about which face it names.
 */
const STALE_FACE_WARNINGS: readonly RegExp[] = [
  /^Direct-edit face is stale/,
  /^A selected face no longer exists/,
  /^A selected face is geometrically ambiguous/,
  /^A selected face was saved by an older version of OpenZCAD/,
  /^The selected face no longer matches its recorded/
];

/**
 * Detects a direct-edit feature whose stored face selection went stale.
 *
 * A direct edit pins its face by geometric fingerprint (plus a v5 lineage
 * reference when the producer publishes one). An upstream parametric edit
 * changes the face's geometry, so a hash-only pin stops resolving and the
 * fail-soft replay skips the edit behind one warning — the model quietly
 * loses the feature and nothing in the document can bring it back short of
 * recreating it. This match is the entry to the repair path: the feature
 * must be a direct edit of a repairable kind AND carry a rebuild warning
 * that names a face-identity failure.
 *
 * `warnings` are the derived rebuild warnings, in the adapter's
 * `Feature "name": reason` convention.
 */
export function staleDirectEditFaceRepair(
  feature: FeatureNode,
  warnings: readonly string[]
): StaleDirectEditFaceRepair | null {
  if (feature.data.featureKind !== 'direct-edit') {
    return null;
  }
  const kind = feature.data.operation.kind;
  if (!(REPAIRABLE_DIRECT_EDIT_KINDS as readonly string[]).includes(kind)) {
    return null;
  }
  const prefix = `Feature "${feature.name}":`;
  const warning = warnings
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
  if (
    !warning ||
    !STALE_FACE_WARNINGS.some((pattern) => pattern.test(warning))
  ) {
    return null;
  }
  return {
    featureId: feature.featureId,
    featureName: feature.name,
    targetBodyId: feature.data.targetBodyId,
    operationKind: kind as RepairableDirectEditKind
  };
}

/** Minimal face-projection shape the repair reads; matches `FaceTopology`. */
export interface RepairFacePick {
  hash: number;
  reference?: FaceTopologyReferenceV5;
  geometry?: {
    surfaceType: string;
    area: number;
    center: { x: number; y: number; z: number };
    normal?: { x: number; y: number; z: number };
    radius?: number;
    diameter?: number;
    axisStart?: { x: number; y: number; z: number };
    axisEnd?: { x: number; y: number; z: number };
    featureType?: 'through-hole' | 'blend';
  };
}

/**
 * Rebuilds a stale direct-edit operation around a freshly picked face.
 *
 * The identity (hash + reference) and every source measurement pin are
 * refreshed from the picked face's CURRENT projection; only the edit's own
 * value fields (offset, radius, diameter) carry over. This is sound exactly
 * because repair runs while the feature is broken: the broken edit
 * contributed nothing to the rendered body, so what the user picks is a face
 * of the same state the feature will see at its replay position. (When a
 * downstream feature has since reshaped that face, the refreshed pins won't
 * match at replay either — the validated commit rebuild refuses the repair
 * instead of storing it, so the failure mode is a refusal, never a wrong
 * edit.)
 *
 * Throws with a user-facing reason when the picked face cannot carry the
 * operation, so callers can keep the pick armed and let the user try again.
 */
export function repairedDirectEditOperation(
  operation: DirectEditOperation,
  face: RepairFacePick
): DirectEditOperation {
  const geometry = face.geometry;
  const vec = (value: { x: number; y: number; z: number }) => ({
    x: value.x,
    y: value.y,
    z: value.z
  });
  const identity = {
    faceHash: face.hash,
    ...(face.reference ? { faceReference: deepClone(face.reference) } : {})
  };
  switch (operation.kind) {
    case 'offset-face': {
      if (
        geometry?.surfaceType !== 'plane' ||
        !geometry.normal ||
        !Number.isFinite(geometry.area) ||
        geometry.area <= 0
      ) {
        throw new Error(
          'Pick a planar face with exact measurements to repair this offset.'
        );
      }
      return {
        kind: 'offset-face',
        ...(operation.ambiguousRim === undefined
          ? {}
          : { ambiguousRim: operation.ambiguousRim }),
        ...identity,
        sourceSurfaceType: 'plane',
        sourceArea: geometry.area,
        sourceCenter: vec(geometry.center),
        sourceNormal: vec(geometry.normal),
        offset: deepClone(operation.offset)
      };
    }
    case 'offset-faces': {
      // A re-pick refreshes the first face only. The other faces keep their
      // pins; one that has drifted too refuses at the rebuild and asks for
      // the faces again, rather than this repair guessing which face it was.
      if (
        geometry?.surfaceType !== 'plane' ||
        !geometry.normal ||
        !Number.isFinite(geometry.area) ||
        geometry.area <= 0
      ) {
        throw new Error(
          'Pick a planar face with exact measurements to repair this offset.'
        );
      }
      const pickedHashes = operation.additionalFaces.map(
        (entry) => entry.faceHash
      );
      if (pickedHashes.includes(face.hash)) {
        throw new Error(
          'That face is already in the offset set. Pick the face this offset lost.'
        );
      }
      return {
        kind: 'offset-faces',
        ...(operation.ambiguousRim === undefined
          ? {}
          : { ambiguousRim: operation.ambiguousRim }),
        ...identity,
        sourceSurfaceType: 'plane',
        sourceArea: geometry.area,
        sourceCenter: vec(geometry.center),
        sourceNormal: vec(geometry.normal),
        offset: deepClone(operation.offset),
        additionalFaces: deepClone(operation.additionalFaces)
      };
    }
    case 'resize-cylindrical-face': {
      if (
        geometry?.surfaceType !== 'cylinder' ||
        geometry.radius === undefined ||
        !geometry.axisStart ||
        !geometry.axisEnd
      ) {
        throw new Error(
          'Pick a cylindrical face with exact measurements to repair this resize.'
        );
      }
      return {
        kind: 'resize-cylindrical-face',
        ...identity,
        sourceRadius: geometry.radius,
        sourceAxisStart: vec(geometry.axisStart),
        sourceAxisEnd: vec(geometry.axisEnd),
        concavity: operation.concavity,
        radius: deepClone(operation.radius)
      };
    }
    case 'resize-through-hole': {
      if (
        geometry?.surfaceType !== 'cylinder' ||
        geometry.featureType !== 'through-hole' ||
        geometry.diameter === undefined ||
        !geometry.axisStart ||
        !geometry.axisEnd
      ) {
        throw new Error('Pick a through-hole wall to repair this hole resize.');
      }
      return {
        kind: 'resize-through-hole',
        ...identity,
        sourceDiameter: geometry.diameter,
        sourceAxisStart: vec(geometry.axisStart),
        sourceAxisEnd: vec(geometry.axisEnd),
        diameter: deepClone(operation.diameter),
        ...(operation.parameterBinding ? { parameterBinding: true } : {})
      };
    }
    default:
      throw new Error(
        `A ${operation.kind} edit cannot be repaired by re-picking; delete and recreate it instead.`
      );
  }
}

export interface FeatureMoveInput {
  featureId: FeatureId;
  /** Target position in the RESOLVED feature order (0-based). */
  toIndex: number;
}

/**
 * Move a feature to a new position in the replay timeline.
 *
 * Operates on the resolved order (`listFeaturesInOrder`), so features a
 * partial `featureOrder` merely implies are materialized into an explicit
 * order by the move. Returns the document unchanged — same reference, no
 * version bump — when the move is a no-op: unknown feature, out-of-range
 * index, or the feature's current position.
 *
 * Order LEGALITY (a feature landing before a body it consumes exists) is
 * deliberately not checked here: document-core mutations are pure shape
 * edits, and the command layer validates dependencies before applying,
 * exactly as feature updates do.
 */
export function moveFeature(
  document: ProjectDocument,
  input: FeatureMoveInput
): ProjectDocument {
  const ordered = listFeaturesInOrder(document).map(
    (feature) => feature.featureId
  );
  const from = ordered.indexOf(input.featureId);
  if (
    from === -1 ||
    !Number.isInteger(input.toIndex) ||
    input.toIndex < 0 ||
    input.toIndex >= ordered.length ||
    input.toIndex === from
  ) {
    return document;
  }
  const next = cloneDocument(document);
  const reordered = [...ordered];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(input.toIndex, 0, moved!);
  next.featureOrder = reordered;
  next.version += 1;
  return next;
}

/**
 * Why `deleteFeature` refuses to delete feature `featureId`, or null when it
 * would not: a datum stays while anything still reads it, with no implicit
 * cascade or detachment (a dependent keeps reading the id). Callers ask
 * before offering a delete, so nothing confirms one that cannot run (#2338).
 */
export function featureDeleteRefusal(
  document: ProjectDocument,
  featureId: FeatureId
): string | null {
  const feature = findFeature(document, featureId);
  if (!feature) return null;
  if (feature.data.featureKind === 'datum-plane') {
    const dependents = datumPlaneDependents(document, feature.featureId);
    if (dependents.length > 0) {
      return `Cannot delete datum plane "${feature.name}": ${dependents.join(', ')} ${
        dependents.length === 1 ? 'uses' : 'use'
      } it. Delete those or move them to another plane first.`;
    }
  }
  if (feature.data.featureKind === 'datum-axis') {
    const dependents = datumAxisDependents(document, feature.featureId);
    if (dependents.length > 0) {
      return `Cannot delete datum axis "${feature.name}": ${dependents.join(', ')} ${
        dependents.length === 1 ? 'turns' : 'turn'
      } about it. Delete those or move them to another axis first.`;
    }
  }
  if (feature.data.featureKind === 'datum-point') {
    const dependents = datumPointDependents(document, feature.featureId);
    if (dependents.length > 0) {
      return `Cannot delete datum point "${feature.name}": ${dependents.join(', ')} ${
        dependents.length === 1 ? 'is' : 'are'
      } built on it. Delete those or rebuild them on another point first.`;
    }
  }
  if (feature.data.featureKind === 'datum-csys') {
    const dependents = datumCsysDependents(document, feature.featureId);
    if (dependents.length > 0) {
      return `Cannot delete coordinate system "${feature.name}": ${dependents.join(', ')} ${
        dependents.length === 1 ? 'uses' : 'use'
      } it. Delete those or move them to another coordinate system first.`;
    }
  }
  return null;
}

export function deleteFeature(
  document: ProjectDocument,
  input: FeatureDeleteInput
): ProjectDocument {
  const next = cloneDocument(document);
  const feature = findFeature(next, input.featureId);
  if (!feature) {
    throw new Error(`Feature ${input.featureId} not found.`);
  }
  const refusal = featureDeleteRefusal(next, feature.featureId);
  if (refusal) throw new Error(refusal);

  const removedNodeIds = new Set<string>([feature.id]);

  if (input.reconnectInput) {
    const data = feature.data;
    if (
      !feature.bodyId ||
      (data.featureKind !== 'hole' &&
        data.featureKind !== 'fillet' &&
        data.featureKind !== 'chamfer')
    ) {
      throw new Error(
        'Only a hole, fillet or chamfer can reconnect its input on removal.'
      );
    }
    const after = listFeaturesInOrder(next).slice(
      next.featureOrder.indexOf(feature.featureId) + 1
    );
    for (const dependent of after) {
      const parameters = dependent.data;
      if (
        'targetBodyId' in parameters &&
        parameters.targetBodyId === feature.bodyId
      ) {
        parameters.targetBodyId = data.targetBodyId;
      }
      if (parameters.featureKind === 'boolean') {
        parameters.targetBodyIds = parameters.targetBodyIds.map((id) =>
          id === feature.bodyId ? data.targetBodyId : id
        );
      }
    }
  }

  for (const body of listNodesByKind(next, 'body')) {
    if (body.featureId === feature.featureId) {
      removedNodeIds.add(body.id);
      next.bodyOrder = next.bodyOrder.filter(
        (bodyId) => bodyId !== body.bodyId
      );
    }
  }

  if (feature.data.featureKind === 'sketch') {
    const sketchId = feature.data.sketchId;
    const sketch = findSketch(next, sketchId);
    if (sketch) {
      removedNodeIds.add(sketch.id);
      for (const objectId of sketch.objectIds) {
        removedNodeIds.add(objectId);
      }
    }
    next.sketchOrder = next.sketchOrder.filter((id) => id !== sketchId);
  }

  next.featureOrder = next.featureOrder.filter(
    (id) => id !== feature.featureId
  );
  const removedShaprImports = next.shaprImportOrder.filter(
    (importId) =>
      next.shaprImports[importId]?.exactGeometry.featureId === feature.featureId
  );
  for (const importId of removedShaprImports) {
    delete next.shaprImports[importId];
  }
  if (removedShaprImports.length > 0) {
    const removed = new Set(removedShaprImports);
    next.shaprImportOrder = next.shaprImportOrder.filter(
      (importId) => !removed.has(importId)
    );
  }
  for (const nodeId of removedNodeIds) {
    delete next.nodes[nodeId];
  }
  for (const node of Object.values(next.nodes)) {
    if (node.kind === 'part' || node.kind === 'assembly') {
      node.childIds = node.childIds.filter(
        (childId) => !removedNodeIds.has(childId)
      );
    }
  }
  next.version += 1;
  return next;
}

export function renameNode(
  document: ProjectDocument,
  input: NodeRenameInput
): ProjectDocument {
  const name = input.name.trim();
  if (name.length === 0) {
    throw new Error('Name must not be empty.');
  }
  const next = cloneDocument(document);
  const node = getNode(next, input.nodeId);
  if (!node) {
    throw new Error(`Node ${input.nodeId} not found.`);
  }
  node.name = name;
  if (node.kind === 'project') {
    next.name = name;
  }
  next.version += 1;
  return next;
}

export interface NodeMetadataInput {
  nodeId: string;
  /** Keys set to `null` are removed; other keys are merged into the node. */
  metadata: Record<string, string | number | boolean | null>;
}

/** Merges metadata keys into an existing node (e.g. display color). */
export function setNodeMetadata(
  document: ProjectDocument,
  input: NodeMetadataInput
): ProjectDocument {
  const next = cloneDocument(document);
  const node = getNode(next, input.nodeId);
  if (!node) {
    throw new Error(`Node ${input.nodeId} not found.`);
  }
  const metadata: Record<string, string | number | boolean> = {
    ...node.metadata
  };
  for (const [key, value] of Object.entries(input.metadata)) {
    if (value === null) {
      delete metadata[key];
    } else {
      metadata[key] = value;
    }
  }
  node.metadata = metadata;
  next.version += 1;
  return next;
}

function boundedHistoryReason(reason: string): string {
  return reason.length > MAX_CHECKPOINT_REASON_LENGTH
    ? `${reason.slice(0, MAX_CHECKPOINT_REASON_LENGTH - 1)}…`
    : reason;
}

export function appendRevision(
  document: ProjectDocument,
  reason: string
): ProjectDocument {
  // Clamped because the label is user text: command labels interpolate names
  // (`Edit ${value.name}`, `Rename to ${payload.name}`), and a long enough one
  // pushed the revision past the 500-character bound the account enforces on
  // every write. The rejection is a 400 that no retry can fix, the client maps
  // an unrecognised failure to `offline`, and so a permanently unsaveable
  // document presented as a network problem — while `normalizeDocument` quietly
  // dropped the offending revision on reload, taking that save point with it.
  // Shallow copy is sufficient: only `revisions` and `version` change, and the
  // shared sub-objects are never mutated in place (see module invariant).
  return {
    ...document,
    // Trimming the oldest keeps the array bounded; consumers only read the
    // newest entries and the count, never a trimmed record.
    revisions: [
      ...document.revisions,
      {
        revisionId: toRevisionId(createId('rev')),
        createdAt: nowIso(),
        reason: boundedHistoryReason(reason),
        commandCount: document.commandLog.length
      }
    ].slice(-MAX_PROJECT_REVISION_RECORDS),
    version: document.version + 1
  };
}

/** A persisted save owns a fresh revision ID; model version and undo stay unchanged. */
export function createSavedRevision(
  document: ProjectDocument,
  reason: string,
  author?: ProjectCheckpointAuthor
): ProjectDocument {
  const appended = appendRevision(document, reason);
  return createCheckpoint(
    { ...appended, version: document.version },
    reason,
    author
  );
}

/**
 * A save point that is also a new model version: the shape a live room's
 * named checkpoint takes, since other members must see the version advance.
 */
export function createAdvancingSavePoint(
  document: ProjectDocument,
  reason: string,
  author?: ProjectCheckpointAuthor
): ProjectDocument {
  return createCheckpoint(appendRevision(document, reason), reason, author);
}

/**
 * The reasons {@link createSavedRevision} and {@link createAdvancingSavePoint}
 * record for a requested reason, so a server can check a save point a browser
 * minted without re-deriving the clamping rules.
 */
export function savePointReasons(reason: string): {
  revision: string;
  checkpoint: string;
} {
  return {
    revision: boundedHistoryReason(reason),
    checkpoint: boundedHistoryReason(reason.trim() || 'Saved')
  };
}

/**
 * `live` carrying the save points an account echo minted that it lacks.
 *
 * An account Save checkpoints the document it was sent. When edits land while
 * that request is in flight, `live` is the document to keep — adopting the
 * echo would erase them — but it has to take the new save point along, or the
 * next fenced autosave replaces the account copy and the named save vanishes
 * from both. The echo's revisions go first, so the newest revision still names
 * the newest model: the edits' own revisions follow the one the save minted.
 */
export function withEchoedSavePoints(
  live: ProjectDocument,
  echo: ProjectDocument
): ProjectDocument {
  const revisionIds = new Set(
    echo.revisions.map((revision) => revision.revisionId)
  );
  const checkpointIds = new Set(
    echo.checkpoints.map((checkpoint) => checkpoint.checkpointId)
  );
  const liveCheckpoints = new Map(
    live.checkpoints.map((checkpoint) => [checkpoint.checkpointId, checkpoint])
  );
  return {
    ...live,
    revisions: [
      ...echo.revisions,
      ...live.revisions.filter(
        (revision) => !revisionIds.has(revision.revisionId)
      )
    ].slice(-MAX_PROJECT_REVISION_RECORDS),
    // A save point both hold keeps the live copy: it is the newer one, and
    // may have been renamed (L03) while the save was in flight.
    checkpoints: [
      ...echo.checkpoints.map(
        (checkpoint) =>
          liveCheckpoints.get(checkpoint.checkpointId) ?? checkpoint
      ),
      ...live.checkpoints.filter(
        (checkpoint) => !checkpointIds.has(checkpoint.checkpointId)
      )
    ].slice(-MAX_PROJECT_CHECKPOINTS)
  };
}

/**
 * L08: chooses the drawing sheets this project's share links show. A forward
 * write like a save point: one revision, the version advanced, no undo entry,
 * so it syncs like any edit and the next snapshot a link serves carries it.
 */
export function setShareLinkSheets(
  document: ProjectDocument,
  sheetIds: readonly string[]
): ProjectDocument {
  const next = withShareLinkSheets(document, sheetIds);
  return next === document
    ? document
    : appendRevision(next, 'Choose drawings for share links');
}

/**
 * The save point a user's Save makes. A checkpoint names a revision, and a
 * document can arrive with none — a conflict recovery copy is born that way —
 * so where there is nothing to name, the save mints the revision first instead
 * of refusing. That refusal used to surface as "Cannot create a checkpoint
 * without a revision. Saved on this device." on every save of such a project,
 * including Save to my account, which never reached the account at all.
 */
export function createSavePoint(
  document: ProjectDocument,
  reason: string,
  author?: ProjectCheckpointAuthor
): ProjectDocument {
  return document.revisions.length === 0
    ? createSavedRevision(document, reason, author)
    : createCheckpoint(document, reason, author);
}

/** Records a durable save point without changing model or undo semantics. */
export function createCheckpoint(
  document: ProjectDocument,
  reason: string,
  author?: ProjectCheckpointAuthor
): ProjectDocument {
  const latestRevision = document.revisions.at(-1);
  if (!latestRevision) {
    throw new Error('Cannot create a checkpoint without a revision.');
  }
  const normalizedReason = boundedHistoryReason(reason.trim() || 'Saved');
  const previous = document.checkpoints.at(-1);
  if (
    previous?.documentVersion === document.version &&
    previous.revisionId === latestRevision.revisionId &&
    previous.reason === normalizedReason
  ) {
    return document;
  }
  const recordedAuthor = author ? checkpointAuthor(author) : undefined;
  return {
    ...document,
    checkpoints: [
      ...document.checkpoints,
      {
        checkpointId: createId('checkpoint'),
        revisionId: latestRevision.revisionId,
        documentVersion: document.version,
        createdAt: nowIso(),
        reason: normalizedReason,
        ...(recordedAuthor ? { author: recordedAuthor } : {})
      }
    ].slice(-MAX_PROJECT_CHECKPOINTS)
  };
}

function boundedText(value: string | undefined, max: number): string | null {
  // Control characters would let a name break the row it is shown in.
  // eslint-disable-next-line no-control-regex
  const text = value?.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The author fields a save point records, bounded to what
 * `isProjectCheckpointAuthor` accepts; undefined when nothing is left.
 */
export function checkpointAuthor(
  author: ProjectCheckpointAuthor
): ProjectCheckpointAuthor | undefined {
  const userId = boundedText(author.userId, 200);
  const name = boundedText(author.name, MAX_CHECKPOINT_AUTHOR_NAME_LENGTH);
  const device = boundedText(
    author.device,
    MAX_CHECKPOINT_AUTHOR_DEVICE_LENGTH
  );
  const recorded: ProjectCheckpointAuthor = {
    ...(userId ? { userId } : {}),
    ...(name ? { name } : {}),
    ...(device ? { device } : {})
  };
  return Object.keys(recorded).length ? recorded : undefined;
}

/**
 * Renames a save point (L03). The name is shown in place of the reason the
 * save was made with; an empty name clears it, so the reason shows again.
 *
 * A forward write, not an undoable edit: like the save point itself it is a
 * record of the timeline, which undo never rewinds (`checkpoints` is not a
 * history field), and it advances the version so the account, the room and
 * every other device take it like any other change.
 */
export function renameCheckpoint(
  document: ProjectDocument,
  checkpointId: string,
  name: string
): ProjectDocument {
  const index = document.checkpoints.findIndex(
    (checkpoint) => checkpoint.checkpointId === checkpointId
  );
  if (index < 0) throw new Error('That save point is not in this project.');
  const current = document.checkpoints[index]!;
  const next = boundedText(name, MAX_CHECKPOINT_NAME_LENGTH);
  // A name equal to the reason is no name at all.
  const recorded = next === null || next === current.reason ? null : next;
  if ((current.name ?? null) === recorded) return document;
  const { name: _previous, ...rest } = current;
  const renamed: ProjectCheckpoint = recorded
    ? { ...rest, name: recorded }
    : rest;
  return appendRevision(
    {
      ...document,
      checkpoints: document.checkpoints.map((checkpoint, at) =>
        at === index ? renamed : checkpoint
      )
    },
    'Rename save point'
  );
}

/**
 * A stored save point with any malformed optional field dropped, so a bad
 * name or author never costs the save point itself; null when the save point
 * is malformed.
 */
function storedCheckpoint(value: unknown): ProjectCheckpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { name, author, ...base } = value as Record<string, unknown>;
  if (!isProjectCheckpoint(base)) return null;
  const candidate = {
    ...base,
    ...(name !== undefined ? { name } : {}),
    ...(author !== undefined ? { author } : {})
  };
  if (isProjectCheckpoint(candidate)) return candidate;
  return {
    ...base,
    ...(name !== undefined && isProjectCheckpoint({ ...base, name })
      ? { name: name as string }
      : {}),
    ...(author !== undefined && isProjectCheckpointAuthor(author)
      ? { author }
      : {})
  };
}

export function attachDerivedState(
  document: ProjectDocument,
  derived: ProjectDocument['derived']
): ProjectDocument {
  // Derived state is a disposable projection; attaching it intentionally does
  // not bump `version`, so consumers can tell model edits from re-derivation.
  // Reference repairs and warning attribution are both advice to the session
  // that computed them; stripping them here keeps stale lists out of saved and
  // replayed documents.
  const {
    sketchGeometry,
    referenceRepairs: _referenceRepairs,
    faceReferenceRepairs: _faceReferenceRepairs,
    edgeHashRepairs: _edgeHashRepairs,
    featureWarnings: _featureWarnings,
    ...persisted
  } = derived;
  if (
    sketchGeometry?.projectId === document.projectId &&
    sketchGeometry.documentVersion === document.version
  ) {
    // Keep live display geometry through immutable command copies, but never
    // serialize it into JSON, structuredClone/IDB, native files or history.
    Object.defineProperty(persisted, 'sketchGeometry', {
      value: sketchGeometry,
      enumerable: false,
      configurable: true
    });
  }
  return { ...document, derived: persisted };
}

export function getLatestSketchId(
  document: ProjectDocument
): SketchId | undefined {
  return document.sketchOrder.at(-1);
}

export function getLatestBodyId(document: ProjectDocument): BodyId | undefined {
  return document.bodyOrder.at(-1);
}

// ---------------------------------------------------------------------------
// Expression evaluation.
// ---------------------------------------------------------------------------

const DEG_TO_RAD = Math.PI / 180;

/**
 * F05: the kinds of a scope's typed parameters, carried on the scope object
 * itself under a non-enumerable symbol key. Every consumer keeps passing the
 * same `Record<string, number>`, and keys, JSON and deep equality never see
 * it. A copy must carry it on explicitly:
 * `withParameterKinds({ ...scope }, parameterKindsOf(scope))`.
 */
const PARAMETER_KINDS = Symbol.for('openzcad.parameterKinds');
type KindedScope = Record<string, number> & {
  [PARAMETER_KINDS]?: Readonly<Record<string, ParameterKind>>;
};

/** Marks `scope`'s typed parameters with their kinds; returns `scope`. */
export function withParameterKinds(
  scope: Record<string, number>,
  kinds: Readonly<Record<string, ParameterKind>>
): Record<string, number> {
  Object.defineProperty(scope, PARAMETER_KINDS, {
    value: kinds,
    enumerable: false,
    configurable: true,
    writable: true
  });
  return scope;
}

/** The kinds a scope carries for its typed parameters (none: all unitless). */
export function parameterKindsOf(
  scope: Record<string, number>
): Readonly<Record<string, ParameterKind>> {
  return (scope as KindedScope)[PARAMETER_KINDS] ?? {};
}

/**
 * A value moving through the expression parser: a plain number plus integer
 * exponents of length and angle. Plain numbers, scope parameters and `pi`
 * are dimensionless; unit suffixes introduce length (`mm`, `cm`, `m`,
 * `in`/`inch`, `ft`/`foot`/`feet`, `'`/`"` and their long/plural spellings)
 * or angle (`deg`, `rad` and their long/plural spellings). Dimensions exist
 * only to refuse incoherent arithmetic through the evaluator's usual thrown
 * errors — the public result is always a plain number in document units
 * (angles in degrees, matching every `angleDeg` field in the app).
 */
interface ExpressionQuantity {
  value: number;
  length: number;
  angle: number;
}

const quantity = (
  value: number,
  length = 0,
  angle = 0
): ExpressionQuantity => ({ value, length, angle });

/** Human-readable dimension for refusal messages. */
function describeDimension(value: ExpressionQuantity): string {
  if (value.length === 0 && value.angle === 0) return 'number';
  if (value.length === 1 && value.angle === 0) return 'length';
  if (value.length === 2 && value.angle === 0) return 'area';
  if (value.length === 0 && value.angle === 1) return 'angle';
  const parts: string[] = [];
  if (value.length !== 0) parts.push(`length^${value.length}`);
  if (value.angle !== 0) parts.push(`angle^${value.angle}`);
  return parts.join(' * ');
}

/**
 * Refuses incoherent arithmetic on the evaluator's existing thrown-error
 * path: `length ± angle`, `number ± length`, `length * angle`, dimensioned
 * exponents and the like. Inputs that evaluated successfully before
 * dimensions existed are all dimensionless, so they never reach this.
 */
function incompatibleDimensions(
  what: string,
  left: ExpressionQuantity,
  right?: ExpressionQuantity
): Error {
  const detail =
    right === undefined
      ? `${describeDimension(left)}.`
      : `${describeDimension(left)} and ${describeDimension(right)}.`;
  return new Error(`Incompatible dimensions in expression: ${what} ${detail}`);
}

/** Millimetres per length suffix (lowercase; lookup lowercases first). */
const EXPRESSION_LENGTH_UNITS: Record<string, number> = {
  mm: 1,
  millimeter: 1,
  millimetre: 1,
  millimeters: 1,
  millimetres: 1,
  cm: 10,
  centimeter: 10,
  centimetre: 10,
  centimeters: 10,
  centimetres: 10,
  m: 1000,
  meter: 1000,
  metre: 1000,
  meters: 1000,
  metres: 1000,
  in: 25.4,
  inch: 25.4,
  inches: 25.4,
  ft: 304.8,
  foot: 304.8,
  feet: 304.8
};

/** Degrees per angle suffix (lowercase; lookup lowercases first). */
const EXPRESSION_ANGLE_UNITS: Record<string, number> = {
  deg: 1,
  degree: 1,
  degrees: 1,
  rad: 180 / Math.PI,
  radian: 180 / Math.PI,
  radians: 180 / Math.PI
};

/**
 * Whether an identifier token in unit position names a unit. Used both when
 * evaluating (`5 mm` is a quantity) and when renaming (`5 mm` keeps its
 * suffix while a bare `mm` parameter read is rewritten). Unit names are
 * deliberately NOT reserved parameter names, so a parameter called `m` still
 * resolves bare — only the number-adjacent suffix position reads as a unit.
 */
function isUnitSuffix(name: string): boolean {
  const suffix = name.toLowerCase();
  // Own entries only: a suffix such as `constructor` is no unit.
  return (
    ownEntry(EXPRESSION_LENGTH_UNITS, suffix) !== undefined ||
    ownEntry(EXPRESSION_ANGLE_UNITS, suffix) !== undefined
  );
}

/** Trigonometry takes degrees — the conventional unit in CAD parameter tables. */
const EXPRESSION_FUNCTIONS: Record<
  string,
  {
    arity: 'unary' | 'binary' | 'variadic' | 'nullary';
    apply: (args: ExpressionQuantity[]) => ExpressionQuantity;
  }
> = {
  require_min: {
    arity: 'variadic',
    apply: (args) => {
      const [value, minimum] = args;
      if (
        args.length !== 2 ||
        !args.every((arg) => Number.isFinite(arg.value))
      ) {
        throw new Error('require_min needs a finite value and minimum.');
      }
      if (
        value!.length !== minimum!.length ||
        value!.angle !== minimum!.angle
      ) {
        throw incompatibleDimensions(
          'require_min needs matching dimensions',
          value!,
          minimum
        );
      }
      if (value!.value < minimum!.value) {
        throw new Error(
          `Parameter value ${value!.value} must be at least ${minimum!.value}.`
        );
      }
      return value!;
    }
  },
  require_one_of: {
    arity: 'variadic',
    apply: (args) => {
      const [value, ...supported] = args;
      if (
        supported.length === 0 ||
        !args.every((arg) => Number.isFinite(arg.value))
      ) {
        throw new Error(
          'require_one_of needs a finite value and at least one supported value.'
        );
      }
      for (const option of supported) {
        if (option.length !== value!.length || option.angle !== value!.angle) {
          throw incompatibleDimensions(
            'require_one_of needs matching dimensions',
            value!,
            option
          );
        }
      }
      if (!supported.some((option) => option.value === value!.value)) {
        throw new Error(
          `Parameter value ${value!.value} is unsupported; supported values: ${supported.map((option) => option.value).join(', ')}.`
        );
      }
      return value!;
    }
  },
  abs: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.abs(a!.value), a!.length, a!.angle)
  },
  sqrt: {
    arity: 'unary',
    apply: ([a]) => {
      // Plain numbers keep the legacy path exactly (sqrt(-1) still fails on
      // the finite-result check); only even length powers narrow further.
      if (a!.angle !== 0 || a!.length % 2 !== 0) {
        throw incompatibleDimensions('cannot take the square root of', a!);
      }
      return quantity(Math.sqrt(a!.value), a!.length / 2, 0);
    }
  },
  floor: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.floor(a!.value), a!.length, a!.angle)
  },
  ceil: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.ceil(a!.value), a!.length, a!.angle)
  },
  round: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.round(a!.value), a!.length, a!.angle)
  },
  sin: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.sin(toDegrees('sin', a!)))
  },
  cos: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.cos(toDegrees('cos', a!)))
  },
  tan: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.tan(toDegrees('tan', a!)))
  },
  asin: {
    arity: 'unary',
    apply: ([a]) => quantity(degreesFromUnitInterval('asin', a!))
  },
  acos: {
    arity: 'unary',
    apply: ([a]) => quantity(degreesFromUnitInterval('acos', a!))
  },
  atan: {
    arity: 'unary',
    apply: ([a]) => {
      rejectDimensioned('atan', a!);
      return quantity(Math.atan(a!.value) / DEG_TO_RAD);
    }
  },
  atan2: {
    arity: 'binary',
    apply: ([y, x]) => {
      if (y!.length !== x!.length || y!.angle !== x!.angle) {
        throw incompatibleDimensions(
          'atan2() needs both coordinates with matching dimensions',
          y!,
          x
        );
      }
      return quantity(Math.atan2(y!.value, x!.value) / DEG_TO_RAD);
    }
  },
  mod: {
    arity: 'binary',
    apply: ([a, b]) => {
      if (a!.length !== b!.length || a!.angle !== b!.angle) {
        throw incompatibleDimensions('mod() needs matching dimensions', a!, b);
      }
      if (b!.value === 0) {
        throw new Error('mod() divisor must not be zero.');
      }
      // Floored (sign-of-divisor) remainder, so negative dividends wrap
      // instead of going negative the way a truncated remainder would.
      return quantity(
        a!.value - b!.value * Math.floor(a!.value / b!.value),
        a!.length,
        a!.angle
      );
    }
  },
  avg: {
    arity: 'variadic',
    apply: (args) => {
      if (args.length === 0) {
        throw new Error('avg() expects at least one argument.');
      }
      const [first, ...rest] = args;
      for (const other of rest) {
        if (other.length !== first!.length || other.angle !== first!.angle) {
          throw incompatibleDimensions(
            'avg() needs matching dimensions',
            first!,
            other
          );
        }
      }
      const total = args.reduce((sum, arg) => sum + arg.value, 0);
      return quantity(total / args.length, first!.length, first!.angle);
    }
  },
  sign: {
    arity: 'unary',
    apply: ([a]) => quantity(Math.sign(a!.value))
  },
  pi: {
    arity: 'nullary',
    apply: () => quantity(Math.PI)
  },
  min: {
    arity: 'variadic',
    apply: (args) =>
      requireMatchingDimensions(
        'min',
        args,
        Math.min(...args.map((arg) => arg.value))
      )
  },
  max: {
    arity: 'variadic',
    apply: (args) =>
      requireMatchingDimensions(
        'max',
        args,
        Math.max(...args.map((arg) => arg.value))
      )
  }
};

/** Reads a trig argument as degrees: angles convert, plain numbers keep the legacy degree meaning. */
function toDegrees(name: string, arg: ExpressionQuantity): number {
  if (arg.length !== 0) {
    throw incompatibleDimensions(
      `${name}() expects an angle or a number in degrees, not`,
      arg
    );
  }
  // An angle quantity already stores degrees; a plain number IS degrees.
  return arg.value * DEG_TO_RAD;
}

/** Inverse trig takes a plain unit-interval number and returns degrees. */
function degreesFromUnitInterval(
  name: 'asin' | 'acos',
  arg: ExpressionQuantity
): number {
  rejectDimensioned(name, arg);
  if (!(arg.value >= -1 && arg.value <= 1)) {
    throw new Error(`${name}() expects an argument between -1 and 1.`);
  }
  const radians = name === 'asin' ? Math.asin(arg.value) : Math.acos(arg.value);
  return radians / DEG_TO_RAD;
}

function rejectDimensioned(name: string, arg: ExpressionQuantity): void {
  if (arg.length !== 0 || arg.angle !== 0) {
    throw incompatibleDimensions(`${name}() expects a plain number, not`, arg);
  }
}

/** Shared min/max tail: every argument must share one dimension. */
function requireMatchingDimensions(
  name: string,
  args: ExpressionQuantity[],
  value: number
): ExpressionQuantity {
  const [first, ...rest] = args;
  for (const other of rest) {
    if (other.length !== first!.length || other.angle !== first!.angle) {
      throw incompatibleDimensions(
        `${name}() needs matching dimensions`,
        first!,
        other
      );
    }
  }
  // With no arguments Math.min/max yields ±Infinity, which the top-level
  // finite-result check refuses exactly as it did before dimensions existed.
  return quantity(value, first?.length ?? 0, first?.angle ?? 0);
}

const EXPRESSION_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  PI: Math.PI
};

export const RESERVED_IDENTIFIERS: ReadonlySet<string> = new Set([
  ...Object.keys(EXPRESSION_FUNCTIONS),
  ...Object.keys(EXPRESSION_CONSTANTS)
]);

type ExpressionToken =
  | { type: 'number'; value: number }
  | { type: 'identifier'; name: string }
  | { type: 'operator'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'comma' }
  /** A feet/inch symbol directly after a number: `'`/`′` is foot, `"`/`″` is inch. */
  | { type: 'quote'; value: "'" | '"' }
  | { type: 'paren'; value: '(' | ')' };

function tokenizeExpression(expression: string): ExpressionToken[] {
  if (expression.length > 4_096)
    throw new Error('Expression exceeds the 4096 character limit.');
  const tokens: ExpressionToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const char = expression[index]!;

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (
      char === '+' ||
      char === '-' ||
      char === '*' ||
      char === '/' ||
      char === '^'
    ) {
      tokens.push({ type: 'operator', value: char });
      index += 1;
      continue;
    }

    if (char === ',') {
      tokens.push({ type: 'comma' });
      index += 1;
      continue;
    }

    // A feet/inch mark is a unit only directly after a number; anywhere else
    // it is not expression text at all and is refused like any other
    // unexpected character, as it was before units existed.
    if (
      (char === "'" || char === '′' || char === '"' || char === '″') &&
      tokens.at(-1)?.type === 'number'
    ) {
      tokens.push({
        type: 'quote',
        value: char === "'" || char === '′' ? "'" : '"'
      });
      index += 1;
      continue;
    }

    if (char === '(' || char === ')') {
      tokens.push({ type: 'paren', value: char });
      index += 1;
      continue;
    }

    const numberMatch = /^(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(
      expression.slice(index)
    );
    if (numberMatch) {
      tokens.push({ type: 'number', value: Number(numberMatch[0]) });
      index += numberMatch[0].length;
      continue;
    }

    const identifierMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(
      expression.slice(index)
    );
    if (identifierMatch) {
      tokens.push({ type: 'identifier', name: identifierMatch[0] });
      index += identifierMatch[0].length;
      continue;
    }

    throw new Error(`Unexpected character "${char}" in expression.`);
  }

  // Every recursive grammar edge consumes a token; a token budget also bounds
  // long unary/power chains that a parenthesis-only guard would miss.
  if (tokens.length > 256)
    throw new Error('Expression exceeds the 256 token limit.');
  return tokens;
}

/**
 * Options for {@link evaluateExpression}. Everything is optional so every
 * existing two-argument call keeps its meaning: unit-free expressions never
 * consult `documentUnits`, and without it a length suffix is refused (as
 * every suffix was before) instead of being read in an assumed unit.
 */
export interface ExpressionOptions {
  /**
   * Document units that unit-suffixed quantities convert into. Scope values
   * are already document-unit numbers and pass through untouched.
   */
  documentUnits?: UnitSystem;
}

/**
 * Parses and evaluates an expression to a dimensioned quantity. Shared by
 * {@link evaluateExpression} and {@link getExpressionDimensions} so the
 * value and its dimensions always agree and throw on the same path.
 */
function parseExpressionQuantity(
  expression: string,
  scope: Record<string, number>,
  documentUnits: UnitSystem | undefined,
  trace?: ExpressionTrace
): ExpressionQuantity {
  const tokens = tokenizeExpression(expression);
  let position = 0;
  let callError: Error | undefined;

  const peek = (): ExpressionToken | undefined => tokens[position];
  const next = (): ExpressionToken => {
    const token = tokens[position];
    if (!token) {
      throw new Error('Unexpected end of expression.');
    }
    position += 1;
    return token;
  };

  /** Converts a raw suffixed number into document units with its dimension. */
  function applyUnitSuffix(raw: number, suffix: string): ExpressionQuantity {
    const lowered = suffix.toLowerCase();
    const millimeters = ownEntry(EXPRESSION_LENGTH_UNITS, lowered);
    if (millimeters !== undefined) {
      if (documentUnits === undefined) {
        throw new Error(
          `A "${suffix}" length needs the document's units, which this field does not know; enter the value in document units.`
        );
      }
      return quantity(
        (raw * millimeters) / millimetresPerUnit(documentUnits),
        1,
        0
      );
    }
    const degrees = ownEntry(EXPRESSION_ANGLE_UNITS, lowered);
    if (degrees !== undefined) {
      return quantity(raw * degrees, 0, 1);
    }
    // Unreachable: callers check isUnitSuffix first.
    throw new Error(`Unknown unit "${suffix}" in expression.`);
  }

  /**
   * Reads the optional unit after a numeric literal. A bare identifier keeps
   * its legacy meaning (scope parameter or a throw), so a parameter called
   * `m` still resolves bare while `5 m` is five metres — an input that
   * previously threw either way.
   */
  function parseQuantitySuffix(raw: number): ExpressionQuantity {
    const following = peek();
    if (following?.type === 'identifier' && isUnitSuffix(following.name)) {
      position += 1;
      return applyUnitSuffix(raw, following.name);
    }
    if (following?.type === 'quote') {
      position += 1;
      return applyUnitSuffix(raw, following.value === "'" ? 'ft' : 'in');
    }
    return quantity(raw);
  }

  function parseCall(name: string): ExpressionQuantity {
    const fn = ownEntry(EXPRESSION_FUNCTIONS, name);
    if (!fn) {
      throw new Error(`Unknown function "${name}" in expression.`);
    }
    const args: ExpressionQuantity[] = [];
    const closing = peek();
    if (closing?.type !== 'paren' || closing.value !== ')') {
      args.push(parseAdditive());
      for (;;) {
        const token = peek();
        if (token?.type === 'comma') {
          position += 1;
          args.push(parseAdditive());
          continue;
        }
        break;
      }
    }
    const end = next();
    if (end.type !== 'paren' || end.value !== ')') {
      throw new Error(`Expected ")" after arguments to ${name}().`);
    }
    if (fn.arity === 'unary' && args.length !== 1) {
      throw new Error(`${name}() expects exactly one argument.`);
    }
    if (fn.arity === 'binary' && args.length !== 2) {
      throw new Error(`${name}() expects exactly two arguments.`);
    }
    if (fn.arity === 'nullary' && args.length !== 0) {
      throw new Error(`${name}() takes no arguments.`);
    }
    trace?.(name, args);
    try {
      return fn.apply(args);
    } catch (error) {
      // Finish parsing before reporting a value/domain failure. Otherwise a
      // failed guard can hide malformed trailing syntax from field guidance.
      callError ??= error instanceof Error ? error : new Error(String(error));
      return quantity(Number.NaN);
    }
  }

  function parsePrimary(): ExpressionQuantity {
    const token = next();
    if (token.type === 'number') {
      let result = parseQuantitySuffix(token.value);
      // Juxtaposed quantities add: `1' 2"` reads as one foot plus two inches.
      // Only dimensioned quantities juxtapose (`5 3` still throws), and
      // juxtaposition never means multiplication (`2 (3)` still throws).
      while (result.length !== 0 || result.angle !== 0) {
        const juxtaposed = peek();
        if (juxtaposed?.type !== 'number') {
          break;
        }
        position += 1;
        const following = parseQuantitySuffix(juxtaposed.value);
        if (following.length === 0 && following.angle === 0) {
          throw new Error('Unexpected trailing tokens in expression.');
        }
        trace?.('juxtapose', [result, following]);
        if (
          result.length !== following.length ||
          result.angle !== following.angle
        ) {
          throw incompatibleDimensions('cannot add', result, following);
        }
        result = quantity(
          result.value + following.value,
          result.length,
          result.angle
        );
      }
      return result;
    }
    if (token.type === 'identifier') {
      const following = peek();
      if (following?.type === 'paren' && following.value === '(') {
        position += 1;
        return parseCall(token.name);
      }
      const constant = ownEntry(EXPRESSION_CONSTANTS, token.name);
      if (constant !== undefined) {
        return quantity(constant);
      }
      // Only the scope's own names: an inherited member is no parameter.
      const value = ownEntry(scope, token.name);
      if (value === undefined) {
        throw new Error(`Unknown identifier "${token.name}" in expression.`);
      }
      // A typed parameter (F05) brings its dimension; unitless ones and any
      // plain scope value stay dimensionless, exactly as before v21.
      const kinds = (scope as KindedScope)[PARAMETER_KINDS];
      const kind = kinds ? ownEntry(kinds, token.name) : undefined;
      return quantity(
        value,
        kind === 'length' ? 1 : 0,
        kind === 'angle' ? 1 : 0
      );
    }
    if (token.type === 'paren' && token.value === '(') {
      const value = parseAdditive();
      const closing = next();
      if (closing.type !== 'paren' || closing.value !== ')') {
        throw new Error('Expected closing parenthesis in expression.');
      }
      return value;
    }
    throw new Error('Unexpected token in expression.');
  }

  function parsePower(): ExpressionQuantity {
    const base = parsePrimary();
    const token = peek();
    if (token?.type === 'operator' && token.value === '^') {
      position += 1;
      // Right-associative: 2^3^2 = 2^(3^2).
      const exponent = parseUnary();
      trace?.('^', [base, exponent]);
      if (exponent.length !== 0 || exponent.angle !== 0) {
        throw incompatibleDimensions(
          'the exponent must be a plain number, not',
          exponent
        );
      }
      if (base.length === 0 && base.angle === 0) {
        return quantity(Math.pow(base.value, exponent.value));
      }
      if (base.angle !== 0) {
        throw incompatibleDimensions('cannot raise an angle to a power', base);
      }
      if (!Number.isInteger(exponent.value)) {
        throw incompatibleDimensions(
          `cannot raise ${describeDimension(base)} to a non-integer power`,
          base
        );
      }
      return quantity(
        Math.pow(base.value, exponent.value),
        base.length * exponent.value,
        0
      );
    }
    return base;
  }

  function parseUnary(): ExpressionQuantity {
    const token = peek();
    if (
      token?.type === 'operator' &&
      (token.value === '-' || token.value === '+')
    ) {
      position += 1;
      const operand = parseUnary();
      return token.value === '-'
        ? quantity(-operand.value, operand.length, operand.angle)
        : operand;
    }
    return parsePower();
  }

  function parseMultiplicative(): ExpressionQuantity {
    let value = parseUnary();
    for (;;) {
      const token = peek();
      if (
        token?.type !== 'operator' ||
        (token.value !== '*' && token.value !== '/')
      ) {
        return value;
      }
      position += 1;
      const right = parseUnary();
      trace?.(token.value, [value, right]);
      const scaled =
        (value.angle !== 0 && (right.length !== 0 || right.angle !== 0)) ||
        (right.angle !== 0 && (value.length !== 0 || value.angle !== 0));
      if (scaled) {
        throw incompatibleDimensions(
          token.value === '*' ? 'cannot multiply' : 'cannot divide',
          value,
          right
        );
      }
      value =
        token.value === '*'
          ? quantity(
              value.value * right.value,
              value.length + right.length,
              value.angle + right.angle
            )
          : quantity(
              value.value / right.value,
              value.length - right.length,
              value.angle - right.angle
            );
    }
  }

  function parseAdditive(): ExpressionQuantity {
    let value = parseMultiplicative();
    for (;;) {
      const token = peek();
      if (
        token?.type !== 'operator' ||
        (token.value !== '+' && token.value !== '-')
      ) {
        return value;
      }
      position += 1;
      const right = parseMultiplicative();
      trace?.(token.value, [value, right]);
      if (value.length !== right.length || value.angle !== right.angle) {
        throw incompatibleDimensions(
          token.value === '+' ? 'cannot add' : 'cannot subtract',
          value,
          right
        );
      }
      value = quantity(
        token.value === '+'
          ? value.value + right.value
          : value.value - right.value,
        value.length,
        value.angle
      );
    }
  }

  const result = parseAdditive();
  if (position < tokens.length) {
    // `2,5` stops at the comma: say what a decimal comma reader needs to
    // know instead of naming the tokens. The comma is never accepted.
    if (
      tokens[position]?.type === 'comma' &&
      tokens[position - 1]?.type === 'number' &&
      tokens[position + 1]?.type === 'number'
    ) {
      throw new Error(
        'Unexpected trailing tokens in expression: use a point for decimals (2.5, not 2,5).'
      );
    }
    throw new Error('Unexpected trailing tokens in expression.');
  }
  if (callError !== undefined) throw callError;
  return result;
}

/**
 * Evaluates a parameter expression supporting numbers, scope variables, the
 * `pi` constant (and `pi()`), unit-suffixed quantities (`5 mm`, `2 cm`,
 * `3 in`, `1 ft`, `1' 2"`, `90deg`, `1.5rad`), function calls (abs, sqrt,
 * floor, ceil, round, min, max, avg, mod, sign, degree-based sin/cos/tan,
 * degree-returning asin/acos/atan/atan2, plus require_min and
 * require_one_of), `+ - * / ^`, juxtaposed-quantity addition (`1' 2"`),
 * unary minus, and parentheses.
 * Implemented as a small recursive-descent parser so untrusted expressions
 * are never executed as JavaScript. Throws on syntax errors, unknown
 * identifiers, and incompatible dimensions.
 */
export function evaluateExpression(
  expression: string,
  scope: Record<string, number>,
  options?: ExpressionOptions
): number {
  const result = parseExpressionQuantity(
    expression,
    scope,
    options?.documentUnits
  );
  if (!Number.isFinite(result.value)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }
  return result.value;
}

/** The dimension exponents of an evaluated expression (length, angle). */
export interface ExpressionDimensions {
  length: number;
  angle: number;
}

/** The quantity a typed field holds. */
export type ExpressionDimension = 'length' | 'angle' | 'number';

/** A typed field: the document's units and the quantity it measures. */
export interface FieldQuantity {
  documentUnits: UnitSystem;
  dimension: ExpressionDimension;
}

/**
 * Evaluates a typed field's expression: unit suffixes convert into the
 * document's units, and a result of another dimension is refused on the
 * evaluator's usual throw path — an angle or an area in a length field, a
 * length or squared angle in an angle field, units in a count field.
 * Unit-free results pass, because bare numbers and
 * parameters are document-unit values (and degrees) by definition.
 *
 * One rule for every owner of a typed field (the keypad, expression inputs),
 * so they cannot disagree about what `5 mm` or `30 deg` means. It is kept out
 * of {@link evaluateExpression} so the kernel worker, which resolves through
 * that, does not carry it inside its size-budgeted chunk.
 */
export function evaluateFieldExpression(
  expression: string,
  scope: Record<string, number>,
  { documentUnits, dimension }: FieldQuantity
): number {
  const { value, length, angle } = parseExpressionQuantity(
    expression,
    scope,
    documentUnits
  );
  if (!Number.isFinite(value)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }
  requireFieldDimension({ value, length, angle }, dimension);
  return value;
}

/**
 * Refuses a result that a field of `dimension` cannot hold. Unit-free
 * results pass every field (bare numbers are document-unit values and
 * degrees by definition); otherwise the dimension must match exactly.
 */
function requireFieldDimension(
  { length, angle }: ExpressionQuantity,
  dimension: ExpressionDimension
): void {
  // `length * (length - 1)` is zero exactly when the length power is 0 or 1.
  const angleField = dimension === 'angle';
  if (
    dimension === 'number'
      ? length !== 0 || angle !== 0
      : angleField
        ? length !== 0 || angle * (angle - 1) !== 0
        : angle !== 0 || length * (length - 1) !== 0
  ) {
    throw new Error(
      `Incompatible dimensions in expression: expected ${dimension === 'number' ? 'a number without units' : angleField ? 'an angle, not a length' : 'a length, not an angle or area'}.`
    );
  }
}

/**
 * Reports the dimensions {@link evaluateExpression} computed for an
 * expression, throwing identically on anything it would refuse. Field
 * owners (e.g. the keypad) use this to refuse a length in an angle field
 * and vice versa; the evaluator itself stays a plain number so every
 * existing two-argument call keeps its meaning.
 */
export function getExpressionDimensions(
  expression: string,
  scope: Record<string, number>,
  options?: ExpressionOptions
): ExpressionDimensions {
  const result = parseExpressionQuantity(
    expression,
    scope,
    options?.documentUnits
  );
  if (!Number.isFinite(result.value)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }
  return { length: result.length, angle: result.angle };
}

/**
 * One operation the parser applied, with its operands' values and
 * dimensions: a function's name, or `+ - * / ^`, or `juxtapose` (`1' 2"`).
 * Unary signs and parentheses are not reported: they keep the dimension.
 */
export type ExpressionTrace = (
  operation: string,
  operands: readonly ExpressionQuantityValue[]
) => void;

/** A value with its length and angle exponents, as the parser holds it. */
export interface ExpressionQuantityValue extends ExpressionDimensions {
  value: number;
}

/**
 * Evaluates like {@link getExpressionDimensions}, reporting every operation
 * to `trace` before it is applied (the unit-conversion audit uses it to find
 * operations that do not commute with a change of length unit). Throws
 * exactly where the evaluator throws.
 */
export function traceExpression(
  expression: string,
  scope: Record<string, number>,
  options: ExpressionOptions | undefined,
  trace: ExpressionTrace
): ExpressionQuantityValue {
  const result = parseExpressionQuantity(
    expression,
    scope,
    options?.documentUnits,
    trace
  );
  if (!Number.isFinite(result.value)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }
  return { ...result };
}

/**
 * The scope variables an expression reads. Functions and constants are
 * filtered out by name; `isValidParameterName` refuses every one of them, so
 * a surviving identifier can only be a parameter reference (or a typo).
 * A unit suffix directly after a number (`5 m`) is the parser's unit, and a
 * name directly before `(` is always a function call (`foo(1)`), so neither
 * is a read of a parameter that happens to share the name.
 * Unparseable input reads nothing rather than throwing — callers here are
 * auditing a document, not evaluating it.
 */
export function expressionIdentifiers(expression: string): string[] {
  let tokens: ExpressionToken[];
  try {
    tokens = tokenizeExpression(expression);
  } catch {
    return [];
  }
  const names: string[] = [];
  tokens.forEach((token, index) => {
    if (token.type !== 'identifier' || RESERVED_IDENTIFIERS.has(token.name)) {
      return;
    }
    if (tokens[index - 1]?.type === 'number' && isUnitSuffix(token.name)) {
      return;
    }
    const next = tokens[index + 1];
    if (next?.type === 'paren' && next.value === '(') return;
    names.push(token.name);
  });
  return names;
}

/** One document node whose stored expressions read a given parameter. */
export interface ParameterReference {
  nodeId: EntityId;
  /** How a refusal names the holder, e.g. `Sketch "Profile"`. */
  label: string;
  /** The reading expressions, in document order, deduplicated. */
  expressions: string[];
}

/**
 * Replaces identifier tokens equal to `oldName` with `newName`, leaving
 * everything else — whitespace, operators, number literals — byte-identical.
 * Scans numbers before identifiers in the same order as `tokenizeExpression`,
 * so the `e5` inside `1e5` is an exponent, never a rename candidate. A unit
 * suffix (`5 mm`) is grammar rather than a parameter read, so it is never
 * renamed even when a parameter shares the unit's name; a bare `mm` still is.
 */
function renameIdentifierInExpression(
  expression: string,
  oldName: string,
  newName: string
): string {
  let out = '';
  let index = 0;
  let previousWasNumber = false;
  while (index < expression.length) {
    const rest = expression.slice(index);
    const numberMatch = /^(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(rest);
    if (numberMatch) {
      out += numberMatch[0];
      index += numberMatch[0].length;
      previousWasNumber = true;
      continue;
    }
    const identifierMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(rest);
    if (identifierMatch) {
      const name = identifierMatch[0];
      const isUnitPosition = previousWasNumber && isUnitSuffix(name);
      // A name before `(` is always a call to the parser, never a read.
      const isCall = /^\s*\(/.test(rest.slice(name.length));
      out += name === oldName && !isUnitPosition && !isCall ? newName : name;
      index += name.length;
      previousWasNumber = false;
      continue;
    }
    out += expression[index];
    index += 1;
    // Whitespace between a number and its suffix still reads as a quantity
    // (`5 mm`), so only a non-space token ends the unit position.
    if (!/\s/.test(expression[index - 1]!)) {
      previousWasNumber = false;
    }
  }
  return out;
}

/**
 * Whether a stored string is an expression that reads `name` right now.
 *
 * Called only for authored expression fields. Reference queries retain the
 * existing requirement that an expression evaluate against the live scope:
 * a broken expression is not currently reading a value a delete would strand.
 * Renames still preserve its identifier tokens so repairing it later works.
 */
function readsParameter(
  candidate: string,
  name: string,
  scope: Record<string, number>,
  documentUnits?: UnitSystem
): boolean {
  if (!expressionIdentifiers(candidate).includes(name)) {
    return false;
  }
  try {
    evaluateExpression(candidate, scope, { documentUnits });
    return true;
  } catch {
    return false;
  }
}

/** How a refusal names the node holding a reference. */
function referenceLabel(node: DocumentNode): string {
  const named = node.name.trim();
  const kind =
    node.kind === 'sketch-object'
      ? 'Sketch object'
      : node.kind.charAt(0).toUpperCase() + node.kind.slice(1);
  return named ? `${kind} "${named}"` : kind;
}

/**
 * Every node still reading `name`, so a caller can refuse to strand them.
 *
 * A parameter's own expression is skipped — deleting `w = 2 * w` strands
 * nothing — but a second parameter written in terms of this one is reported
 * like any other reader.
 */
export function findParameterReferences(
  document: ProjectDocument,
  name: string
): ParameterReference[] {
  const { scope } = getParameterScope(document);
  if (ownEntry(scope, name) === undefined) {
    // An unevaluatable parameter is read by nobody: every expression naming
    // it already fails, so the delete repairs the document rather than
    // breaking it.
    return [];
  }
  const references: ParameterReference[] = [];
  for (const node of Object.values(document.nodes)) {
    if (node.kind === 'parameter' && node.name === name) {
      continue;
    }
    const candidates: string[] = [];
    rewriteNodeExpressions(node, (expression) => {
      candidates.push(expression);
      return expression;
    });
    const expressions: string[] = [];
    for (const candidate of candidates) {
      if (
        !expressions.includes(candidate) &&
        readsParameter(candidate, name, scope, document.units)
      ) {
        expressions.push(candidate);
      }
    }
    if (expressions.length > 0) {
      references.push({
        nodeId: node.id,
        label: referenceLabel(node),
        expressions
      });
    }
  }
  // L09: the document's print clearance can read a parameter as well.
  const clearance = document.printClearance;
  if (
    typeof clearance === 'string' &&
    readsParameter(clearance, name, scope, document.units)
  ) {
    references.push({
      nodeId: document.rootNodeId,
      label: 'The print clearance',
      expressions: [clearance]
    });
  }
  return references;
}

/**
 * F05: why `name` cannot take `quantity` (null clears it to unitless), or
 * null when it can. Every stored expression that names the parameter is
 * re-evaluated with the new quantity: a field of known dimension must still
 * hold its kind (a length parameter in an angle field, a typed count with
 * units), and every other expression must still be dimensionally coherent
 * (`width + 5` once width is a length: a bare number cannot be added to a
 * length). Parameters that read it are re-evaluated the same way.
 */
export function parameterQuantityRefusal(
  document: ProjectDocument,
  name: string,
  quantity: ParameterKind | null
): string | null {
  const target = listParameters(document).find(
    (parameter) => parameter.name === name
  );
  if (!target) return `Parameter "${name}" does not exist.`;
  if (target.toggle && quantity !== null && quantity !== 'number') {
    return 'An on/off parameter is a number (0 or 1); it cannot be a length or an angle.';
  }
  const candidate = cloneDocument(document);
  const parameter = listParameters(candidate).find(
    (entry) => entry.name === name
  )!;
  if (quantity) parameter.quantity = quantity;
  else delete parameter.quantity;
  const before = new Set(getParameterScope(document).errors);
  const { scope, errors } = getParameterScope(candidate);
  const fresh = errors.find((error) => !before.has(error));
  if (fresh) return fresh;
  for (const node of Object.values(candidate.nodes)) {
    if (node.kind === 'parameter') continue;
    let refusal: string | null = null;
    rewriteNodeExpressions(node, (expression, dimension) => {
      if (refusal || !expressionIdentifiers(expression).includes(name)) {
        return expression;
      }
      try {
        const result = parseExpressionQuantity(
          expression,
          scope,
          candidate.units
        );
        if (dimension) requireFieldDimension(result, dimension);
      } catch (error) {
        refusal = `${referenceLabel(node)} uses "${expression}": ${error instanceof Error ? error.message : 'it no longer evaluates.'}`;
      }
      return expression;
    });
    if (refusal) return refusal;
  }
  // L09: the print clearance is a length field of the document itself.
  const clearance = candidate.printClearance;
  if (
    typeof clearance === 'string' &&
    expressionIdentifiers(clearance).includes(name)
  ) {
    try {
      requireFieldDimension(
        parseExpressionQuantity(clearance, scope, candidate.units),
        'length'
      );
    } catch (error) {
      return `The print clearance uses "${clearance}": ${error instanceof Error ? error.message : 'it no longer evaluates.'}`;
    }
  }
  return null;
}

/** One stored expression that uses a typed parameter in a way it cannot hold. */
/**
 * Every object inside `root` keyed to its property path
 * (`data.transform.translation`). An array element with an id is named by
 * it (`constraints[c_12]`), so removing an earlier entry renames nothing.
 */
function objectPaths(root: object): WeakMap<object, string> {
  const paths = new WeakMap<object, string>();
  const stack: [object, string][] = [[root, '']];
  while (stack.length > 0) {
    const [value, path] = stack.pop()!;
    if (paths.has(value)) continue;
    paths.set(value, path);
    const list = Array.isArray(value);
    for (const [key, child] of Object.entries(value)) {
      if (!child || typeof child !== 'object') continue;
      const { id = undefined, constraintId = undefined } = child as {
        id?: unknown;
        constraintId?: unknown;
      };
      const name = typeof id === 'string' ? id : constraintId;
      const segment = list
        ? `[${typeof name === 'string' ? name : key}]`
        : path
          ? `.${key}`
          : key;
      stack.push([child as object, `${path}${segment}`]);
    }
  }
  return paths;
}

export interface TypedParameterMisuse {
  /** The feature that would build from it (null when none does). */
  featureId: FeatureId | null;
  /**
   * Which occurrence this is: the holding node and the field's property
   * path. Labels repeat (two sketch lines with the same expression), so
   * comparisons between documents key on this, not on the message.
   */
  occurrence: string;
  /**
   * The stored expression with parameter reads written as ids, without the
   * holder's label: renaming the holder or a parameter changes the message
   * but not the misuse, while editing the field does.
   */
  detail: string;
  message: string;
}

/**
 * F05: every stored expression that reads a typed parameter and no longer
 * holds its field's dimension (a length parameter as a revolve angle) or is
 * incoherent (`width + 5` with width a length). The command boundary refuses
 * an edit that adds one, and the exact build refuses to build the feature
 * that holds one, so a typed parameter never reaches the kernel as the
 * wrong quantity — whoever authored the feature (a form, the assistant, an
 * API client or an older client's document).
 */
/**
 * An expression with each parameter read written as that parameter's id, so
 * renaming a parameter (which rewrites every expression reading it) leaves
 * the form unchanged while any real edit changes it. Unit suffixes stay as
 * written; unparseable text is returned as is.
 */
function renameStableExpression(
  expression: string,
  parameterIds: ReadonlyMap<string, string>
): string {
  let tokens: ExpressionToken[];
  try {
    tokens = tokenizeExpression(expression);
  } catch {
    return expression;
  }
  return tokens
    .map((token, index) => {
      if (token.type === 'number') return String(token.value);
      if (token.type === 'comma') return ',';
      if (token.type !== 'identifier') return token.value;
      // A unit suffix and a call (`foo(1)`) are not parameter reads, and a
      // rename leaves them as written.
      const next = tokens[index + 1];
      const notRead =
        (tokens[index - 1]?.type === 'number' && isUnitSuffix(token.name)) ||
        (next?.type === 'paren' && next.value === '(');
      const id = notRead ? undefined : parameterIds.get(token.name);
      return id ? `#${id}` : token.name;
    })
    .join(' ');
}

export function typedParameterMisuse(
  document: ProjectDocument
): TypedParameterMisuse[] {
  const parameters = listParameters(document);
  // Most documents type nothing: skip the whole-scope evaluation, which runs
  // for both sides of every command.
  if (!parameters.some((parameter) => parameter.quantity)) return [];
  const { scope } = getParameterScope(document);
  const typed = new Set(Object.keys(parameterKindsOf(scope)));
  const parameterIds = new Map(
    parameters.map((parameter) => [
      parameter.name,
      String(parameter.parameterId)
    ])
  );
  if (typed.size === 0) return [];
  const sketchFeature = new Map<string, FeatureId>();
  for (const feature of listFeaturesInOrder(document)) {
    if (feature.data.featureKind === 'sketch') {
      sketchFeature.set(String(feature.data.sketchId), feature.featureId);
    }
  }
  const owner = (node: DocumentNode): FeatureId | null => {
    if (node.kind === 'feature') return node.featureId;
    if (node.kind === 'sketch')
      return sketchFeature.get(String(node.sketchId)) ?? null;
    if (node.kind === 'sketch-object') {
      const parent = node.parentId
        ? getNode(document, node.parentId)
        : undefined;
      return parent?.kind === 'sketch'
        ? (sketchFeature.get(String(parent.sketchId)) ?? null)
        : null;
    }
    return null;
  };
  const misuse: TypedParameterMisuse[] = [];
  // Parameters too: `length = later` typed a length is a misuse once `later`
  // is an angle, though the scope reports it only as a failed parameter.
  for (const node of Object.values(document.nodes)) {
    let paths: WeakMap<object, string> | null = null;
    rewriteNodeExpressions(node, (expression, dimension, site) => {
      if (!expressionIdentifiers(expression).some((name) => typed.has(name))) {
        return expression;
      }
      try {
        const result = parseExpressionQuantity(
          expression,
          scope,
          document.units
        );
        if (dimension) requireFieldDimension(result, dimension);
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : 'it no longer evaluates.';
        misuse.push({
          featureId: owner(node),
          occurrence: `${node.id}:${(paths ??= objectPaths(node)).get(site.container) ?? '?'}.${site.key}`,
          detail: renameStableExpression(expression, parameterIds),
          message: `${referenceLabel(node)} uses "${expression}": ${reason}`
        });
      }
      return expression;
    });
  }
  return misuse;
}

/**
 * The first typed-parameter misuse `after` has that `before` did not, or
 * null: what a command must not introduce. Misuse already present (a document
 * from elsewhere) does not block an unrelated edit; the build refuses it.
 */
export function newTypedParameterMisuse(
  before: ProjectDocument,
  after: ProjectDocument
): string | null {
  const found = typedParameterMisuse(after);
  if (found.length === 0) return null;
  // Same field, same expression, same complaint: an occurrence the edit did
  // not introduce. Keyed per node and field, as labels and messages repeat,
  // and without the label, which a rename changes.
  const key = (entry: TypedParameterMisuse) =>
    `${entry.occurrence}\u0000${entry.detail}`;
  const known = new Set(typedParameterMisuse(before).map(key));
  return found.find((entry) => !known.has(key(entry)))?.message ?? null;
}

/** Unitless parameters one expression may read and still be re-checked per suggestion. */
const MAX_SUGGESTION_SHARED_READS = 16;

/**
 * F05: the quantity each unitless parameter most plausibly measures, offered
 * to the owner rather than applied: what its own expression carries
 * (`12 mm`, `30 deg`), else the one dimension every field that reads it
 * agrees on. A parameter is left out when it is typed or a toggle, the
 * evidence disagrees or is absent, or the suggestion would break a use.
 *
 * One pass for the whole table: the scope and an index of every expression
 * by the names it reads are built once, and each candidate re-checks only
 * the expressions that read it, so a large document stays linear.
 */
export function suggestParameterQuantities(
  document: ProjectDocument
): Record<string, ParameterKind> {
  const parameters = listParameters(document);
  const suggestions: Record<string, ParameterKind> = {};
  const candidates = parameters.filter(
    (parameter) => !parameter.quantity && !parameter.toggle
  );
  if (candidates.length === 0) return suggestions;
  const { scope } = getParameterScope(document);
  const uses = new Map<
    string,
    {
      expression: string;
      dimension: ExpressionFieldDimension;
      self: string | null;
      wide: boolean;
    }[]
  >();
  const untyped = new Set(candidates.map((parameter) => parameter.name));
  for (const node of Object.values(document.nodes)) {
    const self = node.kind === 'parameter' ? node.name : null;
    rewriteNodeExpressions(node, (expression, dimension) => {
      const names = new Set(expressionIdentifiers(expression));
      // Re-checking one expression per candidate it reads is quadratic in
      // `p1 + … + pN`. Past a handful of unitless reads, typing any one alone
      // would mix dimensions there anyway, so such a read simply suggests
      // nothing for its candidates rather than being re-parsed N times.
      let unitless = 0;
      for (const name of names) if (untyped.has(name)) unitless += 1;
      const wide = unitless > MAX_SUGGESTION_SHARED_READS;
      for (const name of names) {
        let list = uses.get(name);
        if (!list) uses.set(name, (list = []));
        list.push({ expression, dimension, self, wide });
      }
      return expression;
    });
  }
  // One trial scope for every candidate: the candidate's kind is set for its
  // check and removed after (candidates are untyped, so never in `kinds`).
  const trialKinds: Record<string, ParameterKind> = {
    ...parameterKindsOf(scope)
  };
  const trial = withParameterKinds({ ...scope }, trialKinds);
  for (const target of candidates) {
    let suggestion: ParameterKind | null = null;
    try {
      const own = getExpressionDimensions(target.expression, scope, {
        documentUnits: document.units
      });
      if (own.length === 1 && own.angle === 0) suggestion = 'length';
      else if (own.angle === 1 && own.length === 0) suggestion = 'angle';
      // An area or any other dimension no type can hold: its uses must not
      // suggest one the picker would refuse.
      else if (own.length !== 0 || own.angle !== 0) continue;
    } catch {
      continue;
    }
    const reads = (uses.get(target.name) ?? []).filter(
      (use) => use.self !== target.name
    );
    if (reads.some((use) => use.wide)) continue;
    if (!suggestion) {
      const seen = new Set(reads.map((use) => use.dimension));
      seen.delete(null);
      if (seen.size !== 1) continue;
      suggestion = [...seen][0] as ParameterKind;
    }
    trialKinds[target.name] = suggestion;
    const breaks = reads.some((use) => {
      try {
        const result = parseExpressionQuantity(
          use.expression,
          trial,
          document.units
        );
        if (use.dimension) requireFieldDimension(result, use.dimension);
        return false;
      } catch {
        return true;
      }
    });
    delete trialKinds[target.name];
    if (!breaks) suggestions[target.name] = suggestion;
  }
  return suggestions;
}

/** {@link suggestParameterQuantities} for one parameter. */
export function suggestParameterQuantity(
  document: ProjectDocument,
  name: string
): ParameterKind | null {
  return suggestParameterQuantities(document)[name] ?? null;
}

export {
  keyableImportedNodeData,
  keyableImportedNodes,
  canonicalTextDigest
} from './imported-payload-key';

export { resolvedSketchDocument } from './sketch-geometry';

/**
 * M17 (schema v77): an M01 hole feature a standard part can go into: its
 * name, its stored data, and its entry face's outward normal as `bodies`
 * (the derived body representations) show it. Null for anything else.
 */
export function standardPartHoleSource(
  document: ProjectDocument,
  bodies: Readonly<
    Record<
      string,
      | {
          topology?: {
            faces: readonly {
              hash: number;
              geometry?: { normal?: { x: number; y: number; z: number } };
            }[];
          };
        }
      | undefined
    >
  >,
  featureId: FeatureId
): {
  name: string;
  data: Extract<FeatureData, { featureKind: 'hole' }>;
  entryNormal: { x: number; y: number; z: number } | null;
} | null {
  const feature = findFeature(document, featureId);
  if (!feature || feature.data.featureKind !== 'hole') return null;
  const data = feature.data;
  const hash = data.faceReference?.currentHash ?? data.faceHash;
  const entry = bodies[data.targetBodyId]?.topology?.faces.find(
    (face) => face.hash === hash
  );
  return {
    name: feature.name,
    data,
    entryNormal: entry?.geometry?.normal ?? null
  };
}
