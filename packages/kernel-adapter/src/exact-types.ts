/**
 * Shared shapes passed between the exact adapter's modules: the per-body
 * kernel handle bundle, the whole-document build result, and import
 * diagnostics. Types only — no runtime code — so any module may import them
 * without creating a cycle.
 */
import type {
  DatumAxis,
  DatumCsys,
  PlaneBasis,
  Vec3
} from '@openzcad/geometry';
import type {
  BoundingBox,
  BodyId,
  FaceTopologyReferenceV5,
  BodyTopology,
  EdgeReferenceRepair,
  EdgeHashRepair,
  EdgeWitnessV1,
  FaceReferenceRepair,
  FeatureId,
  FeatureWarning,
  SketchId,
  SketchObjectData,
  SketchProjectionState,
  StandardPartBuild
} from '@openzcad/shared';
import type { TriangleMeshClosure } from './boolean-result-validation';
import type { RemusLineageState } from './remus-lineage';
import type { WrapFrame } from './exact-wrap';
import type { RemusNativeVertexState } from './remus-native-vertices';

export interface ExactShape {
  /** A body can contain several independent solids, as with a pattern. */
  solids: number[];
  /** Handle of axis-aligned rectangular stock built from a box or an overlapping linear row of boxes. */
  rectangularStock?: number;
  /** The solid pair of a successful chamfer, valid while its result is unchanged. */
  chamferSource?: { input: number; output: number };
  /** Source facets when a readable mesh cannot be represented as a B-rep. */
  referenceMesh?: { vertices: Float64Array; indices: Uint32Array };
  /** Exact, handle-bound schema-v5 references plus fail-closed diagnostics. */
  lineage?: RemusLineageState;
  /** Grid-only construction evidence; native handles stay inside the build. */
  nativeVertices?: RemusNativeVertexState;
  /**
   * The new-body extrude that produced exactly these solid handles. Only
   * meaningful while `solids` still equals `sweepSource.solids`: any feature
   * that moves, edits or replaces the body produces new handles. Read by the
   * coplanar-cap pierce (`exact-pierce-tool.ts`) to rebuild the tool.
   */
  sweepSource?: { featureId: FeatureId; solids: readonly number[] };
  /**
   * Set by a direct edit that ran no kernel journal and named its result by
   * exact predicted carrier: a primitive's semantic re-derivation, which such
   * an edit always received before, still outranks it.
   */
  lineageByPredictedCarrier?: true;
}

/** What the K0.6 import validator found on one `imported-step` feature. */
export interface ImportedStepDiagnostics {
  /** Solids the file declared, before any were rejected. */
  declaredSolidCount: number;
  /** Reasons for each solid dropped as not being a closed manifold shell. */
  rejections: string[];
  /** Reasons for each solid kept but failing strict validation. */
  flagged: string[];
}

export interface ExactBuildResult {
  shapes: Map<BodyId, ExactShape>;
  sketchBases: Map<SketchId, PlaneBasis>;
  /**
   * R01 datum frames, each resolved once at its own history position. Every
   * later sketch, Split and Mirror reads it here; a datum that failed is
   * absent, and its consumers refuse by name rather than guess a plane.
   */
  datumFrames: Map<FeatureId, PlaneBasis>;
  /**
   * M17: each standard part as built, by its feature: the length of every
   * part it placed (one per bore of a hole it is in), in millimetres, a
   * hole-matched length included. Read by the AS03 bill of materials.
   * Absent on builds resumed from before it existed.
   */
  standardParts?: Map<FeatureId, StandardPartBuild>;
  /**
   * R01 datum axes, each resolved once at its own history position for the
   * revolves, circular patterns and Moves that turn about it. A datum axis
   * that failed is absent, and its consumers refuse by name.
   */
  datumAxes: Map<FeatureId, DatumAxis>;
  /**
   * R01 (schema v99) datum points and coordinate systems, each resolved once
   * at its own history position. A failed one is absent and its consumers
   * refuse by name. Absent on builds resumed from before they existed.
   */
  datumPoints?: Map<FeatureId, Vec3>;
  datumCsys?: Map<FeatureId, DatumCsys>;
  /**
   * M10 (schema v168): per datum plane offset from a face, −1 where the
   * face's outward side (its inward one for a reversed datum) lies against
   * the datum's normal at the datum's history position, else 1. An Align by
   * references reads it; absent on builds resumed from before it existed.
   */
  datumFaceOutward?: Map<FeatureId, 1 | -1>;
  consumed: Set<BodyId>;
  /**
   * Per-body import validation, recorded where the import happens rather than
   * re-derived later: it describes the file the user opened, not whatever the
   * body became after the features layered on top of it.
   */
  importedStepDiagnostics: Map<BodyId, ImportedStepDiagnostics>;
  /**
   * Bodies whose geometry originates in an imported mesh, directly or through
   * a derived feature. Their shells are source-file facets rather than
   * analytic surfaces, which is what makes booleans against them a typed
   * refusal instead of a silently poor result.
   */
  meshBodies: Set<BodyId>;
  /**
   * Bodies swept by a revolve below a full turn, directly or through a
   * derived feature. Recorded at the sweep rather than re-derived later
   * because it is what makes an edge-modifier refusal on a wedge explainable
   * instead of a bare "try a smaller radius" that is false at every radius.
   */
  partialRevolveBodies: Set<BodyId>;
  warnings: string[];
  /**
   * Complete provenance for feature-prefixed warnings. An empty list is
   * meaningful: it tells the commit gate that any remaining display warning
   * is not a classified feature failure.
   */
  featureWarnings: FeatureWarning[];
  /**
   * Legacy hash-only edge modifiers whose rebuild proved a v5 reference for
   * every selected edge. Surfaced through DerivedState so the app can persist
   * the upgrade while the stored hashes still resolve.
   */
  referenceRepairs: EdgeReferenceRepair[];
  faceReferenceRepairs?: FaceReferenceRepair[];
  /** Hash-only edge selections carried across an upstream edit. */
  edgeHashRepairs?: EdgeHashRepair[];
  /**
   * I01: each linked sketch projection's state at its sketch's history
   * position, keyed by object id. Published as `derived.sketchProjections`.
   */
  sketchProjections?: Map<string, SketchProjectionState>;
  /**
   * I01: per sketch the build reached, the bodies its linked projections can
   * follow there (`sketchProjectionBodies`). Published as
   * `derived.sketchProjectionBodies`.
   */
  sketchProjectionBodies?: Map<SketchId, BodyId[]>;
  /**
   * I01: re-projected geometry for linked projections that moved, keyed by
   * object id. Every feature after the sketch builds from it in place of the
   * stored (last valid) geometry; see `buildDocumentHistorySteps`.
   */
  sketchObjectOverrides?: Map<string, SketchObjectData>;
  /**
   * Linked projections whose persistent sketch constraints could not be
   * solved at this history position. Consumers of that sketch refuse the
   * recorded reason; unrelated sketches and bodies remain available.
   * Build-local only, copied with retained history checkpoints.
   */
  sketchProjectionFailures?: Map<SketchId, string>;
  /**
   * F06 (#2464): sketches whose linked-projection solve threw (the solver
   * itself failed, twice), by the solver's message. A failure of this
   * moment, not of the document: the build is never checkpointed from the
   * feature on, and another configuration row built with one is refused
   * as transient rather than read as failed. Subset of
   * `sketchProjectionFailures`.
   */
  sketchSolverFaults?: Map<SketchId, string>;
  /**
   * M02: the edges each fillet or chamfer rounded, measured on its target as
   * its build found them (after any upstream edit moved them), keyed by
   * feature id. A feature pattern repeating it moves these onto each copy.
   * Build-local only, copied with retained history checkpoints.
   */
  blendEdgeWitnesses?: Map<FeatureId, EdgeWitnessV1[]>;
  /**
   * M02: the cylinder or cone each wrap resolved at its history position,
   * keyed by feature id, from which a feature pattern repeating it builds
   * its material again. Build-local only, copied with retained history
   * checkpoints.
   */
  wrapFrames?: Map<FeatureId, WrapFrame>;
  /**
   * M02: the ribs that built, whose material a feature pattern repeating
   * one makes again against the body the rib was made on. Build-local only,
   * copied with retained history checkpoints.
   */
  builtRibs?: Set<FeatureId>;
}

/** Same-kernel measurement handles and the verdicts established for them. */
export interface MeasurementWitness {
  solids: {
    solid: number;
    faces: number[];
    edges: number[];
    vertices: number[];
    relaxedErrors: number;
    strictErrors: number | null;
  }[];
}

export interface MeasuredShape {
  /** Internal proof from the completed measure pass; never published. */
  witness: MeasurementWitness;
  /** Flat xyz triples; owned copy, detached from the WASM heap. */
  vertices: Float32Array;
  /** Body-scoped triangle indices (per-solid offsets already applied). */
  indices: Uint32Array;
  topology: BodyTopology;
  faceCount: number;
  volume: number;
  /** The kernel refused a solid's volume: `volume` is a zero placeholder. */
  volumeUnavailable?: true;
  valid: boolean;
  strictValid: boolean;
  meshClosure: TriangleMeshClosure | null;
  bbox: {
    min: Vec3;
    max: Vec3;
  };
  solidBounds: BoundingBox;
  /**
   * The linear display deflection each solid was meshed at, in solid order.
   * Fed back as the held value for the body's next measurement so an edit
   * that nudges the bounding box does not change the deflection and force
   * the kernel to re-mesh every face (see `heldDisplayTessellation`).
   */
  displayLinearDeflections?: readonly number[];
  /**
   * The face mesh (and the bbox tightened to it) is the drag tessellation of
   * a released edit; `displayLinearDeflections` still names the full display
   * quality the refinement meshes at. Everything else is complete.
   */
  draftDisplay?: true;
  /**
   * Per solid, the display mesh volume its exact volume was screened
   * against (`reconcileVolume`), or null where none was (no toroidal face).
   * The volume can depend on it, so a stored volume is only served to a
   * measurement that screens with the same value.
   */
  volumeScreens?: readonly (number | null)[];
}

/** Geometry gates complete before optional recognition or quantities run. */
export interface PreparedShapeMeasurement {
  geometry: Omit<MeasuredShape, 'volume'>;
  analysis: readonly (() => void)[];
  complete(): MeasuredShape;
}

/** Face identity for the DXF face export: the app's selection shape. */
export interface DxfFaceSelector {
  bodyId: BodyId;
  faceHash: number;
  faceReference?: FaceTopologyReferenceV5;
}
