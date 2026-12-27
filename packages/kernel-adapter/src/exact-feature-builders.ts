import { chamferSetbacksBefore } from './exact-chamfer-rim-carry';
import type { PatternOverlapWorkers } from './pattern-overlap-workers';
import {
  faceReferenceRepairCandidate,
  faceSelectionRepairCandidates
} from './exact-reference-resolution';
import { edgeSelectionKey } from './exact-edge-selection-transport';
import { upstreamSnapshot } from './exact-carry-edit-gate';
import { buildCustomFeature } from './exact-custom-feature';
import { buildGearFeature } from './exact-gear';
import { buildSheetMetalFeature } from './exact-sheet-metal';
import { buildStandardPartFeature } from './exact-standard-part';
import {
  buildThreadFeature,
  cutResolvedThread,
  resolveThread,
  threadPrintAdvisories
} from './exact-thread';
import { drillFeatureBores } from './exact-point-hole-cuts';
import { splitRefusalReason } from './exact-split-contact';
import {
  cutBySplitTools,
  splitPiecesChanged,
  type SplitToolPlane
} from './exact-split-tools';
import { requireValidSolid } from './kernel-validation';
import { descendsFromMultiToolSubtract } from './exact-legacy-repair-guard';
import {
  cutGainedMaterialRefusalFor,
  cutKeptToolMaterialMeshRefusal,
  cutKeptToolMaterialRefusal,
  cutRetainedToolMaterialMeshWitness,
  cutRetainedToolMaterialWitness,
  intersectKeptOutsideMaterialRefusal,
  intersectKeptOutsideMaterialWitness
} from './result-acceptance';
import {
  carryAnalyticFaces,
  draftLineage,
  nameAddedFaces,
  SHELL_DRAFT_LINEAGE_FACE_LIMIT,
  shellLineage,
  holeLineage,
  withBoundaryEdgeLineage
} from './exact-operation-lineage';
import { type FaceEvolutionPayloadV1, type RemusKernel } from './remus-runtime';
import {
  booleanConsumedBodyIds,
  documentPrintClearance,
  featureWrittenBodyIds,
  featureReadsPrintClearance,
  findSketch,
  listFeaturesInOrder,
  resolveParamValue,
  validateExtrudeExtent,
  extrudeParamResolver,
  validateKeepOriginals,
  EXTRUDE_START_PLANE_NOT_PARALLEL,
  EXTRUDE_START_PLANE_UNRESOLVED,
  extrudeStartPlaneOffset
} from '@openzcad/document-core';
import { throughAllSpan, unionBounds } from './through-all';
import { resolveToFaceTarget, toFaceSweepFeature } from './extrude-options';
import {
  planSlantedToFace,
  trimToSlantedFace
} from './extrude-to-face-slanted';
import { planCurvedToFace, trimToCurvedFace } from './extrude-to-surface';
import {
  toNextReach,
  toNextSweepFeature,
  trimToNext,
  type ToNextReach
} from './extrude-to-next';
import {
  axisPlaneDatumPoint,
  axisRotationMatrix,
  chainPathCurves,
  pathPatternCurves,
  pathPatternFitProblem,
  pathStationAt,
  pathTurnDeg,
  csysAlignMatrix,
  referenceAlignMatrix,
  type ReferenceAlignGeometry,
  csysDatumAxis,
  offsetDatumPoint,
  placementDatumCsys,
  planeDatumCsys,
  threePointDatumCsys,
  WORLD_CSYS,
  type DatumCsys,
  geometryTolerance,
  midDatumPlane,
  offsetDatumPlane,
  parallelDatumPlane,
  planeIntersectionDatumAxis,
  threePointDatumPlane,
  twoPointDatumAxis,
  type DatumAxis,
  type PlaneBasis,
  type Vec3
} from '@openzcad/geometry';
import {
  fuseSeparatedGridRows,
  gridTranslationPairClass
} from './exact-grid-row-fusion';
import {
  buildFeaturePattern,
  featurePatternAnchor
} from './exact-feature-pattern';
import {
  FULL_REVOLVE_ANGLE_DEG,
  MAX_MESH_SOLID_CONVERSION_TRIANGLES,
  MAX_PATTERN_INSTANCES,
  holeStandardDiameterMm,
  holeStandardThread,
  ownEntry,
  millimetresPerUnit,
  isDatumPlaneRef,
  transformStampBodyIds,
  splitPiecesProblem,
  filletVertexRadiiProblem,
  filletRadiusStationsProblem,
  type BodyId,
  type DatumPlaneSource,
  type DatumPointSource,
  type FaceReferenceRepair,
  type FeatureId,
  type FeatureNode,
  type ModelingPlaneReference,
  type ParamValue,
  type TransformReferenceAlign,
  type Vector3
} from '@openzcad/shared';
import type {
  ExactBuildResult,
  ExactShape,
  ImportedStepDiagnostics
} from './exact-types';
import {
  diagnoseImportedSolid,
  faceCandidatesForSolid,
  modifierChainRootPrimitive,
  patternJournalBoundaryOutputs,
  patternJournalBoundaryOutputsForSources,
  patternJournalFaceClaims,
  rederiveBoxModifierLineage,
  rederiveCylinderModifierLineage,
  rederivePrimitiveDirectEditLineage,
  topologyCandidatesForSolid
} from './exact-lineage-builders';
import {
  qualifyGridNativeVertices,
  type RemusNativeVertexState
} from './remus-native-vertices';
import { measureFaceGeometry } from './exact-measure';
import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';
import {
  tryExactCoaxialCylinderCut,
  type HoleToolSpec
} from './exact-cylinder-ops';
import {
  applyEdgeModifier,
  approximateBlendAdvisory,
  EdgeModifierRefusalError,
  edgeModifierRefusal
} from './exact-edge-modifiers';
import {
  assertQualifiedVariableFillet,
  variableBlendRefusal,
  perEdgeVertexRadii,
  type VariableFilletSpec
} from './exact-variable-blends';
import {
  collapseShape,
  certifiedSolidDistance,
  exactUnionOffsetSuggestion,
  fuseUniformSolid,
  fuseUniformSolidChecked,
  inferenceBodyForShape,
  isFaceConnectedSolid,
  extrusionOverlapUnmeasured,
  sharedShapeVolume,
  shapesShareMaterialOrTouch,
  sharedSolidVolume,
  prepareLinearIntersections,
  solidsHavePositiveExactIntersection,
  solidsShareMaterialOrTouch,
  tessellatedFaceBounds,
  unifyBooleanFaces,
  unifyUnionFaces,
  verdictRefusesUnion,
  type StrictUnionVerdict,
  type UnionFuseOperand
} from './exact-boolean-helpers';
import {
  amendFeatureWarning,
  raiseFeatureWarning
} from './exact-feature-warnings';
import {
  AdapterRefusal,
  adapterRefusalRecord,
  targetBodyUnavailable
} from './adapter-refusal';
import type { BlendRefusal } from './exact-blend-refusal';
import { withJoinedBallFace } from './joined-ball-face';
import { resolveTopologyReference } from './topology-lineage';
import {
  resolveEdgeModifierEdges,
  resolveFeatureFaces
} from './exact-reference-resolution';
import {
  bodyName,
  copyShapeWithVerifiedLineage,
  faceAttachmentCandidatesForShape,
  formatMeasuredVolume,
  importMeshSolid,
  inheritMeshOrigin,
  resolveParametricPoint,
  validateGeneratedSolid
} from './exact-shape-utils';
import {
  importedStepCacheKey,
  adoptStepStructureTranslation,
  adoptStepTranslation,
  translateStepWithOwnBudget,
  type StepTranslation,
  type StepTranslationKey,
  stepImportEmptyReason
} from './kernel-step-import';
import { MEASUREMENT_DEFLECTION, edgeWitnessOf } from './exact-witnesses';
import { reportBlendOrientation } from './blend-orientation';
import { isBlendFace } from './exact-brep';
import { priorBlendFaceTest } from './exact-prior-blend';
import { importedMeshCacheKey } from './exact-imported-mesh-cache';
import { separatePlanarEmboss } from './planar-emboss';
import {
  piercedBodyTool,
  piercedExtrudeTool,
  retryCoplanarRefusal
} from './exact-pierce-tool';
import {
  DIRECT_EDIT_TOLERANCE,
  GEOMETRY_EPSILON,
  affineMatrix,
  axisDirection,
  composeAffine,
  cross,
  dot,
  errorText,
  length,
  normalized,
  resolvePatternDirection,
  subtract,
  transformMatrix,
  uniformScaleMatrix
} from './exact-math';
import { droppedUnionOperandWarning } from './boolean-result-validation';
import { exactBooleanOutcome } from './exact-boolean-refusal';
import {
  exactCutWithCancellation,
  exactIntersectWithCancellation,
  throwIfBuildCancelled
} from './exact-cancellation';
import {
  meshBooleanUnsupportedError,
  MeshConversionError
} from './imported-mesh';
import {
  importedMeshStl,
  importedMeshTriangles,
  validateImportedMeshTriangles
} from './imported-mesh-payload';
import {
  extrudeVolumeTolerance,
  type ExtrudeInferenceBody
} from './extrude-inference';
import { createRemusModelingOperations } from './remus-modeling-operations';
import {
  analyzeUnionConnectivity,
  disconnectedUnionWarning
} from './union-connectivity';
import {
  BOOLEAN_EVOLUTION_SKIPPED_NO_REFERENCE,
  booleanEvolutionProbeNeeded,
  declinedBooleanEvidence,
  deriveBooleanLineage,
  deriveChainedBooleanEdgeLineage,
  probeBooleanEntityEvolution,
  type BooleanChainStep,
  type BooleanEvolutionOperation
} from './exact-boolean-evolution';
import {
  modelingOperationRefusal,
  operationErrorCategory
} from './remus-operation-refusal';
import {
  remusHashOnlyLineage,
  createRemusImportedStepLineage,
  createRemusModifierEvolutionLineage,
  decodeRemusPatternJournal,
  deriveRemusPatternInstanceLineage,
  mergeRemusLineageStates,
  type RemusLineageDiagnostic,
  type RemusLineageState
} from './remus-lineage';

/**
 * An operand's lineage together with the exact witnesses of its faces as they
 * stand right now. Measured before the boolean runs, because the carrier rule
 * re-verifies every operand reference against its own face and must not be
 * fooled by a reference the operand's own build had already invalidated.
 */
function booleanOperandLineage(
  kernel: FeatureBuildContext['kernel'],
  shape: ExactShape,
  role?: 'target' | 'tool'
): {
  lineage: RemusLineageState | undefined;
  candidates: ReturnType<typeof topologyCandidatesForSolid>;
  role?: 'target' | 'tool';
} {
  return {
    lineage: shape.lineage,
    candidates: shape.solids.flatMap((solid) =>
      topologyCandidatesForSolid(kernel, solid)
    ),
    ...(role ? { role } : {})
  };
}
import {
  classifyImportedSolid,
  importedStepNoSolidError
} from './imported-step-validation';
import {
  resolveRevolveAngleDeg,
  buildPrimitive,
  buildSweep,
  buildLoft,
  buildProfileSweep,
  buildHelicalSweep,
  resolveDatumAxisRefAtHistory,
  resolveDatumCsysRefAtHistory,
  resolveDatumPointEdgeAtHistory,
  resolveEdgeAngleDatumPlaneAtHistory,
  resolveFaceNormalDatumAxisAtHistory,
  resolveNormalToEdgeDatumPlaneAtHistory,
  resolveDatumAxisSourceAtHistory,
  resolveDatumPointAtHistory,
  resolvePlaneRefAtHistory,
  resolveSketchBasisAtHistory
} from './exact-profile-builders';
import { buildRibSolid } from './exact-rib';
import { buildWrapSolids, resolveWrapFrame } from './exact-wrap';
import { applyDirectEdit } from './exact-direct-edit-ops';
import { resolveSketchProjectionsAtHistory } from './exact-sketch-projection';
import type { FeatureBuildContext, FeatureDataOf } from './exact-build-loop';

/**
 * A confirmed subtract must remove a material share of the volume its tools
 * demonstrably overlap. The deliberately loose half-overlap floor preserves
 * sequential multi-tool cuts, where earlier tools can remove material a later
 * tool would otherwise share, while rejecting the near-no-op results this
 * guard exists to catch.
 */
const MINIMUM_SUBTRACT_REMOVAL_RATIO = 0.5;

function buildSketchFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'sketch'>
): void {
  const { kernel, document, scope, result } = ctx;
  const sketch = findSketch(document, data.sketchId);
  if (!sketch) {
    throw new Error('Referenced sketch no longer exists.');
  }
  const basis = resolveSketchBasisAtHistory(
    kernel,
    document,
    sketch,
    result,
    scope
  );
  result.sketchBases.set(sketch.sketchId, basis);
  resolveSketchProjectionsAtHistory(
    kernel,
    document,
    sketch,
    feature,
    basis,
    result
  );
}

function buildImportedMeshFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'imported-mesh'>
): void {
  const { kernel, result, importSources, importedSteps, document } = ctx;
  if (feature.bodyId) {
    // A referenced payload's checksum and read scale determine the
    // conversion, so a hit restores it exactly; only the handle is new.
    // Without this an independent mesh re-ran STL generation, translation
    // and sewing on every edit replayed past it.
    const meshes = importedSteps?.meshes;
    const cacheKey = meshes
      ? importedMeshCacheKey(data, document.units)
      : undefined;
    const cached = cacheKey ? meshes?.lookup(cacheKey) : undefined;
    const advise = (message: string) =>
      raiseFeatureWarning(result, feature, message, 'advisory');
    let shape: ExactShape;
    if (cached?.kind === 'reference') {
      shape = { solids: [], referenceMesh: cached.mesh };
      advise(
        'Imported as a mesh reference. Solid modeling and solid volume are unavailable.\n' +
          cached.message
      );
    } else if (cached?.kind === 'solid') {
      const [solid] = kernel.deserializeSolids(cached.document);
      if (solid === undefined) {
        throw new Error('A cached imported mesh restored no solid.');
      }
      cached.advisories.forEach(advise);
      shape = { solids: [solid] };
    } else {
      // The kernel's own STL importer owns vertex welding and shell
      // orientation, so the document's triangle soup goes back through
      // it rather than being re-derived here — embedded or referenced alike.
      const triangles = importedMeshTriangles(
        data,
        importSources,
        document.units
      );
      const source = {
        sourceName: data.sourceName,
        triangleCount: data.triangleCount,
        ...triangles
      };
      const advisories: string[] = [];
      let refusal: string | undefined;
      let solid: number | undefined;
      if (data.triangleCount > MAX_MESH_SOLID_CONVERSION_TRIANGLES) {
        validateImportedMeshTriangles(source);
        refusal = `The mesh exceeds the ${MAX_MESH_SOLID_CONVERSION_TRIANGLES.toLocaleString('en-US')}-triangle solid conversion limit.`;
      } else {
        // A malformed payload must refuse before the conversion fallback.
        const stl = importedMeshStl(source);
        try {
          solid = importMeshSolid(kernel, stl, (message) => {
            advisories.push(message);
            advise(message);
          });
        } catch (error) {
          if (
            !(error instanceof MeshConversionError) ||
            data.triangleCount === 0
          ) {
            throw error;
          }
          refusal = error.message;
        }
      }
      if (solid !== undefined) {
        shape = { solids: [solid] };
        if (cacheKey) {
          meshes?.store(cacheKey, {
            kind: 'solid',
            document: kernel.serializeSolids(Uint32Array.of(solid)),
            advisories
          });
        }
      } else {
        const mesh = {
          vertices:
            triangles.vertices instanceof Float64Array
              ? triangles.vertices
              : Float64Array.from(triangles.vertices),
          indices:
            triangles.indices instanceof Uint32Array
              ? triangles.indices
              : Uint32Array.from(triangles.indices)
        };
        shape = { solids: [], referenceMesh: mesh };
        advise(
          'Imported as a mesh reference. Solid modeling and solid volume are unavailable.\n' +
            (refusal ?? '')
        );
        if (cacheKey) {
          meshes?.store(cacheKey, {
            kind: 'reference',
            message: refusal ?? '',
            mesh
          });
        }
      }
    }
    result.meshBodies.add(feature.bodyId);
    result.shapes.set(feature.bodyId, {
      ...shape,
      lineage: remusHashOnlyLineage(
        'imported-mesh',
        'Imported meshes carry no feature provenance; every facet is source-file data.'
      )
    });
  }
}

function buildDirectEditFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'direct-edit'>
): void {
  const { kernel, document, scope, result } = ctx;
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Direct-edit target is unavailable.');
  }
  const deferOutputLineage =
    ctx.deferredDirectEditFeatureId === feature.featureId &&
    [
      'offset-face',
      'offset-faces',
      'resize-blend',
      'resize-cylindrical-face'
    ].includes(data.operation.kind) &&
    target.solids.length === 1;
  const repair =
    !deferOutputLineage && !data.operation.faceReference
      ? faceReferenceRepairCandidate(kernel, target, data.operation.faceHash)
      : null;
  const chamferInput =
    data.operation.kind === 'offset-face' &&
    data.operation.ambiguousRim === 'refuse' &&
    target.chamferSource &&
    target.solids.length === 1 &&
    target.solids[0] === target.chamferSource.output
      ? [target.chamferSource.input]
      : undefined;
  const edited = applyDirectEdit(
    kernel,
    target,
    data.operation,
    scope,
    feature.featureId,
    deferOutputLineage,
    (message) => raiseFeatureWarning(result, feature, message, 'advisory'),
    data.operation.kind === 'offset-face'
      ? chamferSetbacksBefore(
          document,
          feature.featureId,
          data.targetBodyId,
          scope
        )
      : [],
    chamferInput
  );
  if (deferOutputLineage) {
    result.shapes.set(data.targetBodyId, edited);
    return;
  }
  const targetBodyId = data.targetBodyId;
  const producer = listFeaturesInOrder(document).find(
    (candidate) => candidate.bodyId === targetBodyId
  );
  if (edited.lineageByPredictedCarrier) {
    delete edited.lineageByPredictedCarrier;
    edited.lineage =
      rederivePrimitiveDirectEditLineage(kernel, edited, producer) ??
      edited.lineage;
  }
  edited.lineage ??=
    rederivePrimitiveDirectEditLineage(kernel, edited, producer) ??
    remusHashOnlyLineage(
      'direct-edit',
      'Remus does not expose a complete direct-edit output relation.'
    );
  result.shapes.set(data.targetBodyId, edited);
  if (repair)
    (result.faceReferenceRepairs ??= []).push({
      featureId: feature.featureId,
      faceHash: data.operation.faceHash,
      faceReference: repair
    });
}

function buildImportedStepFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'imported-step'>,
  /**
   * Set on the second pass, after a held translation refused: the source
   * the prefetch skipped, as `recoverSource` read it (or could not).
   */
  recovered?: { bytes?: Uint8Array }
): PendingPattern | void {
  const {
    kernel,
    document,
    result,
    importSources,
    pinnedImports,
    importedSteps
  } = ctx;
  if (feature.bodyId) {
    const structured = data.stepReader === 'structure';
    const checksum =
      data.stepText === undefined && data.stepSourceRef
        ? importedStepCacheKey(data.stepSourceRef.checksumSha256, data)
        : undefined;
    const cached = checksum ? importedSteps?.lookup(checksum) : undefined;
    let solids: number[];
    let acceptedDeclaredIndices: number[];
    let diagnostics: ImportedStepDiagnostics;
    if (cached) {
      // The checksum determines the result, so restoring is exact.
      // Only the handles are new — they belong to this kernel.
      const declared = kernel.deserializeSolids(cached.document);
      solids = cached.acceptedDeclaredIndices.map((index) => declared[index]!);
      acceptedDeclaredIndices = cached.acceptedDeclaredIndices;
      diagnostics = cached.diagnostics;
    } else {
      // I02: a structured import numbers its solids by placed occurrence.
      const adopt = (translation: StepTranslation) =>
        structured
          ? adoptStepStructureTranslation(kernel, translation)
          : adoptStepTranslation(kernel, translation);
      // A reference-form import's translation is a pure function of its
      // source bytes, its reader and the translator build, so a
      // translation the device-local store held (found by this build's
      // prefetch, which then skipped reading the source) adopts to
      // exactly the result translating would (W01, see
      // docs/step-translation-cache.md).
      const ref = data.stepText === undefined ? data.stepSourceRef : undefined;
      const translationKey: StepTranslationKey | undefined = ref
        ? {
            checksumSha256: ref.checksumSha256,
            logicalBytes: ref.logicalBytes,
            reader: structured ? 'structure' : 'flat'
          }
        : undefined;
      const held = translationKey
        ? importedSteps?.heldTranslation?.(importSources, translationKey)
        : undefined;
      let imported: ReturnType<typeof adopt> | undefined;
      if (held) {
        try {
          imported = adopt(held);
        } catch {
          // Never trusted further than it adopts: forget it, and translate
          // from the source instead (read below if this build skipped it).
          importedSteps?.rejectedTranslation?.(translationKey!);
        }
      }
      if (!imported) {
        let sourceBytes: Uint8Array;
        if (data.stepText !== undefined) {
          sourceBytes = new TextEncoder().encode(data.stepText);
        } else {
          const resolved = ref
            ? (importSources.get(ref.checksumSha256) ?? recovered?.bytes)
            : undefined;
          if (!resolved) {
            // The prefetch skipped this source because the store held its
            // translation, which then refused: read the source now and
            // build from it in this same build. The build loop awaits
            // `ready` between features, as it does a pattern's workers.
            if (held && ref && !recovered && importedSteps?.recoverSource) {
              const read: { bytes?: Uint8Array } = {};
              return {
                ready: importedSteps
                  .recoverSource(ref, {
                    artifactId: data.artifactId,
                    sourceName: data.sourceName,
                    ...(ctx.cancellation
                      ? { cancellation: ctx.cancellation.signal }
                      : {})
                  })
                  .then(
                    (bytes) => {
                      if (bytes) read.bytes = bytes;
                    },
                    () => undefined
                  ),
                finish: () => {
                  buildImportedStepFeature(ctx, feature, data, read);
                }
              };
            }
            throw new Error(
              `Import source for "${data.sourceName}" is not available on this device.`
            );
          }
          sourceBytes = resolved;
        }
        const translation = translateStepWithOwnBudget(
          sourceBytes,
          structured ? 'structure' : 'flat'
        );
        imported = adopt(translation);
        if (translationKey && translation.document.length > 0) {
          importedSteps?.translated?.(
            importSources,
            translationKey,
            translation
          );
        }
      }
      const declared = Array.from(imported.solids);
      if (declared.length === 0) {
        // The reader's report, not a guess from the byte count: a file whose
        // only roots are sheets says so instead of reading as empty.
        throw new Error(stepImportEmptyReason(imported.report));
      }
      // K0.6. A shell that is not closed is not a solid, whatever
      // volume a divergence integral over its faces happens to
      // produce. Reject those before they become a body; keep the
      // rest and say which ones went, because an unreadable solid
      // that vanishes silently is the worst failure mode the parity
      // corpus records.
      const verdicts = declared.map((solid, index) =>
        classifyImportedSolid(diagnoseImportedSolid(kernel, solid, index + 1))
      );
      solids = declared.filter(
        (_, index) => verdicts[index]!.kind !== 'not-a-solid'
      );
      acceptedDeclaredIndices = declared.flatMap((_, index) =>
        verdicts[index]!.kind !== 'not-a-solid' ? [index] : []
      );
      const rejections = verdicts.flatMap((verdict) =>
        verdict.kind === 'not-a-solid' ? [verdict.reason] : []
      );
      if (solids.length === 0) {
        throw new Error(importedStepNoSolidError(rejections));
      }
      diagnostics = {
        declaredSolidCount: declared.length,
        rejections,
        flagged: verdicts.flatMap((verdict) =>
          verdict.kind === 'flagged' ? [verdict.reason] : []
        )
      };
      if (checksum) {
        importedSteps?.store(
          checksum,
          imported.document,
          acceptedDeclaredIndices,
          diagnostics,
          pinnedImports
        );
        // Cache admission can explicitly refuse an oversized or rejected-root
        // arena. Exact accepted solids remain valid; future misses recover source
        // bytes through the same resolver used by a fresh/saved project.
      }
    }
    // Partial import: the selection names DECLARED indices — the
    // stable file order the diagnostics number — applied after the
    // file-level cache so every subset shares one cached parse.
    const selection = data.solidIndices;
    if (selection !== undefined) {
      const wanted = new Set(selection);
      solids = solids.filter((_, position) =>
        wanted.has(acceptedDeclaredIndices[position]!)
      );
      if (solids.length === 0) {
        throw new Error(
          `Import selection excludes every readable solid in "${data.sourceName}".`
        );
      }
    }
    // Remus's STEP reader normalizes every length to millimetres
    // using the file's declared unit, but the document speaks its
    // own unit everywhere downstream (exports multiply by
    // UNIT_TO_MM). A non-mm document must adopt the solids at
    // 1/UNIT_TO_MM — before lineage derivation, so the published
    // witnesses match the coordinates every later feature sees. The
    // checksum cache above stays in millimetre form, which keeps a
    // cached import correct across a document units change.
    const documentScale = 1 / millimetresPerUnit(document.units);
    if (documentScale !== 1) {
      solids = solids.map((solid) =>
        kernel.copyAndTransformSolid(solid, uniformScaleMatrix(documentScale))
      );
    }
    if (data.planarEmboss) {
      if (solids.length !== 1)
        throw new Error(
          'Lettering separation requires one exact source solid.'
        );
      solids = separatePlanarEmboss(
        kernel,
        solids[0]!,
        data.planarEmboss.selection,
        data.planarEmboss.part,
        data.planarEmboss.sourcePlacement
      );
    }
    result.importedStepDiagnostics.set(feature.bodyId, diagnostics);
    result.shapes.set(feature.bodyId, {
      solids,
      lineage: createRemusImportedStepLineage(
        feature.featureId,
        solids.flatMap((solid) => topologyCandidatesForSolid(kernel, solid))
      )
    });
  }
}

function buildPrimitiveFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode
): void {
  const { kernel, scope, result, document } = ctx;
  if (feature.bodyId) {
    result.shapes.set(
      feature.bodyId,
      buildPrimitive(kernel, feature, scope, document.units)
    );
  }
}

/**
 * The region where two bodies' bounding boxes meet, as a body for scaling a
 * volume tolerance: its box and box volume bound any overlap of the two.
 * Disjoint boxes give an empty region (and a vanishing tolerance).
 */
function boundsOverlapBody(
  a: Pick<ExtrudeInferenceBody, 'bbox'>,
  b: Pick<ExtrudeInferenceBody, 'bbox'>
): Pick<ExtrudeInferenceBody, 'volume' | 'bbox'> {
  const min = {
    x: Math.max(a.bbox.min.x, b.bbox.min.x),
    y: Math.max(a.bbox.min.y, b.bbox.min.y),
    z: Math.max(a.bbox.min.z, b.bbox.min.z)
  };
  const max = {
    x: Math.max(min.x, Math.min(a.bbox.max.x, b.bbox.max.x)),
    y: Math.max(min.y, Math.min(a.bbox.max.y, b.bbox.max.y)),
    z: Math.max(min.z, Math.min(a.bbox.max.z, b.bbox.max.z))
  };
  return {
    volume: (max.x - min.x) * (max.y - min.y) * (max.z - min.z),
    bbox: { min, max }
  };
}

function overlapRegionTolerance(
  a: Pick<ExtrudeInferenceBody, 'bbox'>,
  b: Pick<ExtrudeInferenceBody, 'bbox'>
): number {
  const region = boundsOverlapBody(a, b);
  return extrudeVolumeTolerance(region, region);
}

/**
 * F01: the blind extrude a through-all cut stands for at this history
 * position. The span comes from the target's exact bounds projected on the
 * resolved sketch normal (`throughAllSpan`), so moving or resizing the target
 * moves the cut with it; a missing, consumed or mesh target, or one the
 * chosen side does not reach, refuses here by name.
 */
function throughAllSweepFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'extrude'>
): FeatureNode {
  const { kernel, document, result } = ctx;
  validateExtrudeExtent(data, extrudeParamResolver(document, ctx.scope));
  const targetBodyId = data.targetBodyId!;
  const targetName = bodyName(document, targetBodyId);
  if (result.consumed.has(targetBodyId)) {
    throw new Error(`Through-all target ${targetName} was already consumed.`);
  }
  if (result.meshBodies.has(targetBodyId)) {
    throw meshBooleanUnsupportedError(targetName);
  }
  const target = result.shapes.get(targetBodyId);
  if (!target) {
    throw targetBodyUnavailable(
      `Through-all target ${targetName} is unavailable.`
    );
  }
  const basis = result.sketchBases.get(data.sketchId);
  if (!basis) {
    throw new Error('Through-all sketch plane did not resolve.');
  }
  const side = data.throughAllSide!;
  let span: { forward: number; backward: number };
  try {
    span =
      data.operation === 'add'
        ? exactAddSpan(kernel, target.solids, basis, side, targetName)
        : throughAllSpan(
            unionBounds(
              target.solids.map((solid) => kernel.boundingBox(solid))
            ),
            basis.origin,
            basis.normal,
            side
          );
  } catch (error) {
    throw new Error(
      `${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')} (target ${targetName}, side ${side}).`,
      { cause: error }
    );
  }
  const { forward, backward } = span;
  const extent =
    forward > 0 && backward > 0
      ? { distance: forward, backDistance: backward }
      : forward > 0
        ? { distance: forward }
        : { distance: -backward };
  const {
    symmetric: _symmetric,
    backDistance: _backDistance,
    endCondition: _endCondition,
    throughAllSide: _throughAllSide,
    ...rest
  } = data;
  return { ...feature, data: { ...rest, ...extent } };
}

/**
 * F01 (v130): an extrude up to the next face, resolved at this history
 * position: its one add or cut target (missing, consumed or mesh targets
 * refuse by name, as for any stored add or cut), and the long blind sweep
 * whose regions `trimToNext` keeps.
 */
function toNextFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'extrude'>
): {
  sweep: FeatureNode;
  target: ExactShape;
  targetName: string;
  operation: 'add' | 'cut';
  reach: ToNextReach;
} {
  const { kernel, document, result, scope } = ctx;
  const operation = data.operation;
  if (operation !== 'add' && operation !== 'cut') {
    throw new Error('Up to next is available for an add or a cut only.');
  }
  const targetBodyId = data.targetBodyId!;
  const targetName = bodyName(document, targetBodyId);
  if (result.consumed.has(targetBodyId)) {
    throw new Error(`Up-to-next target ${targetName} was already consumed.`);
  }
  if (result.meshBodies.has(targetBodyId)) {
    throw meshBooleanUnsupportedError(targetName);
  }
  const target = result.shapes.get(targetBodyId);
  if (!target) {
    throw targetBodyUnavailable(
      `Up-to-next target ${targetName} is unavailable.`
    );
  }
  const basis = result.sketchBases.get(data.sketchId);
  if (!basis) {
    throw new Error('Up-to-next sketch plane did not resolve.');
  }
  const reach = toNextReach(
    kernel,
    document,
    data,
    basis,
    target,
    targetName,
    scope
  );
  const sign =
    reach.direction.x * basis.normal.x +
      reach.direction.y * basis.normal.y +
      reach.direction.z * basis.normal.z <
    0
      ? -1
      : 1;
  return {
    sweep: toNextSweepFeature(feature, data, reach, sign),
    target,
    targetName,
    operation,
    reach
  };
}

/**
 * F01: an add through all must stop exactly where the target does along the
 * sketch normal, since any overshoot is new material (a cut's conservative
 * box span only removes the target's own). The extremes are bounded edge by
 * edge, within the kernel's linear tolerance:
 * - a straight edge by its ends;
 * - a full circle exactly, by its centre's height ± r·sin(tilt);
 * - an arc only when its plane is square to the normal (its whole run at
 *   one height);
 * and faces: planar faces reach their extremes on their edges, and a
 * cylinder does when its axis runs along the normal (r·sin(tilt) within the
 * tolerance). Any other edge or face (an ellipse, a spline, a leaning
 * cylinder, a sphere) refuses by name rather than add material past the
 * target or stop short of it.
 */
function exactAddSpan(
  kernel: RemusKernel,
  solids: readonly number[],
  basis: PlaneBasis,
  side: NonNullable<FeatureDataOf<'extrude'>['throughAllSide']>,
  targetName: string
): { forward: number; backward: number } {
  const n = basis.normal;
  const along = (p: ArrayLike<number>) =>
    (p[0]! - basis.origin.x) * n.x +
    (p[1]! - basis.origin.y) * n.y +
    (p[2]! - basis.origin.z) * n.z;
  const refuse = (what: string) =>
    new Error(
      `An add through all reaches exactly as far as its target, and ${targetName} has ${what} whose extent along the sketch normal cannot be read exactly; use Up to next or a distance.`
    );
  // sin of the angle between a unit vector and the normal.
  const tilt = (v: { x: number; y: number; z: number }) => {
    const c = v.x * n.x + v.y * n.y + v.z * n.z;
    return Math.sqrt(Math.max(0, 1 - c * c));
  };
  let high = -Infinity;
  let low = Infinity;
  const reach = (t: number) => {
    high = Math.max(high, t);
    low = Math.min(low, t);
  };
  for (const solid of solids) {
    for (const face of Array.from(kernel.getSolidFaces(solid))) {
      const surface = kernel.getSurfaceType(face).toLowerCase();
      if (surface === 'plane') continue;
      if (surface === 'cylinder') {
        const geometry = measureFaceGeometry(kernel, face);
        if (geometry?.axisStart && geometry.axisEnd && geometry.radius) {
          const axis = {
            x: geometry.axisEnd.x - geometry.axisStart.x,
            y: geometry.axisEnd.y - geometry.axisStart.y,
            z: geometry.axisEnd.z - geometry.axisStart.z
          };
          const size = Math.hypot(axis.x, axis.y, axis.z);
          if (
            size > 0 &&
            geometry.radius *
              tilt({ x: axis.x / size, y: axis.y / size, z: axis.z / size }) <=
              GEOMETRY_LINEAR_TOLERANCE
          ) {
            continue;
          }
        }
      }
      throw refuse(`a ${surface} face`);
    }
    for (const edge of Array.from(kernel.getSolidEdges(solid))) {
      const type = kernel.getEdgeCurveType(edge);
      const span = kernel.getEdgeParamSpan(edge);
      const at = (t: number) => kernel.evaluateEdgeCurve(edge, t);
      const t0 = span[0]!;
      const t1 = span[1]!;
      if (type === 'LINE') {
        reach(along(at(t0)));
        reach(along(at(t1)));
        continue;
      }
      if (type === 'CIRCLE') {
        // The circle's plane and centre from three exact points on it.
        const a = at(t0);
        const b = at(t0 + (t1 - t0) / 3);
        const c = at(t0 + (2 * (t1 - t0)) / 3);
        const u = { x: b[0]! - a[0]!, y: b[1]! - a[1]!, z: b[2]! - a[2]! };
        const v = { x: c[0]! - a[0]!, y: c[1]! - a[1]!, z: c[2]! - a[2]! };
        const w = {
          x: u.y * v.z - u.z * v.y,
          y: u.z * v.x - u.x * v.z,
          z: u.x * v.y - u.y * v.x
        };
        const size = Math.hypot(w.x, w.y, w.z);
        if (!(size > 0)) throw refuse('a degenerate round edge');
        const normal = { x: w.x / size, y: w.y / size, z: w.z / size };
        // Circumradius of the three points.
        const lu = Math.hypot(u.x, u.y, u.z);
        const lv = Math.hypot(v.x, v.y, v.z);
        const uv = Math.hypot(b[0]! - c[0]!, b[1]! - c[1]!, b[2]! - c[2]!);
        const radius = (lu * lv * uv) / (2 * size);
        const lean = radius * tilt(normal);
        const full = Math.abs(Math.abs(t1 - t0) - 2 * Math.PI) <= 1e-9;
        if (lean <= GEOMETRY_LINEAR_TOLERANCE) {
          reach(along(a));
          continue;
        }
        if (!full) throw refuse('a leaning arc');
        // A whole circle's extremes: its centre ± r·sin(tilt).
        const mid = at(t0 + (t1 - t0) / 2);
        const centre = [
          (a[0]! + mid[0]!) / 2,
          (a[1]! + mid[1]!) / 2,
          (a[2]! + mid[2]!) / 2
        ];
        reach(along(centre) + lean);
        reach(along(centre) - lean);
        continue;
      }
      throw refuse(`a ${type.toLowerCase()} edge`);
    }
  }
  const forward = Math.max(0, high);
  const backward = Math.max(0, -low);
  if (
    (side === 'forward' && !(forward > 1e-9)) ||
    (side === 'backward' && !(backward > 1e-9)) ||
    (side === 'both' && !(forward > 1e-9 || backward > 1e-9))
  ) {
    throw new Error('Through-all has no target in the selected direction.');
  }
  return {
    forward: side === 'backward' ? 0 : forward,
    backward: side === 'forward' ? 0 : backward
  };
}

/**
 * F01 (v172): the extrude a start plane stands for at this history
 * position: the plane, re-found here (a datum plane as its own feature
 * resolved it, a face through its verified lineage), becomes the start
 * offset it puts the start at, and every extent after this is measured from
 * it as from that offset. A plane that no longer resolves, or is no longer
 * parallel to the sketch, refuses by name. The stored feature is never
 * rewritten.
 */
function startPlaneFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'extrude'>
): { feature: FeatureNode; data: FeatureDataOf<'extrude'> } {
  const { kernel, document, scope, result } = ctx;
  const { startPlane, ...rest } = data;
  if (!startPlane) return { feature, data };
  const sketch = result.sketchBases.get(data.sketchId);
  if (!sketch) {
    throw new Error(
      'Referenced sketch is unavailable at this point in history.'
    );
  }
  let plane;
  try {
    plane = resolvePlaneRefAtHistory(
      kernel,
      document,
      startPlane,
      { kind: 'Extrude', name: feature.name },
      result,
      scope
    );
  } catch (error) {
    throw new Error(
      `${EXTRUDE_START_PLANE_UNRESOLVED} ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  const offset = extrudeStartPlaneOffset(sketch, plane);
  if (offset === null) {
    const cosine = Math.min(
      1,
      Math.abs(
        plane.normal.x * sketch.normal.x +
          plane.normal.y * sketch.normal.y +
          plane.normal.z * sketch.normal.z
      )
    );
    const degrees =
      Math.round(((Math.acos(cosine) * 180) / Math.PI) * 100) / 100;
    throw new Error(
      `${EXTRUDE_START_PLANE_NOT_PARALLEL} it leans ${degrees}° off the sketch plane; pick a plane parallel to the sketch.`
    );
  }
  const started = { ...rest, ...(offset === 0 ? {} : { startOffset: offset }) };
  return { feature: { ...feature, data: started }, data: started };
}

function buildExtrudeFeature(
  ctx: FeatureBuildContext,
  stored: FeatureNode,
  storedData: FeatureDataOf<'extrude'>
): void {
  const { kernel, document, scope, result } = ctx;
  // Every stored extent, blind included: an unknown end condition or a
  // stray side must fail closed, not rebuild at the dormant distance. Zeroes
  // resolve as at entry, so a draft whose parameter has since left 0 beside
  // a back distance refuses here by name.
  validateExtrudeExtent(storedData, extrudeParamResolver(document, scope));
  // F01 (v172): from here a start plane is the start offset it resolves to.
  const { feature, data } = startPlaneFeature(ctx, stored, storedData);
  if (feature.bodyId) {
    // A through-all cut sweeps a derived blind span; everything after this
    // point (the overlap check, the boolean, the coplanar retry) treats it as
    // the ordinary cut it then is. The stored feature is never rewritten.
    // A to-face extrude likewise sweeps the blind distance its face resolves
    // to here, or refuses as unresolved when the face no longer does.
    // F01 (v130): an extrude up to the next face sweeps past the whole
    // target and keeps the regions standing on its start plane (see
    // `trimToNext`); everything after that treats them as the extrusion.
    const toNext =
      data.endCondition === 'to-next'
        ? toNextFeature(ctx, feature, data)
        : null;
    // A face parallel to the sketch keeps the derived blind distance it
    // always had; a slanted one sweeps past it and is split by its plane.
    // F01 (v131): a curved face sweeps past it and keeps the near side of
    // its cylinder.
    const curved =
      data.endCondition === 'to-face' && data.toSurface !== undefined
        ? planCurvedToFace(
            kernel,
            document,
            feature,
            data,
            result.sketchBases.get(data.sketchId)!,
            result.sketchBases,
            result,
            scope
          )
        : null;
    const toFace =
      data.endCondition === 'to-face' && !curved
        ? resolveToFaceTarget(kernel, document, feature, data, result)
        : null;
    const slanted =
      toFace?.kind === 'slanted'
        ? planSlantedToFace(
            kernel,
            document,
            feature,
            data,
            toFace.frame,
            result.sketchBases.get(data.sketchId)!,
            result.sketchBases,
            scope
          )
        : null;
    const sweepFeature =
      data.endCondition === 'through-all'
        ? throughAllSweepFeature(ctx, feature, data)
        : curved
          ? curved.sweep
          : slanted
            ? slanted.sweep
            : data.endCondition === 'to-face'
              ? toFaceSweepFeature(
                  kernel,
                  document,
                  feature,
                  data,
                  result,
                  scope,
                  toFace?.kind === 'parallel' ? toFace.distance : undefined
                )
              : toNext
                ? toNext.sweep
                : feature;
    const sweepOf = (node: FeatureNode) =>
      buildSweep(kernel, document, node, scope, result.sketchBases, (message) =>
        raiseFeatureWarning(result, feature, message, 'advisory')
      );
    // A curved face's full sweep may be longer than a narrowing draft can
    // run before it closes; its body-reach sweep is the one fallback.
    let curvedPlan = curved?.curved;
    let swept: ExactShape;
    try {
      swept = sweepOf(sweepFeature);
    } catch (error) {
      if (!curved?.fallback) throw error;
      swept = sweepOf(curved.fallback.sweep);
      curvedPlan = curved.fallback.curved;
    }
    const extrusion = curvedPlan
      ? trimToCurvedFace(kernel, swept, curvedPlan, `Extrude "${feature.name}"`)
      : slanted
        ? trimToSlantedFace(
            kernel,
            swept,
            slanted.slanted,
            `Extrude "${feature.name}"`
          )
        : toNext
          ? trimToNext(
              kernel,
              swept,
              toNext.target,
              toNext.operation,
              toNext.reach,
              `Extrude "${feature.name}"`,
              toNext.targetName
            )
          : swept;
    const operation = data.operation ?? 'new-body';
    if (operation === 'new-body') {
      // Recorded so a later boolean can rebuild this exact tool with pierce
      // travel (`exact-pierce-tool.ts`) while these handles are still it.
      // Not for a to-face extrude, or one that starts from a plane (v172):
      // that rebuild reads the stored feature,
      // whose distance is dormant, and the face it derives one from need not
      // be where it was by the boolean's position.
      result.shapes.set(
        feature.bodyId,
        data.endCondition === 'to-face' || storedData.startPlane
          ? extrusion
          : {
              ...extrusion,
              sweepSource: {
                featureId: feature.featureId,
                solids: [...extrusion.solids]
              }
            }
      );
      return;
    }
    buildProfileBoolean(ctx, feature, extrusion, operation, data.targetBodyId, {
      throughAll: data.endCondition === 'through-all',
      tightOverlap: Boolean(toNext),
      sweepFeature: toNext || slanted || curved ? undefined : sweepFeature
    });
  }
}

/** Apply the same stored-operation checks to each kind of solid profile tool. */
function buildProfileBoolean(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  extrusion: ExactShape,
  operation: 'add' | 'cut' | 'intersect',
  targetBodyId: BodyId | undefined,
  {
    throughAll = false,
    tightOverlap = false,
    sweepFeature
  }: {
    throughAll?: boolean;
    tightOverlap?: boolean;
    sweepFeature?: FeatureNode;
  } = {}
): void {
  const { kernel, document, result } = ctx;
  const toolName =
    feature.featureKind === 'extrude' ? 'extrusion' : feature.featureKind;
  if (!feature.bodyId || !targetBodyId) {
    throw new Error(`Stored ${operation} ${toolName} has no target body.`);
  }
  if (result.consumed.has(targetBodyId)) {
    throw new Error(
      `Stored ${operation} target ${bodyName(document, targetBodyId)} was already consumed.`
    );
  }
  if (result.meshBodies.has(targetBodyId)) {
    throw meshBooleanUnsupportedError(bodyName(document, targetBodyId));
  }
  const target = result.shapes.get(targetBodyId);
  if (!target) {
    throw targetBodyUnavailable(
      `Stored ${operation} target ${bodyName(document, targetBodyId)} is unavailable.`
    );
  }
  const targetBody = inferenceBodyForShape(
    kernel,
    target,
    targetBodyId,
    bodyName(document, targetBodyId)
  );
  const extrusionBody = inferenceBodyForShape(
    kernel,
    extrusion,
    feature.bodyId,
    feature.name
  );
  // A through-all tool carries empty travel from a possibly distant sketch
  // plane, so neither its size nor the whole target's is the scale of the
  // cut. The overlap can only lie where the two bounding boxes meet, so it
  // is measured against that region (a small hole in a big block is a thin
  // column, not the block); the remove-everything guard below is measured
  // against the target, whose remainder it judges.
  const overlapTolerance =
    throughAll || tightOverlap
      ? overlapRegionTolerance(targetBody, extrusionBody)
      : extrudeVolumeTolerance(targetBody, extrusionBody);
  // Null where the kernel declines the measure (`sharedShapeVolume`): the
  // operation then runs, and its own result answers the same question.
  const sharedVolume = sharedShapeVolume(
    kernel,
    target,
    extrusion,
    targetBody,
    extrusionBody,
    overlapTolerance
  );
  // Wording unchanged on purpose: `isMeasuredZeroOverlap` in the web app
  // matches this sentence to tell a measured zero-overlap candidate from
  // a kernel refusal.
  const noLongerOverlaps = () =>
    new Error(
      `Stored ${operation} ${toolName} no longer overlaps ${targetBody.name}; operation was not re-inferred.`
    );
  // A cut needs shared material: with none there is nothing to remove, and
  // that can be settled before doing any work. That holds for through-all
  // too, whose span covers the target along the normal but not a profile
  // moved off the target's footprint. An intersect with no shared material
  // would be an empty body (ZC-060), so it is refused the same way.
  if (
    (operation === 'cut' || operation === 'intersect') &&
    sharedVolume !== null &&
    sharedVolume <= 0
  ) {
    throw noLongerOverlaps();
  }
  const targetSolid = collapseShape(kernel, target);
  const operandNames = [targetBody.name, extrusionBody.name];
  const combine = (tool: ExactShape) => {
    const operandLineage = [
      booleanOperandLineage(kernel, target, 'target'),
      booleanOperandLineage(kernel, tool, 'tool')
    ];
    const extrusionSolid = collapseShape(kernel, tool);
    // GEOMETRY COMES FROM THE TYPED DETAILED ENTRY POINTS, through the
    // cancellable twin when this rebuild carries a token. It keeps the
    // kernel's exact-only policy: a boolean the exact pipeline cannot do
    // refuses here by its named reason instead of shipping an approximate
    // body. Provenance is read afterwards, from a separate probe that
    // cannot touch this result — see `exact-boolean-evolution.ts`.
    const coaxial =
      operation === 'cut'
        ? tryExactCoaxialCylinderCut(kernel, targetSolid, extrusionSolid)
        : null;
    const union =
      operation === 'add'
        ? fuseUniformSolidChecked(
            kernel,
            [...target.solids, ...tool.solids],
            [
              ...target.solids.map(() => targetBody.name),
              ...tool.solids.map(() => extrusionBody.name)
            ],
            undefined,
            ctx.strictVerdicts !== undefined,
            // The result is published as the feature's body: mesh the gate at
            // its held chord, so measurement reuses this mesh after an edit.
            feature.bodyId === undefined
              ? undefined
              : ctx.heldDisplayDeflection?.(feature.bodyId),
            1 / millimetresPerUnit(ctx.document.units)
          )
        : null;
    const solid = union
      ? union.solid
      : unifyBooleanFaces(
          kernel,
          coaxial ??
            (operation === 'intersect'
              ? exactIntersectWithCancellation(
                  kernel,
                  targetSolid,
                  extrusionSolid,
                  ctx.cancellation,
                  operandNames
                )
              : exactCutWithCancellation(
                  kernel,
                  targetSolid,
                  extrusionSolid,
                  ctx.cancellation,
                  operandNames
                ))
        );
    return { tool, operandLineage, extrusionSolid, coaxial, solid, union };
  };
  let combined: ReturnType<typeof combine>;
  try {
    combined = combine(extrusion);
  } catch (error) {
    // remus#953: a tool whose start cap lies on the target's face is
    // refused; the same tool with a hair of travel across the face is not,
    // and where the gate holds that travel cannot change the result. The
    // user's refusal stands if the gate fails or the twin is refused too.
    // Intersect is never pierced, as for the Boolean feature: the pierce
    // is qualified only for the cut and add it was proved against.
    combined = retryCoplanarRefusal(
      error,
      () =>
        operation === 'intersect' || !sweepFeature
          ? null
          : piercedExtrudeTool(
              ctx,
              sweepFeature,
              target.solids,
              extrusion.solids,
              operation
            ),
      combine
    );
  }
  // Some coplanar fuses return exact geometry but fail the strict solid
  // gate. Try the same qualified, geometry-preserving travel used for a
  // typed coplanar refusal; never accept an invalid result or extend a
  // tool through an existing hole or a thin cavity roof.
  if (combined.union && verdictRefusesUnion(combined.union.verdict)) {
    if (combined.tool === extrusion && sweepFeature) {
      const pierced = piercedExtrudeTool(
        ctx,
        sweepFeature,
        target.solids,
        extrusion.solids,
        // Only an add reaches the union gate.
        'add'
      );
      if (pierced) combined = combine(pierced);
    }
    if (combined.union && verdictRefusesUnion(combined.union.verdict)) {
      throw new AdapterRefusal(
        'union_not_solid',
        'Union produced an open, non-manifold, or inconsistently ' +
          'oriented result. Adjust the overlap or placement and try again.'
      );
    }
  }
  const { operandLineage, extrusionSolid, coaxial, solid } = combined;
  const resultVolume = kernel.volume(solid, MEASUREMENT_DEFLECTION);
  // The Boolean feature's subtract gate (#2075), for the same operation
  // reached through an extrusion: a cut can only remove, so material the
  // result holds outside its target is a wrong body. A result that leaves
  // the target's box is refused on that alone, and the target's faces are
  // searched for the material whatever the volumes say: a removal that
  // matches the measured overlap can hide a gain behind an equal loss.
  if (operation === 'cut' && coaxial === null) {
    const gained = cutGainedMaterialRefusalFor(
      kernel,
      'cut',
      targetSolid,
      extrusionSolid,
      solid,
      operandNames[0]
    );
    if (gained) throw gained;
  }
  // The Boolean feature's intersect gate (#1244), for the same operation
  // reached through an extrusion: material the result holds outside the
  // target or the extrusion is a wrong body, whatever route rebuilt it.
  if (operation === 'intersect') {
    const witness = intersectKeptOutsideMaterialWitness(
      kernel,
      targetSolid,
      extrusionSolid,
      solid
    );
    if (witness) {
      throw intersectKeptOutsideMaterialRefusal(witness, [
        operandNames[0]!,
        operandNames[1]!
      ]);
    }
  }
  if (combined.union) {
    ctx.strictVerdicts?.set(solid, combined.union.verdict);
  }
  // The overlap the kernel declined to measure, read from the body it did
  // build: a cut removes exactly the shared material, an intersection is
  // it, and a union holds it once where the operands hold it twice. Each
  // is a difference of exact volumes, held to the bar the measure uses.
  const builtOverlap = (): number => {
    const overlap =
      operation === 'intersect'
        ? resultVolume
        : operation === 'cut'
          ? targetBody.volume - resultVolume
          : targetBody.volume + extrusionBody.volume - resultVolume;
    return overlap > overlapTolerance ? overlap : 0;
  };
  // A cut with no measure of what it should remove. The kernel is known to
  // hand back a target untouched although the tool overlaps it
  // (`result-acceptance.ts`), and a removal it did make proves only that
  // it removed something, not all of the overlap: a result that kept
  // material inside the target and the tool is a wrong body however much
  // it took. A point inside all three bodies settles that, whatever was
  // removed. A cut that removed nothing and keeps no such point leaves the
  // overlap unknown, so "no longer overlaps" would be a claim.
  if (operation === 'cut' && sharedVolume === null) {
    const kept = cutRetainedToolMaterialWitness(
      kernel,
      targetSolid,
      extrusionSolid,
      solid
    );
    if (kept) throw cutKeptToolMaterialRefusal('cut', kept);
    const keptOnMeshes = cutRetainedToolMaterialMeshWitness(
      kernel,
      targetSolid,
      extrusionSolid,
      solid
    );
    if (keptOnMeshes) {
      throw cutKeptToolMaterialMeshRefusal('cut', keptOnMeshes);
    }
    if (builtOverlap() <= 0) throw extrusionOverlapUnmeasured();
  }
  // An add only needs the two to meet. Shared volume cannot answer that —
  // a boss grown off the face it was sketched on meets its target exactly
  // there and shares none — so contact is measured by exact distance. A
  // pierced tool has already proved it: its gate found the cap lying on a
  // boundary face of the target, material on one side and air on the
  // other — and the exact contact probes refuse that very configuration.
  if (
    operation === 'add' &&
    (sharedVolume ?? builtOverlap()) <= 0 &&
    combined.tool === extrusion &&
    !shapesShareMaterialOrTouch(kernel, target, extrusion)
  ) {
    throw noLongerOverlaps();
  }
  const resultBounds = kernel.boundingBox(solid);
  const resultBody: ExtrudeInferenceBody = {
    bodyId: feature.bodyId,
    name: feature.name,
    volume: resultVolume,
    bbox: {
      min: {
        x: resultBounds[0]!,
        y: resultBounds[1]!,
        z: resultBounds[2]!
      },
      max: {
        x: resultBounds[3]!,
        y: resultBounds[4]!,
        z: resultBounds[5]!
      }
    }
  };
  const removalTolerance = throughAll
    ? extrudeVolumeTolerance(targetBody, targetBody)
    : extrudeVolumeTolerance(targetBody, extrusionBody);
  if (operation === 'cut' && resultBody.volume <= removalTolerance) {
    throw new Error(
      `Stored cut ${toolName} would remove all of ${targetBody.name}; operation was not changed.`
    );
  }
  if (operation === 'intersect' && resultBody.volume <= removalTolerance) {
    throw new Error(
      `Stored intersect ${toolName} would leave nothing of ${targetBody.name}; operation was not changed.`
    );
  }
  result.consumed.add(targetBodyId);
  // One target solid and one tool solid is what the kernel's pairwise
  // entity-evolution entry points take, and only then do the operand
  // handles the payload names match the lineage measured above. A
  // multi-solid operand, or a cut the exact coaxial path took, keeps carrier
  // lineage and records the reason.
  const pairwise =
    target.solids.length === 1 && combined.tool.solids.length === 1;
  const evidence =
    coaxial !== null
      ? declinedBooleanEvidence(COAXIAL_CUT_DECLINED)
      : pairwise
        ? probeBooleanEntityEvolution({
            kernel,
            operation: operation === 'add' ? 'fuse' : operation,
            a: targetSolid,
            b: extrusionSolid,
            shipped: solid,
            unify: (candidate) =>
              operation === 'add'
                ? unifyUnionFaces(kernel, candidate)
                : unifyBooleanFaces(kernel, candidate),
            operands: operandLineage
          })
        : declinedBooleanEvidence(
            `The ${operation} ${toolName} reduced more than one solid per operand.`
          );
  result.shapes.set(feature.bodyId, {
    solids: [solid],
    // The target's faces and the tool's own caps and walls keep their
    // identity wherever either derivation can prove it, so a sketch on the
    // boss, or on the plate beside it, still has a face to attach to.
    lineage: deriveBooleanLineage({
      evidence,
      producingFeatureId: feature.featureId,
      operands: operandLineage,
      resultCandidates: topologyCandidatesForSolid(kernel, solid)
    })
  });
}

function publishProfileSolid(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: { operation?: 'new-body' | 'add' | 'cut'; targetBodyId?: BodyId },
  solid: ExactShape
): void {
  if (!feature.bodyId) return;
  if (data.operation === 'add' || data.operation === 'cut') {
    buildProfileBoolean(ctx, feature, solid, data.operation, data.targetBodyId);
  } else {
    ctx.result.shapes.set(feature.bodyId, solid);
  }
}

function buildRevolveFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'revolve'>
): void {
  const { kernel, document, scope, result } = ctx;
  if (feature.bodyId) {
    publishProfileSolid(
      ctx,
      feature,
      data,
      buildSweep(
        kernel,
        document,
        feature,
        scope,
        result.sketchBases,
        (message) => raiseFeatureWarning(result, feature, message, 'advisory'),
        data.axisRef &&
          resolveDatumAxisRefAtHistory(
            document,
            data.axisRef,
            `Revolve "${feature.name}"`,
            result
          )
      )
    );
    if (
      !data.targetBodyId &&
      resolveRevolveAngleDeg(data.angleDeg, scope) < FULL_REVOLVE_ANGLE_DEG
    ) {
      result.partialRevolveBodies.add(feature.bodyId);
    }
  }
}

function buildLoftFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'loft'>
): void {
  const { kernel, document, scope, result } = ctx;
  if (feature.bodyId) {
    publishProfileSolid(
      ctx,
      feature,
      data,
      buildLoft(
        kernel,
        document,
        feature,
        scope,
        result.sketchBases,
        (message) => raiseFeatureWarning(result, feature, message, 'advisory')
      )
    );
  }
}

function buildSweepFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'sweep'>
): void {
  const { kernel, document, scope, result } = ctx;
  if (feature.bodyId) {
    publishProfileSolid(
      ctx,
      feature,
      data,
      buildProfileSweep(
        kernel,
        document,
        feature,
        scope,
        result.sketchBases,
        (message) => raiseFeatureWarning(result, feature, message, 'advisory')
      )
    );
  }
}

function buildHelicalSweepFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode
): void {
  const { kernel, document, scope, result } = ctx;
  if (feature.bodyId) {
    result.shapes.set(
      feature.bodyId,
      buildHelicalSweep(
        kernel,
        document,
        feature,
        scope,
        result.sketchBases,
        (message) => raiseFeatureWarning(result, feature, message, 'advisory')
      )
    );
  }
}

/**
 * M10 (schema v168): the numbers a Move's reference Align brings together,
 * each datum as its own feature resolved it earlier in this build. One that
 * failed, is suppressed or comes later refuses the Move by name; nothing
 * stands in for it.
 */
function resolveReferenceAlign(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'transform'>,
  align: TransformReferenceAlign
): ReferenceAlignGeometry {
  const { document, scope, result } = ctx;
  const owner = `Move "${feature.name}"`;
  const order = listFeaturesInOrder(document);
  const nameOf = (id: FeatureId) =>
    order.find((candidate) => candidate.featureId === id)?.name ?? id;
  const unavailable = (kind: string, id: FeatureId): Error =>
    new Error(
      `${owner} cannot align by ${kind} "${nameOf(id)}" because it is unavailable at this point in history.`
    );
  const moveAt = order.findIndex(
    (candidate) => candidate.featureId === feature.featureId
  );
  // A feature whose build failed passed its input through unchanged, and a
  // suppressed one was skipped: neither changed the body.
  const unbuilt = new Set(
    result.featureWarnings
      .filter(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'suppressed'
      )
      .map((warning) => warning.featureId)
  );
  /** The first feature between a datum and this Move that changes `bodyId`. */
  const writtenBetween = (datumId: FeatureId, bodyId: BodyId) => {
    const datumAt = order.findIndex(
      (candidate) => candidate.featureId === datumId
    );
    if (datumAt < 0 || moveAt <= datumAt) return undefined;
    return order
      .slice(datumAt + 1, moveAt)
      .find(
        (candidate) =>
          !unbuilt.has(candidate.featureId) &&
          featureWrittenBodyIds(candidate).includes(bodyId)
      );
  };
  // The moving datum read the body where it stood at the datum's own
  // position; a feature between the two that changes the body would leave
  // the datum somewhere the body no longer is, so the Align refuses rather
  // than place the body by a stale datum.
  const between = writtenBetween(
    align.moving.datumFeatureId,
    data.targetBodyId
  );
  if (between) {
    throw new Error(
      `${owner} cannot align by "${nameOf(align.moving.datumFeatureId)}": "${between.name}" changes the body after that datum reads it. Move "${between.name}" after the Align, or align again.`
    );
  }
  /**
   * Face to face means the faces' outward sides: a face datum's normal is
   * taken with the sense its face had where the datum resolved (see
   * `recordDatumFaceOutward`); any other datum plane with its own.
   */
  const outward = (id: FeatureId, normal: Vector3): Vector3 =>
    result.datumFaceOutward?.get(id) === -1
      ? { x: -normal.x, y: -normal.y, z: -normal.z }
      : normal;
  switch (align.kind) {
    case 'plane': {
      const plane = (id: FeatureId) => {
        const frame = result.datumFrames.get(id);
        if (!frame) throw unavailable('datum plane', id);
        return { origin: frame.origin, normal: outward(id, frame.normal) };
      };
      return {
        kind: 'plane',
        moving: plane(align.moving.datumFeatureId),
        target: plane(align.target.datumFeatureId),
        flip: align.flip === true,
        offset:
          align.offset === undefined
            ? 0
            : resolveParamValue(
                align.offset,
                scope,
                'Align offset',
                document.units
              )
      };
    }
    case 'axis':
      return {
        kind: 'axis',
        moving: resolveDatumAxisRefAtHistory(
          document,
          align.moving,
          owner,
          result
        ),
        target: resolveDatumAxisRefAtHistory(
          document,
          align.target,
          owner,
          result
        ),
        flip: align.flip === true
      };
    case 'point': {
      const point = (id: FeatureId) => {
        const at = result.datumPoints?.get(id);
        if (!at) throw unavailable('datum point', id);
        return at;
      };
      return {
        kind: 'point',
        moving: point(align.moving.datumFeatureId),
        target: point(align.target.datumFeatureId)
      };
    }
  }
}

/** The ordinary and prepared paths must project the same authored transform. */
function resolveTransformFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'transform'>
) {
  const { document, scope, result } = ctx;
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Transform target is unavailable.');
  }
  const translation = data.transform.translation;
  const rotation = data.transform.rotationDeg;
  const scaleFactor =
    data.transform.scale !== undefined
      ? resolveParamValue(data.transform.scale, scope, 'scale', document.units)
      : 1;
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    throw new Error('Transform scale must resolve to a positive number.');
  }
  const pivot = data.transform.pivot;
  // M10: a copy publishes under its own body and leaves the source live and
  // unmoved; an in-place Move republishes the source under its own id.
  if (data.copy && !feature.bodyId) {
    throw new Error('Copy has no result body.');
  }
  const resultBodyId = data.copy ? feature.bodyId! : data.targetBodyId;
  // R01: a turn about a datum axis applies first; the authored transform
  // then scales, rotates and moves the turned body.
  const axisTurn =
    data.axisRotation &&
    affineMatrix(
      axisRotationMatrix(
        resolveDatumAxisRefAtHistory(
          document,
          data.axisRotation.axis,
          `Move "${feature.name}"`,
          result
        ),
        resolveParamValue(
          data.axisRotation.angleDeg,
          scope,
          'rotate about axis',
          document.units
        )
      )
    );
  const authored = transformMatrix(
    {
      x: resolveParamValue(translation.x, scope, 'X', document.units),
      y: resolveParamValue(translation.y, scope, 'Y', document.units),
      z: resolveParamValue(translation.z, scope, 'Z', document.units)
    },
    {
      x: resolveParamValue(rotation.x, scope, 'rotate X', document.units),
      y: resolveParamValue(rotation.y, scope, 'rotate Y', document.units),
      z: resolveParamValue(rotation.z, scope, 'rotate Z', document.units)
    },
    scaleFactor,
    pivot && {
      x: resolveParamValue(pivot.x, scope, 'pivot X', document.units),
      y: resolveParamValue(pivot.y, scope, 'pivot Y', document.units),
      z: resolveParamValue(pivot.z, scope, 'pivot Z', document.units)
    }
  );
  // R01 (schema v99): the coordinate-system alignment applies before the
  // axis turn and the authored transform.
  const align =
    data.csysAlign &&
    affineMatrix(
      csysAlignMatrix(
        data.csysAlign.from
          ? resolveDatumCsysRefAtHistory(
              document,
              data.csysAlign.from,
              `Move "${feature.name}"`,
              result
            )
          : WORLD_CSYS,
        resolveDatumCsysRefAtHistory(
          document,
          data.csysAlign.to,
          `Move "${feature.name}"`,
          result
        )
      )
    );
  // M10 (schema v168): the reference Align places the body first, from the
  // datums as they resolved earlier in this build.
  const placed =
    data.referenceAlign &&
    affineMatrix(
      referenceAlignMatrix(
        resolveReferenceAlign(ctx, feature, data, data.referenceAlign)
      )
    );
  const turned = axisTurn ? composeAffine(authored, axisTurn) : authored;
  const aligned = align ? composeAffine(turned, align) : turned;
  const matrix = placed ? composeAffine(aligned, placed) : aligned;
  // Both primitive planners convert world-space drags through uniform scale.
  const allowUniformScale = ['cylinder', 'box'].includes(
    modifierChainRootPrimitive(document, data.targetBodyId) ?? ''
  );
  return { target, resultBodyId, matrix, allowUniformScale };
}

function buildTransformFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'transform'>
): void {
  const { kernel, result } = ctx;
  const { target, resultBodyId, matrix, allowUniformScale } =
    resolveTransformFeature(ctx, feature, data);
  const transformed = copyShapeWithVerifiedLineage(
    kernel,
    target,
    matrix,
    allowUniformScale
  );
  result.shapes.set(resultBodyId, transformed);
  // M10 (schema v137): each further stamp is the same transform on from the
  // copy before it, so stamp k lands where k + 1 applications would put the
  // source, and its edges stay addressable through the same verified copy.
  const stamps = transformStampBodyIds(data);
  let previous = transformed;
  for (const stampBodyId of stamps) {
    previous = copyShapeWithVerifiedLineage(
      kernel,
      previous,
      matrix,
      allowUniformScale
    );
    result.shapes.set(stampBodyId, previous);
    inheritMeshOrigin(result, data.targetBodyId, stampBodyId);
  }
  try {
    // The alternate view follows one result body per transform.
    if (
      data.axisRotation ||
      data.csysAlign ||
      data.referenceAlign ||
      stamps.length
    )
      ctx.idleLineageView?.abandon();
    else
      ctx.idleLineageView?.transform(
        kernel,
        data.targetBodyId,
        resultBodyId,
        transformed,
        matrix,
        allowUniformScale
      );
  } catch {
    // An unavailable alternate view keeps ordinary exact-mode replay.
    ctx.idleLineageView?.abandon();
  }
  if (data.copy) inheritMeshOrigin(result, data.targetBodyId, resultBodyId);
}

/** Complete alternate metadata after existing prepared geometry reuse. */
export function completePreparedFeatureLineage(
  ctx: FeatureBuildContext,
  feature: FeatureNode
): void {
  const view = ctx.idleLineageView;
  if (!view) return;
  try {
    const data = feature.data;
    if (data.featureKind === 'transform') {
      if (data.axisRotation || data.csysAlign || data.referenceAlign)
        return view.abandon();
      const { resultBodyId, matrix, allowUniformScale } =
        resolveTransformFeature(ctx, feature, data);
      const transformed = ctx.result.shapes.get(resultBodyId);
      if (!transformed) return view.abandon();
      view.transform(
        ctx.kernel,
        data.targetBodyId,
        resultBodyId,
        transformed,
        matrix,
        allowUniformScale
      );
    } else {
      view.reused(feature, ctx.result, ctx.kernel, ctx.lineageDemand);
    }
  } catch {
    // Metadata cannot change acceptance of the already verified prepared shape.
    view.abandon();
  }
}

/**
 * A Mirror or Split plane as a world point and unit normal (null when the
 * stored normal is degenerate). An R01 datum reads the frame its own feature
 * resolved earlier in this build and refuses by name when it is unavailable.
 */
function resolveOperationPlane(
  ctx: FeatureBuildContext,
  plane: ModelingPlaneReference,
  label: 'mirror' | 'split'
): { planePoint: Vec3; planeNormal: Vec3 | null } {
  if (isDatumPlaneRef(plane)) {
    const frame = resolvePlaneRefAtHistory(
      ctx.kernel,
      ctx.document,
      plane,
      { kind: label === 'mirror' ? 'Mirror' : 'Split', name: label },
      ctx.result,
      ctx.scope
    );
    return { planePoint: frame.origin, planeNormal: frame.normal };
  }
  const value = (raw: ParamValue, name: string) =>
    resolveParamValue(raw, ctx.scope, `${label} ${name}`, ctx.document.units);
  return {
    planePoint: {
      x: value(plane.origin.x, 'origin X'),
      y: value(plane.origin.y, 'origin Y'),
      z: value(plane.origin.z, 'origin Z')
    },
    planeNormal: normalized({
      x: value(plane.normal.x, 'normal X'),
      y: value(plane.normal.y, 'normal Y'),
      z: value(plane.normal.z, 'normal Z')
    })
  };
}

/**
 * R01: resolves a datum plane's frame once at its history position, for every
 * later sketch, Mirror and Split to read. It makes no body.
 */
/**
 * M10 (schema v168): for a datum plane offset from a face, which way the
 * face's outward side lies against the datum's normal, read here, where the
 * datum resolved. A face datum keeps the sense it was picked with as the
 * face turns upstream, so its normal can point into the body; an Align by
 * references takes the outward side (the inward one for a reversed datum)
 * from this, never from the body as a later step left it.
 */
function recordDatumFaceOutward(
  ctx: FeatureBuildContext,
  featureId: FeatureId,
  source: DatumPlaneSource,
  frame: PlaneBasis,
  reversed: boolean
): void {
  if (source.type !== 'face' || !source.faceReference) return;
  const shape = ctx.result.shapes.get(source.bodyId);
  if (!shape) return;
  const resolution = resolveTopologyReference(
    source.faceReference,
    faceAttachmentCandidatesForShape(ctx.kernel, shape)
  );
  const plane =
    resolution.status === 'resolved' && resolution.via === 'lineage'
      ? (resolution.candidate as { plane?: { normal: Vector3 } | null }).plane
      : null;
  if (!plane) return;
  const along =
    frame.normal.x * plane.normal.x +
    frame.normal.y * plane.normal.y +
    frame.normal.z * plane.normal.z;
  (ctx.result.datumFaceOutward ??= new Map()).set(
    featureId,
    along < 0 !== reversed ? -1 : 1
  );
}

function buildDatumPlaneFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'datum-plane'>
): void {
  const { definition } = data;
  const source = (planeRef: DatumPlaneSource) =>
    resolvePlaneRefAtHistory(
      ctx.kernel,
      ctx.document,
      planeRef,
      { kind: 'Datum plane', name: feature.name },
      ctx.result,
      ctx.scope
    );
  const point = (pointSource: DatumPointSource) =>
    resolveDatumPointAtHistory(
      ctx.kernel,
      ctx.document,
      pointSource,
      feature.name,
      ctx.result,
      ctx.scope
    );
  let frame: PlaneBasis;
  switch (definition.kind) {
    case 'offset':
      frame = offsetDatumPlane(
        source(definition.source),
        resolveParamValue(
          definition.offset,
          ctx.scope,
          'datum plane offset',
          ctx.document.units
        ),
        definition.reverseNormal
      );
      break;
    case 'midplane':
      frame = midDatumPlane(
        source(definition.sources[0]),
        source(definition.sources[1]),
        definition.reverseNormal
      );
      break;
    case 'three-point':
      frame = threePointDatumPlane(
        point(definition.points[0]),
        point(definition.points[1]),
        point(definition.points[2]),
        definition.reverseNormal
      );
      break;
    case 'parallel-point':
      frame = parallelDatumPlane(
        source(definition.source),
        point(definition.point),
        definition.reverseNormal
      );
      break;
    case 'normal-to-edge':
      frame = resolveNormalToEdgeDatumPlaneAtHistory(
        ctx.kernel,
        ctx.document,
        definition.edge,
        'point' in definition.at
          ? { point: point(definition.at.point) }
          : {
              fraction: resolveParamValue(
                definition.at.fraction,
                ctx.scope,
                'datum plane position along the edge',
                ctx.document.units
              )
            },
        feature.name,
        ctx.result,
        definition.reverseNormal
      );
      break;
    case 'edge-angle':
      frame = resolveEdgeAngleDatumPlaneAtHistory(
        ctx.kernel,
        ctx.document,
        definition.edge,
        source(definition.reference),
        resolveParamValue(
          definition.angleDeg,
          ctx.scope,
          'datum plane angle',
          ctx.document.units
        ),
        feature.name,
        ctx.result,
        definition.reverseNormal
      );
      break;
  }
  ctx.result.datumFrames.set(feature.featureId, frame);
  if (definition.kind === 'offset')
    recordDatumFaceOutward(
      ctx,
      feature.featureId,
      definition.source,
      frame,
      definition.reverseNormal === true
    );
}

/**
 * R01: resolves a datum axis once at its history position, for every later
 * revolve, circular pattern and Move to turn about. It makes no body.
 */
function buildDatumAxisFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'datum-axis'>
): void {
  const { definition } = data;
  let axis: DatumAxis;
  switch (definition.kind) {
    case 'two-point': {
      const point = (pointSource: DatumPointSource) =>
        resolveDatumPointAtHistory(
          ctx.kernel,
          ctx.document,
          pointSource,
          feature.name,
          ctx.result,
          ctx.scope,
          'Datum axis'
        );
      axis = twoPointDatumAxis(
        point(definition.points[0]),
        point(definition.points[1]),
        definition.reverseDirection
      );
      break;
    }
    case 'face-normal':
      axis = resolveFaceNormalDatumAxisAtHistory(
        ctx.kernel,
        ctx.document,
        definition.source,
        resolveDatumPointAtHistory(
          ctx.kernel,
          ctx.document,
          definition.point,
          feature.name,
          ctx.result,
          ctx.scope,
          'Datum axis'
        ),
        feature.name,
        ctx.result,
        definition.reverseDirection
      );
      break;
    case 'edge':
    case 'cylinder':
      axis = resolveDatumAxisSourceAtHistory(
        ctx.kernel,
        ctx.document,
        definition.source,
        feature.name,
        ctx.result,
        definition.reverseDirection
      );
      break;
    case 'plane-intersection': {
      const source = (planeRef: DatumPlaneSource) =>
        resolvePlaneRefAtHistory(
          ctx.kernel,
          ctx.document,
          planeRef,
          { kind: 'Datum axis', name: feature.name },
          ctx.result,
          ctx.scope
        );
      axis = planeIntersectionDatumAxis(
        source(definition.sources[0]),
        source(definition.sources[1]),
        definition.reverseDirection
      );
      break;
    }
    case 'csys-axis':
      axis = csysDatumAxis(
        resolveDatumCsysRefAtHistory(
          ctx.document,
          definition.csys,
          `Datum axis "${feature.name}"`,
          ctx.result
        ),
        definition.axis,
        definition.reverseDirection
      );
      break;
  }
  ctx.result.datumAxes.set(feature.featureId, axis);
}

/**
 * R01 (schema v99): resolves a datum point once at its history position, for
 * every later plane, axis, coordinate system and point built from it. It
 * makes no body.
 */
function buildDatumPointFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'datum-point'>
): void {
  const { definition } = data;
  const value = (v: ParamValue, name: string) =>
    resolveParamValue(v, ctx.scope, `datum point ${name}`, ctx.document.units);
  let point: Vec3;
  switch (definition.kind) {
    case 'offset':
      point = offsetDatumPoint(
        resolveDatumPointAtHistory(
          ctx.kernel,
          ctx.document,
          definition.from,
          feature.name,
          ctx.result,
          ctx.scope,
          'Datum point'
        ),
        {
          x: value(definition.offset.x, 'X offset'),
          y: value(definition.offset.y, 'Y offset'),
          z: value(definition.offset.z, 'Z offset')
        }
      );
      break;
    case 'edge-midpoint':
    case 'arc-center':
      point = resolveDatumPointEdgeAtHistory(
        ctx.kernel,
        ctx.document,
        definition.source,
        definition.kind,
        feature.name,
        ctx.result
      );
      break;
    case 'axis-plane':
      point = axisPlaneDatumPoint(
        resolveDatumAxisRefAtHistory(
          ctx.document,
          definition.axis,
          `Datum point "${feature.name}"`,
          ctx.result
        ),
        resolvePlaneRefAtHistory(
          ctx.kernel,
          ctx.document,
          definition.plane,
          { kind: 'Datum point', name: feature.name },
          ctx.result,
          ctx.scope
        )
      );
      break;
  }
  (ctx.result.datumPoints ??= new Map()).set(feature.featureId, point);
}

/**
 * R01 (schema v99): resolves a coordinate system once at its history
 * position, for the planes, axes and Moves that use it. It makes no body.
 */
function buildDatumCsysFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'datum-csys'>
): void {
  const { definition } = data;
  const point = (source: DatumPointSource) =>
    resolveDatumPointAtHistory(
      ctx.kernel,
      ctx.document,
      source,
      feature.name,
      ctx.result,
      ctx.scope,
      'Coordinate system'
    );
  let csys: DatumCsys;
  switch (definition.kind) {
    case 'three-point':
      csys = threePointDatumCsys(
        point(definition.points[0]),
        point(definition.points[1]),
        point(definition.points[2])
      );
      break;
    case 'plane':
      csys = planeDatumCsys(
        resolvePlaneRefAtHistory(
          ctx.kernel,
          ctx.document,
          definition.source,
          { kind: 'Coordinate system', name: feature.name },
          ctx.result,
          ctx.scope
        ),
        definition.origin ? point(definition.origin) : undefined
      );
      break;
    case 'placement': {
      const angle = (v: ParamValue, name: string) =>
        resolveParamValue(
          v,
          ctx.scope,
          `coordinate system ${name}`,
          ctx.document.units
        );
      csys = placementDatumCsys(point(definition.origin), {
        x: angle(definition.rotationDeg.x, 'X rotation'),
        y: angle(definition.rotationDeg.y, 'Y rotation'),
        z: angle(definition.rotationDeg.z, 'Z rotation')
      });
      break;
    }
  }
  (ctx.result.datumCsys ??= new Map()).set(feature.featureId, csys);
}

function buildMirrorFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'mirror'>
): void {
  const { kernel, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Mirror has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    // Typed, so a Mirror of several bodies can word the refused body's
    // sentence from the code rather than relaying this one.
    throw new AdapterRefusal(
      'mirror_source_unavailable',
      'Mirror target is unavailable.'
    );
  }
  const { planePoint, planeNormal } = resolveOperationPlane(
    ctx,
    data.plane,
    'mirror'
  );
  if (!planeNormal) {
    throw new Error('Mirror plane normal must be finite and non-zero.');
  }
  const operations = createRemusModelingOperations(kernel);
  result.shapes.set(feature.bodyId, {
    solids: target.solids.map((targetSolid) =>
      operations.mirror({ targetSolid, planePoint, planeNormal })
    ),
    lineage: remusHashOnlyLineage(
      'mirror',
      'The pinned bridge does not expose a complete reflected topology relation.'
    )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

function buildHoleFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'hole'>
): void {
  const { kernel, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Hole has no result body.');
  }
  const { bores, shape, targetSolid } = holeToolSpecFor(ctx, data);
  // One bore at a time, each proven as a single hole is: a bore that misses
  // the body or cuts nothing refuses by its point, never silently dropped.
  let drilled = drillFeatureBores(
    kernel,
    ctx.document.projectId,
    targetSolid,
    bores,
    data.points !== undefined &&
      data.style === 'simple' &&
      !data.tapped &&
      shape.rectangularStock === targetSolid
  );
  // M01 (schema v66): each bore tapped with the standard's thread; a
  // cosmetic one (schema v67) is described, not cut.
  if (data.tapped && !data.tapped.cosmetic) {
    drilled = tapHoleBores(ctx, feature, data, drilled, bores);
  }
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, {
    solids: [drilled],
    lineage: holeLineage(
      kernel,
      targetSolid,
      drilled,
      shape.lineage,
      feature.featureId,
      bores
    )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

/** Below this a face lies on a bore's axis at its radius. */
const BORE_FACE_TOLERANCE = 1e-6;

/**
 * The cylindrical face `spec`'s bore left in `solid`: on its axis, at its
 * radius. A bore cut into pieces (or missing) has no single face to tap.
 */
export function boreFaceOf(
  kernel: RemusKernel,
  solid: number,
  spec: HoleToolSpec
): {
  face: number;
  geometry: NonNullable<ReturnType<typeof measureFaceGeometry>>;
} {
  const tolerance = BORE_FACE_TOLERANCE * Math.max(1, spec.radius);
  const matches = Array.from(kernel.getSolidFaces(solid)).flatMap((face) => {
    const geometry = measureFaceGeometry(kernel, face);
    if (
      geometry?.surfaceType !== 'cylinder' ||
      geometry.radius === undefined ||
      geometry.axisStart === undefined ||
      geometry.axisEnd === undefined ||
      Math.abs(geometry.radius - spec.radius) > tolerance
    ) {
      return [];
    }
    const direction = normalized(
      subtract(geometry.axisEnd, geometry.axisStart)
    );
    if (!direction || 1 - Math.abs(dot(direction, spec.axis)) > 1e-9) return [];
    // The face's axis passes through the bore's entry point.
    const offset = subtract(geometry.axisStart, spec.surfacePoint);
    const along = dot(offset, spec.axis);
    const off = Math.hypot(
      offset.x - spec.axis.x * along,
      offset.y - spec.axis.y * along,
      offset.z - spec.axis.z * along
    );
    return off <= tolerance ? [{ face, geometry }] : [];
  });
  if (matches.length !== 1) {
    throw new Error(
      matches.length === 0
        ? 'The tapped bore did not come back as one cylinder to thread.'
        : 'The tapped bore is split into pieces, so it cannot be threaded as one.'
    );
  }
  return matches[0]!;
}

/**
 * M01 (schema v66): cuts the hole's standard thread into each bore with the
 * M15 thread generator, from the bore's end nearer the entry face, the
 * whole bore unless `tapped.length` stops it short. The thread is the
 * standard's size and pitch with the ISO 68-1 internal form (the Unified
 * basic profile is the same), its crest truncated by the tap-drill bore as
 * a Thread's is; a hole that sets no clearance reads the document print
 * clearance (L09), exactly as a Thread does.
 */
function tapHoleBores(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'hole'>,
  solid: number,
  bores: readonly HoleBore[]
): number {
  const { kernel, document, scope, result } = ctx;
  const tapped = data.tapped!;
  if (data.standard?.kind !== 'tap-drill') {
    throw new Error('Only a hole sized as a standard tap drill can be tapped.');
  }
  const mm = millimetresPerUnit(document.units);
  const { majorDiameterMm, pitchMm } = holeStandardThread(data.standard);
  const values = {
    optional: (value: ParamValue | undefined, label: string) =>
      value === undefined
        ? undefined
        : resolveParamValue(value, scope, `tapped ${label}`, document.units)
  };
  const printClearance = featureReadsPrintClearance(data)
    ? documentPrintClearance(document, scope)
    : undefined;
  let advised = false;
  let tappedSolid = solid;
  for (const { spec, pointId, station } of bores) {
    try {
      const { face, geometry } = boreFaceOf(kernel, tappedSolid, spec);
      // The thread starts at the bore's end nearer the entry face.
      const anchor =
        dot(subtract(geometry.axisStart!, spec.surfacePoint), spec.axis) <=
        dot(subtract(geometry.axisEnd!, spec.surfacePoint), spec.axis)
          ? 'start'
          : 'end';
      const thread = resolveThread(
        {
          featureKind: 'thread',
          targetBodyId: data.targetBodyId,
          faceHash: 0,
          profile: 'iso-metric',
          majorDiameter: majorDiameterMm / mm,
          pitch: pitchMm / mm,
          anchor,
          ...(tapped.length !== undefined ? { length: tapped.length } : {}),
          ...(tapped.clearance !== undefined
            ? { clearance: tapped.clearance }
            : {}),
          ...(tapped.hand !== undefined ? { hand: tapped.hand } : {})
        },
        values,
        {
          kind: 'internal',
          radius: geometry.radius!,
          faceLength: geometry.axialLength!
        },
        mm,
        printClearance
      );
      tappedSolid = cutResolvedThread(kernel, tappedSolid, face, thread).solid;
      // The same thread in every bore: its print advice is said once.
      if (!advised) {
        advised = true;
        for (const advisory of threadPrintAdvisories(
          thread,
          mm,
          document.units
        )) {
          raiseFeatureWarning(result, feature, advisory, 'advisory');
        }
      }
    } catch (error) {
      if (!(station ?? pointId) || !(error instanceof Error)) throw error;
      throw new Error(
        `At ${station ?? `sketch point ${pointId}`}: ${error.message}`,
        {
          cause: error
        }
      );
    }
  }
  return tappedSolid;
}

/** One bore a hole drills: where, and the sketch point it stands on. */
export interface HoleBore {
  spec: HoleToolSpec;
  /** M01 (schema v64): the point entity, or null for the stored position. */
  pointId: string | null;
  /** #2124: how a refusal names the point: its name, or where it stands. */
  station?: string;
}

/** Below this the sketch plane is parallel to the entry face. */
const HOLE_POINTS_PARALLEL_TOLERANCE = 1e-9;

/**
 * M01 (schema v64): where each of a hole's sketch points meets its entry
 * face. A point is read on its sketch plane, which must be parallel to the
 * face, and dropped onto the face along its normal, so a sketch drawn on the
 * face, or on a plane offset from it, places its bores the same way.
 */
function holePointEntries(
  ctx: FeatureBuildContext,
  points: NonNullable<FeatureDataOf<'hole'>['points']>,
  planePoint: Vec3,
  normal: Vec3
): { pointId: string; station: string; at: Vec3 }[] {
  const sketch = findSketch(ctx.document, points.sketchId);
  const basis = ctx.result.sketchBases.get(points.sketchId);
  if (!sketch || !basis) {
    throw new Error(
      `The sketch this hole is drilled at${sketch ? ` (${sketch.name})` : ''} did not resolve.`
    );
  }
  const sketchNormal = normalized(cross(basis.u, basis.v));
  if (
    !sketchNormal ||
    1 - Math.abs(dot(sketchNormal, normal)) > HOLE_POINTS_PARALLEL_TOLERANCE
  ) {
    throw new Error(
      `${sketch.name} is not parallel to the hole's entry face, so its points cannot place the hole.`
    );
  }
  return points.pointIds.map((pointId) => {
    const node = ownEntry(ctx.document.nodes, pointId);
    if (
      !(sketch.objectIds as readonly string[]).includes(pointId) ||
      node?.kind !== 'sketch-object' ||
      node.data.objectKind !== 'point'
    ) {
      throw new Error(
        `A point this hole is drilled at is no longer a point of ${sketch.name}.`
      );
    }
    const x = resolveParamValue(
      node.data.x,
      ctx.scope,
      'point x',
      ctx.document.units
    );
    const y = resolveParamValue(
      node.data.y,
      ctx.scope,
      'point y',
      ctx.document.units
    );
    const world = {
      x: basis.origin.x + basis.u.x * x + basis.v.x * y,
      y: basis.origin.y + basis.u.y * x + basis.v.y * y,
      z: basis.origin.z + basis.u.z * x + basis.v.z * y
    };
    const height = dot(subtract(world, planePoint), normal);
    // #2124: a refusal names the point as people see it, never by its id.
    // A name another object of the sketch shares adds where it stands.
    const name = node.name !== 'point profile' ? node.name : '';
    const shown = (value: number) => String(Number(value.toFixed(3)));
    const where = `(${shown(x)}, ${shown(y)}) ${ctx.document.units === 'inch' ? 'in' : ctx.document.units}`;
    const shared =
      !!name &&
      sketch.objectIds.some(
        (id) =>
          id !== pointId && ownEntry(ctx.document.nodes, id)?.name === name
      );
    return {
      pointId,
      station: `${!name ? `point ${where}` : shared ? `${name} at ${where}` : name} in ${sketch.name}`,
      at: {
        x: world.x - normal.x * height,
        y: world.y - normal.y * height,
        z: world.z - normal.z * height
      }
    };
  });
}

/**
 * Where a hole drills and what it cuts, resolved on its target body as this
 * build holds it: the hole's own build, and an M02 feature pattern that
 * repeats it, read the same entry face and the same stored position (or, on
 * sketch points, the same points), one bore each.
 */
export function holeToolSpecFor(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'hole'>
): { bores: HoleBore[]; shape: ExactShape; targetSolid: number } {
  const { kernel, scope, result } = ctx;
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Hole target is unavailable.');
  }
  // Face resolution works on a single solid; fuse a multi-solid
  // body first, exactly as an edge modifier would.
  const shape: ExactShape =
    target.solids.length === 1
      ? target
      : { solids: [collapseShape(kernel, target)] };
  const targetSolid = shape.solids[0]!;
  const faces = resolveFeatureFaces(
    kernel,
    shape,
    [data.faceHash],
    data.faceReference ? [data.faceReference] : undefined,
    'Hole'
  );
  const geometry = measureFaceGeometry(kernel, faces[0]!);
  if (geometry?.surfaceType !== 'plane' || geometry.normal === undefined) {
    throw new Error(
      'A hole needs a planar entry face with an analytic normal.'
    );
  }
  // The same frame construction as `frameFromFace` and the
  // kernel's cylinder frames, so the stored (u, v) re-derives the
  // identical world position on every rebuild.
  const zAxis = normalized(geometry.normal);
  if (!zAxis) {
    throw new Error('Hole entry face normal is degenerate.');
  }
  const axis = {
    x: -zAxis.x,
    y: -zAxis.y,
    z: -zAxis.z
  };
  let entries: { pointId: string | null; station?: string; at: Vec3 }[];
  if (data.points) {
    // M01 (schema v64): the stored position is not read.
    entries = holePointEntries(ctx, data.points, geometry.center, zAxis);
  } else {
    const reference =
      Math.abs(zAxis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const xAxis = normalized(cross(reference, zAxis))!;
    const yAxis = cross(zAxis, xAxis);
    const u = resolveParamValue(
      data.position.u,
      scope,
      'hole position U',
      ctx.document.units
    );
    const v = resolveParamValue(
      data.position.v,
      scope,
      'hole position V',
      ctx.document.units
    );
    // Which point (u, v) is measured from is versioned by the marker's
    // presence, never by what this build can compute: `center` is the mean
    // of the face's VERTICES, so on a face bounded by one closed circular
    // edge it sits on the rim, a whole radius from the centroid.
    // Re-anchoring a hole that was drilled against the rim would silently
    // relocate it.
    //
    // M01 (schema v150): `outer-centroid` is the outer boundary loop's own
    // centroid, which drilling or resizing another hole in the face leaves
    // where it was; the full area centroid (`centroid`) does not, so a hole
    // measured from it drifts with every hole drilled before it.
    if (data.positionAnchor === 'centroid' && !geometry.centroid) {
      throw new Error(
        'The hole entry face no longer reports an area centroid, and this hole is positioned from one.'
      );
    }
    if (data.positionAnchor === 'outer-centroid' && !geometry.outerCentroid) {
      throw new Error(
        'The hole entry face no longer reports the centroid of its outer boundary, and this hole is positioned from it.'
      );
    }
    const anchor =
      data.positionAnchor === 'outer-centroid'
        ? geometry.outerCentroid!
        : data.positionAnchor === 'centroid'
          ? geometry.centroid!
          : geometry.center;
    entries = [
      {
        pointId: null,
        at: {
          x: anchor.x + xAxis.x * u + yAxis.x * v,
          y: anchor.y + xAxis.y * u + yAxis.y * v,
          z: anchor.z + xAxis.z * u + yAxis.z * v
        }
      }
    ];
  }
  // M01 (schema v65): a standard hole's table gives its diameter, in the
  // document's units; its stored diameter is not read.
  const diameter = data.standard
    ? holeStandardDiameterMm(data.standard) /
      millimetresPerUnit(ctx.document.units)
    : resolveParamValue(
        data.diameter,
        scope,
        'hole diameter',
        ctx.document.units
      );
  if (!(diameter > 0)) {
    throw new Error('Hole diameter must be greater than zero.');
  }
  let blindDepth: number | null = null;
  if (data.depthMode !== 'through') {
    if (data.depth === undefined) {
      throw new Error('A blind hole needs a depth.');
    }
    blindDepth = resolveParamValue(
      data.depth,
      scope,
      'hole depth',
      ctx.document.units
    );
    if (!(blindDepth > 0)) {
      throw new Error('Hole depth must be greater than zero.');
    }
  }
  const bounds = kernel.boundingBox(targetSolid);
  const corners = [0, 1].flatMap((cx) =>
    [0, 1].flatMap((cy) =>
      [0, 1].map((cz) => ({
        x: bounds[cx * 3]!,
        y: bounds[cy * 3 + 1]!,
        z: bounds[cz * 3 + 2]!
      }))
    )
  );
  const style = data.style;
  const resolveOptional = (
    value: ParamValue | undefined,
    label: string
  ): number | undefined =>
    value === undefined
      ? undefined
      : resolveParamValue(value, scope, label, ctx.document.units);
  const countersinkAngleDeg = resolveOptional(
    data.countersinkAngleDeg,
    'countersink angle'
  );
  const counterboreDiameter = resolveOptional(
    data.counterboreDiameter,
    'counterbore diameter'
  );
  const counterboreDepth = resolveOptional(
    data.counterboreDepth,
    'counterbore depth'
  );
  const countersinkDiameter = resolveOptional(
    data.countersinkDiameter,
    'countersink diameter'
  );
  const bores = entries.map(({ at: surfacePoint, ...point }): HoleBore => {
    // A through hole drills far enough to clear the body from this entry
    // point, however the body sits relative to the face.
    const depth =
      blindDepth ??
      corners.reduce(
        (maximum, corner) =>
          Math.max(maximum, dot(subtract(corner, surfacePoint), axis)),
        0
      );
    if (!(depth > 0)) {
      throw new Error('The hole points away from the body.');
    }
    // The overshoot heuristic resizeThroughHole already uses, so a
    // bore through a slanted opening trims identically.
    const extension = Math.max(
      DIRECT_EDIT_TOLERANCE * 10,
      depth * 0.02,
      diameter * 0.01
    );
    return {
      ...point,
      spec: {
        surfacePoint,
        axis,
        radius: diameter / 2,
        depth,
        style,
        counterboreRadius:
          counterboreDiameter === undefined
            ? undefined
            : counterboreDiameter / 2,
        counterboreDepth,
        countersinkRadius:
          countersinkDiameter === undefined
            ? undefined
            : countersinkDiameter / 2,
        countersinkAngle:
          countersinkAngleDeg === undefined
            ? undefined
            : (countersinkAngleDeg * Math.PI) / 180,
        entryExtension: extension,
        exitExtension: data.depthMode === 'through' ? extension : 0
      }
    };
  });
  return { bores, shape, targetSolid };
}

function buildSplitFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'split'>
): void {
  const { kernel, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Split has no result body.');
  }
  validateKeepOriginals(data);
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Split target is unavailable.');
  }
  if (data.tools !== undefined || data.pieces !== undefined) {
    buildMultiToolSplit(ctx, feature, data, target);
    return;
  }
  const { planePoint, planeNormal } = resolveOperationPlane(
    ctx,
    data.plane,
    'split'
  );
  if (!planeNormal) {
    throw new Error('Split plane normal must be finite and non-zero.');
  }
  // A multi-solid target is fused first: the kernel splits one
  // solid, and each half must again be one body's worth of solids.
  const targetSolid = collapseShape(kernel, target);
  // The kernel refuses rather than approximates — a plane through
  // an edge, across a curved face, or missing the solid entirely
  // is a typed error that lands in the feature's warnings.
  let halves: ArrayLike<number>;
  try {
    halves = kernel.split(
      targetSolid,
      planePoint.x,
      planePoint.y,
      planePoint.z,
      planeNormal.x,
      planeNormal.y,
      planeNormal.z
    );
  } catch (error) {
    const kernelMessage =
      error instanceof Error ? error.message : String(error);
    throw modelingOperationRefusal(
      'split',
      error,
      kernelMessage,
      'modeling',
      splitRefusalReason(
        kernel,
        targetSolid,
        planePoint,
        planeNormal,
        operationErrorCategory(kernelMessage)
      )
    );
  }
  const positive = halves[0];
  const negative = halves[1];
  if (positive === undefined || negative === undefined) {
    throw new Error('Split did not return two halves.');
  }
  const lineageNote =
    'The kernel split does not report face ancestry across the cut.';
  result.shapes.set(feature.bodyId, {
    solids: [positive],
    lineage: remusHashOnlyLineage('split', lineageNote)
  });
  result.shapes.set(data.secondBodyId, {
    solids: [negative],
    lineage: remusHashOnlyLineage('split', lineageNote)
  });
  // M11: a kept original stays live, unchanged, beside its two halves.
  if (data.keepOriginal !== true) result.consumed.add(data.targetBodyId);
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
  inheritMeshOrigin(result, data.targetBodyId, data.secondBodyId);
}

/**
 * M11 (schema v170): a Split by several tools. Every tool cuts each piece
 * the ones before it made (`exact-split-tools.ts`); the pieces found must be
 * exactly the ones the feature stores, by their sides, or the Split is
 * refused, so no piece appears or vanishes on a rebuild unseen.
 */
function buildMultiToolSplit(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'split'>,
  target: ExactShape
): void {
  const { kernel, result } = ctx;
  const problem =
    splitPiecesProblem(data) ??
    (data.pieces?.[0]?.bodyId !== feature.bodyId
      ? "A Split's first piece must be its own body."
      : null);
  if (problem || !data.pieces) {
    throw new Error(problem ?? 'A Split by several tools lists its pieces.');
  }
  const planes = [data.plane, ...(data.tools ?? [])];
  const tools: SplitToolPlane[] = planes.map((plane, index) => {
    const datum = isDatumPlaneRef(plane)
      ? listFeaturesInOrder(ctx.document).find(
          (candidate) => candidate.featureId === plane.datumFeatureId
        )
      : undefined;
    const label = datum
      ? `Tool ${index + 1} (${datum.name})`
      : `Tool ${index + 1}`;
    const { planePoint, planeNormal } = resolveOperationPlane(
      ctx,
      plane,
      'split'
    );
    if (!planeNormal) {
      throw new Error(`${label}: its normal must be finite and non-zero.`);
    }
    return { point: planePoint, normal: planeNormal, label };
  });
  const found = cutBySplitTools(kernel, collapseShape(kernel, target), tools);
  const stored = data.pieces.map((piece) => piece.sides);
  if (
    found.length !== stored.length ||
    found.some((piece, index) => piece.sides !== stored[index])
  ) {
    throw splitPiecesChanged(
      stored,
      found.map((piece) => piece.sides)
    );
  }
  const lineageNote =
    'The kernel split does not report face ancestry across the cut.';
  data.pieces.forEach((piece, index) => {
    result.shapes.set(piece.bodyId, {
      solids: [found[index]!.solid],
      lineage: remusHashOnlyLineage('split', lineageNote)
    });
    inheritMeshOrigin(result, data.targetBodyId, piece.bodyId);
  });
  if (data.keepOriginal !== true) result.consumed.add(data.targetBodyId);
}

/** A lineage worth publishing: it names at least one face or edge. */
function hasVerifiedLineage(
  lineage: RemusLineageState | null
): lineage is RemusLineageState {
  return (
    !!lineage &&
    (lineage.faceReferences.size > 0 || lineage.edgeReferences.size > 0)
  );
}

function buildShellFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'shell'>
): void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Shell has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Shell target is unavailable.');
  }
  const openingFaces = resolveFeatureFaces(
    kernel,
    target,
    data.openingFaceHashes,
    data.openingFaceReferences,
    'Shell opening'
  );
  const thickness = resolveParamValue(
    data.thickness,
    scope,
    'shell thickness',
    ctx.document.units
  );
  const solid = createRemusModelingOperations(kernel).shell({
    targetSolid: target.solids[0]!,
    thickness,
    openingFaces
  });
  const lineage = shellLineage(
    kernel,
    target.solids[0]!,
    solid,
    target.lineage,
    feature.featureId,
    openingFaces,
    thickness
  );
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, {
    solids: [solid],
    lineage: hasVerifiedLineage(lineage)
      ? lineage
      : remusHashOnlyLineage(
          'shell',
          `No kept, rim or inner face passed the exact carrier and uniqueness checks, or a body has more than ${SHELL_DRAFT_LINEAGE_FACE_LIMIT} faces.`
        )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

/**
 * M06 (schema v101): the rib's exact material (see `exact-rib.ts`), united
 * with the body it braces through the same checked union a Boolean takes.
 */
function buildRibFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'rib'>
): void {
  const { kernel, result } = ctx;
  // M02: recorded again below only if this build succeeds.
  result.builtRibs?.delete(feature.featureId);
  if (!feature.bodyId) throw new Error('Rib has no result body.');
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Rib target body is unavailable.');
  }
  if (target.solids.length !== 1) {
    // The body is built, but as several solids: not an absent target.
    throw new Error('Rib needs a target body made of one solid.');
  }
  const basis = result.sketchBases.get(data.profile.sketchId);
  if (!basis) {
    throw new Error(
      'The rib profile sketch plane did not resolve at its history position.'
    );
  }
  const rib = buildRibSolid(
    kernel,
    ctx.document,
    data,
    target.solids[0]!,
    basis,
    ctx.scope,
    (message) => raiseFeatureWarning(result, feature, message, 'advisory')
  );
  const { solid } = fuseUniformSolidChecked(
    kernel,
    [target.solids[0]!, rib],
    [`body of "${feature.name}"`, `rib "${feature.name}"`]
  );
  // M02: the body's names carried where its faces are only trimmed, and the
  // rib's own faces named after themselves, so a click on one names the rib
  // and a feature pattern can name its copies.
  const lineage = carryAnalyticFaces(
    kernel,
    target.solids[0]!,
    solid,
    target.lineage
  );
  nameAddedFaces(
    kernel,
    target.solids[0]!,
    solid,
    lineage,
    feature.featureId,
    'rib.face'
  );
  (result.builtRibs ??= new Set()).add(feature.featureId);
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, { solids: [solid], lineage });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

/**
 * M12 (schema v111): the wrap's exact material (see `exact-wrap.ts`), united
 * with the body (emboss) or cut from it (engrave): one body either way.
 */
function buildWrapFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'wrap'>
): void {
  const { kernel, result } = ctx;
  // M02: recorded again below only if this build succeeds.
  result.wrapFrames?.delete(feature.featureId);
  if (!feature.bodyId) throw new Error('Wrap has no result body.');
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Wrap target body is unavailable.');
  }
  if (target.solids.length !== 1) {
    // The body is built, but as several solids: not an absent target.
    throw new Error('Wrap needs a target body made of one solid.');
  }
  const basis = result.sketchBases.get(data.sketchId);
  if (!basis) {
    throw new Error(
      'The wrap sketch plane did not resolve at its history position.'
    );
  }
  const frame = resolveWrapFrame(
    kernel,
    ctx.document,
    data,
    target,
    basis,
    ctx.scope,
    feature.name
  );
  const pieces = buildWrapSolids(
    kernel,
    ctx.document,
    data,
    frame,
    basis,
    ctx.scope,
    (message) => raiseFeatureWarning(result, feature, message, 'advisory'),
    feature.name
  );
  let solid: number;
  if (data.mode === 'emboss') {
    solid = fuseUniformSolidChecked(
      kernel,
      [target.solids[0]!, ...pieces],
      [
        `body of "${feature.name}"`,
        ...pieces.map(() => `wrap "${feature.name}"`)
      ]
    ).solid;
  } else {
    solid = target.solids[0]!;
    for (const piece of pieces) {
      const cut = kernel.cut(solid, piece);
      kernel.deleteSolid(piece);
      solid = validateGeneratedSolid(kernel, cut, `Engrave "${feature.name}"`);
    }
  }
  // M02: the body's names carried where its faces are only trimmed, and the
  // wrap's own faces named after themselves, so a click on one names the
  // wrap and a feature pattern can name its copies.
  const lineage = carryAnalyticFaces(
    kernel,
    target.solids[0]!,
    solid,
    target.lineage
  );
  nameAddedFaces(
    kernel,
    target.solids[0]!,
    solid,
    lineage,
    feature.featureId,
    'wrap.face'
  );
  (result.wrapFrames ??= new Map()).set(feature.featureId, frame);
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, { solids: [solid], lineage });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

function buildSolidOffsetFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'solid-offset'>
): void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Solid offset has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Solid-offset target is unavailable.');
  }
  const distance = resolveParamValue(
    data.distance,
    scope,
    'solid offset distance',
    ctx.document.units
  );
  const operations = createRemusModelingOperations(kernel);
  const solids = target.solids.map((targetSolid) =>
    operations.offsetSolid({ targetSolid, distance })
  );
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, {
    solids,
    lineage: remusHashOnlyLineage(
      'solid-offset',
      'The pinned bridge does not expose a complete offset topology relation.'
    )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

function buildDraftFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'draft'>
): void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Draft has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Draft target is unavailable.');
  }
  const faces = resolveFeatureFaces(
    kernel,
    target,
    data.faceHashes,
    data.faceReferences,
    'Draft'
  );
  const pullDirection = resolveParametricPoint(
    data.pullDirection,
    scope,
    'draft pull direction'
  );
  const neutralPoint = resolveParametricPoint(
    data.neutralPoint,
    scope,
    'draft neutral point'
  );
  const angleDegrees = resolveParamValue(
    data.angleDeg,
    scope,
    'draft angle',
    ctx.document.units
  );
  const solid = createRemusModelingOperations(kernel).draft({
    targetSolid: target.solids[0]!,
    faces,
    pullDirection,
    neutralPoint,
    angleDegrees
  });
  const lineage = draftLineage(
    kernel,
    target.solids[0]!,
    solid,
    target.lineage,
    feature.featureId,
    faces,
    pullDirection,
    neutralPoint,
    angleDegrees
  );
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, {
    solids: [solid],
    lineage: hasVerifiedLineage(lineage)
      ? lineage
      : remusHashOnlyLineage(
          'draft',
          `No kept or drafted face passed the exact carrier and uniqueness checks, or a body has more than ${SHELL_DRAFT_LINEAGE_FACE_LIMIT} faces.`
        )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

function buildThickenFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'thicken'>
): void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Thicken has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Thicken source body is unavailable.');
  }
  const thickness = resolveParamValue(
    data.thickness,
    scope,
    'thicken distance',
    ctx.document.units
  );
  const thicken = (sourceSolid: number, face: number) =>
    createRemusModelingOperations(kernel).thicken({
      sourceSolid,
      face,
      thickness
    });
  // A pick saved on a ball that was one face then thickens all of it still.
  const joined =
    data.faceReference || target.solids.length !== 1
      ? null
      : withJoinedBallFace(kernel, target.solids[0]!, data.faceHash, thicken);
  const solid = joined
    ? joined.value
    : thicken(
        target.solids[0]!,
        resolveFeatureFaces(
          kernel,
          target,
          [data.faceHash],
          data.faceReference ? [data.faceReference] : undefined,
          'Thicken'
        )[0]!
      );
  result.shapes.set(feature.bodyId, {
    solids: [solid],
    lineage: remusHashOnlyLineage(
      'thicken',
      'Thicken topology has no verified output evolution relation.'
    )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
}

function buildBooleanFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'boolean'>
): void {
  const { document, result } = ctx;
  if (!feature.bodyId || data.targetBodyIds.length < 2) {
    throw new Error('Boolean requires at least two bodies.');
  }
  validateKeepOriginals(data);
  const meshOperand = data.targetBodyIds.find((bodyId) =>
    result.meshBodies.has(bodyId)
  );
  if (meshOperand !== undefined) {
    throw meshBooleanUnsupportedError(bodyName(document, meshOperand));
  }
  const operands = data.targetBodyIds.map((bodyId) => {
    const shape = result.shapes.get(bodyId);
    if (!shape) {
      throw targetBodyUnavailable(
        `Boolean target ${bodyName(document, bodyId)} is unavailable.`
      );
    }
    return shape;
  });
  if (
    data.activeWhen !== undefined &&
    resolveParamValue(
      data.activeWhen,
      ctx.scope,
      'boolean activation',
      ctx.document.units
    ) === 0
  ) {
    result.shapes.set(feature.bodyId, operands[0]!);
    booleanConsumedBodyIds(data).forEach((bodyId) =>
      result.consumed.add(bodyId)
    );
    inheritMeshOrigin(result, data.targetBodyIds[0]!, feature.bodyId);
    return;
  }
  try {
    combineBooleanOperands(ctx, feature, data, operands);
  } catch (error) {
    // remus#953: see `exact-pierce-tool.ts`. Only a refused boolean is
    // retried, only with tools the gate proves the pierce cannot change, and
    // the user's original refusal stands whenever the retry is not possible
    // or is refused as well.
    retryCoplanarRefusal(
      error,
      () => piercedBooleanOperands(ctx, data, operands),
      (pierced) => combineBooleanOperands(ctx, feature, data, pierced)
    );
  }
}

/**
 * The boolean's operands with each tool that is still a plain new-body
 * extrude, sketched on a face of the body it is combined with, swapped for
 * its pierced twin — or null when no operand qualifies. A subtract pierces
 * its tools against the target; a union of exactly two bodies pierces either
 * into the other. Intersect is never pierced.
 */
function piercedBooleanOperands(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'boolean'>,
  operands: readonly ExactShape[]
): ExactShape[] | null {
  const pierced = [...operands];
  let changed = false;
  if (data.operation === 'subtract') {
    const target = operands[0]!;
    for (let index = 1; index < operands.length; index += 1) {
      const tool = piercedBodyTool(ctx, operands[index]!, target.solids, 'cut');
      if (tool) {
        pierced[index] = tool;
        changed = true;
      }
    }
  } else if (data.operation === 'union' && operands.length === 2) {
    for (const index of [0, 1]) {
      const partner = operands[1 - index]!;
      const tool = piercedBodyTool(
        ctx,
        operands[index]!,
        partner.solids,
        'add'
      );
      if (tool) {
        pierced[index] = tool;
        changed = true;
      }
    }
  }
  return changed ? pierced : null;
}

function combineBooleanOperands(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'boolean'>,
  operands: readonly ExactShape[]
): void {
  const { kernel, document, result } = ctx;
  const bodyId = feature.bodyId;
  if (!bodyId) {
    throw new Error('Boolean requires at least two bodies.');
  }
  const operandLineage = operands.map((shape) =>
    booleanOperandLineage(kernel, shape)
  );
  let acceptedUnionSolid: number | undefined;
  let solid: number;
  /**
   * What the provenance probe should repeat, once the boolean itself has been
   * performed and its body accepted. Geometry never comes from the probe — the
   * arms below build the shipped solid with the plain entry points exactly as
   * they did before this row — so this is only recorded, never consumed, until
   * the lineage is derived at the end.
   *
   * The kernel's entity-evolution entry points are pairwise, so they cover a
   * boolean of exactly two single-solid operands. A union of three bodies, an
   * intersect of several, or an operand that had to be collapsed keeps
   * carrier lineage and says so. A subtract of several single-solid tools
   * keeps carrier lineage for its faces too, and takes its edge names from
   * `chainSteps` below: each pairwise cut probed on its own measured
   * intermediate (#2282).
   */
  let evolutionProbe: {
    readonly operation: BooleanEvolutionOperation;
    readonly a: number;
    readonly b: number;
  } | null = null;
  let probeDeclined =
    'The boolean did not reach a pairwise entity-evolution entry point.';
  /**
   * A subtract of several tools, one pairwise cut per tool (#2282). Each
   * step is probed as a two-operand cut would be, for its edge lineage only.
   */
  const chainSteps: BooleanChainStep[] = [];
  const chainable =
    data.operation === 'subtract' &&
    operands.length > 2 &&
    operands.every((shape) => shape.solids.length === 1);
  const pairwiseOperands =
    operands.length === 2 &&
    operands.every((shape) => shape.solids.length === 1);
  let unionFuseOperands: UnionFuseOperand[] | null = null;
  // The union gate's strict verdict on `solid`, reused by the refusal below
  // and by the measurement pass instead of validating the same handle again.
  let unionVerdict: StrictUnionVerdict | null = null;
  // A disconnected union is a different complaint with its own
  // remedy and its own warning; it must not also be reported as
  // non-manifold, nor be offered a move-to-overlap suggestion.
  let unionDisconnected = false;
  if (data.operation === 'union') {
    const unionOperands = data.targetBodyIds.flatMap((bodyId, operandIndex) =>
      operands[operandIndex]!.solids.map((candidate) => {
        const bounds = kernel.boundingBox(candidate);
        return {
          solid: candidate,
          name: bodyName(document, bodyId),
          bounds: {
            min: {
              x: bounds[0]!,
              y: bounds[1]!,
              z: bounds[2]!
            },
            max: {
              x: bounds[3]!,
              y: bounds[4]!,
              z: bounds[5]!
            }
          }
        };
      })
    );
    unionFuseOperands = unionOperands;
    const unionSolids = unionOperands.map((operand) => operand.solid);
    const connectivity = analyzeUnionConnectivity(
      unionOperands,
      (left, right) => certifiedSolidDistance(kernel, left, right),
      (left, right) =>
        solidsHavePositiveExactIntersection(kernel, left, right) ||
        solidsShareMaterialOrTouch(kernel, left, right)
    );
    const unified = fuseUniformSolidChecked(
      kernel,
      unionSolids,
      unionOperands.map((operand) => operand.name),
      (accepted) => {
        acceptedUnionSolid = accepted;
      },
      ctx.strictVerdicts !== undefined,
      feature.bodyId === undefined
        ? undefined
        : ctx.heldDisplayDeflection?.(feature.bodyId),
      1 / millimetresPerUnit(ctx.document.units)
    );
    solid = unified.solid;
    unionVerdict = unified.verdict;
    if (pairwiseOperands && unionSolids.length === 2) {
      evolutionProbe = {
        operation: 'fuse',
        a: unionSolids[0]!,
        b: unionSolids[1]!
      };
    } else {
      probeDeclined = `The union fused ${unionSolids.length} solids; the entity-evolution entry points are pairwise.`;
    }
    const resultBounds = kernel.boundingBox(solid);
    const droppedOperand = droppedUnionOperandWarning({
      operands: unionOperands.map((operand) => {
        const curvedExtents: {
          min: Partial<Record<'x' | 'y' | 'z', boolean>>;
          max: Partial<Record<'x' | 'y' | 'z', boolean>>;
        } = { min: {}, max: {} };
        const axes = ['x', 'y', 'z'] as const;
        for (const face of kernel.getSolidFaces(operand.solid)) {
          if (kernel.getSurfaceType(face) === 'plane') continue;
          const faceBounds = tessellatedFaceBounds(kernel, face);
          for (let axisIndex = 0; axisIndex < axes.length; axisIndex++) {
            const axis = axes[axisIndex]!;
            const scale = Math.max(
              1,
              Math.abs(operand.bounds.min[axis]),
              Math.abs(operand.bounds.max[axis])
            );
            const tolerance = geometryTolerance(scale);
            if (
              Math.abs(faceBounds[axisIndex]! - operand.bounds.min[axis]) <=
              tolerance
            ) {
              curvedExtents.min[axis] = true;
            }
            if (
              Math.abs(faceBounds[axisIndex + 3]! - operand.bounds.max[axis]) <=
              tolerance
            ) {
              curvedExtents.max[axis] = true;
            }
          }
        }
        return {
          name: operand.name,
          bounds: operand.bounds,
          curvedExtents
        };
      }),
      result: {
        min: {
          x: resultBounds[0]!,
          y: resultBounds[1]!,
          z: resultBounds[2]!
        },
        max: {
          x: resultBounds[3]!,
          y: resultBounds[4]!,
          z: resultBounds[5]!
        }
      },
      units: document.units,
      approximationTolerance: MEASUREMENT_DEFLECTION
    });
    if (droppedOperand) {
      raiseFeatureWarning(
        result,
        feature,
        droppedOperand,
        'refusal',
        adapterRefusalRecord('union_dropped_operand')
      );
    }
    if (
      !connectivity.connected &&
      !(
        connectivity.uncertain &&
        !verdictRefusesUnion(unionVerdict) &&
        isFaceConnectedSolid(kernel, solid)
      )
    ) {
      unionDisconnected = true;
      raiseFeatureWarning(
        result,
        feature,
        disconnectedUnionWarning(connectivity, document.units),
        'refusal',
        adapterRefusalRecord('union_disconnected')
      );
    }
  } else {
    solid = collapseShape(kernel, operands[0]!);
    const subtracting = data.operation === 'subtract';
    // Measured BEFORE any cutting, because afterwards there is
    // nothing left to compare against: a cut that silently does
    // nothing and a cut with nothing to do produce the same body.
    const volumeBeforeCut = subtracting
      ? kernel.volume(solid, MEASUREMENT_DEFLECTION)
      : 0;
    let sharedWithTools = 0;
    const targetName = bodyName(document, data.targetBodyIds[0]!);
    for (let index = 1; index < operands.length; index += 1) {
      // A multi-tool boolean is one feature with many kernel calls; a
      // superseded rebuild stops between tools rather than after all of them.
      throwIfBuildCancelled(ctx.cancellation?.signal);
      const tool = collapseShape(kernel, operands[index]!);
      const operandNames = [
        targetName,
        bodyName(document, data.targetBodyIds[index]!)
      ];
      let overlapMeasured = false;
      let sharedWithTool = 0;
      if (subtracting) {
        try {
          // An intersect that refuses says nothing either way, and a
          // guard is not the place to turn that into a claim — so the
          // typed outcome is read rather than thrown.
          const common = exactBooleanOutcome(
            kernel,
            'intersect',
            kernel.copySolid(solid),
            kernel.copySolid(tool)
          );
          if (common.status === 'ok') {
            overlapMeasured = true;
            sharedWithTool = kernel.volume(
              common.solid,
              MEASUREMENT_DEFLECTION
            );
            sharedWithTools += sharedWithTool;
          }
        } catch {
          // Neither does a kernel that throws instead of answering.
        }
      }
      // The typed detailed entry points, through the cancellable twin when
      // this rebuild carries a token: they are the ones that apply the
      // kernel's exact-only policy and refuse by its named reason. `target`
      // holds the accumulator this step consumed, so the probe can rerun the
      // very same pair on copies afterwards.
      const target = solid;
      const coaxial = subtracting
        ? tryExactCoaxialCylinderCut(kernel, target, tool)
        : null;
      solid =
        coaxial ??
        (subtracting
          ? exactCutWithCancellation(
              kernel,
              target,
              tool,
              ctx.cancellation,
              operandNames
            )
          : exactIntersectWithCancellation(
              kernel,
              target,
              tool,
              ctx.cancellation,
              operandNames
            ));
      // Where the overlap could not be measured, or measured as nothing,
      // the removed-volume gate below has nothing to compare against.
      // Measured on the pin: a box minus a torus half-embedded in its top
      // face refuses the exact intersect, yet `cutDetailed` reports `ok`
      // and returns the box untouched. A point the kernel classifies inside
      // the target, the tool and the cut settles that the cut did not take.
      //
      // The classifier is not the only witness. Issue #1242 filed curved
      // operands whose cut returned the target unchanged while that same
      // classifier misplaced their overlap, so it found nothing to refuse.
      // The tessellated search encloses a point by the three meshes instead,
      // without asking the classifier.
      if (
        subtracting &&
        coaxial === null &&
        !(overlapMeasured && sharedWithTool > GEOMETRY_EPSILON)
      ) {
        const witness = cutRetainedToolMaterialWitness(
          kernel,
          target,
          tool,
          solid
        );
        if (witness) throw cutKeptToolMaterialRefusal('subtract', witness);
        const meshWitness = cutRetainedToolMaterialMeshWitness(
          kernel,
          target,
          tool,
          solid
        );
        if (meshWitness) {
          throw cutKeptToolMaterialMeshRefusal('subtract', meshWitness);
        }
      }
      // A subtraction can only remove. Measured on the pin (#2075): a
      // groove across a blind bore, breaking out of the block's side, came
      // back `ok`, closed and valid with the bore above the groove filled
      // in. A point outside the target and inside the result settles it.
      // A result that leaves the target's box is refused on that alone,
      // and the point is searched for whatever the volumes say. A removal
      // equal to the measured overlap does not excuse the search: a result
      // can gain in one place exactly what it lost in another.
      if (subtracting && coaxial === null) {
        const gained = cutGainedMaterialRefusalFor(
          kernel,
          'subtract',
          target,
          tool,
          solid,
          operandNames[0]
        );
        if (gained) throw gained;
      }
      // An intersection is defined to hold only material inside both
      // operands. Measured on Remus 2026.1.122 (#1244): a torus and a holed
      // block intersected `ok` in both orders and kept the block's hole. A
      // point the kernel classifies inside the result and outside either
      // operand settles that the result is wrong, on every route that
      // rebuilds this feature: preview, commit, reload and upstream edits.
      if (!subtracting) {
        const witness = intersectKeptOutsideMaterialWitness(
          kernel,
          target,
          tool,
          solid
        );
        if (witness) {
          throw intersectKeptOutsideMaterialRefusal(witness, [
            operandNames[0]!,
            operandNames[1]!
          ]);
        }
      }
      if (chainable) {
        chainSteps.push({
          a: target,
          b: tool,
          result: solid,
          declined: coaxial === null ? null : COAXIAL_CUT_DECLINED
        });
      }
      if (!pairwiseOperands) {
        probeDeclined = `The ${data.operation} reduced ${operands.length} operands in sequence; the entity-evolution entry points are pairwise.`;
      } else if (coaxial !== null) {
        probeDeclined = COAXIAL_CUT_DECLINED;
      } else {
        evolutionProbe = {
          operation: subtracting ? 'cut' : 'intersect',
          a: target,
          b: tool
        };
      }
    }
    solid = unifyBooleanFaces(kernel, solid);
    // Unions pass the strict gate in `fuseUniformSolidChecked`; a cut or an
    // intersect was only ever held to the relaxed validator, which accepts
    // a body the strict one rejects. Measured on the pin: a cross drill
    // internally tangent to its bar's wall cuts to a closed body with an
    // inner wire wound like its outer one and an edge whose faces disagree
    // in orientation, holding 2.2 mm³ more than the exact figure.
    requireValidSolid(
      kernel,
      solid,
      `${subtracting ? 'Subtract' : 'Intersect'} refused: the result is not ` +
        'a valid solid. The target and tools were left unchanged.'
    );
    // A cut that removes too little of the material it demonstrably
    // overlaps. A cross-drilled shaft can come back closed, valid,
    // and nearly unchanged even though its bore has positive-volume
    // overlap. Every structural check passes; only these two
    // measurements disagree.
    //
    // Keep measuring against the target as it changes through the
    // existing sequential tool loop. That is normal multi-tool
    // subtract semantics: a later tool is only credited with the
    // material that remains after the earlier cuts.
    //
    // Publishing the result would confirm a subtract whose own
    // measurements say it did not take. Throw before consuming the
    // operands or recording the result body, so rebuild keeps the
    // target and tools visible and exportable instead.
    if (subtracting && sharedWithTools > GEOMETRY_EPSILON) {
      const removed =
        volumeBeforeCut - kernel.volume(solid, MEASUREMENT_DEFLECTION);
      const minimumRemoved = sharedWithTools * MINIMUM_SUBTRACT_REMOVAL_RATIO;
      if (removed < minimumRemoved) {
        const toolSubject =
          operands.length === 2 ? 'the tool overlaps' : 'the tools overlap';
        throw new Error(
          `Subtract refused: ${toolSubject} the target by ` +
            `${formatMeasuredVolume(sharedWithTools)} ${document.units}³, ` +
            `but the kernel removed ${formatMeasuredVolume(removed)} ${document.units}³; ` +
            `the accepted minimum is ${formatMeasuredVolume(minimumRemoved)} ${document.units}³ ` +
            `(${MINIMUM_SUBTRACT_REMOVAL_RATIO * 100}% of measured overlap). ` +
            'The target and tools were left unchanged.'
        );
      }
    }
  }
  // The face-count census that used to stand here is gone: it existed
  // to catch a boolean that silently returned a tessellated fallback,
  // and the exact-only kernel refuses that pair by name instead — the
  // builder above never reaches this line for one.
  //
  // A tangency the fuse cannot resolve exactly still does not always
  // announce itself. Where the kernel accepts the fuse it can hand
  // back a body that is not a valid solid at all, which is the same
  // complaint to the user and is answered by the same move, so it
  // keeps its own classification here.
  //
  // The gate's verdict answers it: every union that reaches this line was
  // produced by `fuseUniformSolidChecked`, which set `unionVerdict` from the
  // kernel's unification report, so the body is not validated again here.
  const unionNotSolid =
    unionFuseOperands !== null &&
    unionVerdict !== null &&
    !unionDisconnected &&
    acceptedUnionSolid !== solid &&
    verdictRefusesUnion(unionVerdict);
  if (unionVerdict) {
    ctx.strictVerdicts?.set(solid, unionVerdict);
  }
  // Which warning the proved move belongs to.
  //
  // This used to be the index of the feature's FIRST warning, on the
  // reasoning that a refused commit reports one reason and a remedy
  // filed behind it never gets read. That is true but it picked the
  // wrong warning: a dropped-operand or disconnected-union warning
  // can already sit there, and appending "moving X clears it" to one
  // of those attaches a remedy to a complaint it does not answer.
  // Track the refusal actually pushed here instead.
  let refusalIndex: number | null = null;
  if (unionNotSolid) {
    // Deliberately the same sentence the strict validation pass
    // emits later. Saying it here instead means the proved move can
    // ride along with it — that pass runs far from the operands,
    // where they can no longer be probed. It also suppresses the
    // later copy, which declines once a feature-specific warning
    // exists.
    refusalIndex = raiseFeatureWarning(
      result,
      feature,
      'Union produced an open, non-manifold, or inconsistently ' +
        'oriented result. Adjust the overlap or placement and try again.',
      'refusal',
      adapterRefusalRecord('union_not_solid')
    );
  }
  // Naming the move that works is only possible here, where the
  // operands are still addressable; by the time this reaches the
  // panel it is a sentence. Probing costs a fuse per candidate, so
  // it runs only for the failures it answers.
  // A disconnected union is a different complaint with its own
  // remedy, and closing that gap by sliding one body to the other's
  // centre is not advice anyone asked for.
  if (refusalIndex !== null && unionFuseOperands) {
    const suggestion = exactUnionOffsetSuggestion(
      kernel,
      unionFuseOperands,
      document.units
    );
    if (suggestion) {
      amendFeatureWarning(result, refusalIndex, feature.featureId, suggestion);
    }
  }
  // M11: a kept input stays live beside the result, its own shape untouched.
  booleanConsumedBodyIds(data).forEach((bodyId) => result.consumed.add(bodyId));
  const probeSelected =
    ctx.lineageDemand === undefined ||
    booleanEvolutionProbeNeeded(document, feature, ctx.lineageDemand);
  const evidence =
    evolutionProbe !== null &&
    // No lineage demand means a caller that did not opt into the idle
    // skip (exports, previews, seeding, tests): probe as always.
    probeSelected
      ? probeBooleanEntityEvolution({
          kernel,
          operation: evolutionProbe.operation,
          a: evolutionProbe.a,
          b: evolutionProbe.b,
          shipped: solid,
          unify: (candidate) =>
            evolutionProbe.operation === 'fuse'
              ? unifyUnionFaces(kernel, candidate)
              : unifyBooleanFaces(kernel, candidate),
          operands: operandLineage
        })
      : declinedBooleanEvidence(
          evolutionProbe === null
            ? probeDeclined
            : BOOLEAN_EVOLUTION_SKIPPED_NO_REFERENCE
        );
  const resultCandidates = topologyCandidatesForSolid(kernel, solid);
  const chainProbed =
    chainable && chainSteps.length === operands.length - 1 && probeSelected;
  const carrierLineage = deriveBooleanLineage({
    evidence: chainable
      ? declinedBooleanEvidence(
          chainProbed
            ? `${probeDeclined} Its edges follow the evolution of each pairwise cut.`
            : BOOLEAN_EVOLUTION_SKIPPED_NO_REFERENCE
        )
      : evidence,
    producingFeatureId: feature.featureId,
    operands: operandLineage,
    resultCandidates
  });
  // The faces keep the carrier names they have always had; only edges, which
  // the carrier rule never names, are added from the chain.
  const lineage = chainProbed
    ? withChainedEdges(
        carrierLineage,
        deriveChainedBooleanEdgeLineage({
          kernel,
          operation: 'cut',
          steps: chainSteps,
          shipped: solid,
          unify: (candidate) => unifyBooleanFaces(kernel, candidate),
          producingFeatureId: feature.featureId,
          operands: operandLineage
        })
      )
    : carrierLineage;
  result.shapes.set(bodyId, { solids: [solid], lineage });
  try {
    ctx.idleLineageView?.boolean({
      feature,
      operands,
      candidates: operandLineage,
      resultCandidates,
      selected: lineage,
      probeSelected,
      probeAvailable: evolutionProbe !== null || chainable,
      declined: probeDeclined
    });
  } catch {
    ctx.idleLineageView?.abandon();
  }
}

/** Why a cut the coaxial-cylinder path took has no evolution evidence. */
const COAXIAL_CUT_DECLINED =
  'The cut was taken by the exact coaxial cylinder path, which publishes no evolution record.';

/**
 * A multi-tool cut's carrier lineage with the edges its chained probe named.
 * The carrier rule names no edges, so nothing is replaced; a handle it did
 * name differently would publish neither name.
 */
function withChainedEdges(
  carrier: RemusLineageState,
  chained: RemusLineageState
): RemusLineageState {
  const edgeReferences = new Map(carrier.edgeReferences);
  for (const [handle, reference] of chained.edgeReferences) {
    const name = edgeReferences.get(handle)?.lineageName;
    if (name === undefined || name === reference.lineageName) {
      edgeReferences.set(handle, reference);
    } else edgeReferences.delete(handle);
  }
  return {
    ...carrier,
    edgeReferences,
    diagnostics: [...carrier.diagnostics, ...chained.diagnostics]
  };
}

/**
 * A fillet's or chamfer's resolved size and options, checked as its build
 * checks them; shared with M02 patterns that repeat it.
 */
export function edgeModifierSettings(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'fillet' | 'chamfer'>
): {
  size: number;
  chamferAngleRadians: number | undefined;
  variableRadius: Omit<VariableFilletSpec, 'startRadius'> | undefined;
  /** M03 (v151): resolved per-vertex radii, by selected edge and witness end. */
  vertexRadii: { edge: number; end: 0 | 1; radius: number }[] | undefined;
  /** M03 (v152): resolved radius stations, from witness end 0. */
  radiusStations: { at: number; radius: number }[] | undefined;
  chamferSecondDistance: number | undefined;
} {
  const { document, scope } = ctx;
  const size = resolveParamValue(
    data.featureKind === 'fillet' ? data.radius : data.distance,
    scope,
    data.featureKind === 'fillet' ? 'radius' : 'distance',
    document.units
  );
  if (size <= GEOMETRY_EPSILON) {
    throw new AdapterRefusal(
      'edge_modifier_size_not_positive',
      'Edge modifier size must be greater than zero.'
    );
  }
  let chamferAngleRadians: number | undefined;
  if (data.featureKind === 'chamfer' && data.angleDeg !== undefined) {
    const angleDeg = resolveParamValue(
      data.angleDeg,
      scope,
      'angle',
      document.units
    );
    // The kernel rejects angles at or past 90°; 45° exactly is the
    // symmetric chamfer, but an explicit 45 is honored as stored.
    if (!(angleDeg > 0 && angleDeg < 90)) {
      throw new Error(
        'Chamfer angle must be strictly between 0 and 90 degrees.'
      );
    }
    chamferAngleRadians = (angleDeg * Math.PI) / 180;
  }
  // The two blends behind Remus's experimental surface. Both are opt-in by a
  // stored field being present, so a document that never carried one runs the
  // constant/symmetric path it always ran.
  let variableRadius: Omit<VariableFilletSpec, 'startRadius'> | undefined;
  let vertexRadii: { edge: number; end: 0 | 1; radius: number }[] | undefined;
  let radiusStations: { at: number; radius: number }[] | undefined;
  if (data.featureKind === 'fillet' && data.endRadius !== undefined) {
    const endRadius = resolveParamValue(
      data.endRadius,
      scope,
      'end radius',
      document.units
    );
    // `radiusLaw` is a union in the schema, but a document is untrusted input
    // — a hand-written or generated one can carry any string here, and the
    // kernel would answer an unqualified law with a silent constant blend
    // rather than a refusal. Gate before the call, not after.
    const law: string = data.radiusLaw ?? 'linear';
    assertQualifiedVariableFillet(law, size, endRadius);
    variableRadius = { law, endRadius };
    if (data.vertexRadii !== undefined) {
      // M03 (v151): checked again here because a document is untrusted.
      const problem = filletVertexRadiiProblem(data);
      if (problem) throw new Error(problem);
      vertexRadii = data.vertexRadii.map((entry) => ({
        edge: entry.edge,
        end: entry.end,
        radius: resolveParamValue(
          entry.radius,
          scope,
          'vertex radius',
          document.units
        )
      }));
    }
  }
  let chamferSecondDistance: number | undefined;
  if (data.featureKind === 'chamfer' && data.distance2 !== undefined) {
    if (data.angleDeg !== undefined) {
      throw new Error(
        'A chamfer sets either a second distance or an angle, not both.'
      );
    }
    chamferSecondDistance = resolveParamValue(
      data.distance2,
      scope,
      'second distance',
      document.units
    );
    if (chamferSecondDistance <= GEOMETRY_EPSILON) {
      throw new Error('Chamfer second distance must be greater than zero.');
    }
  }
  if (data.featureKind === 'fillet' && data.radiusStations !== undefined) {
    // M03 (v152): checked again here because a document is untrusted.
    if (variableRadius === undefined)
      throw new Error('Fillet radius stations need a variable-radius fillet.');
    const problem = filletRadiusStationsProblem(data);
    if (problem) throw new Error(problem);
    radiusStations = data.radiusStations.map((station) => ({
      at: station.at,
      radius: resolveParamValue(
        station.radius,
        scope,
        'station radius',
        document.units
      )
    }));
  }
  return {
    size,
    chamferAngleRadians,
    variableRadius,
    vertexRadii,
    radiusStations,
    chamferSecondDistance
  };
}

function buildEdgeModifierFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'fillet' | 'chamfer'>
): void {
  const { kernel, document, result } = ctx;
  // M02: recorded again below only if this build succeeds (re-check).
  result.blendEdgeWitnesses?.delete(feature.featureId);
  if (!feature.bodyId) {
    throw new Error('Edge modifier has no result body.');
  }
  const storedTarget = result.shapes.get(data.targetBodyId);
  if (!storedTarget) {
    throw targetBodyUnavailable('Edge modifier target is unavailable.');
  }
  const target = collapseShape(kernel, storedTarget);
  // The owner's coarse guard (review): no legacy hash→name repair for a pick
  // on a body with a multi-tool Subtract anywhere in its history.
  const offerRepair =
    data.edgeReferences !== undefined ||
    !descendsFromMultiToolSubtract(
      document,
      feature.featureId,
      data.targetBodyId
    );
  const {
    handles: selected,
    repairedReferences,
    carriedHashes
  } = resolveEdgeModifierEdges(
    kernel,
    storedTarget,
    target,
    data.edgeHashes,
    data.edgeReferences,
    ctx.edgeSelections
      ? {
          memory: ctx.edgeSelections,
          key: edgeSelectionKey(document.projectId, feature.featureId),
          propose: ctx.proposeCarry === true,
          // The build's state so far: the frames earlier features resolved.
          upstream: () =>
            upstreamSnapshot(document, feature.featureId, ctx.result)
        }
      : undefined,
    ctx.onUnresolvedEdgeHash,
    offerRepair
  );
  const settings = edgeModifierSettings(ctx, data);
  const { size, chamferAngleRadians, chamferSecondDistance } = settings;
  const variableRadius =
    settings.variableRadius &&
    (settings.vertexRadii || settings.radiusStations) &&
    data.featureKind === 'fillet'
      ? {
          ...settings.variableRadius,
          perEdge: perEdgeVertexRadii(
            kernel,
            selected,
            data,
            settings.vertexRadii ?? [],
            size,
            settings.variableRadius.endRadius,
            settings.radiusStations ?? []
          )
        }
      : settings.variableRadius;
  // I03: a re-capture checks that an asymmetric blend's edges keep their
  // native direction and face order in the new unit.
  reportBlendOrientation(
    kernel,
    target,
    selected,
    data.featureKind,
    settings,
    'selection'
  );
  // M02: where these edges stand now, measured before they are rounded, for
  // a feature pattern that repeats this one (review: an upstream edit moves
  // them away from the stored pick).
  const builtEdges = selected.map((edge) => edgeWitnessOf(kernel, edge));
  let reportedRefusal: string | null = null;
  // The kernel's typed refusal of the requested size, kept beside its text
  // so the thrown refusal carries the kernel's classification. Cleared by a
  // later untyped report (an acceptance rule declining the kernel's result).
  let reportedKernelRefusal: BlendRefusal | null = null;
  let evolution: FaceEvolutionPayloadV1 | null = null;
  let approximate = false;
  const sourceCandidates = topologyCandidatesForSolid(kernel, target);
  const modified = applyEdgeModifier(
    kernel,
    target,
    selected,
    data.featureKind,
    size,
    (message, kernelRefusal) => {
      reportedRefusal = message;
      reportedKernelRefusal = kernelRefusal ?? null;
    },
    (payload) => {
      evolution = payload;
    },
    chamferAngleRadians,
    variableRadius,
    chamferSecondDistance,
    false,
    (quality) => {
      approximate = quality.approximate;
    }
  );
  if (modified === null) {
    if (variableRadius || chamferSecondDistance !== undefined) {
      throw variableBlendRefusal(
        data.featureKind,
        selected.length,
        reportedRefusal,
        reportedKernelRefusal
      );
    }
    const refusal = edgeModifierRefusal(
      kernel,
      target,
      selected,
      data.featureKind,
      size,
      result.partialRevolveBodies.has(data.targetBodyId),
      reportedRefusal,
      chamferAngleRadians,
      priorBlendFaceTest(
        document,
        feature.featureId,
        // The lineage is keyed by the stored solid's handles, which
        // describe `target` only when it was not collapsed from several.
        storedTarget.solids.length === 1 && storedTarget.solids[0] === target
          ? storedTarget.lineage
          : undefined
      ),
      // Assigned in the sink above, which narrowing does not follow.
      (reportedKernelRefusal as BlendRefusal | null)?.kernelCode ?? null
    );
    throw new EdgeModifierRefusalError(
      refusal.message,
      refusal.advice,
      reportedKernelRefusal
    );
  }
  const rootPrimitive = modifierChainRootPrimitive(document, data.targetBodyId);
  const primitiveFallbackLineage =
    rootPrimitive === 'cylinder'
      ? rederiveCylinderModifierLineage(kernel, modified, feature)
      : rootPrimitive === 'box'
        ? rederiveBoxModifierLineage(kernel, modified, feature)
        : null;
  const evolutionInput = evolution
    ? {
        producingFeatureId: feature.featureId,
        operation: data.featureKind,
        payload: evolution,
        sourceSolid: target,
        resultSolid: modified,
        sourceCandidates,
        resultCandidates: topologyCandidatesForSolid(kernel, modified),
        sourceLineage: storedTarget.lineage,
        generatedBlendFaces: new Set(
          Array.from(kernel.getSolidFaces(modified)).filter(
            (face) =>
              // Chamfer bands are planes/cones, not tangent blend surfaces.
              // The evolution publisher still requires two uniquely named
              // source supports for every generated face it accepts.
              data.featureKind === 'chamfer' ||
              isBlendFace(kernel, modified, face)
          )
        )
      }
    : null;
  const evolutionLineage = evolutionInput
    ? createRemusModifierEvolutionLineage(evolutionInput)
    : null;
  // The supports this blend re-trimmed keep their names (a chamfer band a
  // later fillet trims stays its Chamfer's), beneath every name derived
  // below: a primitive's modifier roles and exact carriers win a face both
  // name. Its diagnostics duplicate `evolutionLineage`'s, so they are dropped.
  const trimmedSupportLineage = evolutionInput
    ? {
        ...createRemusModifierEvolutionLineage({
          ...evolutionInput,
          trimmedSupports: 'only'
        }),
        diagnostics: []
      }
    : null;
  const verifiedLineages = [
    trimmedSupportLineage,
    carryAnalyticFaces(kernel, target, modified, storedTarget.lineage),
    primitiveFallbackLineage,
    evolutionLineage
  ].filter((lineage): lineage is RemusLineageState => !!lineage);
  const verifiedLineage = withBoundaryEdgeLineage(
    kernel,
    modified,
    feature.featureId,
    mergeRemusLineageStates(verifiedLineages)
  );
  result.consumed.add(data.targetBodyId);
  result.shapes.set(feature.bodyId, {
    solids: [modified],
    ...(data.featureKind === 'chamfer'
      ? { chamferSource: { input: target, output: modified } }
      : {}),
    lineage:
      verifiedLineage.faceReferences.size > 0 ||
      verifiedLineage.edgeReferences.size > 0 ||
      verifiedLineage.diagnostics.length > 0
        ? verifiedLineage
        : remusHashOnlyLineage(
            data.featureKind,
            'No generated face passed the construction-history, exact support-witness, and uniqueness checks.'
          )
  });
  inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
  if (approximate) {
    // The owner's rule (kernel robustness plan, 2026-11-06): an approximate
    // blend is allowed only when it is disclosed. Say so on the feature.
    raiseFeatureWarning(
      result,
      feature,
      approximateBlendAdvisory(data.featureKind),
      'advisory'
    );
  }
  (result.blendEdgeWitnesses ??= new Map()).set(feature.featureId, builtEdges);
  // Only a feature that actually rebuilt earns a repair: a thrown
  // modifier above skips this, and the legacy selection stays as it
  // was for the user to fix.
  if (repairedReferences && offerRepair) {
    result.referenceRepairs.push({
      featureId: feature.featureId,
      edgeReferences: repairedReferences
    });
  }
  if (carriedHashes) {
    (result.edgeHashRepairs ??= []).push({
      featureId: feature.featureId,
      ...carriedHashes
    });
  }
}

/**
 * One patterned copy: what it contributed and the transform that made it.
 *
 * `solids` holds one entry per source solid in the source body's own order,
 * so the instances can be re-interleaved into the solid order this feature
 * has always published. `claims` is the kernel journal's face map for the
 * same slot, where the entry point journals its work.
 */
interface PatternInstanceBuild {
  readonly instance: string;
  readonly matrix: Float64Array;
  readonly solids: number[];
  readonly claims: (ReadonlyMap<number, number> | undefined)[];
  readonly edgeOutputs: (ReadonlySet<number> | undefined)[];
  readonly vertexOutputs: (ReadonlySet<number> | undefined)[];
  readonly vertexUnavailableReason: (
    'event-budget' | 'journal-unavailable' | undefined
  )[];
}

/** What one source solid's kernel pattern produced. */
interface KernelPatternCopies {
  readonly solids: number[];
  readonly claims: (ReadonlyMap<number, number> | undefined)[] | null;
  /** Complete checked journal subjects, not source-edge claims. */
  readonly edgeOutputs?: ReadonlySet<number>[] | null;
  readonly vertexOutputs?: ReadonlySet<number>[] | null;
  readonly vertexUnavailableReason?:
    'event-budget' | 'journal-unavailable' | null;
  /** Retained with its actual member group until all LINEAR costs are known. */
  readonly linearJournal?: {
    readonly sourceSolid: number;
    readonly compound: number;
    readonly op: number;
  };
}

/**
 * One pattern kind reduced to the three things the build needs: how many
 * instances there are, where each one sits, and the kernel entry point that
 * makes them — `null` where no entry point expresses the arrangement.
 */
interface PatternArm {
  readonly total: number;
  readonly label: (index: number) => string;
  /** #2124: the name a copy's chip shows, where its label is an id. */
  readonly display?: (index: number) => string;
  readonly matrix: (index: number) => Float64Array;
  readonly kernelCopies: ((solid: number) => KernelPatternCopies) | null;
}

const PATTERN_ORIGIN = { x: 0, y: 0, z: 0 };

/**
 * The copies a kernel pattern entry point produced, checked before use.
 *
 * The kernel leaves the seed solid in place and returns it as the compound's
 * first member, so the source handle is expected there rather than a copy.
 */
function kernelPatternInstanceSolids(
  kernel: RemusKernel,
  compound: number,
  source: number,
  expected: number
): number[] {
  const solids = Array.from<number>(kernel.getCompoundSolids(compound));
  if (solids.length !== expected || solids[0] !== source) {
    throw new Error('The kernel pattern did not return one copy per instance.');
  }
  return solids;
}

/**
 * Whether any two instances could share material, read from bounding boxes.
 *
 * The kernel's pattern entry points REFUSE an arrangement whose instances
 * interpenetrate — "exact instance fusing with face evolution is not yet
 * supported" — which is exactly the arrangement this feature has always
 * supported by fusing the copies itself. Boxes decide which path to take
 * because a box-disjoint pattern is material-disjoint for certain, so the
 * kernel can never refuse one on those grounds. The converse is deliberately
 * conservative: instances whose boxes merely graze take the copy path, which
 * costs a fuse that turns out to be unnecessary and nothing else.
 *
 * A rotated instance's box is the axis-aligned box of the rotated corners,
 * which is larger than the body — conservative in the same direction.
 */
function patternInstancesMayOverlap(
  kernel: RemusKernel,
  sourceSolids: readonly number[],
  matrices: readonly Float64Array[]
): boolean {
  const source = sourceSolids.reduce<number[] | null>((box, solid) => {
    const next = Array.from<number>(kernel.boundingBox(solid));
    return box
      ? [
          Math.min(box[0]!, next[0]!),
          Math.min(box[1]!, next[1]!),
          Math.min(box[2]!, next[2]!),
          Math.max(box[3]!, next[3]!),
          Math.max(box[4]!, next[4]!),
          Math.max(box[5]!, next[5]!)
        ]
      : next;
  }, null);
  if (
    !source ||
    source.length !== 6 ||
    source.some((value) => !Number.isFinite(value))
  ) {
    // No measurable extent to reason about: fuse-capable copies are the safe
    // answer, because they are what shipped.
    return true;
  }
  const boxes = matrices.map((matrix) => {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner += 1) {
      const point = [
        source[corner & 1 ? 3 : 0]!,
        source[corner & 2 ? 4 : 1]!,
        source[corner & 4 ? 5 : 2]!
      ];
      for (let axis = 0; axis < 3; axis += 1) {
        const row = axis * 4;
        const value =
          matrix[row]! * point[0]! +
          matrix[row + 1]! * point[1]! +
          matrix[row + 2]! * point[2]! +
          matrix[row + 3]!;
        low[axis] = Math.min(low[axis]!, value);
        high[axis] = Math.max(high[axis]!, value);
      }
    }
    return { low, high };
  });
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) {
      const a = boxes[left]!;
      const b = boxes[right]!;
      if (
        [0, 1, 2].every(
          (axis) =>
            Math.min(a.high[axis]!, b.high[axis]!) -
              Math.max(a.low[axis]!, b.low[axis]!) >
            GEOMETRY_EPSILON
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Regroups per-source-solid copies into one entry per instance. */
function patternInstances(
  arm: PatternArm,
  perSource: readonly KernelPatternCopies[]
): PatternInstanceBuild[] {
  return Array.from({ length: arm.total }, (_unused, index) => ({
    instance: arm.label(index),
    matrix: arm.matrix(index),
    solids: perSource.map((copies) => copies.solids[index]!),
    claims: perSource.map((copies) => copies.claims?.[index]),
    edgeOutputs: perSource.map((copies) => copies.edgeOutputs?.[index]),
    vertexOutputs: perSource.map((copies) => copies.vertexOutputs?.[index]),
    vertexUnavailableReason: perSource.map(
      (copies) => copies.vertexUnavailableReason ?? undefined
    )
  }));
}

/** Qualify every source operation against one aggregate boundary allowance. */
function linearPatternBoundaryCopies(
  kernel: RemusKernel,
  sourceSolids: readonly number[],
  copies: readonly KernelPatternCopies[]
): KernelPatternCopies[] {
  if (copies.length !== sourceSolids.length) return [...copies];
  try {
    const sources = [];
    for (const [index, copy] of copies.entries()) {
      const journal = copy.linearJournal;
      if (
        !journal ||
        journal.sourceSolid !== sourceSolids[index] ||
        copy.solids[0] !== journal.sourceSolid
      )
        return [...copies];
      const members = Array.from(kernel.getCompoundSolids(journal.compound));
      if (
        members.length !== copy.solids.length ||
        members.some((solid, member) => solid !== copy.solids[member])
      )
        return [...copies];
      sources.push({ op: journal.op, instanceSolids: copy.solids });
    }
    const boundary = patternJournalBoundaryOutputsForSources(
      kernel,
      sources,
      true,
      'linear_pattern'
    );
    return copies.map((copy, index) => ({
      ...copy,
      edgeOutputs: boundary[index]?.edges,
      vertexOutputs: boundary[index]?.vertices,
      vertexUnavailableReason:
        boundary[index]?.vertexUnavailableReason ?? 'journal-unavailable'
    }));
  } catch {
    // Qualification is optional evidence; the already-built copies and face
    // claims remain available if the retained operation cannot be checked.
    return [...copies];
  }
}

/** Keep native state scoped to the source/member pair that was qualified. */
function patternNativeVertices(
  kernel: RemusKernel,
  feature: FeatureNode,
  target: ExactShape,
  lineage: RemusLineageState,
  instances: readonly PatternInstanceBuild[]
): RemusNativeVertexState | undefined {
  const solids = instances.flatMap((instance) => instance.solids);
  if (
    new Set(target.solids).size !== target.solids.length ||
    new Set(solids).size !== solids.length ||
    instances.some(
      (instance) => instance.solids.length !== target.solids.length
    )
  )
    return undefined;
  const states = target.solids.map((sourceSolid, source) =>
    qualifyGridNativeVertices({
      kernel,
      producingFeatureId: feature.featureId,
      sourceSolid,
      sourceLineage: target.lineage,
      resultLineage: lineage,
      instances: instances.map((instance) => ({
        solid: instance.solids[source]!,
        instance: instance.instance,
        matrix: instance.matrix,
        journalVertices: instance.vertexOutputs[source],
        unavailableReason: instance.vertexUnavailableReason[source]
      }))
    })
  );
  return {
    bySolid: new Map(states.flatMap((state) => [...state.bySolid])),
    withheldBySolid: new Map(
      states.flatMap((state) => [...state.withheldBySolid])
    )
  };
}

/**
 * Pattern lineage for the instances, or a stated hash-only fallback.
 *
 * The kernel journal is candidate evidence and the witnesses decide, so this
 * runs the same way whether or not a journal was available: `remus-lineage`
 * publishes a name only where the source witness carried through the
 * instance's own transform lands on exactly one measured face, and refuses
 * where a journal claim points somewhere else.
 */
function patternInstanceLineage(
  kernel: RemusKernel,
  feature: FeatureNode,
  target: ExactShape,
  instances: readonly PatternInstanceBuild[]
): RemusLineageState {
  if (!target.lineage) {
    return remusHashOnlyLineage(
      'pattern',
      'The source body has no verified topology lineage.'
    );
  }
  const includeEdges = instances.some((instance) =>
    instance.edgeOutputs.every((outputs) => outputs !== undefined)
  );
  const candidates = includeEdges
    ? topologyCandidatesForSolid
    : faceCandidatesForSolid;
  const derived = deriveRemusPatternInstanceLineage({
    producingFeatureId: feature.featureId,
    sourceLineage: target.lineage,
    sourceCandidates: target.solids.flatMap((solid) =>
      candidates(kernel, solid)
    ),
    instances: instances.map((instance) => ({
      instance: instance.instance,
      matrix: Array.from(instance.matrix),
      candidates: instance.solids.flatMap((solid) => candidates(kernel, solid)),
      claimedFaces: new Map(
        instance.claims.flatMap((claims) => [...(claims ?? [])])
      ),
      ...(instance.edgeOutputs.every((outputs) => outputs !== undefined)
        ? {
            journalEdges: new Set(
              instance.edgeOutputs.flatMap((outputs) => [...outputs])
            )
          }
        : {})
    }))
  });
  return derived.faceReferences.size > 0
    ? derived
    : mergeRemusLineageStates([
        derived,
        remusHashOnlyLineage(
          'pattern',
          'No instance face passed the transformed-witness check.'
        )
      ]);
}

/** The linear arm: one kernel `linearPattern`, journaled, per source solid. */
function linearPatternArm(
  kernel: RemusKernel,
  direction: Vec3,
  spacing: number,
  count: number
): PatternArm {
  // The kernel takes a positive step along a direction it normalizes, so a
  // negative spacing — which this feature has always accepted — is the same
  // step along the reversed direction. The instance transforms below stay
  // built from the signed spacing, so both agree on where instance i sits.
  const sense = spacing < 0 ? -1 : 1;
  return {
    total: count,
    label: (index) => String(index),
    matrix: (index) =>
      transformMatrix(
        {
          x: direction.x * spacing * index,
          y: direction.y * spacing * index,
          z: direction.z * spacing * index
        },
        PATTERN_ORIGIN
      ),
    kernelCopies: (solid) => {
      const journal = decodeRemusPatternJournal(
        kernel.linearPatternJournaled(
          solid,
          direction.x * sense,
          direction.y * sense,
          direction.z * sense,
          Math.abs(spacing),
          count
        )
      );
      const solids = kernelPatternInstanceSolids(
        kernel,
        journal.compound,
        solid,
        count
      );
      return {
        solids,
        linearJournal: { sourceSolid: solid, ...journal },
        claims: patternJournalFaceClaims(
          kernel,
          journal.op,
          Array.from<number>(kernel.getSolidFaces(solid)),
          solids
        )
      };
    }
  };
}

/** The grid arm: one journaled kernel grid per source solid. */
function gridPatternArm(
  kernel: RemusKernel,
  columns: { direction: Vec3; spacing: number; count: number },
  rows: { direction: Vec3; spacing: number; count: number },
  includeVertices: boolean
): PatternArm {
  const total = columns.count * rows.count;
  const columnOf = (ordinal: number) => Math.floor(ordinal / rows.count);
  const rowOf = (ordinal: number) => ordinal % rows.count;
  return {
    total,
    label: (ordinal) => `${columnOf(ordinal)}-${rowOf(ordinal)}`,
    matrix: (ordinal) => {
      const column = columnOf(ordinal);
      const row = rowOf(ordinal);
      return transformMatrix(
        {
          x:
            columns.direction.x * columns.spacing * column +
            rows.direction.x * rows.spacing * row,
          y:
            columns.direction.y * columns.spacing * column +
            rows.direction.y * rows.spacing * row,
          z:
            columns.direction.z * columns.spacing * column +
            rows.direction.z * rows.spacing * row
        },
        PATTERN_ORIGIN
      );
    },
    kernelCopies: (solid) => {
      const columnSense = columns.spacing < 0 ? -1 : 1;
      const rowSense = rows.spacing < 0 ? -1 : 1;
      const journal = decodeRemusPatternJournal(
        kernel.gridPatternJournaled(
          solid,
          columns.direction.x * columnSense,
          columns.direction.y * columnSense,
          columns.direction.z * columnSense,
          rows.direction.x * rowSense,
          rows.direction.y * rowSense,
          rows.direction.z * rowSense,
          Math.abs(columns.spacing),
          Math.abs(rows.spacing),
          columns.count,
          rows.count
        )
      );
      const produced = kernelPatternInstanceSolids(
        kernel,
        journal.compound,
        solid,
        total
      );
      // Journal outputs follow the kernel's row-major instance order. Check
      // the claims against that order before moving solids and claims into
      // the column-major order this feature has always published.
      const claims = patternJournalFaceClaims(
        kernel,
        journal.op,
        Array.from<number>(kernel.getSolidFaces(solid)),
        produced
      );
      const boundaryOutputs = patternJournalBoundaryOutputs(
        kernel,
        journal.op,
        produced,
        includeVertices
      );
      const publicationOrder = Array.from(
        { length: total },
        (_unused, ordinal) => rowOf(ordinal) * columns.count + columnOf(ordinal)
      );
      return {
        solids: publicationOrder.map((index) => produced[index]!),
        claims: claims && publicationOrder.map((index) => claims[index]),
        edgeOutputs:
          boundaryOutputs &&
          publicationOrder.map((index) => boundaryOutputs.edges[index]!),
        vertexOutputs:
          boundaryOutputs?.vertices &&
          publicationOrder.map((index) => boundaryOutputs.vertices![index]!),
        vertexUnavailableReason:
          boundaryOutputs?.vertexUnavailableReason ?? 'journal-unavailable'
      };
    }
  };
}

/**
 * The circular arm. `circularPattern` spreads `count` copies over one whole
 * turn about a world-origin axis, right-handed, which is this feature's own
 * full-turn step of `angle / count`; a negative sweep is the same ring taken
 * the other way, so it reverses the axis rather than the step.
 *
 * A PARTIAL sweep — five instances over 90 degrees — has no kernel entry
 * point, since the kernel's ring always closes, so that arrangement keeps the
 * copy-and-transform build. Its instances are still rigid copies under a
 * known transform, so their lineage is derived by the same witness check.
 */
function circularPatternArm(
  kernel: RemusKernel,
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
  count: number
): PatternArm {
  const fullTurn = Math.abs(Math.abs(angleDeg) - 360) <= GEOMETRY_EPSILON;
  const step = fullTurn ? angleDeg / count : angleDeg / (count - 1);
  const direction = axisDirection(axis);
  const turn = angleDeg < 0 ? -1 : 1;
  return {
    total: count,
    label: (index) => String(index),
    matrix: (index) =>
      transformMatrix(PATTERN_ORIGIN, {
        x: axis === 'x' ? step * index : 0,
        y: axis === 'y' ? step * index : 0,
        z: axis === 'z' ? step * index : 0
      }),
    kernelCopies: fullTurn
      ? (solid) => ({
          solids: kernelPatternInstanceSolids(
            kernel,
            kernel.circularPattern(
              solid,
              direction.x * turn,
              direction.y * turn,
              direction.z * turn,
              count
            ),
            solid,
            count
          ),
          claims: null
        })
      : null
  };
}

/**
 * M02 (schema v163): a grid's third direction. The arm's own instances form
 * the first layer and keep their labels and order, so instance 0 stays the
 * original and every `c-r` label names the same copy it did with two
 * directions; layer `k` (k ≥ 1) repeats them `k` steps along `layer`,
 * labelled `c-r-k`. The kernel's grid entry point is two-directional, so
 * every arrangement here is the rigid copy-and-transform build, its lineage
 * derived by the same transformed-witness check.
 */
export function layeredPatternArm(
  base: Pick<PatternArm, 'total' | 'label' | 'matrix'>,
  layer: { direction: Vec3; spacing: number; count: number }
): PatternArm {
  const within = (index: number) => index % base.total;
  const layerOf = (index: number) => Math.floor(index / base.total);
  return {
    total: base.total * layer.count,
    label: (index) =>
      layerOf(index) === 0
        ? base.label(index)
        : `${base.label(within(index))}-${layerOf(index)}`,
    matrix: (index) => {
      const matrix = Float64Array.from(base.matrix(within(index)));
      const step = layer.spacing * layerOf(index);
      matrix[3] = matrix[3]! + layer.direction.x * step;
      matrix[7] = matrix[7]! + layer.direction.y * step;
      matrix[11] = matrix[11]! + layer.direction.z * step;
      return matrix;
    },
    kernelCopies: null
  };
}

/**
 * M02 (schema v163): a ring whose copies keep the original's orientation.
 * Copy `i` is translated by where the ring's own placement carries `anchor`
 * (`R·a + t − a`), so the anchor lands where a turned copy's would and the
 * copy is not turned. No kernel entry point moves copies round a ring
 * without turning them, so every copy is the rigid copy-and-transform build.
 */
export function uniformPatternArm(
  arm: Pick<PatternArm, 'total' | 'label' | 'matrix'>,
  anchor: Vec3
): PatternArm {
  return {
    total: arm.total,
    label: arm.label,
    matrix: (index) => {
      const turned = arm.matrix(index);
      const moved = [0, 1, 2].map(
        (row) =>
          turned[row * 4]! * anchor.x +
          turned[row * 4 + 1]! * anchor.y +
          turned[row * 4 + 2]! * anchor.z +
          turned[row * 4 + 3]!
      );
      return transformMatrix(
        {
          x: moved[0]! - anchor.x,
          y: moved[1]! - anchor.y,
          z: moved[2]! - anchor.z
        },
        PATTERN_ORIGIN
      );
    },
    kernelCopies: null
  };
}

/** The centre of the bounding box of `solids` together. */
function shapeBoundsCentre(
  kernel: RemusKernel,
  solids: readonly number[]
): Vec3 {
  const boxes = solids.map((solid) =>
    Array.from<number>(kernel.boundingBox(solid))
  );
  const low = [0, 1, 2].map((axis) =>
    Math.min(...boxes.map((box) => box[axis]!))
  );
  const high = [0, 1, 2].map((axis) =>
    Math.max(...boxes.map((box) => box[axis + 3]!))
  );
  if ([...low, ...high].some((value) => !Number.isFinite(value))) {
    throw new Error(
      'A uniform circular pattern needs the extent of what it repeats, and it could not be measured.'
    );
  }
  return {
    x: (low[0]! + high[0]!) / 2,
    y: (low[1]! + high[1]!) / 2,
    z: (low[2]! + high[2]!) / 2
  };
}

/**
 * R01: the circular arm about a datum axis. The kernel's ring turns about a
 * world-origin axis only, so every arrangement here is the copy-and-transform
 * build, each instance turned about the datum line through its own origin.
 */
function datumAxisCircularPatternArm(
  axis: DatumAxis,
  angleDeg: number,
  count: number
): PatternArm {
  const fullTurn = Math.abs(Math.abs(angleDeg) - 360) <= GEOMETRY_EPSILON;
  const step = fullTurn ? angleDeg / count : angleDeg / (count - 1);
  return {
    total: count,
    label: (index) => String(index),
    matrix: (index) => affineMatrix(axisRotationMatrix(axis, step * index)),
    kernelCopies: null
  };
}

/**
 * M02 (schema v63): the arm on sketch points. Instance 0 is the reference
 * point, where the original stands; each other point takes a copy moved from
 * there to it, labelled by the point's id. The kernel has no pattern entry
 * point for an arbitrary set of translations, so every copy is the rigid
 * copy-and-transform build, fused where copies overlap as any pattern's are.
 */
function pointsPatternArm(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'pattern'>
): PatternArm {
  const points = data.points;
  if (!points) {
    throw new Error('A pattern on sketch points needs its sketch and points.');
  }
  const sketch = findSketch(ctx.document, points.sketchId);
  const basis = ctx.result.sketchBases.get(points.sketchId);
  if (!sketch || !basis) {
    throw new Error(
      `The sketch this pattern stands on${sketch ? ` (${sketch.name})` : ''} did not resolve.`
    );
  }
  const order = [
    points.referencePointId,
    ...points.pointIds.filter((id) => id !== points.referencePointId)
  ];
  const world = order.map((pointId) => {
    const node = ownEntry(ctx.document.nodes, pointId);
    if (
      !(sketch.objectIds as readonly string[]).includes(pointId) ||
      node?.kind !== 'sketch-object' ||
      node.data.objectKind !== 'point'
    ) {
      throw new Error(
        `A point this pattern stands on is no longer a point of ${sketch.name}.`
      );
    }
    const x = resolveParamValue(
      node.data.x,
      ctx.scope,
      'point x',
      ctx.document.units
    );
    const y = resolveParamValue(
      node.data.y,
      ctx.scope,
      'point y',
      ctx.document.units
    );
    return {
      x: basis.origin.x + basis.u.x * x + basis.v.x * y,
      y: basis.origin.y + basis.u.y * x + basis.v.y * y,
      z: basis.origin.z + basis.u.z * x + basis.v.z * y
    };
  });
  const from = world[0]!;
  return {
    total: order.length,
    label: (index) => order[index]!,
    // The chip's name: picks in order, the reference left out (#2124).
    display: (index) => `Point ${index}`,
    matrix: (index) =>
      transformMatrix(
        {
          x: world[index]!.x - from.x,
          y: world[index]!.y - from.y,
          z: world[index]!.z - from.z
        },
        PATTERN_ORIGIN
      ),
    kernelCopies: null
  };
}

/**
 * M02 (schema v112): the arm along a sketch path. Instance `i` stands `i ×
 * spacing` along the chained lines and arcs from the path's start, where
 * the original stands, moved there and, with `orientation: 'tangent'`, also
 * turned in the sketch plane by how far the path has turned. A path has no
 * kernel pattern entry point, so every copy is the rigid copy-and-transform
 * build, fused where copies overlap as any pattern's are.
 */
function pathPatternArm(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'pattern'>,
  count: number,
  spacing: number
): PatternArm {
  const path = data.path;
  if (!path) {
    throw new Error('A pattern along a path needs its sketch and curves.');
  }
  const basis = ctx.result.sketchBases.get(path.sketchId);
  const sketch = findSketch(ctx.document, path.sketchId);
  if (!sketch || !basis) {
    throw new Error(
      `The sketch this pattern runs along${sketch ? ` (${sketch.name})` : ''} did not resolve.`
    );
  }
  const curves = pathPatternCurves(ctx.document, path, (value, label) =>
    resolveParamValue(value, ctx.scope, label, ctx.document.units)
  );
  if (typeof curves === 'string') throw new Error(curves);
  const chain = chainPathCurves(curves, path.reversed === true);
  if (typeof chain === 'string') {
    throw new Error(`${chain} (${sketch.name})`);
  }
  const fit = pathPatternFitProblem(chain, count, spacing);
  if (fit) throw new Error(fit);
  const world = (point: { x: number; y: number }) => ({
    x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
    y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
    z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
  });
  const stations = Array.from({ length: count }, (_unused, index) => {
    const station = pathStationAt(chain, spacing * index);
    if (!station) throw new Error('A copy fell past the end of the path.');
    return station;
  });
  const start = stations[0]!;
  const from = world(start.point);
  const normal = normalized(cross(basis.u, basis.v)) ?? basis.normal;
  const turning = path.orientation === 'tangent';
  return {
    total: count,
    label: (index) => String(index),
    matrix: (index) => {
      const to = world(stations[index]!.point);
      const moved = transformMatrix(
        { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z },
        PATTERN_ORIGIN
      );
      if (!turning || index === 0) return moved;
      // Turned about the sketch normal through the start, then moved: the
      // copy keeps its place relative to the path's direction.
      return composeAffine(
        moved,
        affineMatrix(
          axisRotationMatrix(
            { origin: from, direction: normal },
            pathTurnDeg(start, stations[index]!)
          )
        )
      );
    },
    kernelCopies: null
  };
}

/**
 * M02 (schema v119): the mirror arm. Instance 1 is the original reflected in
 * the plane, x ↦ x − 2((x − p)·n)n; it is labelled "1" as a linear pattern's
 * second instance is. A reflection has no kernel pattern entry point, so it
 * is the rigid copy-and-transform build, fused where it overlaps the
 * original as any pattern's copies are.
 */
function mirrorPatternArm(
  ctx: FeatureBuildContext,
  data: FeatureDataOf<'pattern'>
): PatternArm {
  if (!data.mirrorPlane) {
    throw new Error('A mirror pattern needs the plane it mirrors in.');
  }
  const { planePoint, planeNormal } = resolveOperationPlane(
    ctx,
    data.mirrorPlane,
    'mirror'
  );
  const n = planeNormal && normalized(planeNormal);
  if (!n) {
    throw new Error('Mirror plane normal must be finite and non-zero.');
  }
  const along = 2 * dot(planePoint, n);
  const reflection = affineMatrix([
    1 - 2 * n.x * n.x,
    -2 * n.x * n.y,
    -2 * n.x * n.z,
    along * n.x,
    -2 * n.y * n.x,
    1 - 2 * n.y * n.y,
    -2 * n.y * n.z,
    along * n.y,
    -2 * n.z * n.x,
    -2 * n.z * n.y,
    1 - 2 * n.z * n.z,
    along * n.z
  ]);
  return {
    total: 2,
    label: (index) => String(index),
    matrix: (index) =>
      index === 0
        ? transformMatrix(PATTERN_ORIGIN, PATTERN_ORIGIN)
        : reflection,
    kernelCopies: null
  };
}

/** Records a kernel refusal alongside whatever lineage the build published. */
function withPatternDiagnostic(
  state: RemusLineageState,
  diagnostic: RemusLineageDiagnostic | null
): RemusLineageState {
  if (diagnostic) {
    state.diagnostics.push(diagnostic);
  }
  return state;
}

function buildPatternFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'pattern'>,
  workers?: PatternOverlapWorkers
): PendingPattern | void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) {
    throw new Error('Pattern has no result body.');
  }
  const target = result.shapes.get(data.targetBodyId);
  if (!target) {
    throw targetBodyUnavailable('Pattern target is unavailable.');
  }
  // Entry refuses a fractional count, but an expression can still evaluate
  // to one later (`n / 2` after `n` changes). The build keeps rounding, as
  // documents already rely on it, and says so instead of doing it silently.
  const wholeCount = (value: ParamValue, label: string): number => {
    const raw = resolveParamValue(value, scope, label, ctx.document.units);
    const rounded = Math.round(raw);
    if (Math.abs(raw - rounded) > 1e-9) {
      // Six digits reads well, but the shown value must stay fractional and
      // on the same side of the rounding threshold as `raw`: 2.000001 must
      // not read as 2, nor 2.4999999 as 2.5 "rounded to 2".
      let shown = raw;
      for (let digits = 6; digits <= 15; digits += 1) {
        const candidate = Number(raw.toPrecision(digits));
        if (candidate !== rounded && Math.round(candidate) === rounded) {
          shown = candidate;
          break;
        }
      }
      raiseFeatureWarning(
        result,
        feature,
        `Pattern ${label} evaluates to ${shown}, not a whole number; it was rounded to ${rounded}.`,
        'advisory'
      );
    }
    return rounded;
  };
  // A points pattern makes one instance per point; its stored count is not
  // read (see FeatureData).
  // A mirror pattern makes the original and its reflection.
  const count =
    data.patternKind === 'points'
      ? (data.points?.pointIds.length ?? 0)
      : data.patternKind === 'mirror'
        ? 2
        : wholeCount(data.count, 'count');
  if (count < 2 || count > 100) {
    throw new Error('Pattern count must be between 2 and 100.');
  }
  // Grid instance counts multiply, so the solid cap is enforced on
  // the total rather than per axis.
  const count2 =
    data.patternKind === 'grid'
      ? data.count2 === undefined
        ? count
        : wholeCount(data.count2, 'count 2')
      : 1;
  if (data.patternKind === 'grid' && (count2 < 2 || count2 > 100)) {
    throw new Error('Pattern count must be between 2 and 100.');
  }
  // M02 (schema v163): a grid's third direction, its layers multiplying
  // the instance total too.
  const layered = data.patternKind === 'grid' && data.axis3 !== undefined;
  const count3 = layered
    ? data.count3 === undefined
      ? 0
      : wholeCount(data.count3, 'count 3')
    : 1;
  if (layered && (count3 < 2 || count3 > 100)) {
    throw new Error('Pattern count must be between 2 and 100.');
  }
  const totalInstances = count * count2 * count3;
  // A feature pattern's copies are cut into one body, so only the copies
  // count; a whole-body pattern makes every solid of the body again.
  const featurePattern = data.sourceFeatureIds !== undefined;
  if (
    (featurePattern ? 1 : target.solids.length) * totalInstances >
    MAX_PATTERN_INSTANCES
  ) {
    throw new Error('A pattern may produce at most 100 solids.');
  }
  const direction =
    data.patternKind !== 'circular' && data.direction
      ? resolvePatternDirection(data.direction, scope)
      : axisDirection(data.axis);
  let arm: PatternArm;
  if (data.patternKind === 'linear') {
    const spacing = resolveParamValue(
      data.spacing,
      scope,
      'spacing',
      ctx.document.units
    );
    if (Math.abs(spacing) <= GEOMETRY_EPSILON) {
      throw new Error('Pattern spacing cannot be zero.');
    }
    // M02 (schema v120): a total length is shared out between the copies.
    arm = linearPatternArm(
      kernel,
      direction,
      data.spacingMode === 'total' ? spacing / (count - 1) : spacing,
      count
    );
  } else if (data.patternKind === 'grid') {
    const spacing = resolveParamValue(
      data.spacing,
      scope,
      'spacing',
      ctx.document.units
    );
    const spacing2 = resolveParamValue(
      data.spacing2 ?? data.spacing,
      scope,
      'spacing 2',
      ctx.document.units
    );
    if (
      Math.abs(spacing) <= GEOMETRY_EPSILON ||
      Math.abs(spacing2) <= GEOMETRY_EPSILON
    ) {
      throw new Error('Pattern spacing cannot be zero.');
    }
    const direction2 = axisDirection(data.axis2 ?? 'y');
    const crossProduct = cross(direction, direction2);
    // Checked here rather than left to the kernel's own parallel-direction
    // refusal, so the product keeps its own wording for a product rule and
    // keeps it on the copy path too.
    if (length(crossProduct) <= GEOMETRY_EPSILON) {
      throw new Error('Grid pattern directions cannot be parallel.');
    }
    arm = gridPatternArm(
      kernel,
      { direction, spacing, count },
      { direction: direction2, spacing: spacing2, count: count2 },
      target.solids.length === 1
    );
    if (layered) {
      const raw3 = resolveParamValue(
        data.spacing3 ?? 0,
        scope,
        'spacing 3',
        ctx.document.units
      );
      if (Math.abs(raw3) <= GEOMETRY_EPSILON) {
        throw new Error('Pattern spacing cannot be zero.');
      }
      const direction3 = axisDirection(data.axis3!);
      // A free first direction can still lie in the plane of the other two.
      if (Math.abs(dot(crossProduct, direction3)) <= GEOMETRY_EPSILON) {
        throw new Error(
          "A grid pattern's third direction must leave the plane of the other two."
        );
      }
      arm = layeredPatternArm(arm, {
        direction: direction3,
        // M02 (schema v163): a total depth is shared out between layers.
        spacing: data.spacingMode3 === 'total' ? raw3 / (count3 - 1) : raw3,
        count: count3
      });
    }
  } else if (data.patternKind === 'points') {
    arm = pointsPatternArm(ctx, data);
  } else if (data.patternKind === 'mirror') {
    arm = mirrorPatternArm(ctx, data);
  } else if (data.patternKind === 'path') {
    const spacing = resolveParamValue(
      data.spacing,
      scope,
      'spacing',
      ctx.document.units
    );
    arm = pathPatternArm(ctx, data, count, spacing);
  } else {
    const angle = resolveParamValue(
      data.angleDeg,
      scope,
      'pattern angle',
      ctx.document.units
    );
    if (Math.abs(angle) <= GEOMETRY_EPSILON) {
      throw new Error('Pattern angle cannot be zero.');
    }
    arm = data.axisRef
      ? datumAxisCircularPatternArm(
          resolveDatumAxisRefAtHistory(
            ctx.document,
            data.axisRef,
            `Pattern "${feature.name}"`,
            result
          ),
          angle,
          count
        )
      : circularPatternArm(kernel, data.axis, angle, count);
    // M02 (schema v163): copies moved round the ring, not turned with it.
    if (data.orientation === 'uniform') {
      arm = uniformPatternArm(
        arm,
        featurePattern
          ? featurePatternAnchor(ctx, feature, data, target, (hole) =>
              holeToolSpecFor(ctx, hole)
            )
          : shapeBoundsCentre(kernel, target.solids)
      );
    }
  }

  const matrices = Array.from({ length: arm.total }, (_unused, index) =>
    arm.matrix(index)
  );
  // M02: the copies left out keep their labels' places, so skipping one
  // renames no other copy and every reference to the rest still resolves.
  const skipped = skippedPatternInstances(result, feature, data, arm);
  const kept = matrices
    .map((_matrix, index) => index)
    .filter((index) => !skipped.has(index));
  if (kept.length < 2) {
    throw new Error(
      'A pattern must keep at least one copy besides the original.'
    );
  }
  if (featurePattern) {
    const copyIndices = kept.filter((index) => index !== 0);
    // I03: numbers each repeated blend, in build order, for re-capture.
    let patternBlendCopies = 0;
    buildFeaturePattern(
      ctx,
      feature,
      data,
      target,
      copyIndices.map((index) => ({
        label: arm.label(index),
        ...(arm.display ? { display: arm.display(index) } : {}),
        matrix: matrices[index]!
      })),
      (seed) => {
        const { perSource, declined } = patternCopies(
          kernel,
          arm,
          seed,
          matrices
        );
        return {
          solids: copyIndices.map((index) =>
            perSource.map((copies) => copies.solids[index]!)
          ),
          declined
        };
      },
      (hole) => holeToolSpecFor(ctx, hole),
      // M01 (schema v66): a tapped hole's copies are tapped as it is.
      (hole, solid, bores) => tapHoleBores(ctx, feature, hole, solid, bores),
      // M02: a repeated fillet or chamfer, at each copy's edges, as its own
      // build applies it; an approximate blend is disclosed as its is.
      (blend, solid, edges) => {
        const settings = edgeModifierSettings(ctx, blend);
        // Two setbacks a copy could swap repeat only when they are equal
        // (re-check: two equal distances are an even chamfer).
        if (
          settings.chamferSecondDistance !== undefined &&
          Math.abs(settings.chamferSecondDistance - settings.size) >
            1e-9 * Math.max(1, settings.size)
        ) {
          throw new Error(
            "its faces are set back unevenly, and a copy's faces can meet its edge the other way round, so a pattern repeats only an equal-distance chamfer; chamfer the copies' edges directly."
          );
        }
        // M03 (v151): per-vertex radii name the original edges' ends; a
        // copy's edges are other edges.
        if (
          settings.vertexRadii !== undefined ||
          settings.radiusStations !== undefined
        ) {
          throw new Error(
            "its radii are set per vertex on the original edges, which a copy's edges are not, so a pattern repeats only a fillet with one start and end radius; fillet the copies' edges directly."
          );
        }
        reportBlendOrientation(
          kernel,
          solid,
          edges,
          blend.featureKind,
          settings,
          `pattern copy ${(patternBlendCopies += 1)}`
        );
        let refusal: string | null = null;
        let approximate = false;
        const blended = applyEdgeModifier(
          kernel,
          solid,
          edges,
          blend.featureKind,
          settings.size,
          (message) => {
            refusal = message;
          },
          undefined,
          settings.chamferAngleRadians,
          settings.variableRadius,
          settings.chamferSecondDistance,
          false,
          (quality) => {
            approximate ||= quality.approximate;
          }
        );
        if (blended === null) {
          throw new Error(
            refusal ?? `The kernel could not make this ${blend.featureKind}.`
          );
        }
        if (approximate) {
          raiseFeatureWarning(
            result,
            feature,
            approximateBlendAdvisory(blend.featureKind),
            'advisory'
          );
        }
        return blended;
      }
    );
    return;
  }
  const {
    perSource: built,
    declined,
    usedKernel
  } = patternCopies(kernel, arm, target.solids, matrices);
  let perSource = built;
  if (data.patternKind === 'linear' && usedKernel && !declined) {
    perSource = linearPatternBoundaryCopies(kernel, target.solids, perSource);
  }
  const instances = patternInstances(arm, perSource).filter(
    (_instance, index) => !skipped.has(index)
  );
  return buildPatternBody(
    ctx,
    feature,
    data,
    target,
    arm,
    instances,
    kept,
    declined,
    count2,
    workers
  );
}

/**
 * M02: the instance indices a pattern's skip list names. The original is
 * never one; a label the counts no longer reach (a count lowered since) is
 * ignored with an advisory rather than refusing the pattern.
 */
function skippedPatternInstances(
  result: ExactBuildResult,
  feature: FeatureNode,
  data: FeatureDataOf<'pattern'>,
  arm: PatternArm
): Set<number> {
  const skipped = new Set<number>();
  if (!data.skippedInstances?.length) return skipped;
  const indexOf = new Map(
    Array.from({ length: arm.total }, (_unused, index) => [
      arm.label(index),
      index
    ])
  );
  const missing: string[] = [];
  for (const label of data.skippedInstances) {
    const index = indexOf.get(label);
    if (index === 0) throw new Error('A pattern cannot skip its original.');
    if (index === undefined) missing.push(label);
    else skipped.add(index);
  }
  if (missing.length > 0) {
    raiseFeatureWarning(
      result,
      feature,
      `Skipped ${missing.length === 1 ? 'copy' : 'copies'} ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in this pattern any more, so ${missing.length === 1 ? 'it was' : 'they were'} ignored.`,
      'advisory'
    );
  }
  return skipped;
}

/**
 * Every instance of each source solid, original first, through the kernel's
 * pattern entry point where the instances cannot overlap, else as rigid
 * copies; see `patternInstancesMayOverlap`.
 */
function patternCopies(
  kernel: RemusKernel,
  arm: PatternArm,
  sourceSolids: readonly number[],
  matrices: readonly Float64Array[]
): {
  perSource: KernelPatternCopies[];
  declined: RemusLineageDiagnostic | null;
  /** The kernel entry point was asked for the copies. */
  usedKernel: boolean;
} {
  // The kernel's pattern operations refuse an arrangement whose instances
  // interpenetrate, which this feature supports by fusing the copies itself,
  // so an overlapping pattern keeps the copy-and-fuse build. See
  // `patternInstancesMayOverlap`.
  //
  // The kernel arm can still refuse — the entry points reject arrangements
  // they cannot fuse, and the compound layout `kernelPatternInstanceSolids`
  // insists on is read-back behaviour of one pinned build. The build loop is
  // not transactional, so an uncaught throw here would delete the patterned
  // body from the viewport, the parts list and the STEP scope, where the copy
  // path always produced one. So a refusal degrades to that copy build: the
  // geometry is the same, the instance names are still derived from the
  // transformed witnesses, and only the journal cross-check is lost. That loss
  // is recorded as a diagnostic rather than absorbed silently.
  const copyInstances = (): KernelPatternCopies[] =>
    sourceSolids.map((solid) => ({
      solids: matrices.map((matrix, instance) =>
        instance === 0 ? solid : kernel.copyAndTransformSolid(solid, matrix)
      ),
      claims: null
    }));
  const kernelCopies =
    arm.kernelCopies &&
    !patternInstancesMayOverlap(kernel, sourceSolids, matrices)
      ? arm.kernelCopies
      : null;
  let declined: RemusLineageDiagnostic | null = null;
  let perSource: KernelPatternCopies[];
  if (kernelCopies) {
    try {
      perSource = sourceSolids.map(kernelCopies);
    } catch (error) {
      declined = {
        code: 'pattern-kernel-declined',
        operation: 'pattern',
        message: `The kernel pattern entry point did not produce the instances, so the copy-and-transform build made them and the kernel journal was not consulted: ${errorText(error)}`
      };
      perSource = copyInstances();
    }
  } else {
    perSource = copyInstances();
  }
  return { perSource, declined, usedKernel: kernelCopies !== null };
}

/** A whole-body pattern's body: its kept instances, fused where they overlap. */
function buildPatternBody(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  data: FeatureDataOf<'pattern'>,
  target: ExactShape,
  arm: PatternArm,
  instances: readonly PatternInstanceBuild[],
  /** Each instance's index in the whole pattern, parallel to `instances`. */
  kept: readonly number[],
  declined: RemusLineageDiagnostic | null,
  wholeGridRows: number,
  workers?: PatternOverlapWorkers
): PendingPattern | void {
  const { kernel, scope, result } = ctx;
  if (!feature.bodyId) throw new Error('Pattern has no result body.');
  // The whole ring's count: a skipped copy leaves its place in the ring.
  const count = arm.total;
  const solids = instances.flatMap((instance) => instance.solids);
  // Instances that interpenetrate have to become ONE solid before
  // anything measures them. Every consumer downstream — the volume
  // the Inspector prints, the STL writer, the mesh the viewport
  // draws — walks this list per solid and sums, so two overlapping
  // copies are counted twice and the interior walls are drawn. The
  // agreement between the reported volume and the enclosed mesh
  // volume is no defence: both sum the same list, so both are wrong
  // by exactly the same amount and neither can catch the other.
  //
  // Fusing is deliberately conditional. The disjoint case is the
  // overwhelmingly common one, it is already correct, and fusing it
  // would rebuild topology and re-key lineage for no change in any
  // number a user sees. So the fuse runs only where the sum is
  // actually wrong.
  // In a full-turn ring, rotating both operands by -i maps (i,a),(j,b)
  // to (0,a),(j-i,b). Intersection volume is invariant under that common
  // rigid motion. Reuse only the exact measurement, retaining every pair's
  // bounds/floor and the same full sum used by the merge-integrity check.
  // A uniform ring's copies are translations, which that rotation does not
  // carry one pair onto another, so it measures every pair.
  const fullTurn =
    data.patternKind === 'circular' &&
    data.orientation !== 'uniform' &&
    Math.abs(
      Math.abs(
        resolveParamValue(
          data.angleDeg,
          scope,
          'pattern angle',
          ctx.document.units
        )
      ) - 360
    ) <= GEOMETRY_EPSILON;
  const linear = data.patternKind === 'linear' && target.solids.length === 1;
  // Restrict reuse to rectangular stock. Curved intersections can vary
  // materially under translation (e.g. near-tangent cylinders at large
  // coordinates), changing the failed-merge warning despite equal offsets.
  const rectangular =
    target.solids.length === 1 && target.rectangularStock === target.solids[0];
  const gridClass =
    rectangular &&
    data.patternKind === 'grid' &&
    data.axis3 === undefined &&
    kept[0] === 0 &&
    solids.length === instances.length * target.solids.length
      ? gridTranslationPairClass(
          kept,
          target.solids.length,
          wholeGridRows,
          arm.matrix,
          Math.max(...Array.from(kernel.boundingBox(solids[0]!), Math.abs))
        )
      : undefined;
  const batch =
    linear && workers
      ? prepareLinearIntersections(
          kernel,
          solids,
          workers,
          ctx.cancellation?.signal
        )
      : undefined;
  const measureAll = () =>
    sharedSolidVolume(
      kernel,
      solids,
      fullTurn
        ? (left, right) => {
            const width = target.solids.length;
            const delta =
              kept[Math.floor(right / width)]! -
              kept[Math.floor(left / width)]!;
            const direct = `${left % width}:${right % width}:${delta}`;
            const reversed = `${right % width}:${left % width}:${count - delta}`;
            return direct < reversed ? direct : reversed;
          }
        : gridClass,
      linear,
      workers
    );
  if (
    batch &&
    !(sharedSolidVolume(kernel, solids.slice(0, 2), undefined, true) > 0)
  ) {
    // A skipped instance can leave the first pair disjoint. Finish the
    // ordinary overlap decision with the remaining pairs already measured.
    return {
      ready: batch.ready,
      finish() {
        batch.install();
        buildPatternBody(
          ctx,
          feature,
          data,
          target,
          arm,
          instances,
          kept,
          declined,
          wholeGridRows
        );
      }
    };
  }
  const shared = batch ? undefined : measureAll();
  const consume = () => {
    result.consumed.add(data.targetBodyId);
    inheritMeshOrigin(result, data.targetBodyId, feature.bodyId);
  };
  if (shared === undefined || shared > 0) {
    // A translated copy encloses its source's volume, so a grid measures
    // each source solid once (the original instance always comes first).
    const summed = gridClass
      ? instances.length *
        solids
          .slice(0, target.solids.length)
          .reduce(
            (total, source) =>
              total + kernel.volume(source, MEASUREMENT_DEFLECTION),
            0
          )
      : solids.reduce(
          (total, instance) =>
            total + kernel.volume(instance, MEASUREMENT_DEFLECTION),
          0
        );
    // Instance labels run parallel to `solids`: every instance contributed
    // the target shape's own solid count, in order, starting with the
    // original at index 0. A refused fuse then names the copy the exact
    // engine declined rather than the whole row.
    const solidsPerInstance = Math.max(1, target.solids.length);
    const complete = kept.length === count;
    const raw =
      rectangular &&
      complete &&
      data.patternKind === 'grid' &&
      !data.direction &&
      data.axis3 === undefined
        ? fuseSeparatedGridRows(
            kernel,
            solids,
            wholeGridRows,
            data.axis2 ?? 'y',
            arm.matrix
          )
        : undefined;
    const fused =
      raw !== undefined
        ? unifyUnionFaces(kernel, raw)
        : fuseUniformSolid(
            kernel,
            solids,
            solids.map((_solid, index) =>
              index < solidsPerInstance
                ? 'the original'
                : `instance ${kept[Math.floor(index / solidsPerInstance)]! + 1}`
            )
          );
    const removed = summed - kernel.volume(fused, MEASUREMENT_DEFLECTION);
    // The fuse is NOT guaranteed to merge. On shallow overlaps it
    // returns the operands essentially untouched — measured on three
    // r5 h10 cylinders, by overlap depth (2r - d):
    //
    //   depth 1.0, 4.0  ->  9 faces, 0.6 of 58.8 shared removed
    //   depth 7.0, 9.5  -> 41 and 33 faces, merged
    //
    // Testing "did the volume stay equal to the sum" is too weak:
    // the fuse perturbs it by ~0.03% while merging nothing, which is
    // enough to clear any equality bar. So the test is whether it
    // removed a real share of the material the instances are KNOWN
    // to share, which was measured on the way in.
    //
    // At a point covered by k of n instances, the pairwise sum counts
    // k*(k-1)/2 copies while union removes k-1. Thus 2*shared/n is a
    // rigorous lower bound on material removed, including dense circular
    // patterns where three or more instances overlap. Half the pair sum
    // is not a valid bound when n > 4 and can warn on an exact union.
    //
    // The body still stands either way — the instances are real and
    // the user asked for them. Silence is the only outcome ruled
    // out, because this defect survived precisely by being silent:
    // the reported volume and the enclosed mesh agreed, both summing
    // the same list.
    const finishFuse = (totalShared: number) => {
      const minimumRemoved = (2 * totalShared) / solids.length - summed * 1e-8;
      if (removed < minimumRemoved) {
        raiseFeatureWarning(
          result,
          feature,
          'instances overlap but the merge did not take, so the reported volume counts shared material more than once.',
          'advisory'
        );
      }
      const rectangularRow =
        rectangular &&
        complete &&
        data.patternKind === 'linear' &&
        !data.direction &&
        removed >= minimumRemoved &&
        kernel.getSolidFaces(fused).length === 6;
      result.shapes.set(feature.bodyId!, {
        solids: [fused],
        ...(rectangularRow ? { rectangularStock: fused } : {}),
        // The fuse rewrites the instance topology and reports no output
        // relation across itself, so the instance names cannot survive it.
        lineage: withPatternDiagnostic(
          remusHashOnlyLineage(
            'pattern',
            'Overlapping instances were fused into one solid, which publishes no face output relation.'
          ),
          declined
        )
      });
    };
    if (shared === undefined && batch) {
      return {
        ready: batch.ready,
        finish() {
          batch.install();
          finishFuse(measureAll());
          consume();
        }
      };
    }
    finishFuse(shared!);
  } else {
    const lineage = withPatternDiagnostic(
      patternInstanceLineage(kernel, feature, target, instances),
      declined
    );
    result.shapes.set(feature.bodyId, {
      solids,
      lineage,
      ...(data.patternKind === 'linear' ||
      (data.patternKind === 'grid' && target.solids.length === 1)
        ? {
            nativeVertices: patternNativeVertices(
              kernel,
              feature,
              target,
              lineage,
              instances
            )
          }
        : {})
    });
  }
  // Consumed only once a shape exists, which is what the other eight consume
  // sites in this file do. The build loop is not transactional: it catches a
  // throw per feature, records a warning, and carries on with the same
  // mutable result — so a consume-mark set before the fallible fuse survived
  // the failure that cancelled the pattern, and the target vanished from the
  // viewport, the parts list and the STEP scope with nothing replacing it.
  consume();
}

/**
 * The v5 references a feature's hash-only face picks can be upgraded to,
 * proven on its target body as the feature finds it (a direct edit replaces
 * that body). A direct edit's own face is proven in its builder; every other
 * stored face pick is here. Each selection is all or nothing.
 */
function faceSelectionRepairs(
  ctx: FeatureBuildContext,
  feature: FeatureNode
): FaceReferenceRepair[] {
  const data = feature.data;
  const offer = (
    targetBodyId: BodyId,
    hashes: readonly number[],
    role?: FaceReferenceRepair['role']
  ): FaceReferenceRepair[] => {
    const target = ctx.result.shapes.get(targetBodyId);
    const references = target
      ? faceSelectionRepairCandidates(ctx.kernel, target, hashes)
      : null;
    return (references ?? []).map((faceReference) => ({
      featureId: feature.featureId,
      faceHash: faceReference.currentHash,
      faceReference,
      ...(role ? { role } : {})
    }));
  };
  switch (data.featureKind) {
    case 'hole':
    case 'thicken':
    case 'thread':
      return data.faceReference
        ? []
        : offer(data.targetBodyId, [data.faceHash]);
    case 'gear':
      return data.targetBodyId &&
        typeof data.faceHash === 'number' &&
        !data.faceReference
        ? offer(data.targetBodyId, [data.faceHash])
        : [];
    case 'shell':
      return data.openingFaceReferences
        ? []
        : offer(data.targetBodyId, data.openingFaceHashes, 'set');
    case 'draft':
      return data.faceReferences
        ? []
        : offer(data.targetBodyId, data.faceHashes, 'set');
    case 'direct-edit':
      return data.operation.kind === 'set-face-distance' &&
        !data.operation.oppositeFaceReference
        ? offer(
            data.targetBodyId,
            [data.operation.oppositeFaceHash],
            'opposite'
          )
        : [];
    default:
      return [];
  }
}

export interface PendingPattern {
  ready: Promise<void>;
  finish(): void;
}

/** Per-feature-kind dispatch: one builder owns each history feature. */
export function buildFeature(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  workers?: PatternOverlapWorkers
): PendingPattern | void {
  const faceRepairs = faceSelectionRepairs(ctx, feature);
  const pending = buildFeatureByKind(ctx, feature, workers);
  if (!faceRepairs.length) return pending;
  const recordRepairs = () =>
    (ctx.result.faceReferenceRepairs ??= []).push(...faceRepairs);
  if (pending)
    return {
      ready: pending.ready,
      finish() {
        pending.finish();
        recordRepairs();
      }
    };
  recordRepairs();
}

function buildFeatureByKind(
  ctx: FeatureBuildContext,
  feature: FeatureNode,
  workers?: PatternOverlapWorkers
): PendingPattern | void {
  const data = feature.data;
  const targets = [
    ...('targetBodyId' in data && data.targetBodyId ? [data.targetBodyId] : []),
    ...('targetBodyIds' in data ? data.targetBodyIds : [])
  ];
  if (
    data.featureKind !== 'transform' &&
    targets.some((id) => ctx.result.shapes.get(id)?.referenceMesh)
  ) {
    throw new Error(
      'This body is a mesh reference. Solid modeling requires a sewable mesh or an exact body.'
    );
  }
  switch (feature.data.featureKind) {
    case 'sketch':
      buildSketchFeature(ctx, feature, feature.data);
      break;
    case 'imported-mesh':
      buildImportedMeshFeature(ctx, feature, feature.data);
      break;
    case 'direct-edit':
      buildDirectEditFeature(ctx, feature, feature.data);
      break;
    case 'imported-step':
      return buildImportedStepFeature(ctx, feature, feature.data);
    case 'primitive':
      buildPrimitiveFeature(ctx, feature);
      break;
    case 'extrude':
      buildExtrudeFeature(ctx, feature, feature.data);
      break;
    case 'revolve':
      buildRevolveFeature(ctx, feature, feature.data);
      break;
    case 'loft':
      buildLoftFeature(ctx, feature, data as FeatureDataOf<'loft'>);
      break;
    case 'sweep':
      buildSweepFeature(ctx, feature, data as FeatureDataOf<'sweep'>);
      break;
    case 'helical-sweep':
      buildHelicalSweepFeature(ctx, feature);
      break;
    case 'transform':
      buildTransformFeature(ctx, feature, feature.data);
      break;
    case 'mirror':
      buildMirrorFeature(ctx, feature, feature.data);
      break;
    case 'hole':
      buildHoleFeature(ctx, feature, feature.data);
      break;
    case 'gear':
      buildGearFeature(ctx, feature, feature.data);
      break;
    case 'thread':
      buildThreadFeature(ctx, feature, feature.data);
      break;
    case 'sheet-metal':
      buildSheetMetalFeature(ctx, feature, feature.data);
      break;
    case 'standard-part':
      buildStandardPartFeature(ctx, feature, feature.data, {
        holeToolSpecFor,
        boreFaceOf
      });
      break;
    case 'split':
      buildSplitFeature(ctx, feature, feature.data);
      break;
    case 'shell':
      buildShellFeature(ctx, feature, feature.data);
      break;
    case 'solid-offset':
      buildSolidOffsetFeature(ctx, feature, feature.data);
      break;
    case 'rib':
      buildRibFeature(ctx, feature, feature.data);
      break;
    case 'wrap':
      buildWrapFeature(ctx, feature, feature.data);
      break;
    case 'draft':
      buildDraftFeature(ctx, feature, feature.data);
      break;
    case 'thicken':
      buildThickenFeature(ctx, feature, feature.data);
      break;
    case 'boolean':
      buildBooleanFeature(ctx, feature, feature.data);
      break;
    case 'fillet':
    case 'chamfer':
      buildEdgeModifierFeature(ctx, feature, feature.data);
      break;
    case 'pattern':
      return buildPatternFeature(ctx, feature, feature.data, workers);
    case 'datum-plane':
      buildDatumPlaneFeature(ctx, feature, feature.data);
      break;
    case 'datum-axis':
      buildDatumAxisFeature(ctx, feature, feature.data);
      break;
    case 'datum-point':
      buildDatumPointFeature(ctx, feature, feature.data);
      break;
    case 'datum-csys':
      buildDatumCsysFeature(ctx, feature, feature.data);
      break;
    case 'custom-feature':
      buildCustomFeature(ctx, feature, feature.data, buildFeature);
      break;
    default:
      // A new feature kind must say how it builds; one that fell through
      // here would publish no body and no refusal.
      feature.data satisfies never;
  }
}
