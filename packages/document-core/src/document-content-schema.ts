import {
  bodyMaterialPayloadProblem,
  massDensitySelectionError,
  type BodyMaterialSetInput,
  COMMAND_FEATURE_KINDS,
  documentCommandUpdateKinds,
  documentFeatureKinds,
  documentNodesWithHistory,
  filletRadiusStationsProblem,
  filletVertexRadiiProblem,
  MESH_PAYLOAD_UNITS_SCHEMA_VERSION,
  isThirdAxisPatternLabel,
  patternOrientationProblem,
  patternSpacingModeProblem,
  patternThirdAxisProblem,
  splitPiecesProblem,
  type AxisId,
  type DocumentChange,
  type FeatureData,
  type PatternKind,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import { historyValueEqual } from './document-history';
import { assertSketchObjectProjection } from './sketch-projections';
import { unitsConvertPayloadShapeProblem } from './units-convert-payload';

/** New content needs a declared schema; coercion or a missing version is no proof. */
export function assertMinimumProjectSchema(
  version: unknown,
  minimum: number,
  content: string
): void {
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < minimum
  )
    throw new Error(`${content} require project schema v${minimum} or newer.`);
}

/** R01 datum points and coordinate systems (schema v99). */
export function assertDatumPointCsysSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    99,
    'Datum points and coordinate systems'
  );
}

/**
 * Whether `value` holds R01 v99 content anywhere: a datum point or
 * coordinate system feature, a datum-point or coordinate-system source, an
 * axis along a coordinate system, or a Move aligned by them. An older client
 * would fail to resolve every one of them, so a document holding one refuses.
 */
export function hasDatumPointCsysContent(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item !== 'object' || item === null || seen.has(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) {
      for (const child of item as unknown[]) pending.push(child);
      continue;
    }
    const entry = item as Record<string, unknown>;
    if (
      entry.featureKind === 'datum-point' ||
      entry.featureKind === 'datum-csys' ||
      entry.type === 'datum-point' ||
      entry.type === 'datum-csys' ||
      entry.kind === 'csys-axis' ||
      entry.csysAlign !== undefined
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/**
 * M10 linked copy stamps (schema v137): a transform copy, or the command
 * that makes one, stamping more than one copy. An older reader would build
 * only the first copy and lose the rest.
 */
export function assertTransformStampsSchema(
  data: unknown,
  version: unknown
): void {
  if (!record(data)) return;
  if (
    (Array.isArray(data.stampBodyIds) && data.stampBodyIds.length > 0) ||
    (typeof data.stamps === 'number' && data.stamps > 1) ||
    (Array.isArray(data.stampIds) && data.stampIds.length > 0)
  )
    assertMinimumProjectSchema(version, 137, 'Repeated copy stamps');
}

/**
 * M11 multi-tool Split (schema v170): a split, its command, or a patch of one
 * that cuts by further tools or lists its pieces. An older reader would cut
 * by the first plane only and lose every other piece.
 */
export function assertSplitToolsSchema(data: unknown, version: unknown): void {
  if (!record(data)) return;
  if (
    data.tools !== undefined ||
    data.pieces !== undefined ||
    data.pieceSides !== undefined
  )
    assertMinimumProjectSchema(version, 170, 'Splits by several tools');
}

/** F01: the schema that first holds an extrude's start plane. */
export const EXTRUDE_START_PLANE_SCHEMA_VERSION = 172;

/**
 * F01 extrude start plane (schema v172): an extrude, its command, or a patch
 * of one that starts at a datum plane or planar face. An older reader would
 * start it at the sketch plane instead.
 */
export function assertExtrudeStartPlaneSchema(
  data: unknown,
  version: unknown
): void {
  if (!record(data) || data.startPlane === undefined) return;
  assertMinimumProjectSchema(
    version,
    EXTRUDE_START_PLANE_SCHEMA_VERSION,
    'Extrudes that start from a plane'
  );
}

/** M10: the schema that first holds a Move's reference Align. */
export const REFERENCE_ALIGN_SCHEMA_VERSION = 168;

/**
 * M10 reference Align (schema v168): a Move, or the command that makes one,
 * placing its body by two datums. An older reader would build the Move
 * without it and leave the body where it was.
 */
export function assertReferenceAlignSchema(
  data: unknown,
  version: unknown
): void {
  if (!record(data) || data.referenceAlign === undefined) return;
  assertMinimumProjectSchema(
    version,
    REFERENCE_ALIGN_SCHEMA_VERSION,
    'Align by references'
  );
}

/** M14: the schema that first holds a gear feature. */
export const GEAR_SCHEMA_VERSION = 40;

/** M14: the schema that first holds a straight bevel gear. */
export const BEVEL_GEAR_SCHEMA_VERSION = 41;

/**
 * M14: the schema that first holds each gear kind after the first ones
 * (external, internal and rack, schema v40). A Map, so a stored kind such as
 * "constructor" names nothing.
 */
const GEAR_TYPE_SCHEMAS: ReadonlyMap<
  unknown,
  { version: number; content: string }
> = new Map([
  ['bevel', { version: BEVEL_GEAR_SCHEMA_VERSION, content: 'Bevel gears' }],
  ['worm', { version: 42, content: 'Worms and worm wheels' }],
  ['worm-wheel', { version: 42, content: 'Worms and worm wheels' }],
  ['enveloping-worm', { version: 44, content: 'Double-enveloping worms' }],
  ['enveloping-wheel', { version: 45, content: 'Double-enveloping wheels' }]
]);

/**
 * M14 gears (schema v40) and the gear kinds added after them: a gear, its
 * command (`gear` set, as its payload names no kind), or a patch of one. An
 * older reader has no builder for the feature or the kind, so it would drop
 * the gear body or send the kernel a gear kind it cannot build.
 */
export function assertGearContentSchema(
  data: unknown,
  version: unknown,
  gear = false
): void {
  if (!record(data)) return;
  if (gear || data.featureKind === 'gear' || data.gearType !== undefined)
    assertMinimumProjectSchema(version, GEAR_SCHEMA_VERSION, 'Gears');
  const kind = GEAR_TYPE_SCHEMAS.get(data.gearType);
  if (kind) assertMinimumProjectSchema(version, kind.version, kind.content);
  // v43: only a gear carries either field, so an untagged patch is a gear's.
  if (data.throated !== undefined || data.outsideDiameter !== undefined)
    assertMinimumProjectSchema(
      version,
      THROATED_WORM_WHEEL_SCHEMA_VERSION,
      'Throated worm wheels'
    );
}

/** M14: the schema that first holds a throated worm wheel. */
export const THROATED_WORM_WHEEL_SCHEMA_VERSION = 43;

/** M14: the schema that first holds teeth over part of a body's face. */
export const GEAR_TEETH_SPAN_SCHEMA_VERSION = 55;

/**
 * M14 partial-span teeth (schema v55): teeth cut into a body over part of
 * its face, by `offset`, `anchor` or a `faceWidth`. An older reader would cut
 * them along the whole face. `data` must be known to be a gear's (a thread
 * has an `offset` and `anchor` too), and `onBody` says whether that gear cuts
 * teeth into a body: a new-body gear's `faceWidth` is v40 content.
 */
export function assertGearTeethSpanSchema(
  data: unknown,
  version: unknown,
  onBody: boolean
): void {
  if (!record(data)) return;
  if (
    data.offset !== undefined ||
    data.anchor !== undefined ||
    (onBody && data.faceWidth !== undefined)
  )
    assertMinimumProjectSchema(
      version,
      GEAR_TEETH_SPAN_SCHEMA_VERSION,
      'Gear teeth over part of a face'
    );
}

/** U09: the schema that first holds a revolve's region profile. */
export const REVOLVE_PROFILE_SCHEMA_VERSION = 38;

/**
 * U09 region revolves (schema v38): a revolve, its command, or a patch of
 * one, turning a region (`profile`). An older reader would turn the sketch's
 * first object instead. `profile` names other kinds' fields too (a thread's
 * form, an extrude's region), so `kind` must be the revolve's.
 */
export function assertRevolveProfileSchema(
  kind: unknown,
  data: unknown,
  version: unknown
): void {
  if (kind !== 'revolve' || !record(data) || data.profile === undefined) return;
  assertMinimumProjectSchema(
    version,
    REVOLVE_PROFILE_SCHEMA_VERSION,
    'Revolves of a sketch region'
  );
}

/** M15: the schema that first holds a modeled screw thread. */
export const THREAD_SCHEMA_VERSION = 53;

/**
 * M15 modeled threads (schema v53): a thread feature or its command. An
 * older reader has no builder for the kind and would drop the thread.
 */
export function assertThreadSchema(version: unknown): void {
  assertMinimumProjectSchema(version, THREAD_SCHEMA_VERSION, 'Screw threads');
}

/** D03: the schema that first holds a drawing section view. */
export const DRAWING_SECTION_SCHEMA_VERSION = 47;

/** D03 section views (schema v47). */
export function assertDrawingSectionSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    DRAWING_SECTION_SCHEMA_VERSION,
    'Section views'
  );
}

/**
 * Whether `value` holds v47 section content: a view's `section` cut, the
 * cut itself (a source view and a depth), or a view update moving a
 * section's plane (`sectionDepth`, which only a section takes).
 */
export function hasDrawingSection(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      entry.section !== undefined ||
      entry.sectionDepth !== undefined ||
      (typeof entry.sourceViewId === 'string' &&
        typeof entry.depth === 'number')
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** M06 ribs (schema v106). */
export function assertRibSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 101, 'Ribs');
}

/** R01 reference constructors (schema v108). */
export function assertDatumReferenceConstructorSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    108,
    'Datum planes square to an edge or at an angle, and axes square to a face,'
  );
}

/**
 * Whether a datum plane or axis definition is an R01 v108 constructor: a
 * plane square to an edge, a plane through an edge at an angle, or an axis
 * square to a face. An older client cannot resolve them.
 */
export function hasDatumReferenceConstructorContent(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as { featureKind?: unknown; definition?: unknown };
  const kind =
    typeof data.definition === 'object' && data.definition !== null
      ? (data.definition as { kind?: unknown }).kind
      : undefined;
  return (
    (data.featureKind === 'datum-plane' &&
      (kind === 'normal-to-edge' || kind === 'edge-angle')) ||
    (data.featureKind === 'datum-axis' && kind === 'face-normal')
  );
}

/**
 * Whether a command payload (a new datum or an edit) holds a v108 datum
 * definition anywhere. The three kind names are used by nothing else.
 */
export function hasDatumReferenceConstructorKind(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item !== 'object' || item === null || seen.has(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) {
      for (const child of item as unknown[]) pending.push(child);
      continue;
    }
    const entry = item as Record<string, unknown>;
    if (
      entry.kind === 'normal-to-edge' ||
      entry.kind === 'edge-angle' ||
      entry.kind === 'face-normal'
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** M12 wraps (schema v111). */
export function assertWrapSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 111, 'Wraps');
}

/** S07 (schema v144): whole-entity locks, wherever a sketch or command holds one. */
export function assertEntityLockSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 144, 'Sketch entity locks');
}

function isEntityLock(value: unknown): boolean {
  return record(value) && value.constraintKind === 'lock-entity';
}

/** S05 (schema v145): pattern relations, wherever a sketch or command holds one. */
export function assertPatternRelationSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 145, 'Sketch pattern relations');
}

function isPatternRelation(value: unknown): boolean {
  return record(value) && value.constraintKind === 'pattern';
}

/** S05 (schema v146): driving offset dimensions. */
export function assertOffsetDimensionSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 146, 'Sketch offset dimensions');
}

function isOffsetDimension(value: unknown): boolean {
  return record(value) && value.constraintKind === 'offset';
}

/** S05 (schema v141): a tangent between two curves (no line in it). */
export function assertCurvedTangentSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 141, 'Curve-to-curve tangency');
}

/** True for a tangent whose two sides the document knows to be curves. */
function isCurvedTangent(
  value: unknown,
  nodes: Record<string, unknown>
): boolean {
  if (!record(value) || value.constraintKind !== 'tangent') return false;
  const kind = (id: unknown) => {
    if (typeof id !== 'string' || !Object.hasOwn(nodes, id)) return undefined;
    const node = nodes[id];
    return record(node) && record(node.data) ? node.data.objectKind : undefined;
  };
  const a = kind(value.a);
  const b = kind(value.b);
  return (a === 'arc' || a === 'circle') && (b === 'arc' || b === 'circle');
}

/**
 * S07 (schema v164): arc tangency anywhere along a curve and the diameter
 * dimension. An older reader refuses the point-free forms and reads a
 * diameter as a radius.
 */
export function assertArcTangencyDiameterSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    164,
    'Arc tangency and diameter dimensions'
  );
}

/**
 * True for a v164 relation: a tangent that records its side, a point-free
 * tangent with an arc in it, and a diameter dimension. `nodes` may be
 * empty (a command checked on its own), when only the recorded fields
 * decide.
 */
function isArcTangencyOrDiameter(
  value: unknown,
  nodes: Record<string, unknown>
): boolean {
  if (!record(value)) return false;
  if (value.constraintKind === 'radius') return value.diameter !== undefined;
  if (value.constraintKind !== 'tangent') return false;
  if (value.side !== undefined) return true;
  if (value.at !== undefined) return false;
  const kind = (id: unknown) => {
    if (typeof id !== 'string' || !Object.hasOwn(nodes, id)) return undefined;
    const node = nodes[id];
    return record(node) && record(node.data) ? node.data.objectKind : undefined;
  };
  return kind(value.a) === 'arc' || kind(value.b) === 'arc';
}

/** I01 (schema v59): slot composites, wherever a document or command holds one. */
export function assertSlotSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 59, 'Sketch slots');
}

export function assertObjectFolderSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 34, 'Objects folders');
}

export function assertAssemblySchema(version: unknown): void {
  assertMinimumProjectSchema(version, 54, 'Assemblies');
}

/** AS01: older readers refused assemblies that repeat a source body. */
export function assertAssemblyInstancesSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 166, 'Shared-source assembly instances');
}

function hasRepeatedAssemblySources(assembly: unknown): boolean {
  if (!record(assembly) || !Array.isArray(assembly.components)) return false;
  const sources = new Set<string>();
  for (const component of assembly.components) {
    if (!record(component) || typeof component.bodyId !== 'string') continue;
    if (sources.has(component.bodyId)) return true;
    sources.add(component.bodyId);
  }
  return false;
}

/** AS02 joint couplings: `assembly.couplings` and its commands. */
export function assertAssemblyCouplingSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 56, 'Joint couplings');
}

/**
 * AS08 screw couplings (schema v160): `kind: 'screw'` on a coupling and on
 * the command that adds one. An older reader would reopen and edit a screw
 * as the plain ratio it stores.
 */
export function assertAssemblyScrewCouplingSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 160, 'Screw couplings');
}

/**
 * L09 document print clearance (schema v60): `printClearance` and its
 * command. An older reader would build threads and gears without it.
 */
export function assertPrintClearanceSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 60, 'A print clearance');
}

/**
 * I03 display units (schema v148): `displayUnits` and its command. An older
 * reader would show every length in the stored unit while the user reads
 * another, and cannot replay the command.
 */
export function assertDisplayUnitsSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 148, 'Display units');
}

/**
 * F02 body materials (schema v176): `bodyMaterials` and its command. An
 * older reader would drop the section on save and cannot replay the command.
 */
export const BODY_MATERIAL_SCHEMA_VERSION = 176;

export function assertBodyMaterialSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    BODY_MATERIAL_SCHEMA_VERSION,
    'Body materials'
  );
}

/**
 * L16 material data (schema v177): the stiffness, strength and thermal values
 * of a custom material. An older reader takes the material for an unknown one.
 * Malformed or misplaced ones are refused wherever they are held: replay
 * would read the material without them.
 */
export const MATERIAL_PROPERTIES_SCHEMA_VERSION = 177;

export function assertMaterialPropertiesSchema(
  version: unknown,
  material: unknown
): void {
  // Of any kind: a preset holding values would lose them in the same way.
  if (record(material) && material.properties !== undefined) {
    assertMinimumProjectSchema(
      version,
      MATERIAL_PROPERTIES_SCHEMA_VERSION,
      'Material strength values'
    );
    const error = massDensitySelectionError(material);
    if (error) throw new Error(`The project ${error}`);
  }
}

/** The same for every material a stored section holds. */
function assertSectionMaterialSchema(
  version: unknown,
  field: string,
  section: unknown
): void {
  if (!record(section)) return;
  const materials =
    field === 'bodyMaterials'
      ? Object.values(section)
      : field === 'configurations' && Array.isArray(section.rows)
        ? section.rows.map((row: unknown) => record(row) && row.material)
        : [];
  for (const material of materials)
    assertMaterialPropertiesSchema(version, material);
}

/**
 * I03 stored-unit conversion (schema v154): the `units.convert` command. An
 * older reader would skip it on replay and rebuild every later edit in the
 * old unit.
 */
export const UNITS_CONVERT_SCHEMA_VERSION = 154;

export function assertUnitsConvertSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    UNITS_CONVERT_SCHEMA_VERSION,
    'Stored-unit conversions'
  );
}

/**
 * D07 model-based definition (schema v106): `pmi` and its commands. An
 * older reader would drop the section on save.
 */
export function assertModelPmiSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 106, 'Model PMI');
}

/**
 * L16 simulation studies (schema v178): `simulation` and its `study.*`
 * commands. An older reader would drop the section on save and cannot replay
 * the commands.
 */
export const SIMULATION_STUDY_SCHEMA_VERSION = 178;

export function assertSimulationStudySchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    SIMULATION_STUDY_SCHEMA_VERSION,
    'Simulation studies'
  );
}

/**
 * #2375 (schema v157): a `pmi.update` that carries a datum's renamed letter
 * to the frames naming it. An older reader would replay only the datum and
 * leave those frames naming a datum the model no longer declares.
 */
export function assertModelPmiFollowReferencesSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 157, 'Datum renames that update frames');
}

/**
 * F06 configurations (schema v72): `configurations` and its commands. An
 * older reader would show and export the bodies the active row hides.
 */
export const CONFIGURATION_SCHEMA_VERSION = 72;

/**
 * F06 per-view configurations (schema v89): a drawing view's
 * `configurationId`. An older reader would draw the view as the active row.
 */
export const DRAWING_VIEW_CONFIGURATION_SCHEMA_VERSION = 89;

export function assertDrawingViewConfigurationSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    DRAWING_VIEW_CONFIGURATION_SCHEMA_VERSION,
    'Drawing view configurations'
  );
}

/** F06: any view of a drawing section names a configuration. */
function hasDrawingViewConfiguration(drawings: unknown): boolean {
  return (
    record(drawings) &&
    Array.isArray(drawings.sheets) &&
    drawings.sheets.some(
      (sheet) =>
        record(sheet) &&
        Array.isArray(sheet.views) &&
        sheet.views.some(
          (view) => record(view) && view.configurationId !== undefined
        )
    )
  );
}

/**
 * AS03 exploded drawing views (schema v114): a drawing view's `exploded`.
 * An older reader would draw the view's bodies where they were modelled.
 */
export const DRAWING_EXPLODED_VIEW_SCHEMA_VERSION = 114;

export function assertDrawingExplodedViewSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    DRAWING_EXPLODED_VIEW_SCHEMA_VERSION,
    'Exploded drawing views'
  );
}

/** D01 per-view scale: an earlier reader would print at the sheet scale. */
export const DRAWING_VIEW_SCALE_SCHEMA_VERSION = 167;

export function assertDrawingViewScaleSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    DRAWING_VIEW_SCALE_SCHEMA_VERSION,
    'Drawing view scale'
  );
}

function hasDrawingViewScale(drawings: unknown): boolean {
  return (
    record(drawings) &&
    Array.isArray(drawings.sheets) &&
    drawings.sheets.some(
      (sheet) =>
        record(sheet) &&
        Array.isArray(sheet.views) &&
        sheet.views.some((view) => record(view) && view.scale !== undefined)
    )
  );
}

/**
 * D01 custom drawing views: an earlier reader would draw a custom view as
 * the isometric.
 */
export const DRAWING_CUSTOM_VIEW_SCHEMA_VERSION = 171;

export function assertDrawingCustomViewSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    DRAWING_CUSTOM_VIEW_SCHEMA_VERSION,
    'Custom drawing views'
  );
}

function hasDrawingCustomView(drawings: unknown): boolean {
  return (
    record(drawings) &&
    Array.isArray(drawings.sheets) &&
    drawings.sheets.some(
      (sheet) =>
        record(sheet) &&
        Array.isArray(sheet.views) &&
        sheet.views.some(
          (view) => record(view) && view.customFrame !== undefined
        )
    )
  );
}

/** AS03: any view of a drawing section is drawn exploded. */
function hasDrawingExplodedView(drawings: unknown): boolean {
  return (
    record(drawings) &&
    Array.isArray(drawings.sheets) &&
    drawings.sheets.some(
      (sheet) =>
        record(sheet) &&
        Array.isArray(sheet.views) &&
        sheet.views.some((view) => record(view) && view.exploded !== undefined)
    )
  );
}

/**
 * F06 per-instance configurations (schema v90): an assembly component's
 * `configurationId`. An older reader would show the component as the
 * active row.
 */
export const COMPONENT_CONFIGURATION_SCHEMA_VERSION = 90;

export function assertComponentConfigurationSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    COMPONENT_CONFIGURATION_SCHEMA_VERSION,
    'Component configurations'
  );
}

export function assertConfigurationSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    CONFIGURATION_SCHEMA_VERSION,
    'Configurations'
  );
}

/**
 * M15 thread runouts and pipe threads (schema v57): a thread carrying either
 * needs a document that declares it, or an older reader would build a plain
 * end or a cylindrical thread in its place.
 */
export function assertThreadContentSchema(
  data: unknown,
  version: unknown
): void {
  if (!record(data)) return;
  if (
    data.runoutStart !== undefined ||
    data.runoutEnd !== undefined ||
    data.pipeSize !== undefined ||
    data.profile === 'npt' ||
    data.profile === 'bspt'
  )
    assertMinimumProjectSchema(version, 57, 'Thread runouts and pipe threads');
}

/**
 * M02 feature patterns and skipped copies (schema v62): a pattern carrying
 * either needs a document that declares it, or an older reader would copy
 * the whole body, or build every copy, in its place.
 */
export function assertPatternContentSchema(
  data: unknown,
  version: unknown,
  /**
   * A feature update's patch: fields the feature already stores may be left
   * out, so the rules that read the whole pattern are left to
   * `validatePatternDefinition` on the merged feature (review).
   */
  patch = false
): void {
  if (!record(data)) return;
  if (
    data.sourceFeatureIds !== undefined ||
    data.skippedInstances !== undefined
  )
    assertMinimumProjectSchema(
      version,
      62,
      'Feature patterns and skipped pattern copies'
    );
  if (data.patternKind === 'points' || data.points !== undefined)
    assertMinimumProjectSchema(version, 63, 'Patterns on sketch points');
  if (data.patternKind === 'path' || data.path !== undefined)
    assertMinimumProjectSchema(version, 112, 'Patterns along a sketch path');
  if (data.patternKind === 'mirror' || data.mirrorPlane !== undefined)
    assertMinimumProjectSchema(version, 119, 'Mirror patterns');
  if (data.spacingMode !== undefined) {
    assertMinimumProjectSchema(version, 120, 'Total-length patterns');
    // Stored only on a linear pattern, as creating and editing one keep it
    // (review): another kind would build without it and read as with it.
    const problem = patternSpacingModeProblem({
      patternKind: data.patternKind as PatternKind,
      spacingMode: data.spacingMode
    });
    if (problem) throw new Error(problem);
  }
  // M02 (schema v163): a uniform circular pattern and a grid's third
  // direction. An older reader would turn every copy, or build one layer.
  const whole = !patch && typeof data.patternKind === 'string';
  // A patch that does not name its kind may be a sweep's, whose own
  // `orientation` is `'parallel'` (review): only a pattern's values, or a
  // pattern's own data, are a pattern orientation.
  const patternOrientation =
    data.orientation !== undefined &&
    (data.featureKind === 'pattern' ||
      data.patternKind !== undefined ||
      data.orientation === 'uniform' ||
      data.orientation === 'rotated');
  if (patternOrientation) {
    assertMinimumProjectSchema(version, 163, 'Circular pattern orientation');
    // A feature update's patch may leave the kind out; the merged pattern
    // is checked whole by `validatePatternDefinition`.
    const problem =
      whole &&
      patternOrientationProblem({
        patternKind: data.patternKind as PatternKind,
        orientation: data.orientation
      });
    if (problem) throw new Error(problem);
  }
  // A skipped copy past the first layer is v163 too, even once the third
  // axis is gone (the build then ignores it with an advisory). Only a
  // grid's: a points pattern's sketch point id may read `1-2-3` (review).
  const thirdLabel =
    data.patternKind === 'grid' &&
    Array.isArray(data.skippedInstances) &&
    data.skippedInstances.some(
      (label) => typeof label === 'string' && isThirdAxisPatternLabel(label)
    );
  if (
    thirdLabel ||
    data.axis3 !== undefined ||
    data.count3 !== undefined ||
    data.spacing3 !== undefined ||
    data.spacingMode3 !== undefined
  ) {
    assertMinimumProjectSchema(version, 163, 'Third grid pattern direction');
    const problem =
      whole &&
      patternThirdAxisProblem({
        patternKind: data.patternKind as PatternKind,
        axis: data.axis as AxisId | undefined,
        axis2: data.axis2 as AxisId | undefined,
        direction: data.direction,
        axis3: data.axis3,
        count3: data.count3,
        spacing3: data.spacing3,
        spacingMode3: data.spacingMode3
      });
    if (problem) throw new Error(problem);
  }
}

/**
 * M01 holes on sketch points (schema v64) and standard hole sizes (v65): a
 * hole carrying either needs a document that declares it, or an older
 * reader would drill one hole at the stored position, or drop the size, in
 * their place.
 */
export const STEP_STRUCTURE_SCHEMA_VERSION = 96;

/** I02: an import numbered by the product-structure reader needs v96. */
export function assertImportedStepContentSchema(
  data: unknown,
  version: unknown
): void {
  if (record(data) && data.stepReader !== undefined)
    assertMinimumProjectSchema(
      version,
      STEP_STRUCTURE_SCHEMA_VERSION,
      'Structured STEP imports'
    );
}

/** I03 (v153); declared beside the mesh source check that also reads it. */
export { MESH_PAYLOAD_UNITS_SCHEMA_VERSION };

export function assertImportedMeshContentSchema(
  data: unknown,
  version: unknown
): void {
  if (record(data) && data.payloadUnits !== undefined)
    assertMinimumProjectSchema(
      version,
      MESH_PAYLOAD_UNITS_SCHEMA_VERSION,
      'Mesh payload units'
    );
}

/** L15: custom features need the schema that declares them. */
export const CUSTOM_FEATURE_SCHEMA_VERSION = 110;

export function assertCustomFeatureSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    CUSTOM_FEATURE_SCHEMA_VERSION,
    'Custom features'
  );
}

/**
 * M01: a hole measured from its entry face's outer boundary loop needs v150,
 * or an older reader would measure it from the vertex mean instead.
 */
export const HOLE_OUTER_CENTROID_SCHEMA_VERSION = 150;

export function assertHoleContentSchema(data: unknown, version: unknown): void {
  if (!record(data)) return;
  if (data.positionAnchor === 'outer-centroid')
    assertMinimumProjectSchema(
      version,
      HOLE_OUTER_CENTROID_SCHEMA_VERSION,
      'Holes measured from the outer boundary'
    );
  if (data.points !== undefined)
    assertMinimumProjectSchema(version, 64, 'Holes on sketch points');
  if (data.standard !== undefined)
    assertMinimumProjectSchema(version, 65, 'Standard hole sizes');
  if (data.tapped !== undefined)
    assertMinimumProjectSchema(version, 66, 'Tapped holes');
  if (record(data.tapped) && data.tapped.cosmetic !== undefined)
    assertMinimumProjectSchema(version, 67, 'Cosmetic threads');
}

/**
 * M16 sheet-metal features (schema v58): an older reader has no builder for
 * the kind and would drop the body, so the document must declare the schema.
 */
export function assertSheetMetalSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 58, 'Sheet-metal features');
}

/**
 * D02 dimension tolerances, prefixes and suffixes (schema v68): a drawing
 * annotation carrying any needs a document that declares it, or an older
 * reader would print the bare value and drop them on its next save.
 */
export function assertDrawingDimensionFormatSchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    68,
    'Dimension tolerances, prefixes and suffixes'
  );
}

/**
 * Whether `value` (a drawing set, a sheet, an annotation or a drawing
 * command's payload) holds an annotation with a v68 field. Walks records and
 * arrays only, once each.
 */
export function hasDrawingDimensionFormat(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.annotationId === 'string' &&
      (entry.tolerance !== undefined ||
        entry.prefix !== undefined ||
        entry.suffix !== undefined)
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/**
 * M17 standard parts (schema v69): an older reader has no builder for the
 * kind and would drop the body, so the document must declare the schema.
 */
export function assertStandardPartSchema(
  version: unknown,
  data?: unknown
): void {
  assertMinimumProjectSchema(version, 69, 'Standard parts');
  if (record(data) && data.hole !== undefined)
    assertMinimumProjectSchema(version, 77, 'Parts inserted into holes');
  if (record(data) && data.thread !== undefined)
    assertMinimumProjectSchema(version, 83, 'Simplified threads');
}

/**
 * D02 drawing properties (schema v70): a sheet carrying `format` needs a
 * document that declares it, or an older reader would print its dimensions
 * in the document's units and drop the properties on its next save.
 */
export function assertDrawingFormatSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 70, 'Drawing properties');
}

/** Whether `value` holds a sheet, or a sheet update, that sets a format. */
export function hasDrawingFormat(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    // A sheet, or a sheet update command's payload, which names its sheet
    // beside the properties it sets (null clears them).
    if (
      typeof entry.sheetId === 'string' &&
      entry.format !== undefined &&
      entry.format !== null
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/**
 * D02 geometry annotations (schema v73): centre and intersection marks,
 * centrelines and mark points need a document that declares them.
 */
export function assertDrawingGeometrySchema(version: unknown): void {
  assertMinimumProjectSchema(
    version,
    73,
    'Centre marks, intersection marks and centrelines'
  );
}

const GEOMETRY_KINDS: readonly unknown[] = [
  'center-mark',
  'intersection-mark',
  'centerline'
];

/** Whether `value` holds a v73 geometry annotation or mark point. */
export function hasDrawingGeometry(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      (typeof entry.annotationId === 'string' &&
        GEOMETRY_KINDS.includes(entry.kind)) ||
      entry.anchor === 'mark'
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D02 distance dimensions (schema v75). */
export function assertDrawingDistanceSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 75, 'Distance dimensions');
}

/** Whether `value` holds a v75 distance dimension. */
export function hasDrawingDistance(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (typeof entry.annotationId === 'string' && entry.kind === 'distance')
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D03 detail views (schema v78). */
export function assertDrawingDetailSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 78, 'Detail views');
}

/** Whether `value` holds a v78 detail view. */
export function hasDrawingDetail(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (typeof entry.viewId === 'string' && entry.detail !== undefined)
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D02 parts lists and balloons (schema v80). */
export function assertDrawingBomSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 80, 'Parts lists and balloons');
}

/** Whether `value` holds a v80 parts list or balloon. */
export function hasDrawingBom(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.annotationId === 'string' &&
      (entry.kind === 'bom-table' || entry.kind === 'balloon')
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** M01 hole tables on drawing sheets (schema v117). */
export function assertDrawingHoleTableSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 117, 'Hole tables');
}

/** Whether `value` holds an M01 hole table. */
export function hasDrawingHoleTable(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (typeof entry.annotationId === 'string' && entry.kind === 'hole-table')
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D07 datum feature symbols and feature control frames (schema v98). */
export function assertDrawingToleranceSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 98, 'Geometric tolerancing');
}

/** Whether `value` holds a v98 datum feature symbol or feature control frame. */
export function hasDrawingTolerance(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.annotationId === 'string' &&
      (entry.kind === 'datum-feature' || entry.kind === 'feature-control-frame')
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D07 fit and thread classes and general-tolerance blocks (schema v105). */
export function assertDrawingFitSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 105, 'Fits and general tolerances');
}

/** Whether `value` holds a v105 fit, thread class or general-tolerance block. */
export function hasDrawingFit(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.annotationId === 'string' &&
      (entry.kind === 'general-tolerance' ||
        entry.fit !== undefined ||
        entry.threadClass !== undefined)
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/**
 * D02/D07 tolerance units (schema v156): a length tolerance or a feature
 * control frame that states its units, or a sheet update that states them
 * on its sheet's tolerances. An older reader would read the amounts in the
 * sheet's printed units instead.
 */
export function assertDrawingToleranceUnitsSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 156, 'Drawing tolerance units');
}

/** Whether `value` holds a v156 tolerance or frame with stated units. */
export function hasDrawingToleranceUnits(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      (typeof entry.sheetId === 'string' &&
        entry.pinToleranceUnits !== undefined) ||
      (typeof entry.annotationId === 'string' &&
        ((entry.kind === 'feature-control-frame' &&
          entry.units !== undefined) ||
          (record(entry.tolerance) && entry.tolerance.units !== undefined)))
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D03 auxiliary views (schema v81). */
export function assertDrawingAuxiliarySchema(version: unknown): void {
  assertMinimumProjectSchema(version, 81, 'Auxiliary views');
}

/** Whether `value` holds a v81 auxiliary view. */
export function hasDrawingAuxiliary(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (typeof entry.viewId === 'string' && entry.auxiliary !== undefined)
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D02 title-block layouts and shop fields (schema v94). */
export function assertDrawingTitleBlockLayoutSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 94, 'Title-block layouts');
}

const SHOP_TITLE_FIELDS = [
  'company',
  'material',
  'finish',
  'checkedBy',
  'approvedBy',
  'tolerances'
];

/** Whether `value` holds a v94 title-block layout or shop field. */
export function hasDrawingTitleBlockLayout(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    // A layout, or (in an update) its clearing to null.
    if (entry.titleBlockLayout !== undefined) return true;
    const block = entry.titleBlock;
    if (
      typeof block === 'object' &&
      block !== null &&
      SHOP_TITLE_FIELDS.some((key) => key in block)
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D03 stepped sections (schema v93). */
export function assertDrawingSteppedSectionSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 93, 'Stepped sections');
}

/** Whether `value` holds a v93 stepped section (a section with steps). */
export function hasDrawingSteppedSection(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.sourceViewId === 'string' &&
      typeof entry.depth === 'number' &&
      Array.isArray(entry.steps) &&
      entry.steps.length > 0
    )
      return true;
    // A view update's `sectionSteps`, setting or clearing them.
    if (Array.isArray(entry.sectionSteps)) return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D02 sheet images (schema v92). */
export function assertDrawingImageSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 92, 'Sheet images');
}

/** Whether `value` holds a v92 sheet image annotation. */
export function hasDrawingImage(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      entry.kind === 'image' &&
      typeof entry.annotationId === 'string' &&
      entry.referenceImageId !== undefined
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D03 free section planes (schema v91). */
export function assertDrawingFreeSectionSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 91, 'Free section planes');
}

/** Whether `value` holds a v91 free section (a section with a frame). */
export function hasDrawingFreeSection(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.sourceViewId === 'string' &&
      typeof entry.depth === 'number' &&
      entry.frame !== undefined
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

/** D02 arc and three-point angle dimensions (schema v82). */
export function assertDrawingAngleSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 82, 'Arc and three-point angles');
}

/** Whether `value` holds a v82 arc or three-point angle. */
export function hasDrawingAngle(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
      continue;
    }
    const entry = next as Record<string, unknown>;
    if (
      typeof entry.annotationId === 'string' &&
      (entry.kind === 'arc-angle' || entry.kind === 'three-point-angle')
    )
      return true;
    pending.push(...Object.values(entry));
  }
  return false;
}

function hasCouplings(assembly: unknown): boolean {
  return record(assembly) && assembly.couplings !== undefined;
}

/** AS08: a coupling stored with a kind (a screw). */
function hasCouplingKind(assembly: unknown): boolean {
  return (
    record(assembly) &&
    Array.isArray(assembly.couplings) &&
    assembly.couplings.some(
      (coupling) => record(coupling) && coupling.kind !== undefined
    )
  );
}

/** AS03 exploded view: `assembly.explode` and its command. */
export function assertAssemblyExplodeSchema(version: unknown): void {
  assertMinimumProjectSchema(version, 61, 'Exploded views');
}

function hasExplode(assembly: unknown): boolean {
  return record(assembly) && assembly.explode !== undefined;
}

/** F06: any component of an assembly section names a configuration. */
function hasComponentConfiguration(assembly: unknown): boolean {
  return (
    record(assembly) &&
    Array.isArray(assembly.components) &&
    assembly.components.some(
      (component) =>
        record(component) && component.configurationId !== undefined
    )
  );
}

export function assertSketchObjectContentSchema(
  data: SketchObjectData,
  version: unknown,
  objectId?: string
): void {
  if (data.projection !== undefined)
    assertMinimumProjectSchema(version, 33, 'Sketch projections');
  if (hasProjectionV169Content(data))
    assertMinimumProjectSchema(
      version,
      PROJECTION_CURVES_SCHEMA_VERSION,
      'Projected splines, approximated projections and face outline projections'
    );
  if (data.objectKind === 'point')
    assertMinimumProjectSchema(version, 59, 'Sketch points');
  assertSketchObjectProjection(data, objectId);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PROJECTION_CURVES_SCHEMA_VERSION = 169;

/**
 * I01 (schema v169): a projected spline, an approximation label, or a face
 * outline source. An older client would refuse the spline and drop the label
 * or misread the face source as a missing edge.
 */
function hasProjectionV169Content(data: SketchObjectData): boolean {
  const projection = (data as { projection?: unknown }).projection;
  if (!record(projection)) return false;
  return (
    data.objectKind === 'spline' ||
    projection.approximation !== undefined ||
    (record(projection.source) && projection.source.faceReference !== undefined)
  );
}

const PROFILE_OPERATION_SCHEMA_VERSION = 165;

/** The schema that first holds a revolve's axis corner layout. */
export const REVOLVE_AXIS_CORNERS_SCHEMA_VERSION = 175;

/**
 * v175: a revolve, its command, or a patch of it. An older reader would build
 * the other layout, and one this version does not know is refused by name
 * rather than built as the default.
 */
export function assertRevolveAxisCornersSchema(
  axisCorners: unknown,
  version: unknown
): void {
  if (axisCorners === undefined) return;
  assertMinimumProjectSchema(
    version,
    REVOLVE_AXIS_CORNERS_SCHEMA_VERSION,
    'Revolve axis corner layouts'
  );
  if (axisCorners !== 'shared')
    throw new Error(
      `Revolve axis corner layout ${JSON.stringify(axisCorners)} is not supported; it must be "shared" or absent.`
    );
}

/** F01: an older reader would build a standalone body in place of Add or Cut. */
export function assertProfileOperationContentSchema(
  kind: unknown,
  data: unknown,
  version: unknown
): void {
  if (kind !== 'revolve' && kind !== 'sweep' && kind !== 'loft') return;
  if (!record(data)) return;
  if (data.operation !== undefined)
    assertMinimumProjectSchema(
      version,
      PROFILE_OPERATION_SCHEMA_VERSION,
      `${kind} operation fields`
    );
  if (data.targetBodyId !== undefined)
    assertMinimumProjectSchema(
      version,
      PROFILE_OPERATION_SCHEMA_VERSION,
      `${kind} targetBodyId fields`
    );
  if (kind === 'revolve')
    assertRevolveAxisCornersSchema(data.axisCorners, version);
  // #2841: checked where a sweep is created or patched, as well as on load.
  if (kind === 'sweep' && data.pathOrder !== undefined)
    assertMinimumProjectSchema(
      version,
      SWEEP_PATH_ORDER_SCHEMA_VERSION,
      'Sampled sweep path orders'
    );
}

/** Whether a claimed schema is a safe integer at least `minimum`. */
function atLeast(version: unknown, minimum: number): boolean {
  return (
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= minimum
  );
}

/** What a `feature.update` edits: its kind and, for a gear, whether it cuts teeth into a body. */
interface PatchTarget {
  kind: string;
  /** Unknown where the document holds the id both on a body and not. */
  onBody: boolean | undefined;
  /**
   * M14: the patch leaves a gear on a body holding a face width, read where
   * its list settles the gear: one patch can give a gear a target body under
   * a width an earlier command set.
   */
  leavesSpan?: boolean;
}

/** A feature's state where a list has settled it; null once deleted. */
type SettledFeature = {
  kind: string;
  onBody: boolean;
  faceWidth: boolean;
} | null;

/**
 * Applies one history entry's command-log changes to `log`. As in
 * `applyDocumentChanges`, a change must find the commands it replaces; one
 * that does not (a stale entry undo would refuse) is skipped, leaving the
 * log as it was rather than placing commands it never held, or dropping
 * the rest of the rebuild for every other entry.
 */
function replayHistoryEntry(
  log: unknown[] | undefined,
  changes: readonly DocumentChange[],
  direction: 'undo' | 'redo',
  upTo = changes.length
): unknown[] | undefined {
  let next = log;
  for (const change of changes.slice(0, upTo)) {
    if (!next || change.field !== 'commandLog') continue;
    const value = direction === 'undo' ? change.before : change.after;
    if (change.kind !== 'splice') {
      const expected = direction === 'undo' ? change.after : change.before;
      if (Array.isArray(value) && historyValueEqual(next, expected))
        next = value as unknown[];
      continue;
    }
    const removed = direction === 'undo' ? change.after : change.before;
    if (
      !Array.isArray(value) ||
      !Array.isArray(removed) ||
      !Number.isSafeInteger(change.index) ||
      change.index < 0 ||
      change.index + removed.length > next.length ||
      !historyValueEqual(
        next.slice(change.index, change.index + removed.length),
        removed
      )
    )
      continue;
    next = [
      ...next.slice(0, change.index),
      ...(value as unknown[]),
      ...next.slice(change.index + removed.length)
    ];
  }
  return next;
}

/**
 * What each `feature.update` in the document's command lists edits, at its
 * own position: a list runs in order (transactions in place), so an update
 * means the feature the latest earlier creation of its id made, unless a
 * `feature.delete` has removed it since. An undo-history splice runs where
 * it sits: after the commands the log held before its entry, rebuilt by
 * undoing the applied entries back from the current log and redoing the
 * later ones forward. An update that is still not settled takes what the
 * whole document says of its id, only where that is one answer: an id
 * deleted and made again as another kind, judged by a guess, could refuse a
 * valid document (#2964 review).
 */
function featurePatchTargets(
  document: {
    nodes?: Record<string, unknown>;
    editHistory?: ProjectDocument['editHistory'];
    commandLog?: unknown;
  },
  commandLogs: readonly unknown[]
): ReadonlyMap<object, PatchTarget> {
  const kinds = documentFeatureKinds(document);
  // Whether each gear id is on a body, wherever the document holds it.
  const onBody = new Map<string, Set<boolean>>();
  const note = (featureId: string, value: boolean) =>
    (
      onBody.get(featureId) ?? onBody.set(featureId, new Set()).get(featureId)!
    ).add(value);
  for (const node of documentNodesWithHistory({
    nodes: document.nodes ?? {},
    editHistory: document.editHistory
  } as ProjectDocument)) {
    const data: unknown = (node as { data?: unknown }).data;
    if (
      node.kind === 'feature' &&
      typeof node.featureId === 'string' &&
      record(data) &&
      data.featureKind === 'gear'
    )
      note(node.featureId, data.targetBodyId !== undefined);
  }
  const created = (
    command: Record<string, unknown>
  ):
    { featureId: string; feature: NonNullable<SettledFeature> } | undefined => {
    const payload = command.payload;
    if (
      typeof command.kind !== 'string' ||
      !Object.hasOwn(COMMAND_FEATURE_KINDS, command.kind) ||
      !record(payload) ||
      !record(payload.ids) ||
      typeof payload.ids.featureId !== 'string'
    )
      return undefined;
    const kind: string =
      COMMAND_FEATURE_KINDS[command.kind as keyof typeof COMMAND_FEATURE_KINDS];
    const gear = kind === 'gear';
    return {
      featureId: payload.ids.featureId,
      feature: {
        kind,
        onBody: gear && payload.targetBodyId !== undefined,
        faceWidth: gear && payload.faceWidth !== undefined
      }
    };
  };
  const seen = new Set<object>();
  const collect = (list: unknown): void => {
    if (!Array.isArray(list) || seen.has(list)) return;
    seen.add(list);
    for (const command of list as unknown[])
      if (record(command)) {
        if (command.kind === 'transaction') collect(command.payload);
        const made = created(command);
        if (made?.feature.kind === 'gear')
          note(made.featureId, made.feature.onBody);
      }
  };
  for (const list of commandLogs) collect(list);
  const elsewhere = (featureId: string): PatchTarget | undefined => {
    const ever = kinds.get(featureId);
    if (ever?.size !== 1) return undefined;
    const kind: string = ever.values().next().value!;
    const body = onBody.get(featureId);
    return {
      kind,
      onBody:
        kind !== 'gear'
          ? false
          : body?.size === 1
            ? body.values().next().value
            : undefined
    };
  };
  const targets = new Map<object, PatchTarget>();
  const advance = (
    list: unknown,
    current: Map<string, SettledFeature>,
    keep: boolean,
    depth = 0
  ): void => {
    if (!Array.isArray(list) || depth > 64) return;
    for (const command of list as unknown[]) {
      if (!record(command)) continue;
      const payload = command.payload;
      if (command.kind === 'transaction') {
        advance(payload, current, keep, depth + 1);
        continue;
      }
      const made = created(command);
      if (made) current.set(made.featureId, made.feature);
      else if (record(payload) && typeof payload.featureId === 'string') {
        if (command.kind === 'feature.delete')
          current.set(payload.featureId, null);
        else if (command.kind === 'feature.update') {
          const known = current.get(payload.featureId);
          // Deleted earlier in its list: the update cannot run.
          if (known === null) continue;
          if (!known) {
            const target = elsewhere(payload.featureId);
            if (keep && target) targets.set(payload, target);
            continue;
          }
          let after = known;
          if (known.kind === 'gear') {
            // As `updateFeature` merges: the data, then `clearData`.
            const data = record(payload.data) ? payload.data : {};
            const cleared =
              Array.isArray(payload.clearData) &&
              payload.clearData.includes('faceWidth');
            after = {
              kind: 'gear',
              onBody: known.onBody || data.targetBodyId !== undefined,
              faceWidth:
                !cleared && (known.faceWidth || data.faceWidth !== undefined)
            };
            current.set(payload.featureId, after);
          }
          if (keep)
            targets.set(payload, {
              kind: known.kind,
              onBody: known.onBody,
              leavesSpan:
                after.kind === 'gear' && after.onBody && after.faceWidth
            });
        }
      }
    }
  };
  const log = Array.isArray(document.commandLog)
    ? (document.commandLog as unknown[])
    : [];
  advance(log, new Map(), true);
  const entries = document.editHistory?.entries ?? [];
  const rawCursor = document.editHistory?.cursor;
  const cursor =
    typeof rawCursor === 'number' && Number.isSafeInteger(rawCursor)
      ? Math.min(Math.max(rawCursor, 0), entries.length)
      : entries.length;
  // The log as it stood before each entry, where it can be rebuilt.
  const before: (unknown[] | undefined)[] = [];
  let rebuilt: unknown[] | undefined = log;
  for (let index = cursor - 1; index >= 0; index--) {
    rebuilt = replayHistoryEntry(rebuilt, entries[index]!.changes, 'undo');
    before[index] = rebuilt;
  }
  rebuilt = log;
  for (let index = cursor; index < entries.length; index++) {
    before[index] = rebuilt;
    rebuilt = replayHistoryEntry(rebuilt, entries[index]!.changes, 'redo');
  }
  entries.forEach((entry, index) =>
    entry.changes.forEach((change, position) => {
      if (change.field !== 'commandLog') return;
      const base = new Map<string, SettledFeature>();
      if (change.kind === 'splice') {
        // The log this change splices: the entry's earlier changes applied.
        const prefix = replayHistoryEntry(
          before[index],
          entry.changes,
          'redo',
          position
        );
        if (prefix && change.index <= prefix.length)
          advance(prefix.slice(0, change.index), base, false);
      }
      advance(change.before, new Map(base), true);
      advance(change.after, new Map(base), true);
    })
  );
  return targets;
}

/**
 * M15: the fields only a thread has (no other feature kind takes them), so
 * a patch carrying one edits a thread, however it names its kind.
 */
const THREAD_ONLY_FIELDS = [
  'majorDiameter',
  'crestWidth',
  'upperFlankAngleDeg',
  'lowerFlankAngleDeg',
  'clearance',
  'starts',
  'chamferStart',
  'chamferEnd',
  'chamferAngleDeg',
  'runoutStart',
  'runoutEnd',
  'pipeSize'
] as const;

/** Inspect only known command carriers, including saved undo/redo log copies. */
export function assertDocumentContentCommandSchema(
  document: Pick<
    ProjectDocument,
    'schemaVersion' | 'commandLog' | 'editHistory'
  > & {
    /**
     * Nodes can identify an arc in a point-free tangent or the kind of a
     * feature changed by a patch.
     */
    nodes?: Record<string, unknown>;
  }
): void {
  const commandLogs: unknown[] = [document.commandLog];
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (change.field === 'commandLog')
        commandLogs.push(change.before, change.after);
  const pending = [...commandLogs];
  const seen = new Set<object>();
  let updateKinds: ReturnType<typeof documentCommandUpdateKinds> | undefined;
  let patchTargets: ReadonlyMap<object, PatchTarget> | undefined;
  // Objects whose kind or fields need a newer schema: a projection (v33)
  // or a point (v59), wherever a saved command carries one.
  const object = (value: unknown) => {
    if (
      record(value) &&
      (value.projection !== undefined || value.objectKind === 'point')
    )
      assertSketchObjectContentSchema(
        value as unknown as SketchObjectData,
        document.schemaVersion
      );
  };
  while (pending.length) {
    const command = pending.pop();
    if (Array.isArray(command)) {
      if (seen.has(command)) continue;
      seen.add(command);
      for (const child of command) pending.push(child);
      continue;
    }
    if (!record(command) || seen.has(command)) continue;
    seen.add(command);
    if (command.kind === 'transaction') pending.push(command.payload);
    if (command.kind === 'feature.direct-edit' && record(command.payload))
      assertOffsetRimPolicy(command.payload.operation, document.schemaVersion);
    if (
      command.kind === 'objectFolder.create' ||
      command.kind === 'objectFolder.rename' ||
      command.kind === 'objectFolder.delete' ||
      command.kind === 'objectFolder.move'
    )
      assertObjectFolderSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('assembly.')
    )
      assertAssemblySchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('assembly.coupling.')
    )
      assertAssemblyCouplingSchema(document.schemaVersion);
    if (
      command.kind === 'assembly.coupling.add' &&
      record(command.payload) &&
      record(command.payload.coupling) &&
      command.payload.coupling.kind !== undefined
    ) {
      assertAssemblyScrewCouplingSchema(document.schemaVersion);
      // Refused here as replay refuses it, so a log that validates replays.
      const { kind, gears } = command.payload.coupling;
      if (kind !== 'screw')
        throw new Error(
          `A logged coupling has an unknown kind${
            typeof kind === 'string' ? ` "${kind.slice(0, 40)}"` : ''
          }; only "screw" is known.`
        );
      if (gears !== undefined)
        throw new Error(
          'A logged coupling cannot be both a screw and a gear pair.'
        );
    }
    if (
      command.kind === 'assembly.components.add' &&
      hasRepeatedAssemblySources(command.payload)
    )
      assertAssemblyInstancesSchema(document.schemaVersion);
    if (command.kind === 'assembly.explode.set')
      assertAssemblyExplodeSchema(document.schemaVersion);
    if (
      command.kind === 'assembly.component.update' &&
      record(command.payload) &&
      command.payload.configurationId !== undefined
    )
      assertComponentConfigurationSchema(document.schemaVersion);
    if (command.kind === 'feature.sheet-metal')
      assertSheetMetalSchema(document.schemaVersion);
    if (
      command.kind === 'feature.datum-point' ||
      command.kind === 'feature.datum-csys' ||
      (typeof command.kind === 'string' &&
        command.kind.startsWith('feature.') &&
        hasDatumPointCsysContent(command.payload))
    )
      assertDatumPointCsysSchema(document.schemaVersion);
    if (command.kind === 'feature.rib') assertRibSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('feature.') &&
      hasDatumReferenceConstructorKind(command.payload)
    )
      assertDatumReferenceConstructorSchema(document.schemaVersion);
    if (command.kind === 'feature.wrap')
      assertWrapSchema(document.schemaVersion);
    if (command.kind === 'feature.standard-part')
      assertStandardPartSchema(document.schemaVersion, command.payload);
    if (command.kind === 'printClearance.set')
      assertPrintClearanceSchema(document.schemaVersion);
    if (command.kind === 'displayUnits.set')
      assertDisplayUnitsSchema(document.schemaVersion);
    if (command.kind === 'bodyMaterial.set') {
      assertBodyMaterialSchema(document.schemaVersion);
      // The shape replay reads, so a log that opens is one that replays.
      const problem = bodyMaterialPayloadProblem(command.payload);
      if (problem)
        throw new Error(
          `The project's stored bodyMaterial.set command is malformed: ${problem}`
        );
      assertMaterialPropertiesSchema(
        document.schemaVersion,
        (command.payload as BodyMaterialSetInput).material
      );
    }
    if (command.kind === 'units.convert') {
      assertUnitsConvertSchema(document.schemaVersion);
      // The shape replay reads, so a log that opens is one that replays
      // (a v154 log with the pre-review `pointer → value` map does not).
      const problem = unitsConvertPayloadShapeProblem(command.payload);
      if (problem)
        throw new Error(
          `The project's stored units.convert command is malformed: ${problem}`
        );
    }
    if (typeof command.kind === 'string' && command.kind.startsWith('pmi.'))
      assertModelPmiSchema(document.schemaVersion);
    if (typeof command.kind === 'string' && command.kind.startsWith('study.'))
      assertSimulationStudySchema(document.schemaVersion);
    if (
      command.kind === 'pmi.update' &&
      record(command.payload) &&
      command.payload.followReferences !== undefined
    )
      assertModelPmiFollowReferencesSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('configuration.')
    ) {
      assertConfigurationSchema(document.schemaVersion);
      if (record(command.payload))
        for (const held of [command.payload.material, command.payload.value])
          assertMaterialPropertiesSchema(document.schemaVersion, held);
    }
    if (
      command.kind === 'drawing.view.update' &&
      record(command.payload) &&
      command.payload.configurationId !== undefined
    )
      assertDrawingViewConfigurationSchema(document.schemaVersion);
    if (
      record(command.payload) &&
      ((command.kind === 'drawing.view.update' &&
        command.payload.scale !== undefined) ||
        (command.kind === 'drawing.view.add' &&
          record(command.payload.view) &&
          command.payload.view.scale !== undefined) ||
        (command.kind === 'drawing.sheet.add' &&
          hasDrawingViewScale({ sheets: [command.payload.sheet] })))
    )
      assertDrawingViewScaleSchema(document.schemaVersion);
    if (
      record(command.payload) &&
      ((command.kind === 'drawing.view.update' &&
        command.payload.customFrame !== undefined) ||
        (command.kind === 'drawing.view.add' &&
          record(command.payload.view) &&
          command.payload.view.customFrame !== undefined) ||
        (command.kind === 'drawing.sheet.add' &&
          hasDrawingCustomView({ sheets: [command.payload.sheet] })))
    )
      assertDrawingCustomViewSchema(document.schemaVersion);
    if (
      (command.kind === 'drawing.view.update' &&
        record(command.payload) &&
        command.payload.exploded !== undefined) ||
      (command.kind === 'drawing.view.add' &&
        record(command.payload) &&
        record(command.payload.view) &&
        command.payload.view.exploded !== undefined) ||
      (command.kind === 'drawing.sheet.add' &&
        record(command.payload) &&
        hasDrawingExplodedView({ sheets: [command.payload.sheet] }))
    )
      assertDrawingExplodedViewSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingDimensionFormat(command.payload)
    )
      assertDrawingDimensionFormatSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingFormat(command.payload)
    )
      assertDrawingFormatSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingGeometry(command.payload)
    )
      assertDrawingGeometrySchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingDistance(command.payload)
    )
      assertDrawingDistanceSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingAngle(command.payload)
    )
      assertDrawingAngleSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingFreeSection(command.payload)
    )
      assertDrawingFreeSectionSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingImage(command.payload)
    )
      assertDrawingImageSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingSteppedSection(command.payload)
    )
      assertDrawingSteppedSectionSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingTitleBlockLayout(command.payload)
    )
      assertDrawingTitleBlockLayoutSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingDetail(command.payload)
    )
      assertDrawingDetailSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingBom(command.payload)
    )
      assertDrawingBomSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingHoleTable(command.payload)
    )
      assertDrawingHoleTableSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingTolerance(command.payload)
    )
      assertDrawingToleranceSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingFit(command.payload)
    )
      assertDrawingFitSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingToleranceUnits(command.payload)
    )
      assertDrawingToleranceUnitsSchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingAuxiliary(command.payload)
    )
      assertDrawingAuxiliarySchema(document.schemaVersion);
    if (
      typeof command.kind === 'string' &&
      command.kind.startsWith('drawing.') &&
      hasDrawingSection(command.payload)
    )
      assertDrawingSectionSchema(document.schemaVersion);
    if (!record(command.payload)) continue;
    if (
      command.kind === 'sketch.composite.add' &&
      record(command.payload.composite) &&
      command.payload.composite.compositeKind === 'slot'
    )
      assertSlotSchema(document.schemaVersion);
    if (command.kind === 'feature.thread') {
      assertThreadSchema(document.schemaVersion);
      assertThreadContentSchema(command.payload, document.schemaVersion);
    }
    if (command.kind === 'import.step')
      assertImportedStepContentSchema(command.payload, document.schemaVersion);
    // I03: an import, or a patch however it names its kind (the field is the
    // imported mesh's alone).
    if (command.kind === 'import.mesh')
      assertImportedMeshContentSchema(command.payload, document.schemaVersion);
    assertImportedMeshContentSchema(
      command.payload.data,
      document.schemaVersion
    );
    if (command.kind === 'feature.custom-feature')
      assertCustomFeatureSchema(document.schemaVersion);
    if (command.kind === 'feature.pattern')
      assertPatternContentSchema(command.payload, document.schemaVersion);
    if (command.kind === 'feature.transform') {
      assertTransformStampsSchema(command.payload, document.schemaVersion);
      assertReferenceAlignSchema(command.payload, document.schemaVersion);
    }
    if (command.kind === 'feature.gear') {
      assertGearContentSchema(command.payload, document.schemaVersion, true);
      assertGearTeethSpanSchema(
        command.payload,
        document.schemaVersion,
        command.payload.targetBodyId !== undefined
      );
    }
    // A gear patch, however it names its kind: `gearType` is the gear's
    // alone.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'gear')
    )
      assertGearContentSchema(command.payload.data, document.schemaVersion);
    if (command.kind === 'feature.split')
      assertSplitToolsSchema(command.payload, document.schemaVersion);
    if (command.kind === 'feature.extrude')
      assertExtrudeStartPlaneSchema(command.payload, document.schemaVersion);
    // An extrude patch, however it names its kind: `startPlane` is the
    // extrude's alone.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'extrude')
    )
      assertExtrudeStartPlaneSchema(
        command.payload.data,
        document.schemaVersion
      );
    // A Split patch, however it names its kind: `tools` and `pieces` are
    // the Split's alone.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'split')
    )
      assertSplitToolsSchema(command.payload.data, document.schemaVersion);
    if (command.kind === 'feature.hole')
      assertHoleContentSchema(command.payload, document.schemaVersion);
    if (command.kind === 'feature.revolve')
      assertRevolveProfileSchema(
        'revolve',
        command.payload,
        document.schemaVersion
      );
    if (
      command.kind === 'feature.revolve' ||
      command.kind === 'feature.sweep' ||
      command.kind === 'feature.loft'
    )
      assertProfileOperationContentSchema(
        command.kind.slice('feature.'.length),
        command.payload,
        document.schemaVersion
      );
    // v175: only a revolve has the field, so a patch that carries it is a
    // revolve's, however it names its kind.
    if (command.kind === 'feature.update' && record(command.payload.data))
      assertRevolveAxisCornersSchema(
        command.payload.data.axisCorners,
        document.schemaVersion
      );
    // These fields predate v165 on other feature kinds. Resolve what the
    // patch edits at its position in the log before applying the gate.
    if (
      command.kind === 'feature.update' &&
      !(
        Number.isSafeInteger(document.schemaVersion) &&
        document.schemaVersion >= PROFILE_OPERATION_SCHEMA_VERSION
      ) &&
      record(command.payload.data) &&
      (command.payload.data.operation !== undefined ||
        command.payload.data.targetBodyId !== undefined)
    ) {
      updateKinds ??= documentCommandUpdateKinds(commandLogs, document);
      assertProfileOperationContentSchema(
        updateKinds.get(command.payload) ?? command.payload.data.featureKind,
        command.payload.data,
        document.schemaVersion
      );
    }
    // U09 (v38) and M14 (v55): `profile`, `faceWidth`, `offset` and `anchor`
    // are other kinds' fields too, so a patch carrying them below the
    // version is judged by what it edits at its position in the log.
    if (
      command.kind === 'feature.update' &&
      record(command.payload.data) &&
      ((command.payload.data.profile !== undefined &&
        !atLeast(document.schemaVersion, REVOLVE_PROFILE_SCHEMA_VERSION)) ||
        ((command.payload.data.faceWidth !== undefined ||
          command.payload.data.offset !== undefined ||
          command.payload.data.anchor !== undefined ||
          command.payload.data.targetBodyId !== undefined) &&
          !atLeast(document.schemaVersion, GEAR_TEETH_SPAN_SCHEMA_VERSION)))
    ) {
      patchTargets ??= featurePatchTargets(document, commandLogs);
      const target = patchTargets.get(command.payload);
      // An id nothing settles is judged by the kind the patch names.
      const kind = target ? target.kind : command.payload.data.featureKind;
      assertRevolveProfileSchema(
        kind,
        command.payload.data,
        document.schemaVersion
      );
      if (kind === 'gear')
        assertGearTeethSpanSchema(
          target?.leavesSpan ? { faceWidth: true } : command.payload.data,
          document.schemaVersion,
          target?.leavesSpan === true ||
            command.payload.data.targetBodyId !== undefined ||
            target?.onBody === true
        );
    }
    // M10 (schema v168): only a Move carries a reference Align, so a patch
    // that does is a Move's, however it names its kind.
    if (command.kind === 'feature.update')
      assertReferenceAlignSchema(command.payload.data, document.schemaVersion);
    // A hole patch names its kind (the History edit sends the whole data).
    if (
      record(command.payload.data) &&
      command.payload.data.featureKind === 'hole'
    )
      assertHoleContentSchema(command.payload.data, document.schemaVersion);
    // Pattern-only fields, gated however the patch names its kind.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'pattern')
    )
      assertPatternContentSchema(
        command.payload.data,
        document.schemaVersion,
        true
      );
    // A feature patch (`feature.update`) need not name its kind, so a
    // partial `{ runoutEnd: true }` is gated by its fields: they are
    // thread-only, so any patch that is not another kind's carries them
    // only as a thread.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'thread')
    )
      assertThreadContentSchema(command.payload.data, document.schemaVersion);
    // M15 (v53): a patch that names the thread, or that carries a field only
    // a thread has, edits one.
    if (
      record(command.payload.data) &&
      (command.payload.data.featureKind === 'thread' ||
        (command.kind === 'feature.update' &&
          command.payload.data.featureKind === undefined &&
          THREAD_ONLY_FIELDS.some(
            (field) =>
              (command.payload as { data: Record<string, unknown> }).data[
                field
              ] !== undefined
          )))
    )
      assertThreadSchema(document.schemaVersion);
    // M17 (schema v77): `hole` is a standard part's only, so a patch that
    // carries one and is not another kind's inserts the part into a hole.
    if (
      record(command.payload.data) &&
      command.payload.data.hole !== undefined &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'standard-part')
    )
      assertMinimumProjectSchema(
        document.schemaVersion,
        77,
        'Parts inserted into holes'
      );
    // M17 (schema v83): `thread` is a standard part's only, as `hole` is.
    if (
      record(command.payload.data) &&
      command.payload.data.thread !== undefined &&
      (command.payload.data.featureKind === undefined ||
        command.payload.data.featureKind === 'standard-part')
    )
      assertMinimumProjectSchema(
        document.schemaVersion,
        83,
        'Simplified threads'
      );
    // M04 (schema v133): a loft's connections and guide, created or patched
    // (a patch need not name its kind; the fields are a loft's).
    {
      const loft =
        command.kind === 'feature.loft'
          ? command.payload
          : record(command.payload.data) &&
              (command.payload.data.featureKind === undefined ||
                command.payload.data.featureKind === 'loft')
            ? command.payload.data
            : null;
      if (loft && (loft.connections !== undefined || loft.guides !== undefined))
        assertMinimumProjectSchema(
          document.schemaVersion,
          133,
          'Loft connections and guides'
        );
    }
    // M04: an exact sweep's options, created or patched (a patch need not
    // name its kind; the fields are a sweep's).
    {
      const sweep =
        command.kind === 'feature.sweep'
          ? command.payload
          : record(command.payload.data) &&
              (command.payload.data.featureKind === undefined ||
                command.payload.data.featureKind === 'sweep')
            ? command.payload.data
            : null;
      if (sweep) assertSweepContentSchema(sweep, document.schemaVersion);
    }
    if (
      command.kind === 'sketch.constraint.add' &&
      isEntityLock(command.payload.constraint)
    )
      assertEntityLockSchema(document.schemaVersion);
    if (
      command.kind === 'sketch.constraint.add' &&
      isPatternRelation(command.payload.constraint)
    )
      assertPatternRelationSchema(document.schemaVersion);
    if (
      command.kind === 'sketch.constraint.add' &&
      isOffsetDimension(command.payload.constraint)
    )
      assertOffsetDimensionSchema(document.schemaVersion);
    if (
      command.kind === 'sketch.constraint.add' &&
      isArcTangencyOrDiameter(command.payload.constraint, document.nodes ?? {})
    )
      assertArcTangencyDiameterSchema(document.schemaVersion);
    // M03: per-vertex fillet radii, created or patched.
    {
      const fillet =
        command.kind === 'feature.fillet'
          ? command.payload
          : record(command.payload.data) &&
              (command.payload.data.featureKind === undefined ||
                command.payload.data.featureKind === 'fillet')
            ? command.payload.data
            : null;
      if (fillet && fillet.vertexRadii !== undefined)
        assertMinimumProjectSchema(
          document.schemaVersion,
          151,
          'Per-vertex fillet radii'
        );
      if (fillet && fillet.radiusStations !== undefined)
        assertMinimumProjectSchema(
          document.schemaVersion,
          152,
          'Fillet radius stations'
        );
    }
    switch (command.kind) {
      case 'sketch.add':
      case 'sketch.object.add':
        if (Array.isArray(command.payload.objects))
          command.payload.objects.forEach(object);
        if (command.kind === 'sketch.add') object(command.payload.object);
        break;
      case 'sketch.update':
        object(command.payload.object);
        break;
      case 'sketch.object.update':
        object(command.payload.data);
        break;
    }
  }
}

/** Call after validating or dropping unreadable history at the entry boundary. */
/**
 * M04: the schema each exact-sweep option needs, for a stored sweep node and
 * for a replayed command alike. A default (no twist, unit scale) needs none.
 */
function assertSweepContentSchema(
  sweep: Record<string, unknown>,
  version: unknown
): void {
  if (
    (sweep.twistDeg !== undefined &&
      sweep.twistDeg !== 0 &&
      sweep.twistDeg !== '0') ||
    (sweep.endScale !== undefined &&
      sweep.endScale !== 1 &&
      sweep.endScale !== '1')
  )
    assertMinimumProjectSchema(version, 132, 'Sweep twist and end scale');
  if (sweep.orientation !== undefined)
    assertMinimumProjectSchema(version, 134, 'Sweep orientation');
  if (sweep.cornerRadius !== undefined)
    assertMinimumProjectSchema(version, 135, 'Round sweep corners');
  if (sweep.profilePosition !== undefined)
    assertMinimumProjectSchema(version, 136, 'Sweep profile position');
  if (sweep.pathOrder !== undefined) {
    assertMinimumProjectSchema(
      version,
      SWEEP_PATH_ORDER_SCHEMA_VERSION,
      'Sampled sweep path orders'
    );
    // As on entry: a stored exact sweep carrying one is refused on load,
    // rather than opening and then refusing its next edit.
    if (sweep.construction === 'in-place')
      throw new Error(
        'An exact sweep chains its path itself and takes no path order.'
      );
  }
}

/** #2841: the schema that first holds a sampled sweep's path order. */
export const SWEEP_PATH_ORDER_SCHEMA_VERSION = 173;

/**
 * M03 (schema v151): a stored fillet's per-vertex radii need the version and
 * a well-formed list (a variable law, a reference for each named edge, one
 * entry per edge end).
 */
export function assertFilletContentSchema(
  data: Extract<FeatureData, { featureKind: 'fillet' }>,
  version: unknown
): void {
  if (data.radiusStations !== undefined) {
    assertMinimumProjectSchema(version, 152, 'Fillet radius stations');
    const problem = filletRadiusStationsProblem(data);
    if (problem) throw new Error(problem);
  }
  if (data.vertexRadii === undefined && data.edgeRuns === undefined) return;
  assertMinimumProjectSchema(version, 151, 'Per-vertex fillet radii');
  const problem = filletVertexRadiiProblem(data);
  if (problem) throw new Error(problem);
}

export function assertOffsetRimPolicy(
  operation: unknown,
  version: number
): void {
  if (
    !record(operation) ||
    (operation.kind !== 'offset-face' && operation.kind !== 'offset-faces') ||
    operation.ambiguousRim === undefined
  )
    return;
  if (
    version < 155 ||
    !['refuse', 'chamfer', 'draft'].some(
      (value) => value === operation.ambiguousRim
    )
  )
    throw new Error('Invalid Offset Face rim policy for this project schema.');
}

export function assertDocumentContentSchema(document: ProjectDocument): void {
  if (document.objectFolders !== undefined)
    assertObjectFolderSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'objectFolders' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertObjectFolderSchema(document.schemaVersion);
  if (document.pmi !== undefined) assertModelPmiSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'pmi' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertModelPmiSchema(document.schemaVersion);
  if (
    document.simulation !== undefined ||
    document.editHistory?.entries.some((entry) =>
      entry.changes.some((change) => change.field === 'simulation')
    )
  )
    assertSimulationStudySchema(document.schemaVersion);
  if (document.printClearance !== undefined)
    assertPrintClearanceSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'printClearance' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertPrintClearanceSchema(document.schemaVersion);
  if (document.displayUnits !== undefined)
    assertDisplayUnitsSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'displayUnits' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertDisplayUnitsSchema(document.schemaVersion);
  if (document.bodyMaterials !== undefined)
    assertBodyMaterialSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'bodyMaterials' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertBodyMaterialSchema(document.schemaVersion);
  if (document.configurations !== undefined)
    assertConfigurationSchema(document.schemaVersion);
  for (const field of ['bodyMaterials', 'configurations'] as const)
    assertSectionMaterialSchema(document.schemaVersion, field, document[field]);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      for (const side of [change.before, change.after])
        assertSectionMaterialSchema(document.schemaVersion, change.field, side);
  // D03 (v47): a section view, held now or restored by undo or redo.
  if (hasDrawingSection(document.drawings))
    assertDrawingSectionSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingSection(change.before) || hasDrawingSection(change.after))
      )
        assertDrawingSectionSchema(document.schemaVersion);
  if (hasDrawingViewConfiguration(document.drawings))
    assertDrawingViewConfigurationSchema(document.schemaVersion);
  if (hasDrawingViewScale(document.drawings))
    assertDrawingViewScaleSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingViewScale(change.before) ||
          hasDrawingViewScale(change.after))
      )
        assertDrawingViewScaleSchema(document.schemaVersion);
  if (hasDrawingCustomView(document.drawings))
    assertDrawingCustomViewSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingCustomView(change.before) ||
          hasDrawingCustomView(change.after))
      )
        assertDrawingCustomViewSchema(document.schemaVersion);
  if (hasDrawingExplodedView(document.drawings))
    assertDrawingExplodedViewSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingExplodedView(change.before) ||
          hasDrawingExplodedView(change.after))
      )
        assertDrawingExplodedViewSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingViewConfiguration(change.before) ||
          hasDrawingViewConfiguration(change.after))
      )
        assertDrawingViewConfigurationSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'configurations' &&
        (change.before !== undefined || change.after !== undefined)
      )
        assertConfigurationSchema(document.schemaVersion);
  if (document.assembly !== undefined)
    assertAssemblySchema(document.schemaVersion);
  if (hasRepeatedAssemblySources(document.assembly))
    assertAssemblyInstancesSchema(document.schemaVersion);
  if (hasCouplings(document.assembly))
    assertAssemblyCouplingSchema(document.schemaVersion);
  if (hasCouplingKind(document.assembly))
    assertAssemblyScrewCouplingSchema(document.schemaVersion);
  if (hasExplode(document.assembly))
    assertAssemblyExplodeSchema(document.schemaVersion);
  if (hasComponentConfiguration(document.assembly))
    assertComponentConfigurationSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (change.field === 'assembly') {
        if (change.before !== undefined || change.after !== undefined)
          assertAssemblySchema(document.schemaVersion);
        if (
          hasRepeatedAssemblySources(change.before) ||
          hasRepeatedAssemblySources(change.after)
        )
          assertAssemblyInstancesSchema(document.schemaVersion);
        if (hasCouplings(change.before) || hasCouplings(change.after))
          assertAssemblyCouplingSchema(document.schemaVersion);
        if (hasCouplingKind(change.before) || hasCouplingKind(change.after))
          assertAssemblyScrewCouplingSchema(document.schemaVersion);
        if (hasExplode(change.before) || hasExplode(change.after))
          assertAssemblyExplodeSchema(document.schemaVersion);
        if (
          hasComponentConfiguration(change.before) ||
          hasComponentConfiguration(change.after)
        )
          assertComponentConfigurationSchema(document.schemaVersion);
      }
  if (hasDrawingDimensionFormat(document.drawings))
    assertDrawingDimensionFormatSchema(document.schemaVersion);
  if (hasDrawingFormat(document.drawings))
    assertDrawingFormatSchema(document.schemaVersion);
  if (hasDrawingGeometry(document.drawings))
    assertDrawingGeometrySchema(document.schemaVersion);
  if (hasDrawingDistance(document.drawings))
    assertDrawingDistanceSchema(document.schemaVersion);
  if (hasDrawingAngle(document.drawings))
    assertDrawingAngleSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingAngle(change.before) || hasDrawingAngle(change.after))
      )
        assertDrawingAngleSchema(document.schemaVersion);
  if (hasDrawingFreeSection(document.drawings))
    assertDrawingFreeSectionSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingFreeSection(change.before) ||
          hasDrawingFreeSection(change.after))
      )
        assertDrawingFreeSectionSchema(document.schemaVersion);
  if (hasDrawingImage(document.drawings))
    assertDrawingImageSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingImage(change.before) || hasDrawingImage(change.after))
      )
        assertDrawingImageSchema(document.schemaVersion);
  if (hasDrawingSteppedSection(document.drawings))
    assertDrawingSteppedSectionSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingSteppedSection(change.before) ||
          hasDrawingSteppedSection(change.after))
      )
        assertDrawingSteppedSectionSchema(document.schemaVersion);
  if (hasDrawingTitleBlockLayout(document.drawings))
    assertDrawingTitleBlockLayoutSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingTitleBlockLayout(change.before) ||
          hasDrawingTitleBlockLayout(change.after))
      )
        assertDrawingTitleBlockLayoutSchema(document.schemaVersion);
  if (hasDrawingDetail(document.drawings))
    assertDrawingDetailSchema(document.schemaVersion);
  if (hasDrawingBom(document.drawings))
    assertDrawingBomSchema(document.schemaVersion);
  if (hasDrawingHoleTable(document.drawings))
    assertDrawingHoleTableSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingHoleTable(change.before) ||
          hasDrawingHoleTable(change.after))
      )
        assertDrawingHoleTableSchema(document.schemaVersion);
  if (hasDrawingTolerance(document.drawings))
    assertDrawingToleranceSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingTolerance(change.before) ||
          hasDrawingTolerance(change.after))
      )
        assertDrawingToleranceSchema(document.schemaVersion);
  if (hasDrawingFit(document.drawings))
    assertDrawingFitSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingFit(change.before) || hasDrawingFit(change.after))
      )
        assertDrawingFitSchema(document.schemaVersion);
  if (hasDrawingToleranceUnits(document.drawings))
    assertDrawingToleranceUnitsSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingToleranceUnits(change.before) ||
          hasDrawingToleranceUnits(change.after))
      )
        assertDrawingToleranceUnitsSchema(document.schemaVersion);
  if (hasDrawingAuxiliary(document.drawings))
    assertDrawingAuxiliarySchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingAuxiliary(change.before) ||
          hasDrawingAuxiliary(change.after))
      )
        assertDrawingAuxiliarySchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingBom(change.before) || hasDrawingBom(change.after))
      )
        assertDrawingBomSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingDetail(change.before) || hasDrawingDetail(change.after))
      )
        assertDrawingDetailSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingDistance(change.before) || hasDrawingDistance(change.after))
      )
        assertDrawingDistanceSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingGeometry(change.before) || hasDrawingGeometry(change.after))
      )
        assertDrawingGeometrySchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingDimensionFormat(change.before) ||
          hasDrawingDimensionFormat(change.after))
      )
        assertDrawingDimensionFormatSchema(document.schemaVersion);
  for (const entry of document.editHistory?.entries ?? [])
    for (const change of entry.changes)
      if (
        change.field === 'drawings' &&
        (hasDrawingFormat(change.before) || hasDrawingFormat(change.after))
      )
        assertDrawingFormatSchema(document.schemaVersion);
  for (const node of documentNodesWithHistory(document)) {
    if (node.kind === 'feature') {
      assertProfileOperationContentSchema(
        node.data.featureKind,
        node.data,
        document.schemaVersion
      );
      assertRevolveProfileSchema(
        node.data.featureKind,
        node.data,
        document.schemaVersion
      );
    }
    if (node.kind === 'sketch-object')
      assertSketchObjectContentSchema(
        node.data,
        document.schemaVersion,
        node.id
      );
    if (node.kind === 'feature' && node.data.featureKind === 'direct-edit')
      assertOffsetRimPolicy(node.data.operation, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'thread') {
      assertThreadSchema(document.schemaVersion);
      assertThreadContentSchema(node.data, document.schemaVersion);
    }
    if (
      node.kind === 'feature' &&
      node.data.featureKind === 'loft' &&
      (node.data.connections !== undefined || node.data.guides !== undefined)
    )
      assertMinimumProjectSchema(
        document.schemaVersion,
        133,
        'Loft connections and guides'
      );
    if (node.kind === 'feature' && node.data.featureKind === 'sweep')
      assertSweepContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'fillet')
      assertFilletContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'imported-step')
      assertImportedStepContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'imported-mesh')
      assertImportedMeshContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'custom-feature')
      assertCustomFeatureSchema(document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'pattern')
      assertPatternContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'transform') {
      assertTransformStampsSchema(node.data, document.schemaVersion);
      assertReferenceAlignSchema(node.data, document.schemaVersion);
    }
    if (node.kind === 'feature' && node.data.featureKind === 'extrude')
      assertExtrudeStartPlaneSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'split') {
      assertSplitToolsSchema(node.data, document.schemaVersion);
      // M11 (v170): the stored pieces name the feature's own two bodies
      // first, once each, in side order.
      const problem =
        splitPiecesProblem(node.data) ??
        (node.data.pieces && node.data.pieces[0]?.bodyId !== node.bodyId
          ? "A Split's first piece must be its own body."
          : null);
      if (problem) throw new Error(problem);
    }
    if (node.kind === 'feature' && node.data.featureKind === 'hole')
      assertHoleContentSchema(node.data, document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'gear') {
      assertGearContentSchema(node.data, document.schemaVersion);
      assertGearTeethSpanSchema(
        node.data,
        document.schemaVersion,
        node.data.targetBodyId !== undefined
      );
    }
    if (node.kind === 'feature' && node.data.featureKind === 'sheet-metal')
      assertSheetMetalSchema(document.schemaVersion);
    if (node.kind === 'feature' && hasDatumPointCsysContent(node.data))
      assertDatumPointCsysSchema(document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'rib')
      assertRibSchema(document.schemaVersion);
    if (
      node.kind === 'feature' &&
      hasDatumReferenceConstructorContent(node.data)
    )
      assertDatumReferenceConstructorSchema(document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'wrap')
      assertWrapSchema(document.schemaVersion);
    if (node.kind === 'feature' && node.data.featureKind === 'standard-part')
      assertStandardPartSchema(document.schemaVersion, node.data);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.composites) &&
      node.composites.some(
        (composite) => record(composite) && composite.compositeKind === 'slot'
      )
    )
      assertSlotSchema(document.schemaVersion);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.constraints) &&
      node.constraints.some(
        (constraint) =>
          record(constraint) && isCurvedTangent(constraint.data, document.nodes)
      )
    )
      assertCurvedTangentSchema(document.schemaVersion);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.constraints) &&
      node.constraints.some(
        (constraint) => record(constraint) && isEntityLock(constraint.data)
      )
    )
      assertEntityLockSchema(document.schemaVersion);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.constraints) &&
      node.constraints.some(
        (constraint) => record(constraint) && isPatternRelation(constraint.data)
      )
    )
      assertPatternRelationSchema(document.schemaVersion);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.constraints) &&
      node.constraints.some(
        (constraint) => record(constraint) && isOffsetDimension(constraint.data)
      )
    )
      assertOffsetDimensionSchema(document.schemaVersion);
    if (
      node.kind === 'sketch' &&
      Array.isArray(node.constraints) &&
      node.constraints.some(
        (constraint) =>
          record(constraint) &&
          isArcTangencyOrDiameter(constraint.data, document.nodes)
      )
    )
      assertArcTangencyDiameterSchema(document.schemaVersion);
  }
  assertDocumentContentCommandSchema(document);
}
