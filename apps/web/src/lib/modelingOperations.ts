import {
  coerceParamValue,
  type DraftInput,
  type FeatureUpdateInput,
  type HelicalSweepInput,
  type HoleInput,
  type LoftInput,
  type MirrorInput,
  type ShellInput,
  type SolidOffsetInput,
  type SplitInput,
  type SweepInput,
  type ThickenInput
} from '@openzcad/document-core';
import {
  MAX_HELICAL_SWEEP_TURNS,
  MAX_SPLIT_TOOLS,
  isDatumPlaneRef,
  type ModelingPlaneReference,
  type BodyId,
  type DerivedBodyRepresentation,
  type BodyTopology,
  type FaceTopologyReferenceV5,
  type FeatureId,
  type FeatureKind,
  type FeatureNode,
  type HolePoints,
  type HoleStandard,
  type HoleTapped,
  type ParamValue,
  type SketchPathReference,
  type SketchSectionReference
} from '@openzcad/shared';
import {
  geometryTolerance,
  resolveBoundaryProfileReference
} from '@openzcad/geometry';
import {
  boundaryRegionContainsPoint,
  type BoundaryRegionGeometry
} from './profileProvenance';
import { evalParamValue, previewExpression } from './model';
import type { FaceNamer } from './faceProducerName';
import { knownSplitSides } from './splitPieces';
import { faceLabel, faceNameRank, ownedTopologyName } from './topologyLabels';

export type ModelingOperationKind =
  | 'mirror'
  | 'split'
  | 'hole'
  | 'shell'
  | 'solid-offset'
  | 'loft'
  | 'sweep'
  | 'helical-sweep'
  | 'draft'
  | 'thicken';

export type ExactPreflightState =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'ready' }
  | { status: 'refused'; reason: string };

export type ExactPreflightResult =
  { status: 'ready' } | { status: 'refused'; reason: string };

export interface ModelingProfileOption {
  id: string;
  label: string;
  section: SketchSectionReference;
  /** Live loops provide the containment witness for duplicate provenance. */
  region?: BoundaryRegionGeometry;
}

export interface ModelingPathOption {
  id: string;
  label: string;
  path: SketchPathReference;
}

export interface MirrorFormState {
  name: string;
  targetBodyId: BodyId | '';
  origin: { x: string; y: string; z: string };
  normal: { x: string; y: string; z: string };
  /**
   * The datum plane the feature cuts or mirrors across, when it has one. The
   * id survives a reopen untouched; the numeric fields are not consulted.
   */
  datumFeatureId?: FeatureId;
  /** Split only (M11): leave the input body live beside the halves. */
  keepOriginal?: boolean;
  /**
   * Split only (M11, schema v170): further tools after this plane, in
   * order, each a plane like this one's fields.
   */
  tools?: PlaneFormFields[];
}

/** A Split or Mirror plane's fields: typed numbers, or a datum by id. */
export interface PlaneFormFields {
  origin: { x: string; y: string; z: string };
  normal: { x: string; y: string; z: string };
  datumFeatureId?: FeatureId;
}

/** The form fields of a stored plane. */
function planeFormFields(plane: ModelingPlaneReference): PlaneFormFields {
  return isDatumPlaneRef(plane)
    ? {
        origin: { x: '0', y: '0', z: '0' },
        normal: { x: '0', y: '0', z: '1' },
        datumFeatureId: plane.datumFeatureId
      }
    : { origin: vectorText(plane.origin), normal: vectorText(plane.normal) };
}

/** The stored plane of a form's fields. */
function formPlane(fields: PlaneFormFields): ModelingPlaneReference {
  return fields.datumFeatureId
    ? { type: 'datum', datumFeatureId: fields.datumFeatureId }
    : {
        origin: {
          x: coerceParamValue(fields.origin.x),
          y: coerceParamValue(fields.origin.y),
          z: coerceParamValue(fields.origin.z)
        },
        normal: {
          x: coerceParamValue(fields.normal.x),
          y: coerceParamValue(fields.normal.y),
          z: coerceParamValue(fields.normal.z)
        }
      };
}

export interface ShellFormState {
  name: string;
  targetBodyId: BodyId | '';
  thickness: string;
  openingFaceHashes: number[];
  /** Each opening's saved reference, beside its hash; see {@link requireFaces}. */
  openingFaceReferences?: (FaceTopologyReferenceV5 | null)[];
}

export interface SolidOffsetFormState {
  name: string;
  targetBodyId: BodyId | '';
  distance: string;
}

/** A vector the user types as three expressions. */
export interface VectorFormState {
  x: string;
  y: string;
  z: string;
}

export interface LoftFormState {
  name: string;
  sectionIds: string[];
  mode: 'ruled' | 'smooth';
  /** Null is the flat cap the loft has without an apex point. */
  endPoint: VectorFormState | null;
}

export interface SweepFormState {
  name: string;
  profileId: string;
  pathId: string;
  mode: 'standard' | 'smooth';
  /** Empty is the rotation-minimizing frame, with no rail to track. */
  guideId: string;
  /**
   * Carried from the sweep being edited, so the card keeps how it was built
   * (see the sweep `FeatureData`); absent is the legacy sampled sweep.
   */
  construction?: 'in-place';
}

export interface HelicalSweepFormState {
  name: string;
  profileId: string;
  axisOrigin: { x: string; y: string; z: string };
  axisDirection: { x: string; y: string; z: string };
  radius: string;
  pitch: string;
  turns: string;
  /**
   * Carried from the helix being edited, so the card keeps how it was built
   * (see the helical-sweep `FeatureData`); absent is the faceted helix.
   */
  construction?: 'in-place';
}

export interface DraftFormState {
  name: string;
  targetBodyId: BodyId | '';
  faceHashes: number[];
  /** Each face's saved reference, beside its hash; see {@link requireFaces}. */
  faceReferences?: (FaceTopologyReferenceV5 | null)[];
  pullDirection: { x: string; y: string; z: string };
  neutralPoint: { x: string; y: string; z: string };
  angleDeg: string;
}

export interface HoleFormState {
  name: string;
  targetBodyId: BodyId | '';
  /** The planar entry face; null until picked. */
  faceHash: number | null;
  /** Its saved reference; see {@link requireFaces}. */
  faceReference?: FaceTopologyReferenceV5;
  style: 'simple' | 'counterbore' | 'countersink';
  diameter: string;
  depthMode: 'blind' | 'through';
  depth: string;
  counterboreDiameter: string;
  counterboreDepth: string;
  countersinkDiameter: string;
  countersinkAngleDeg: string;
  /** Axis position in the face frame; (0, 0) is the face centre. */
  position: { u: string; v: string };
  /**
   * M01 (schema v64): drill at these sketch points instead; `position` is
   * then stored but not read.
   */
  points?: HolePoints;
  /** M01 (schema v65): the standard size whose table gives the diameter. */
  standard?: HoleStandard;
  /** M01 (schema v66): tapped with the standard's thread. */
  tapped?: HoleTapped;
}

export interface ThickenFormState {
  name: string;
  targetBodyId: BodyId | '';
  faceHash: number | null;
  /** Its saved reference; see {@link requireFaces}. */
  faceReference?: FaceTopologyReferenceV5;
  thickness: string;
}

export type ModelingOperationFormState =
  | { operation: 'mirror'; value: MirrorFormState }
  /** A split's plane form is shape-identical to mirror's. */
  | { operation: 'split'; value: MirrorFormState }
  | { operation: 'hole'; value: HoleFormState }
  | { operation: 'shell'; value: ShellFormState }
  | { operation: 'solid-offset'; value: SolidOffsetFormState }
  | { operation: 'loft'; value: LoftFormState }
  | { operation: 'sweep'; value: SweepFormState }
  | { operation: 'helical-sweep'; value: HelicalSweepFormState }
  | { operation: 'draft'; value: DraftFormState }
  | { operation: 'thicken'; value: ThickenFormState };

export type ModelingOperationSubmission =
  | { operation: 'mirror'; input: MirrorInput }
  | { operation: 'split'; input: SplitInput }
  | { operation: 'hole'; input: HoleInput }
  | { operation: 'shell'; input: ShellInput }
  | { operation: 'solid-offset'; input: SolidOffsetInput }
  | { operation: 'loft'; input: LoftInput }
  | { operation: 'sweep'; input: SweepInput }
  | { operation: 'helical-sweep'; input: HelicalSweepInput }
  | { operation: 'draft'; input: DraftInput }
  | { operation: 'thicken'; input: ThickenInput };

/** The feature kinds whose creation form can reopen an existing feature. */
export type EditableModelingKind = ModelingOperationKind;

const EDITABLE_MODELING_KINDS: readonly FeatureKind[] = [
  'hole',
  'mirror',
  'split',
  'shell',
  'solid-offset',
  'draft',
  'thicken',
  'loft',
  'sweep',
  'helical-sweep'
];

export function modelingFeatureIsEditable(
  kind: FeatureKind
): kind is EditableModelingKind {
  return EDITABLE_MODELING_KINDS.includes(kind);
}

export type EditableModelingFeatureData = Extract<
  FeatureNode['data'],
  { featureKind: EditableModelingKind }
>;

const text = (value: ParamValue | undefined, fallback: string): string =>
  value === undefined ? fallback : String(value);

const vectorText = (value: {
  x: ParamValue;
  y: ParamValue;
  z: ParamValue;
}): { x: string; y: string; z: string } => ({
  x: String(value.x),
  y: String(value.y),
  z: String(value.z)
});

const vectorParam = (value: {
  x: string;
  y: string;
  z: string;
}): { x: ParamValue; y: ParamValue; z: ParamValue } => ({
  x: coerceParamValue(value.x),
  y: coerceParamValue(value.y),
  z: coerceParamValue(value.z)
});

function sameEntitySet(a: readonly string[], b: readonly string[]): boolean {
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return (
    sortedA.length === sortedB.length &&
    sortedA.every((id, index) => id === sortedB[index])
  );
}

function resolveProfileOption(
  section: SketchSectionReference,
  options: readonly ModelingProfileOption[]
): ModelingProfileOption {
  const reference = section.profile;
  if (reference.all === true) {
    throw new Error(
      'Entity-wide profiles cannot be edited as a single section.'
    );
  }
  const candidates = options.filter(
    (option) =>
      option.section.sketchId === section.sketchId &&
      option.section.profile.all !== true
  );
  if (reference.sourceBoundaryLoops !== undefined) {
    const boundaryCandidates = candidates.map((option) => ({
      option,
      area:
        option.section.profile.all === true
          ? NaN
          : option.section.profile.sourceArea,
      sourceBoundaryLoops:
        option.section.profile.all === true
          ? undefined
          : option.section.profile.sourceBoundaryLoops
    }));
    return resolveBoundaryProfileReference(
      {
        ...reference,
        sourceBoundaryLoops: reference.sourceBoundaryLoops
      },
      boundaryCandidates,
      geometryTolerance(Math.sqrt(reference.sourceArea)),
      ({ option }, point) =>
        option.region
          ? boundaryRegionContainsPoint(option.region, point)
          : false
    ).option;
  }
  // A present but ambiguous identity must never fall through to another tier.
  const identities = candidates.filter(
    ({ section: { profile } }) =>
      profile.all !== true &&
      (reference.profileId
        ? profile.profileId === reference.profileId
        : profile.regionFingerprint === reference.regionFingerprint &&
          profile.sourceArea === reference.sourceArea &&
          profile.samplePoint.x === reference.samplePoint.x &&
          profile.samplePoint.y === reference.samplePoint.y &&
          (!reference.sourceEntityIds?.length ||
            sameEntitySet(
              reference.sourceEntityIds,
              profile.sourceEntityIds ?? []
            )))
  );
  if (identities.length === 1) return identities[0]!;
  if (identities.length === 0 && reference.sourceEntityIds?.length) {
    // Coordinates and profile ids change when a sketch dimension changes.
    // Only a unique authored entity set can recover that selection here;
    // never guess by nearest point, area, or the first dropdown option.
    const entities = candidates.filter(({ section: { profile } }) =>
      sameEntitySet(reference.sourceEntityIds!, profile.sourceEntityIds ?? [])
    );
    if (entities.length === 1) return entities[0]!;
  }
  throw new Error(
    'Saved profile no longer resolves uniquely in its sketch. Repair the sketch before editing this feature.'
  );
}

function resolvePathOption(
  path: SketchPathReference,
  options: readonly ModelingPathOption[]
): ModelingPathOption {
  const matches = options.filter(
    (option) =>
      option.path.sketchId === path.sketchId &&
      path.entityIds.length > 0 &&
      new Set(path.entityIds).size === path.entityIds.length &&
      path.entityIds.every(
        (id) =>
          option.path.entityIds.filter((candidate) => candidate === id)
            .length === 1
      )
  );
  if (matches.length !== 1)
    throw new Error(
      'Saved path entities no longer resolve uniquely in their sketch. Repair the path before editing this feature.'
    );
  return matches[0]!;
}

/** Bind the form to live identities while retaining the authored references.
 * A sweep may use only a subset of a sketch, in a different order. Keeping
 * that path in its selected option prevents a no-op edit from widening it.
 */
export function modelingFeatureEditReferences(
  data: EditableModelingFeatureData,
  profiles: readonly ModelingProfileOption[],
  paths: readonly ModelingPathOption[]
): { profiles: ModelingProfileOption[]; paths: ModelingPathOption[] } {
  const sections =
    data.featureKind === 'loft'
      ? data.sections
      : data.featureKind === 'sweep' || data.featureKind === 'helical-sweep'
        ? [data.profile]
        : [];
  const savedSections = new Map<string, SketchSectionReference>();
  for (const section of sections) {
    const option = resolveProfileOption(section, profiles);
    if (savedSections.has(option.id))
      throw new Error(
        'Saved loft sections resolve to the same profile. Repair the sections before editing.'
      );
    savedSections.set(option.id, section);
  }
  const savedPaths = new Map<string, SketchPathReference>();
  if (data.featureKind === 'sweep') {
    savedPaths.set(resolvePathOption(data.path, paths).id, data.path);
    if (data.guide) {
      const guide = resolvePathOption(data.guide, paths);
      if (savedPaths.has(guide.id)) {
        throw new Error(
          'The saved guide rail resolves to the same path as the sweep. Repair the feature before editing.'
        );
      }
      savedPaths.set(guide.id, data.guide);
    }
  }
  return {
    profiles: profiles.map((option) => ({
      ...option,
      section: savedSections.get(option.id) ?? option.section
    })),
    paths: paths.map((option) => {
      const saved = savedPaths.get(option.id);
      return saved ? { ...option, path: saved } : option;
    })
  };
}

/**
 * Editing a modeling feature reuses its creation form. The stored data is
 * lifted back into the form's string fields here (expressions as written);
 * the reverse trip happens through the same submission the creation path
 * builds, then {@link modelingFeatureUpdate} turns it into an
 * `updateFeature` patch. Profile selections must resolve uniquely against
 * the current sketch options before the form opens.
 */
export function modelingFormStateFromFeature(
  name: string,
  data: EditableModelingFeatureData,
  profiles: readonly ModelingProfileOption[] = [],
  paths: readonly ModelingPathOption[] = []
): ModelingOperationFormState {
  switch (data.featureKind) {
    case 'loft':
      return {
        operation: 'loft',
        value: {
          name,
          sectionIds: data.sections.map(
            (section) => resolveProfileOption(section, profiles).id
          ),
          mode: data.mode,
          endPoint:
            data.endPoint === undefined ? null : vectorText(data.endPoint)
        }
      };
    case 'sweep':
      return {
        operation: 'sweep',
        value: {
          name,
          profileId: resolveProfileOption(data.profile, profiles).id,
          pathId: resolvePathOption(data.path, paths).id,
          mode: data.mode,
          guideId:
            data.guide === undefined
              ? ''
              : resolvePathOption(data.guide, paths).id,
          ...(data.construction === undefined
            ? {}
            : { construction: data.construction })
        }
      };
    case 'helical-sweep':
      return {
        operation: 'helical-sweep',
        value: {
          name,
          profileId: resolveProfileOption(data.profile, profiles).id,
          axisOrigin: vectorText(data.axisOrigin),
          axisDirection: vectorText(data.axisDirection),
          radius: String(data.radius),
          pitch: String(data.pitch),
          turns: String(data.turns),
          ...(data.construction === undefined
            ? {}
            : { construction: data.construction })
        }
      };
    case 'hole':
      return {
        operation: 'hole',
        value: {
          name,
          targetBodyId: data.targetBodyId,
          faceHash: data.faceHash,
          style: data.style,
          diameter: text(data.diameter, '6'),
          depthMode: data.depthMode,
          depth: text(data.depth, '10'),
          counterboreDiameter: text(data.counterboreDiameter, '11'),
          counterboreDepth: text(data.counterboreDepth, '3'),
          countersinkDiameter: text(data.countersinkDiameter, '12'),
          countersinkAngleDeg: text(data.countersinkAngleDeg, '90'),
          position: {
            u: text(data.position.u, '0'),
            v: text(data.position.v, '0')
          },
          ...(data.points
            ? {
                points: {
                  sketchId: data.points.sketchId,
                  pointIds: [...data.points.pointIds]
                }
              }
            : {}),
          ...(data.standard ? { standard: { ...data.standard } } : {}),
          ...(data.tapped ? { tapped: { ...data.tapped } } : {})
        }
      };
    case 'mirror':
    case 'split':
      return {
        operation: data.featureKind,
        value: {
          name,
          targetBodyId: data.targetBodyId,
          ...(isDatumPlaneRef(data.plane)
            ? {
                origin: { x: '0', y: '0', z: '0' },
                normal: { x: '0', y: '0', z: '1' },
                datumFeatureId: data.plane.datumFeatureId
              }
            : {
                origin: vectorText(data.plane.origin),
                normal: vectorText(data.plane.normal)
              }),
          ...(data.featureKind === 'split' && data.keepOriginal === true
            ? { keepOriginal: true }
            : {}),
          ...(data.featureKind === 'split' && data.tools
            ? { tools: data.tools.map(planeFormFields) }
            : {})
        }
      };
    case 'shell':
      return {
        operation: 'shell',
        value: {
          name,
          targetBodyId: data.targetBodyId,
          thickness: text(data.thickness, '2'),
          openingFaceHashes: [...data.openingFaceHashes]
        }
      };
    case 'solid-offset':
      return {
        operation: 'solid-offset',
        value: {
          name,
          targetBodyId: data.targetBodyId,
          distance: text(data.distance, '1')
        }
      };
    case 'draft':
      return {
        operation: 'draft',
        value: {
          name,
          targetBodyId: data.targetBodyId,
          faceHashes: [...data.faceHashes],
          pullDirection: vectorText(data.pullDirection),
          neutralPoint: vectorText(data.neutralPoint),
          angleDeg: text(data.angleDeg, '3')
        }
      };
    case 'thicken':
      return {
        operation: 'thicken',
        value: {
          name,
          targetBodyId: data.targetBodyId,
          faceHash: data.faceHash,
          thickness: text(data.thickness, '2')
        }
      };
  }
}

/**
 * The `clearData` that drops a saved face reference the submission does not
 * send. A patch skips absent keys, so without it the saved reference stayed
 * beside the new pick: a set with one reference too few was refused (#3245),
 * and replay bound a click whose hash a saved reference carried to that
 * reference's lineage, another face (#3264). Named only when the saved
 * feature holds one (or is not given), so an edit of a feature that never
 * had a reference writes nothing new.
 */
function unreferenced(
  parameters: Record<string, unknown>,
  key: string | undefined,
  saved: object | undefined
): { clearData?: string[] } {
  return key && parameters[key] === undefined && (!saved || key in saved)
    ? { clearData: [key] }
    : {};
}

/**
 * The `updateFeature` payload for a submission made while editing. The
 * data keys are exactly what each creation command stores (the builders
 * spread the input minus name and ids), so a round trip through the form
 * leaves an untouched feature unchanged. `positionAnchor` is left out of a
 * hole: it is not a patchable key, and re-anchoring would move the hole.
 * `saved` is the feature's data as it stands, which says whether there is a
 * face reference to clear.
 */
export function modelingFeatureUpdate(
  featureId: FeatureId,
  submission: ModelingOperationSubmission,
  saved?: object
): FeatureUpdateInput | null {
  switch (submission.operation) {
    case 'loft': {
      const { name, sections, mode, endPoint } = submission.input;
      // An apex the user removed has to leave the feature, not linger: a
      // patch skips undefined values, so absence is named in `clearData`.
      return {
        featureId,
        name,
        data: {
          featureKind: 'loft',
          sections,
          mode,
          ...(endPoint === undefined ? {} : { endPoint })
        },
        ...(endPoint === undefined ? { clearData: ['endPoint'] } : {})
      };
    }
    case 'sweep': {
      const { name, profile, path, mode, guide, construction } =
        submission.input;
      return {
        featureId,
        name,
        data: {
          featureKind: 'sweep',
          profile,
          path,
          mode,
          ...(guide === undefined ? {} : { guide }),
          // Kept as built: an edit never changes how the sweep is made. An
          // edited sampled sweep chains its path from the profile's end
          // (#2841).
          ...(construction === undefined
            ? { pathOrder: 'chained' as const }
            : { construction })
        },
        ...(guide === undefined ? { clearData: ['guide'] } : {})
      };
    }
    case 'helical-sweep': {
      const {
        name,
        profile,
        axisOrigin,
        axisDirection,
        radius,
        pitch,
        turns,
        construction
      } = submission.input;
      return {
        featureId,
        name,
        data: {
          featureKind: 'helical-sweep',
          profile,
          axisOrigin,
          axisDirection,
          radius,
          pitch,
          turns,
          // Kept as built: an edit never changes how the helix is made.
          ...(construction === undefined ? {} : { construction })
        }
      };
    }

    case 'hole': {
      const {
        name,
        ids: _ids,
        positionAnchor: _anchor,
        ...parameters
      } = submission.input;
      return {
        featureId,
        name,
        data: { featureKind: 'hole', ...parameters },
        ...unreferenced(parameters, 'faceReference', saved)
      };
    }
    case 'split': {
      const {
        name,
        ids: _ids,
        keepOriginal,
        tools,
        pieceSides: _sides,
        ...parameters
      } = submission.input;
      // M11 (v170): with tools, the caller adds the pieces (their bodies
      // are the feature's, which this patch cannot see), and clears both
      // when a Split by several tools is cut back to one plane.
      return {
        featureId,
        name,
        data: {
          featureKind: 'split',
          ...parameters,
          ...(keepOriginal === true ? { keepOriginal } : {}),
          ...(tools ? { tools } : {})
        },
        // Consuming the original is the absent field, never `false`.
        ...(keepOriginal === true ? {} : { clearData: ['keepOriginal'] })
      };
    }
    case 'mirror':
    case 'shell':
    case 'solid-offset':
    case 'draft':
    case 'thicken': {
      const { name, ids: _ids, ...parameters } = submission.input;
      return {
        featureId,
        name,
        data: { featureKind: submission.operation, ...parameters },
        ...unreferenced(
          parameters,
          submission.operation === 'shell'
            ? 'openingFaceReferences'
            : submission.operation === 'draft'
              ? 'faceReferences'
              : submission.operation === 'thicken'
                ? 'faceReference'
                : undefined,
          saved
        )
      };
    }
    default:
      return null;
  }
}

export interface ModelingFaceOption {
  hash: number;
  topologyId: string;
  /**
   * The face's owner and the viewport's name for it, "Box 2 · Top face":
   * the owner is the feature that made the face when its lineage says,
   * otherwise the body, as the viewport tag names it.
   */
  label: string;
  /** The carrier, lineage and fingerprint, for a tooltip. */
  detail?: string;
  surfaceType?: string;
  reference?: FaceTopologyReferenceV5;
  /**
   * Whether the face reports an area centroid, which is what a hole drilled
   * into it is positioned from. The point itself is deliberately not carried:
   * the rebuild re-derives it from the resolved face, and a stored world
   * position would go stale the moment an upstream feature moved the body.
   */
  hasCentroid?: boolean;
  /**
   * Whether the face reports its outer boundary loop's own centroid, which
   * a new hole is positioned from (M01, schema v150) because other holes in
   * the face never move it.
   */
  hasOuterCentroid?: boolean;
  /**
   * Outward normal of a planar face, which fixes the frame a hole's U and V
   * run in — the form names the world axis each field moves along.
   */
  normal?: { x: number; y: number; z: number };
}

export interface ModelingOperationCapability {
  exactState: 'ready' | 'pending' | 'failed';
  exactFailureReason?: string;
  hasTargetBody: boolean;
  openingFaceCount?: number;
  profileCount?: number;
  pathCount?: number;
}

function titleCase(value: string): string {
  return value.length === 0
    ? 'Unknown'
    : `${value[0]!.toUpperCase()}${value.slice(1)}`;
}

function readableLineageName(value: string): string | null {
  if (value.startsWith('import.step.')) return null;
  return value
    .replace(/^(?:primitive|sweep)\./, '')
    .split('.')
    .map((part) => part.replaceAll('-', ' '))
    .join(' · ');
}

export function topologyFaceLabel(
  face: BodyTopology['faces'][number],
  index: number
): string {
  const carrier = face.geometry?.surfaceType
    ? `${titleCase(face.geometry.surfaceType)} face`
    : 'Face';
  const lineageName = face.reference?.lineageName;
  const identity =
    (lineageName ? readableLineageName(lineageName) : null) ?? `${index + 1}`;
  const hash = (face.hash >>> 0).toString(16).padStart(8, '0');
  return `${carrier} ${identity} · #${hash}`;
}

/** Highest first, then front-most (lowest Y), then left-most (lowest X). */
function compareFacePlaces(
  a: BodyTopology['faces'][number],
  b: BodyTopology['faces'][number]
): number {
  const place = (face: BodyTopology['faces'][number]) =>
    face.geometry?.centroid ?? face.geometry?.center;
  const pa = place(a);
  const pb = place(b);
  if (!pa || !pb) return 0;
  const tolerance = 1e-6;
  const delta = (x: number, y: number) =>
    Math.abs(x - y) <= tolerance ? 0 : x - y;
  return delta(pb.z, pa.z) || delta(pa.y, pb.y) || delta(pa.x, pb.x);
}

/**
 * The faces a form can pick from, named the way the viewport names them.
 *
 * The list used to read "Plane face modifier · box · face · z max · #f5741e9d"
 * while the hover label on the same face said "Top face" — the one name the
 * user could match up was the one the list did not show. With a body to
 * resolve against, the viewport's name leads and the lineage moves to the
 * tooltip; two faces that share a name get an ordinal so they stay apart.
 */
export function modelingFaceOptions(
  topology: BodyTopology | undefined,
  body?: DerivedBodyRepresentation,
  nameFaces?: FaceNamer
): ModelingFaceOption[] {
  const topologyFaces = topology?.faces ?? [];
  // With a namer, a face named by lineage reads "Box 2 · Top face": on a
  // union of two boxes, "Top face (1)" and "(2)" said nothing about which box
  // each was. A face the lineage cannot place — one a union merged from both
  // boxes — is owned by the body, exactly as the viewport tag names it, so
  // one list never mixes "Box 2 · Top face" with a bare "Bottom face". The
  // namer is passed in rather than imported so it stays out of the entry
  // chunk.
  const produced =
    body && nameFaces
      ? nameFaces(body, topologyFaces)
      : topologyFaces.map(() => null);
  const roles = body
    ? topologyFaces.map(
        (face, index) =>
          produced[index]?.role ?? faceLabel(body, face.hash, face.topologyId)
      )
    : null;
  const names =
    body && roles
      ? topologyFaces.map((_, index) => {
          const owner = produced[index]?.owner ?? body.name;
          return owner
            ? ownedTopologyName(owner, roles[index]!)
            : roles[index]!;
        })
      : null;
  // The kernel's face order is not stable across rebuilds, and the list (and
  // the "(1)", "(2)" that tell same-named faces apart) used to follow it:
  // "Top face" moved from second to sixth between two holes, and "Top face
  // (1)" became "(2)". With names to go by, the list is in a fixed order —
  // faces grouped by the feature that made them, in history order, then the
  // box directions first, then the rest by name — and same-named faces are
  // numbered by where they sit (highest, then front-most, then left-most).
  const order = topologyFaces.map((face, index) => ({ face, index }));
  if (names) {
    const group = (index: number) =>
      produced[index]?.featureIndex ?? Number.POSITIVE_INFINITY;
    const rank = (index: number) =>
      produced[index]?.roleRank ?? faceNameRank(roles![index]!);
    order.sort((a, b) => {
      const groupA = group(a.index);
      const groupB = group(b.index);
      if (groupA !== groupB) return groupA < groupB ? -1 : 1;
      const byName =
        rank(a.index) - rank(b.index) ||
        names[a.index]!.localeCompare(names[b.index]!);
      return byName !== 0 ? byName : compareFacePlaces(a.face, b.face);
    });
  }
  const counts = new Map<string, number>();
  for (const name of names ?? []) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return order.map(({ face, index }) => {
    const detail = topologyFaceLabel(face, index);
    let label = detail;
    if (names) {
      const name = names[index]!;
      if ((counts.get(name) ?? 0) > 1) {
        const ordinal = (seen.get(name) ?? 0) + 1;
        seen.set(name, ordinal);
        label = `${name} (${ordinal})`;
      } else {
        label = name;
      }
    }
    return {
      hash: face.hash,
      topologyId: face.topologyId,
      label,
      ...(names ? { detail } : {}),
      surfaceType: face.geometry?.surfaceType,
      reference: face.reference,
      hasCentroid: face.geometry?.centroid !== undefined,
      hasOuterCentroid: face.geometry?.outerCentroid !== undefined,
      ...(face.geometry?.normal ? { normal: face.geometry.normal } : {})
    };
  });
}

export function modelingOperationDisabledReason(
  operation: ModelingOperationKind,
  capability: ModelingOperationCapability
): string | null {
  const profileOperation =
    operation === 'loft' ||
    operation === 'sweep' ||
    operation === 'helical-sweep';
  if (profileOperation) {
    if (operation === 'loft' && (capability.profileCount ?? 0) < 2) {
      return 'Create at least two closed sketch profiles';
    }
    if ((capability.profileCount ?? 0) < 1) {
      return 'Create a closed sketch profile';
    }
    if (operation === 'sweep' && (capability.pathCount ?? 0) < 1) {
      return 'Create a line or arc path sketch';
    }
    return null;
  }
  if (capability.exactState === 'pending') {
    return 'Waiting for exact geometry';
  }
  if (capability.exactState === 'failed') {
    return capability.exactFailureReason ?? 'Exact geometry is unavailable';
  }
  if (!capability.hasTargetBody) {
    return 'Select a live solid body';
  }
  if (operation === 'shell' && (capability.openingFaceCount ?? 0) === 0) {
    return 'Select at least one opening face';
  }
  if (operation === 'hole' && (capability.openingFaceCount ?? 0) === 0) {
    return 'The target body has no planar face to drill';
  }
  return null;
}

function allExpressionsValid(
  scope: Record<string, number>,
  values: readonly string[]
): boolean {
  return values.every((value) => previewExpression(value, scope).ok);
}

function resolvedExpression(
  scope: Record<string, number>,
  value: string
): number | null {
  return evalParamValue(coerceParamValue(value), scope);
}

function positiveExpression(
  scope: Record<string, number>,
  value: string
): boolean {
  const resolved = resolvedExpression(scope, value);
  return resolved !== null && resolved > 0;
}

function nonZeroExpression(
  scope: Record<string, number>,
  value: string
): boolean {
  const resolved = resolvedExpression(scope, value);
  return resolved !== null && resolved !== 0;
}

function nonZeroVector(
  scope: Record<string, number>,
  value: { x: string; y: string; z: string }
): boolean {
  const resolved = Object.values(value).map((component) =>
    resolvedExpression(scope, component)
  );
  return (
    resolved.every((component) => component !== null) &&
    Math.hypot(...resolved) > 1e-12
  );
}

/**
 * Why the form cannot be checked yet. `missing` means the user has not
 * chosen something (a body, a face, a profile) and reads as a next step;
 * `invalid` means a value they typed does not resolve and reads as an error.
 */
export interface ModelingFormValidation {
  kind: 'missing' | 'invalid';
  reason: string;
}

const MISSING_INPUT_PATTERN = /^(Select|Choose|Click|Name is required)/;

export function modelingFormValidation(
  state: ModelingOperationFormState,
  scope: Record<string, number>
): ModelingFormValidation | null {
  const reason = modelingFormValidationReason(state, scope);
  if (reason === null) return null;
  return {
    kind: MISSING_INPUT_PATTERN.test(reason) ? 'missing' : 'invalid',
    reason
  };
}

export function modelingFormValidationReason(
  state: ModelingOperationFormState,
  scope: Record<string, number>
): string | null {
  if (state.value.name.trim().length === 0) return 'Name is required.';
  switch (state.operation) {
    case 'loft': {
      if (
        state.value.sectionIds.length < 2 ||
        new Set(state.value.sectionIds).size !== state.value.sectionIds.length
      ) {
        return 'Choose at least two unique profile sections.';
      }
      const apex = state.value.endPoint;
      if (apex === null) return null;
      if (!allExpressionsValid(scope, [apex.x, apex.y, apex.z])) {
        return 'The loft apex point must be a valid expression.';
      }
      return state.value.mode === 'smooth'
        ? 'A loft apex point needs Ruled mode: smooth section surfaces do not close against an apex.'
        : null;
    }
    case 'sweep': {
      if (!state.value.profileId || !state.value.pathId) {
        return 'Choose a profile and a path.';
      }
      if (state.value.guideId === '') return null;
      if (state.value.construction === 'in-place') {
        return 'An exact sweep takes no guide rail: a rail turns the profile in a way no exact surface follows. Clear the guide rail.';
      }
      if (state.value.guideId === state.value.pathId) {
        return 'The guide rail must be a different path from the sweep path.';
      }
      return state.value.mode === 'smooth'
        ? 'A guide rail needs Standard surface mode: the guided sweep takes no surface-mode control.'
        : null;
    }
    case 'helical-sweep': {
      const expressions = [
        ...Object.values(state.value.axisOrigin),
        ...Object.values(state.value.axisDirection),
        state.value.radius,
        state.value.pitch,
        state.value.turns
      ];
      if (!state.value.profileId) return 'Choose a profile.';
      if (!allExpressionsValid(scope, expressions)) {
        return 'Helical sweep fields must be valid expressions.';
      }
      if (!nonZeroVector(scope, state.value.axisDirection)) {
        return 'Helical axis direction must be non-zero.';
      }
      return positiveExpression(scope, state.value.radius) &&
        nonZeroExpression(scope, state.value.pitch) &&
        positiveExpression(scope, state.value.turns) &&
        (resolvedExpression(scope, state.value.turns) ?? Infinity) <=
          MAX_HELICAL_SWEEP_TURNS
        ? null
        : `Radius and turns must be positive, turns must not exceed ${MAX_HELICAL_SWEEP_TURNS}, and pitch must be non-zero.`;
    }
    case 'mirror':
    case 'split': {
      const label = state.operation === 'mirror' ? 'Mirror' : 'Split';
      if (state.value.targetBodyId === '') return 'Select a target body.';
      const planes = [state.value, ...(state.value.tools ?? [])];
      if (planes.length > MAX_SPLIT_TOOLS) {
        return `Split takes at most ${MAX_SPLIT_TOOLS} tools.`;
      }
      for (const [index, plane] of planes.entries()) {
        if (plane.datumFeatureId) continue;
        const what = planes.length > 1 ? `${label} tool ${index + 1}` : label;
        const expressions = [
          ...Object.values(plane.origin),
          ...Object.values(plane.normal)
        ];
        if (!allExpressionsValid(scope, expressions)) {
          return `${what} plane fields must be valid expressions.`;
        }
        if (!nonZeroVector(scope, plane.normal)) {
          return `${what} plane normal must be non-zero.`;
        }
      }
      return null;
    }
    case 'shell':
      if (state.value.targetBodyId === '') return 'Select a target body.';
      if (!positiveExpression(scope, state.value.thickness)) {
        return 'Shell thickness must resolve to a positive value.';
      }
      if (state.value.openingFaceHashes.length === 0) {
        return 'Click the faces to open in the viewport, or select them in the list.';
      }
      return new Set(state.value.openingFaceHashes).size ===
        state.value.openingFaceHashes.length
        ? null
        : 'Opening faces must be unique.';
    case 'solid-offset':
      if (state.value.targetBodyId === '') return 'Select a target body.';
      return positiveExpression(scope, state.value.distance)
        ? null
        : 'Solid offset distance must resolve to a positive value.';
    case 'draft': {
      if (state.value.targetBodyId === '') return 'Select a target body.';
      if (state.value.faceHashes.length === 0) {
        return 'Click the flat faces to draft in the viewport, or select them in the list.';
      }
      const expressions = [
        ...Object.values(state.value.pullDirection),
        ...Object.values(state.value.neutralPoint),
        state.value.angleDeg
      ];
      if (!allExpressionsValid(scope, expressions)) {
        return 'Draft fields must be valid expressions.';
      }
      if (!nonZeroVector(scope, state.value.pullDirection)) {
        return 'Draft pull direction must be non-zero.';
      }
      return nonZeroExpression(scope, state.value.angleDeg)
        ? null
        : 'Draft angle must be non-zero.';
    }
    case 'hole': {
      if (state.value.targetBodyId === '') return 'Select a target body.';
      if (state.value.faceHash === null) {
        return 'Click a flat face in the viewport to drill, or select it in the list.';
      }
      const expressions = [
        state.value.diameter,
        // On sketch points (M01) the position is stored but not read.
        ...(state.value.points ? [] : Object.values(state.value.position)),
        ...(state.value.depthMode === 'blind' ? [state.value.depth] : []),
        ...(state.value.style === 'counterbore'
          ? [state.value.counterboreDiameter, state.value.counterboreDepth]
          : []),
        ...(state.value.style === 'countersink'
          ? [state.value.countersinkDiameter, state.value.countersinkAngleDeg]
          : [])
      ];
      if (!allExpressionsValid(scope, expressions)) {
        return 'Hole fields must be valid expressions.';
      }
      const diameter = resolvedExpression(scope, state.value.diameter);
      if (diameter === null || diameter <= 0) {
        return 'Hole diameter must resolve to a positive value.';
      }
      if (
        state.value.depthMode === 'blind' &&
        !positiveExpression(scope, state.value.depth)
      ) {
        return 'Blind hole depth must resolve to a positive value.';
      }
      if (state.value.style === 'counterbore') {
        const counterbore = resolvedExpression(
          scope,
          state.value.counterboreDiameter
        );
        if (counterbore === null || counterbore <= diameter) {
          return 'Counterbore diameter must be larger than the hole diameter.';
        }
        if (!positiveExpression(scope, state.value.counterboreDepth)) {
          return 'Counterbore depth must resolve to a positive value.';
        }
      }
      if (state.value.style === 'countersink') {
        const countersink = resolvedExpression(
          scope,
          state.value.countersinkDiameter
        );
        if (countersink === null || countersink <= diameter) {
          return 'Countersink diameter must be larger than the hole diameter.';
        }
        const angle = resolvedExpression(
          scope,
          state.value.countersinkAngleDeg
        );
        if (angle === null || angle <= 0 || angle >= 180) {
          return 'Countersink angle must be strictly between 0 and 180 degrees.';
        }
      }
      return null;
    }
    case 'thicken':
      if (state.value.targetBodyId === '') return 'Select a target body.';
      if (state.value.faceHash === null) {
        return 'Click the face to thicken in the viewport, or select it in the list.';
      }
      return nonZeroExpression(scope, state.value.thickness)
        ? null
        : 'Thicken distance must be non-zero.';
  }
}

function requireProfile(
  id: string,
  profiles: readonly ModelingProfileOption[]
): SketchSectionReference {
  const matches = profiles.filter((candidate) => candidate.id === id);
  if (matches.length !== 1)
    throw new Error('Selected profile no longer resolves uniquely.');
  return matches[0]!.section;
}

function requirePath(
  id: string,
  paths: readonly ModelingPathOption[]
): SketchPathReference {
  const matches = paths.filter((candidate) => candidate.id === id);
  if (matches.length !== 1)
    throw new Error('Selected path no longer resolves uniquely.');
  return matches[0]!.path;
}

/**
 * The live face each picked hash names. A face an edit kept from the saved
 * feature carries its saved reference (`currentHash` its hash) and is bound
 * as the rebuild binds it, by lineage, so an upstream edit that renamed the
 * hash does not strand it (#2131, #2117); the pair is kept as saved. Only
 * one live face may answer, and no two picks may land on one face.
 */
function requireFaces(
  hashes: readonly number[],
  options: readonly ModelingFaceOption[],
  references?: readonly (FaceTopologyReferenceV5 | null | undefined)[]
): ModelingFaceOption[] {
  const taken = new Set<ModelingFaceOption>();
  return hashes.map((hash, index) => {
    const saved = references?.[index];
    const reference =
      saved?.kind === 'face' && saved.currentHash === hash ? saved : null;
    const byHash = options.filter((face) => face.hash === hash);
    const byLineage = reference
      ? options.filter(
          (face) =>
            face.reference?.producingFeatureId ===
              reference.producingFeatureId &&
            face.reference.lineageName === reference.lineageName
        )
      : [];
    // A saved pair resolves as replay resolves it: a lineage one face
    // carries wins (over a hash two faces share, a sphere's hemispheres), a
    // lineage two faces share refuses, and one that is gone falls back only
    // to an unnamed face. Anything else, a click's pick, is its hash alone.
    const face =
      byLineage.length > 1
        ? undefined
        : byLineage.length === 1
          ? byLineage[0]
          : byHash.length === 1 && !(reference && byHash[0]!.reference)
            ? byHash[0]
            : undefined;
    if (!face || taken.has(face)) {
      throw new Error(`Face hash ${hash} did not resolve uniquely.`);
    }
    taken.add(face);
    return reference ? { ...face, hash, reference } : face;
  });
}

/**
 * The references of a face set, one per face that has one, or none. Replay
 * binds each hash by the reference whose `currentHash` it is and any other
 * by the hash alone, so a named face keeps its lineage beside an unnamed one
 * (#3245), and an edit's set replaces the saved one whole: a saved reference
 * left beside a click would bind the clicked hash to its lineage (#3264).
 */
function setReferences(
  faces: readonly ModelingFaceOption[]
): FaceTopologyReferenceV5[] | undefined {
  const references = faces.flatMap((face) =>
    face.reference?.currentHash === face.hash ? [face.reference] : []
  );
  return references.length ? references : undefined;
}

export function buildModelingOperationSubmission(
  state: ModelingOperationFormState,
  faceOptions: readonly ModelingFaceOption[] = [],
  profileOptions: readonly ModelingProfileOption[] = [],
  pathOptions: readonly ModelingPathOption[] = []
): ModelingOperationSubmission {
  const name = state.value.name.trim();
  if (state.operation === 'loft') {
    return {
      operation: 'loft',
      input: {
        name,
        sections: state.value.sectionIds.map((id) =>
          requireProfile(id, profileOptions)
        ),
        mode: state.value.mode,
        ...(state.value.endPoint === null
          ? {}
          : { endPoint: vectorParam(state.value.endPoint) })
      }
    };
  }
  if (state.operation === 'sweep') {
    return {
      operation: 'sweep',
      input: {
        name,
        profile: requireProfile(state.value.profileId, profileOptions),
        path: requirePath(state.value.pathId, pathOptions),
        mode: state.value.mode,
        ...(state.value.guideId === ''
          ? {}
          : { guide: requirePath(state.value.guideId, pathOptions) }),
        // #2841: a sampled sweep chains its path from the profile's end.
        ...(state.value.construction === undefined
          ? { pathOrder: 'chained' as const }
          : { construction: state.value.construction })
      }
    };
  }
  if (state.operation === 'helical-sweep') {
    return {
      operation: 'helical-sweep',
      input: {
        name,
        profile: requireProfile(state.value.profileId, profileOptions),
        axisOrigin: {
          x: coerceParamValue(state.value.axisOrigin.x),
          y: coerceParamValue(state.value.axisOrigin.y),
          z: coerceParamValue(state.value.axisOrigin.z)
        },
        axisDirection: {
          x: coerceParamValue(state.value.axisDirection.x),
          y: coerceParamValue(state.value.axisDirection.y),
          z: coerceParamValue(state.value.axisDirection.z)
        },
        radius: coerceParamValue(state.value.radius),
        pitch: coerceParamValue(state.value.pitch),
        turns: coerceParamValue(state.value.turns),
        ...(state.value.construction === undefined
          ? {}
          : { construction: state.value.construction })
      }
    };
  }
  const targetBodyId = state.value.targetBodyId;
  if (targetBodyId === '') throw new Error('A target body is required.');
  if (state.operation === 'mirror' || state.operation === 'split') {
    const plane = formPlane(state.value);
    if (state.operation === 'mirror') {
      return { operation: 'mirror', input: { name, targetBodyId, plane } };
    }
    // M11 (v170): further tools, and the pieces the last build found for
    // them (every cell, until a build has said which the body fills).
    const tools = state.value.tools?.length
      ? state.value.tools.map(formPlane)
      : undefined;
    return {
      operation: 'split',
      input: {
        name,
        targetBodyId,
        plane,
        ...(state.value.keepOriginal ? { keepOriginal: true } : {}),
        ...(tools
          ? {
              tools,
              pieceSides: knownSplitSides(targetBodyId, plane, tools)
            }
          : {})
      }
    };
  }
  if (state.operation === 'shell') {
    const selected = requireFaces(
      state.value.openingFaceHashes,
      faceOptions,
      state.value.openingFaceReferences
    );
    const references = setReferences(selected);
    return {
      operation: 'shell',
      input: {
        name,
        targetBodyId,
        openingFaceHashes: selected.map((face) => face.hash),
        ...(references ? { openingFaceReferences: references } : {}),
        thickness: coerceParamValue(state.value.thickness)
      }
    };
  }
  if (state.operation === 'solid-offset') {
    return {
      operation: 'solid-offset',
      input: {
        name,
        targetBodyId,
        distance: coerceParamValue(state.value.distance)
      }
    };
  }
  if (state.operation === 'draft') {
    const selected = requireFaces(
      state.value.faceHashes,
      faceOptions,
      state.value.faceReferences
    );
    const references = setReferences(selected);
    return {
      operation: 'draft',
      input: {
        name,
        targetBodyId,
        faceHashes: selected.map((face) => face.hash),
        ...(references ? { faceReferences: references } : {}),
        pullDirection: {
          x: coerceParamValue(state.value.pullDirection.x),
          y: coerceParamValue(state.value.pullDirection.y),
          z: coerceParamValue(state.value.pullDirection.z)
        },
        neutralPoint: {
          x: coerceParamValue(state.value.neutralPoint.x),
          y: coerceParamValue(state.value.neutralPoint.y),
          z: coerceParamValue(state.value.neutralPoint.z)
        },
        angleDeg: coerceParamValue(state.value.angleDeg)
      }
    };
  }
  if (state.operation === 'hole') {
    const [entry] = requireFaces([state.value.faceHash!], faceOptions, [
      state.value.faceReference
    ]);
    return {
      operation: 'hole',
      input: {
        name,
        targetBodyId,
        faceHash: entry!.hash,
        ...(entry!.reference ? { faceReference: entry!.reference } : {}),
        style: state.value.style,
        diameter: coerceParamValue(state.value.diameter),
        depthMode: state.value.depthMode,
        ...(state.value.depthMode === 'blind'
          ? { depth: coerceParamValue(state.value.depth) }
          : {}),
        ...(state.value.style === 'counterbore'
          ? {
              counterboreDiameter: coerceParamValue(
                state.value.counterboreDiameter
              ),
              counterboreDepth: coerceParamValue(state.value.counterboreDepth)
            }
          : {}),
        ...(state.value.style === 'countersink'
          ? {
              countersinkDiameter: coerceParamValue(
                state.value.countersinkDiameter
              ),
              countersinkAngleDeg: coerceParamValue(
                state.value.countersinkAngleDeg
              )
            }
          : {}),
        position: {
          u: coerceParamValue(state.value.position.u),
          v: coerceParamValue(state.value.position.v)
        },
        // (0, 0) means the middle of the face's outer boundary: not its area
        // centroid, which every other hole drilled into the face moves (so a
        // hole typed at a 10 mm inset drifted with each earlier one), and not
        // the vertex mean the rebuild anchored on before any marker existed.
        // A face whose boundary could not be walked reports neither centroid
        // and keeps the old anchor, which the absent marker then tells the
        // rebuild to reuse.
        ...(entry!.hasOuterCentroid
          ? { positionAnchor: 'outer-centroid' as const }
          : entry!.hasCentroid
            ? { positionAnchor: 'centroid' as const }
            : {}),
        ...(state.value.points
          ? {
              points: {
                sketchId: state.value.points.sketchId,
                pointIds: [...state.value.points.pointIds]
              }
            }
          : {}),
        ...(state.value.standard
          ? { standard: { ...state.value.standard } }
          : {}),
        ...(state.value.tapped
          ? {
              tapped: {
                ...state.value.tapped,
                ...(state.value.tapped.length !== undefined
                  ? {
                      length: coerceParamValue(
                        String(state.value.tapped.length)
                      )
                    }
                  : {})
              }
            }
          : {})
      }
    };
  }
  const [selected] = requireFaces([state.value.faceHash!], faceOptions, [
    state.value.faceReference
  ]);
  return {
    operation: 'thicken',
    input: {
      name,
      targetBodyId,
      faceHash: selected!.hash,
      ...(selected!.reference ? { faceReference: selected!.reference } : {}),
      thickness: coerceParamValue(state.value.thickness)
    }
  };
}
