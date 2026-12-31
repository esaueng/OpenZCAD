import {
  canonicalPlaneBasis,
  newCanonicalPlaneRef,
  planeIntersectionDatumAxis,
  requireRevolveAxisInPlane,
  chainPathCurves,
  pathPatternFitWarning,
  pathStationAt,
  pathTurnDeg,
  type PathChain,
  type PathCurve2,
  type PathStation,
  type PlaneBasis
} from '@openzcad/geometry';
import {
  ANSI_HOLE_SIZES,
  ISO_HOLE_SIZES,
  MAX_HELICAL_SWEEP_TURNS,
  convertLength,
  displayLengthName,
  holeStandardDiameter,
  holeStandardFromChoices,
  holeStandardLabel,
  type BodyId,
  type BooleanKeepOriginals,
  type BooleanOperation,
  type ProfileOperationData,
  type DatumAxisDefinition,
  type DatumCsysDefinition,
  type DatumPointDefinition,
  type DatumAxisLine,
  type DatumAxisRef,
  type EdgeTopologyReferenceV5,
  type FaceTopologyReferenceV5,
  type FeatureData,
  type DatumPlaneDefinition,
  type FeatureId,
  type ModelingPlaneReference,
  type ParamValue,
  type ParametricVector3,
  type PatternPath,
  type PatternPoints,
  type HolePoints,
  type HoleTapped,
  type PrimitiveKind,
  type ReferenceImage,
  type ReferenceImagePlane,
  type RevolveAxis,
  type SketchId,
  type SketchProfileReference,
  type SketchSectionReference,
  type UnitSystem,
  type FilletRadiusStation,
  type FilletVertexRadius,
  type VariableFilletLaw,
  UNIT_TO_MM,
  millimetresPerUnit,
  type Vector3
} from '@openzcad/shared';
import {
  collinear,
  lineInPlane,
  revolveAxisCandidates,
  revolveProfileRegions,
  revolveRigPlacement,
  type RevolveAxisCandidate,
  type RevolveRigPlacement
} from './revolve';
import type { ModelingOperationFormState } from '../modelingOperations';
import { roundShownLength } from '../liveLabels';
import { formatNumber } from '../model';
import {
  holePositionAxes,
  holePositionFieldOrder,
  holeAnchorPoint,
  holePositionFromPick,
  newHoleAnchor,
  savedHoleAnchor,
  holePositionLabels
} from '../holePositionAxes';
import { PRIMITIVE_ANCHORS, PRIMITIVE_FIELDS } from '../primitivePlacement';
import {
  GROUND_FRAME,
  footprintShape,
  primitiveBuild,
  type PlacementPick
} from './primitives';
import {
  datumAxis,
  datumCsys,
  datumPlane,
  datumPoint,
  type RefKind,
  type RefPick
} from './datums';
import {
  faceSpan,
  lengthIsExplicit,
  threadFace,
  threadReach,
  threadSpec,
  type ThreadRequest
} from './thread';
import { referenceImage, type ImageSlot } from './image';
import { defaultPatternSpacing, type PatternRun } from './patternSpacing';
import type { PlaneEdgePick } from './splitEdgePlane';
import { faceAlignSpec } from './faceAlign';
import { chamferSetbackLabels, chamferSetbackSummary } from './chamferSetbacks';
import type { InPlaceReferenceAlign } from './referenceAlign';
import { bendSpec, sheetMetalSpec, type SheetMetalRequest } from './sheetMetal';
import { standardPartSpec, type StandardPartRequest } from './standardPart';
import { filletStationPoint } from './blendEdgeRemap';

export type { RefPick } from './datums';
export type { ThreadRequest } from './thread';
export type { ImagePlacement, ImageSlot } from './image';
export type { SheetMetalRequest } from './sheetMetal';
export type { StandardPartRequest } from './standardPart';

/**
 * The in-place commands (U09), as data.
 *
 * Every tool here runs the same way: picks fill its slots, an exact preview
 * runs as soon as the required ones are filled, and its numbers are handles
 * with chips. A spec says which slots a tool has, which numbers, what to say
 * next, where each handle stands, and what to build. The hook runs them all;
 * App only turns a request into the command the commit would run.
 */

export type InPlaceToolId =
  | 'revolve'
  | 'loft'
  | 'sweep'
  | 'helical-sweep'
  | 'hole'
  | 'gear'
  | 'gear-teeth'
  | 'thread'
  | 'sheet-metal'
  | 'bend'
  | 'standard-part'
  | 'shell'
  | 'rib'
  | 'wrap'
  | 'thicken'
  | 'solid-offset'
  | 'draft'
  | 'mirror'
  | 'split'
  | 'scale'
  | 'axis-rotate'
  | 'align'
  | 'union'
  | 'subtract'
  | 'intersect'
  | 'linear-pattern'
  | 'circular-pattern'
  | 'grid-pattern'
  | 'point-pattern'
  | 'path-pattern'
  | 'mirror-pattern'
  | 'fillet'
  | 'chamfer'
  | PrimitiveKind
  | 'datum-plane'
  | 'datum-axis'
  | 'datum-point'
  | 'datum-csys'
  | 'reference-image';

export const IN_PLACE_TOOLS: readonly InPlaceToolId[] = [
  'revolve',
  'loft',
  'sweep',
  'helical-sweep',
  'hole',
  'gear',
  'gear-teeth',
  'thread',
  'sheet-metal',
  'bend',
  'standard-part',
  'shell',
  'rib',
  'wrap',
  'thicken',
  'solid-offset',
  'draft',
  'mirror',
  'split',
  'scale',
  'axis-rotate',
  'align',
  'union',
  'subtract',
  'intersect',
  'linear-pattern',
  'circular-pattern',
  'grid-pattern',
  'point-pattern',
  'path-pattern',
  'mirror-pattern',
  'fillet',
  'chamfer',
  'box',
  'cylinder',
  'cone',
  'sphere',
  'torus',
  'datum-plane',
  'datum-axis',
  'datum-point',
  'datum-csys',
  'reference-image'
];

export function isInPlaceTool(tool: string): tool is InPlaceToolId {
  return (IN_PLACE_TOOLS as readonly string[]).includes(tool);
}

/** The commands whose Done runs through the cancellable pattern rebuild. */
export function isInPlacePatternTool(tool: InPlaceToolId | null): boolean {
  return (
    tool === 'linear-pattern' ||
    tool === 'circular-pattern' ||
    tool === 'grid-pattern' ||
    tool === 'point-pattern' ||
    tool === 'path-pattern' ||
    tool === 'mirror-pattern'
  );
}

/** A picked region: its sketch, its stored reference, and which cell. */
export interface ProfilePick {
  sketchId: SketchId;
  reference: SketchProfileReference;
  regionFingerprint: number;
  /**
   * An edited revolve that stores no profile (its sketch's first object, as
   * before profiles were stored): kept that way until another is picked.
   */
  implicit?: true;
}

/** A picked sketch curve, named by its authored entity. */
export interface CurvePick {
  sketchId: SketchId;
  entityId: string;
}

/** A picked model face, with what its handles stand on. */
export interface FacePick {
  bodyId: BodyId;
  hash: number;
  topologyId: string;
  surfaceType?: string;
  normal?: Vector3;
  centroid?: Vector3;
  /** The outer boundary loop's own centroid: a new hole's anchor (M01). */
  outerCentroid?: Vector3;
  center?: Vector3;
  /** Where the click landed on it (a hole goes there). */
  point?: Vector3;
  /** M12: a cone's apex, unit axis and remus half-angle (radial plane to generator). */
  cone?: { apex: Vector3; axis: Vector3; halfAngle: number };
  /**
   * A cylinder's axis through the trimmed face, end to end, and its radius:
   * where a thread on it starts, how long it may run, and what it is sized
   * from. `axisStart` is the face's start (its lower end along the axis).
   */
  cylinder?: {
    axisStart: Vector3;
    axisEnd: Vector3;
    radius: number;
    /**
     * Schema v57 pipe threads: whether the body's material lies inside the
     * face (a boss) or outside it (a bore), read from the body's mesh; absent
     * where the mesh cannot say. A thread's build reads the solid itself.
     */
    boss?: boolean;
    /**
     * The face's length along its axis as the kernel measured it, which the
     * thread build reads: a thread's ends are settled from this, not from
     * the axis ends, which a transformed face can carry a few bits apart.
     */
    axialLength?: number;
  };
  /**
   * `point` is where an edited hole already stands, not a click: its stored
   * position is kept, expressions and all, until the face is clicked again.
   */
  savedPosition?: true;
  /**
   * M02: the hole, boss or cut that made the face, for a feature pattern's
   * pick, which repeats that feature rather than the face.
   */
  feature?: {
    featureId: FeatureId;
    name: string;
    /** The box of every face it made there, off the display mesh. */
    bounds?: { min: Vector3; max: Vector3 };
  };
  /**
   * The lineage reference an edit found a stored face by, so a later
   * re-check finds it the same way when its hash moves.
   */
  reference?: FaceTopologyReferenceV5;
  /**
   * The edited feature's saved reference for this face and the live face it
   * was found on, which the submission binds as replay does (#2131, #2117).
   * See {@link keptSavedReference}.
   */
  savedReference?: {
    reference: FaceTopologyReferenceV5;
    topologyId: string;
  };
  /**
   * A click put this pick here or placed its point (a Draft hinge): it is a
   * click, bound by its hash, whatever it was seeded with or a reseed later
   * brings. Not what it references, so the face list still reads as the
   * same picks (#2131, #2117).
   */
  clicked?: true;
}

/**
 * A click on a face already picked, which places a point on it (a Draft
 * hinge): the click over the pick, as it always was, marked a click. The
 * pick keeps its saved reference, so it still reads as the same pick when
 * the face list follows the feature, but it is bound by its hash: two faces
 * can share a hash and a topology id, so nothing proves the click landed on
 * the face the saved pair names.
 */
export function clickOnPickedFace(pick: FacePick, click: FacePick): FacePick {
  return { ...pick, ...click, clicked: true };
}

/**
 * What a pick read afresh keeps of a click: the mark, and the pair the pick
 * was seeded with, so it is still the same pick and still a click.
 */
export function clickKept(
  pick: Pick<FacePick, 'clicked' | 'savedReference'>
): Pick<FacePick, 'clicked' | 'savedReference'> {
  return pick.clicked
    ? {
        clicked: true,
        ...(pick.savedReference ? { savedReference: pick.savedReference } : {})
      }
    : {};
}

/**
 * The saved reference a pick still holds: only while it is the live face
 * the reference was found on, at the saved hash, and no click touched it,
 * which makes it a click.
 */
export function keptSavedReference(
  face: Pick<FacePick, 'hash' | 'topologyId' | 'savedReference' | 'clicked'>
): FaceTopologyReferenceV5 | undefined {
  const saved = face.savedReference;
  return !face.clicked &&
    saved?.topologyId === face.topologyId &&
    saved.reference.currentHash === face.hash
    ? saved.reference
    : undefined;
}

/** A picked model edge, with where its handles stand. */
export interface EdgePick {
  bodyId: BodyId;
  hash: number;
  topologyId: string;
  /** Its lineage name, when the body publishes one. */
  reference?: EdgeTopologyReferenceV5;
  /**
   * #3171: the curve the body names the edge on now (its live witness),
   * read afresh where `reference` may stay the stored one, or none: a
   * reopened hash-only fillet still knows a rim is not straight.
   */
  curve?: { curveType: string; closed: boolean };
  /** The middle of its drawn polyline, and the way out of the body there. */
  middle?: Vector3;
  outward?: Vector3;
  /** Its far end, where a variable fillet reaches its end radius. */
  end?: Vector3;
  /** Its near end, the first point of its drawn polyline. */
  start?: Vector3;
  /**
   * The way a reopened fillet stored it running (its `edgeRuns` entry),
   * against the witness of `reference`, which the edge is stored back
   * with, kept over the drawn ends until the edge is picked again: an edge an
   * upstream edit turned is then refused by the build, not built with its
   * radii swapped end for end (#2286 review).
   */
  run?: boolean;
  /**
   * #2273: the names of the two faces it borders, in the kernel's order
   * (`edgeFacesInKernelOrder`); null when that order is not known.
   */
  faces?: readonly [string, string] | null;
}

/** A picked body, with the box its handles are placed from. */
export interface BodyPick {
  bodyId: BodyId;
  min: Vector3;
  max: Vector3;
  /**
   * A later direct edit reshapes this body (one an edit was retargeted
   * to): its box is only approximate, as `InPlaceContext.reshapedLater`.
   */
  reshapedLater?: true;
}

/** The text of a plane's stored fields, expressions as written. */
export interface PlaneFieldsText {
  origin: { x: string; y: string; z: string };
  normal: { x: string; y: string; z: string };
}

/** A plane to mirror or split across. */
export type PlanePick =
  | { kind: 'principal'; plane: string; origin: Vector3; normal: Vector3 }
  | { kind: 'face'; origin: Vector3; normal: Vector3 }
  | { kind: 'datum'; featureId: FeatureId }
  /** An edited feature's own plane, stored back as written until slid. */
  | {
      kind: 'saved';
      origin: Vector3;
      normal: Vector3;
      fields: PlaneFieldsText;
    };

/** What the picks have filled. Order matters: a loft's sections run in it. */
export interface InPlaceSlots {
  profiles: ProfilePick[];
  axis: RevolveAxisCandidate | null;
  path: CurvePick[];
  /** A sweep's guide rail, in the order its curves were clicked. */
  guide: CurvePick[];
  faces: FacePick[];
  /** In pick order: a boolean's first is its base. */
  bodies: BodyPick[];
  plane: PlanePick | null;
  /** In pick order, all on one body: a fillet's or chamfer's. */
  edges: EdgePick[];
  /** Where a primitive's footprint was drawn; absent, it stands on the ground. */
  placement?: PlacementPick | null;
  /** A datum's sources, in pick order: planes, edge ends, an edge, a face. */
  refs: RefPick[];
  /** The picture an Image command is placing. */
  image: ImageSlot | null;
  /**
   * M11 (D2): straight edges held toward a plane through two edges, in pick
   * order. Absent until one is picked; a resolved pair's plane is `plane`.
   */
  planeEdges?: readonly PlaneEdgePick[];
  /**
   * M11 (schema v170): a Split's tools held before the plane being picked,
   * in order. The request cuts by these, then by `plane` when one is
   * picked. Absent (or empty) is the one-plane Split.
   */
  splitTools?: readonly SplitToolHold[];
}

/**
 * M11 (schema v170): one Split tool held while the next is picked: the
 * plane as the Split stores it (already slid by its offset) and the words
 * the bar lists it by.
 */
export interface SplitToolHold {
  fields: PlaneFieldsText & { datumFeatureId?: FeatureId };
  label: string;
}

/** A choice too rare for a handle: it lives in the bar's Options menu. */
export interface OptionSpec {
  id: string;
  label: string;
  /**
   * A choice's `note` explains it under the row while it is chosen; its
   * `tip` explains it only as the choice's tooltip, for a panel kept terse.
   */
  choices: readonly {
    value: string;
    label: string;
    note?: string;
    tip?: string;
  }[];
  initial: string;
  /**
   * Another option this one may never equal (a grid's two directions):
   * choosing that option's value swaps the two instead.
   */
  distinctFrom?: string;
  /**
   * Its values are tool ids that share this tool's slots (a boolean's
   * operation): choosing one switches the command to that tool.
   */
  switchesTool?: boolean;
  /** Whether the row means anything with the other choices as they stand. */
  when?(state: InPlacePanelState): boolean;
  /**
   * A choice's tooltip as the other choices and values stand, where what
   * it promises depends on them (a pipe thread's Exact fit with several
   * starts); undefined keeps its own `tip`.
   */
  tipWhen?(value: string, state: InPlacePanelState): string | undefined;
}

/** What a panel row's `when` reads: every option chosen, every value. */
export interface InPlacePanelState {
  /** Each option's value, its initial one where none is chosen. */
  options: Readonly<Record<string, string>>;
  /** Each value as a number, its initial one where none is set. */
  numbers: Readonly<Record<string, number>>;
  /** Values held as typed expressions, where the reader is given them. */
  raws?: Readonly<Record<string, string>>;
}

/**
 * How the session holds its values, for a check that depends on more than
 * the numbers: which the user set, which are expressions, and the stored
 * feature an edit started from.
 */
export interface InPlaceValueContext {
  /** The values the user has set (an edit's stored ones among them). */
  touched?: readonly string[];
  /** Values held as typed expressions. */
  raws?: Readonly<Record<string, string>>;
  /** The edited feature's stored data; absent when creating. */
  saved?: FeatureData;
  /** Each option's value, for a check that reads one (a thread's profile). */
  options?: Readonly<Record<string, string>>;
  /** The document's length unit. */
  units?: UnitSystem;
  /** The sketches a summary reads a picked profile from (a coil's height). */
  sketchViews?: readonly InPlaceSketchView[];
}

export type ValueUnit = 'angle' | 'length' | 'count';

export interface ValueSpec {
  id: string;
  label: string;
  unit: ValueUnit;
  initial: number;
  min?: number;
  max?: number;
  /** Whole numbers only (a pattern's counts): a fraction rounds, or is refused when typed. */
  integer?: boolean;
  /**
   * An exact number typed from the bar's Options (a position) whether or
   * not a handle stands for it.
   */
  inOptions?: boolean;
  /**
   * `min` and `max` are themselves refused (a countersink's angle, strictly
   * between 0° and 180°): a value is kept just inside them. `'min'` refuses
   * only `min` (a revolve: more than 0°, up to 360°).
   */
  exclusive?: boolean | 'min';
  /**
   * What the panel shows after the number in place of the unit's own (a
   * diametral pitch's "/in", a profile shift's "× m").
   */
  suffix?: string;
  /** What the value means, as the panel row's tooltip. */
  note?: string;
  /**
   * A point's or direction's coordinate: the Options panel sets the values
   * sharing this name side by side as one row so named ("Origin"), each
   * field under its own label ("X"). Chips keep the label alone.
   */
  vector?: string;
  /**
   * #2327: shown exactly, as the shortest text that reads back as the value
   * held, never rounded. A coordinate whose smallest change decides the
   * model (a loft apex point just off a section's plane, or on it) must not
   * read the same as the value it differs from: any rounding, to places or
   * to digits, leaves some accepted value reading as a refused one.
   */
  exact?: boolean;
  /** One arrow-key or scrub step; else 1, or 0.1 for a length under 10. */
  step?: number;
  /** Whether the row means anything with the other choices as they stand. */
  when?(state: InPlacePanelState): boolean;
}

/** A sketch as the commands read it: its plane and its region outlines. */
export interface InPlaceSketchView {
  sketchId: SketchId;
  basis: PlaneBasis;
  regions: readonly {
    regionFingerprint: number;
    outer: readonly { x: number; y: number }[];
    /** Its inner loops (a washer's bore), when the view carries them. */
    holes?: readonly (readonly { x: number; y: number }[])[];
    /** The authored entities bounding it, which survive a renumbering. */
    sourceEntityIds?: readonly string[];
  }[];
}

export interface InPlaceContext {
  /**
   * An edited body's box is only approximate (a later direct edit reshapes
   * it): handles measured from it are typed chips instead.
   */
  reshapedLater?: boolean;
  sketchViews: readonly InPlaceSketchView[];
  datumAxes: Record<FeatureId, DatumAxisLine> | undefined;
  datumLabel(featureId: FeatureId): string;
  /** The linear snap a clicked position rounds to; null when snapping is off. */
  linearSnap?: number | null;
  /** A body's bounding box, for references measured on it (a draft's base). */
  bodyBounds?(bodyId: BodyId): { min: Vector3; max: Vector3 } | null;
  /** A body's name, for a line that says which body does what. */
  bodyName?(bodyId: BodyId): string | undefined;
  /** The bodies already in the model (live, not hidden). */
  liveBodyIds?(): readonly BodyId[];
  /**
   * The stored data of the feature being edited, for whatever the command
   * keeps as stored rather than showing (a hole's position until it is
   * clicked again, a draft's typed pull direction). Absent when creating.
   */
  saved?: FeatureData;
  /** A stored value as a number, or null when it does not resolve. */
  evaluate?(value: ParamValue): number | null;
  /** The values the user has set (typed or dragged) in this session. */
  touched?: readonly string[];
  /** Where a reference image's plane lies now; null while it is unresolved. */
  imagePlaneBasis?(plane: ReferenceImagePlane): PlaneBasis | null;
  /** The document's length unit, which a diametral pitch converts from. */
  units?: UnitSystem;
  /**
   * I03: the unit lengths are shown and typed in, when the document shows
   * them in another unit than it stores; absent means `units`.
   */
  displayUnits?: UnitSystem;
  /**
   * M02: a sketch's point entities and where each stands in the world, for
   * a pattern on sketch points; empty when the sketch has none.
   */
  sketchPoints?(sketchId: SketchId): readonly SketchPointSpot[];
  /**
   * M02 (schema v112): a path pattern's lines and arcs on their sketch
   * plane, or why they cannot be read; null while the sketch is unknown.
   */
  sketchPath?(
    sketchId: SketchId,
    entityIds: readonly string[]
  ): { curves: PathCurve2[]; basis: PlaneBasis } | string | null;
  /** M06: a sketch curve's middle in the world and its plane's normal. */
  curveMiddle?(
    sketchId: SketchId,
    entityId: string
  ): { at: Vector3; normal: Vector3 } | null;
  /**
   * M17 (schema v71): an M01 hole feature's stored data and its entry
   * face's outward normal, for a part inserted into it; null when the
   * feature is not a hole.
   */
  holeFeature?(featureId: FeatureId): {
    name: string;
    data: Extract<FeatureData, { featureKind: 'hole' }>;
    entryNormal: Vector3 | null;
  } | null;
}

/** M02: a point entity of a sketch, where it stands. */
export interface SketchPointSpot {
  id: string;
  at: Vector3;
}

/** A titled group of an Options panel's rows; `collapsed` folds it shut. */
export interface InPlacePanelSection {
  label?: string;
  collapsed?: boolean;
  /**
   * Numbers sit two to a row, each named inside its own field; choices
   * still take a whole row. Pair related values next to each other.
   */
  compact?: boolean;
  /** Set apart as a tinted group under its label, with no border. */
  boxed?: boolean;
  /** Option and value ids, in order. */
  items: readonly string[];
}

/**
 * The datum axis a turn or a ring is about: one already in History, or a
 * line picked in the model that Done adds as a datum axis first (the stored
 * features only name datum axes), in the same step.
 */
export type InPlaceAxisRef =
  | { type: 'datum-axis'; datumFeatureId: FeatureId }
  | { type: 'new-axis'; definition: DatumAxisDefinition };

/** A gear feature's fields, as {@link InPlaceRequest} carries them. */
export type GearRequest = Omit<
  Extract<FeatureData, { featureKind: 'gear' }>,
  'featureKind'
>;

/** What to build, without names or ids; App turns it into the command. */
export type InPlaceRequest =
  | {
      tool: 'revolve';
      profileOperation?: ProfileOperationData;
      sketchId: SketchId;
      /** Absent only for an edited revolve that never stored one. */
      profile?: SketchProfileReference;
      /**
       * `newAxis` is a line picked in the model (an edge, a cylinder, a
       * principal axis): App adds it as a datum axis and turns about that.
       */
      axis:
        | { axis: RevolveAxis }
        | { datumFeatureId: FeatureId }
        | { newAxis: DatumAxisDefinition };
      /** Absent is a full turn, stored exactly as before partial revolves. */
      angleDeg?: ParamValue;
    }
  | {
      tool: 'loft';
      profileOperation?: ProfileOperationData;
      sections: SketchSectionReference[];
      mode: 'ruled' | 'smooth';
      /** Closes the last section to this point (a pointed loft). */
      endPoint?: ParametricVector3;
      /** M04 (v133): one straight guide line fixing the correspondence. */
      guides?: { sketchId: SketchId; entityIds: string[] }[];
    }
  | {
      tool: 'sweep';
      profileOperation?: ProfileOperationData;
      profile: SketchSectionReference;
      path: { sketchId: SketchId; entityIds: string[] };
      mode: 'standard' | 'smooth';
      guide?: { sketchId: SketchId; entityIds: string[] };
      /** See the sweep `FeatureData`; absent is the legacy sampled sweep. */
      construction?: 'in-place';
      /** M04 (v132): see the sweep `FeatureData`; absent turns nothing. */
      twistDeg?: ParamValue;
      /** M04 (v132): see the sweep `FeatureData`; absent scales nothing. */
      endScale?: ParamValue;
      /** M04 (v134): see the sweep `FeatureData`; absent turns with the path. */
      orientation?: 'parallel';
      /** M04 (v135): see the sweep `FeatureData`; absent mitres the corners. */
      cornerRadius?: ParamValue;
      /** M04 (v136): see the sweep `FeatureData`; absent starts from an end. */
      profilePosition?:
        'auto' | 'intersection' | 'closest-point' | 'closest-endpoint';
      /** #2841 (v173): see the sweep `FeatureData`; sampled sweeps only. */
      pathOrder?: 'chained';
    }
  | {
      /** M06 (schema v101): a rib from an open profile, joined to a body. */
      tool: 'rib';
      targetBodyId: BodyId;
      profile: { sketchId: SketchId; entityIds: string[] };
      thickness: ParamValue;
      thicknessSide: 'symmetric' | 'first' | 'second';
      direction: 'parallel' | 'normal';
      flip?: true;
    }
  | {
      /** M12 (schema v111): regions wrapped onto a cylindrical face. */
      tool: 'wrap';
      targetBodyId: BodyId;
      faceReference: FaceTopologyReferenceV5;
      sketchId: SketchId;
      profiles: SketchProfileReference[];
      depth: ParamValue;
      mode: 'emboss' | 'engrave';
      rotationDeg?: ParamValue;
      axialOffset?: ParamValue;
    }
  | {
      tool: 'helical-sweep';
      profile: SketchSectionReference;
      axisOrigin: ParametricVector3;
      axisDirection: ParametricVector3;
      radius: ParamValue;
      pitch: ParamValue;
      turns: ParamValue;
      /** See the helical-sweep `FeatureData`; absent is the faceted helix. */
      construction?: 'in-place';
    }
  | {
      /**
       * A face operation, as the state its card would have held: App runs it
       * through the card's own submission builder, validation included.
       */
      tool: 'modeling';
      state: ModelingOperationFormState;
    }
  | {
      /**
       * M11 (D4): one face operation per picked body (a Mirror of several
       * bodies), each its own feature, committed together as one step.
       */
      tool: 'modeling-each';
      states: ModelingOperationFormState[];
    }
  | {
      tool: 'boolean';
      operation: BooleanOperation;
      targetBodyIds: BodyId[];
      keepOriginals?: BooleanKeepOriginals;
    }
  | {
      tool: 'transform';
      targetBodyId: BodyId;
      translation: ParametricVector3;
      /** Align (M10): the turn, as Move stores it; absent is none. */
      rotationDeg?: ParametricVector3;
      scale?: ParamValue;
      pivot?: ParametricVector3;
      axisRotation?: { axis: InPlaceAxisRef; angleDeg: ParamValue };
      /**
       * M10 (schema v168): Align by references; App adds the datums its
       * picks name first, in the same step.
       */
      referenceAlign?: InPlaceReferenceAlign;
      copy?: boolean;
    }
  | {
      /**
       * A fillet or chamfer, as the value its card submitted: App builds it
       * through the card's own command (`edgeModifierCommand`).
       */
      tool: 'edge-modifier';
      kind: 'fillet' | 'chamfer';
      targetBodyId: BodyId;
      edgeHashes: number[];
      /** All or nothing: one for every edge, in the same order. */
      edgeReferences?: EdgeTopologyReferenceV5[];
      size: ParamValue;
      endRadius?: ParamValue;
      radiusLaw?: VariableFilletLaw;
      /** M03 (v151): per-vertex radii, by picked edge and witness end. */
      vertexRadii?: FilletVertexRadius[];
      /** M03 (v152): interior radius stations along every picked edge. */
      radiusStations?: FilletRadiusStation[];
      /**
       * With `vertexRadii` or `radiusStations`: how each picked edge ran when
       * they were set.
       */
      edgeRuns?: boolean[];
      angleDeg?: ParamValue;
      distance2?: ParamValue;
    }
  | {
      tool: 'pattern';
      targetBodyId: BodyId;
      patternKind:
        'linear' | 'circular' | 'grid' | 'points' | 'path' | 'mirror';
      count: ParamValue;
      axis: 'x' | 'y' | 'z';
      spacing?: ParamValue;
      angleDeg?: ParamValue;
      axis2?: 'x' | 'y' | 'z';
      spacing2?: ParamValue;
      count2?: ParamValue;
      axisRef?: InPlaceAxisRef;
      /** A linear pattern's own repeat vector, replacing `axis`. */
      direction?: ParametricVector3;
      /** M02: the holes, bosses and cuts repeated, in place of the body. */
      sourceFeatureIds?: FeatureId[];
      /** M02: the copies left out, by instance label. */
      skippedInstances?: string[];
      /** M02 (schema v63): the sketch points a points pattern stands on. */
      points?: PatternPoints;
      /** M02 (schema v112): the sketch path a path pattern runs along. */
      path?: PatternPath;
      /** M02 (schema v119): the plane a mirror pattern reflects in. */
      mirrorPlane?: ModelingPlaneReference;
      /** M02 (schema v120): a linear pattern's spacing is its total. */
      spacingMode?: 'total';
      /** M02 (schema v163): a circular pattern's copies keep their orientation. */
      orientation?: 'rotated' | 'uniform';
      /** M02 (schema v163): a grid's third direction. */
      axis3?: 'x' | 'y' | 'z';
      spacing3?: ParamValue;
      count3?: ParamValue;
      spacingMode3?: 'total';
    }
  | {
      /** An M14 gear, as the feature stores it. */
      tool: 'gear';
      gear: GearRequest;
    }
  | {
      /** A schema v53 thread, as the feature stores it. */
      tool: 'thread';
      thread: ThreadRequest;
    }
  | {
      /**
       * An M16 sheet-metal feature, as it stores it: new from Sheet metal
       * (no bends), or the whole feature as Bend edits it.
       */
      tool: 'sheet-metal';
      sheet: SheetMetalRequest;
    }
  | {
      /** An M17 standard part (schema v69), as the feature stores it. */
      tool: 'standard-part';
      part: StandardPartRequest;
    }
  | {
      /** A primitive and its placement, as the card's Create built them. */
      tool: 'primitive';
      kind: PrimitiveKind;
      dimensions: Record<string, ParamValue>;
      position: ParametricVector3;
      rotationDeg?: Vector3;
    }
  | { tool: 'datum-plane'; definition: DatumPlaneDefinition }
  | { tool: 'datum-axis'; definition: DatumAxisDefinition }
  | { tool: 'datum-point'; definition: DatumPointDefinition }
  | { tool: 'datum-csys'; definition: DatumCsysDefinition }
  | {
      /** The picture as Done adds it: placed, scaled, turned. */
      tool: 'reference-image';
      image: ReferenceImage;
    };

type ResolvedAxis<R> = R extends { tool: 'revolve' }
  ? Omit<R, 'axis'> & {
      axis: { axis: RevolveAxis } | { datumFeatureId: FeatureId };
    }
  : R extends { tool: 'transform' }
    ? Omit<R, 'axisRotation'> & {
        axisRotation?: { axis: DatumAxisRef; angleDeg: ParamValue };
      }
    : R extends { tool: 'pattern' }
      ? Omit<R, 'axisRef'> & { axisRef?: DatumAxisRef }
      : R;

/** A request whose axis, if any, is a datum axis already in the document. */
export type ResolvedInPlaceRequest = ResolvedAxis<InPlaceRequest>;

/** The datum axis a request adds before it (a picked line), else null. */
export function requestNewAxis(
  request: InPlaceRequest
): DatumAxisDefinition | null {
  if (request.tool === 'revolve') {
    return 'newAxis' in request.axis ? request.axis.newAxis : null;
  }
  const ref =
    request.tool === 'transform'
      ? request.axisRotation?.axis
      : request.tool === 'pattern'
        ? request.axisRef
        : undefined;
  return ref?.type === 'new-axis' ? ref.definition : null;
}

/**
 * The request turning about the datum `featureId` names where it asked for
 * a new axis; a request that asks for none comes back as it is. Null when it
 * asks for one and no datum is given.
 */
export function resolveNewAxis<R extends InPlaceRequest>(
  request: R,
  featureId: FeatureId | null
): ResolvedAxis<R> | null {
  return resolveAxisOf(request, featureId) as ResolvedAxis<R> | null;
}

function resolveAxisOf(
  request: InPlaceRequest,
  featureId: FeatureId | null
): ResolvedInPlaceRequest | null {
  const datum = (): DatumAxisRef | null =>
    featureId ? { type: 'datum-axis', datumFeatureId: featureId } : null;
  if (request.tool === 'revolve') {
    if (!('newAxis' in request.axis)) {
      return { ...request, axis: request.axis };
    }
    return featureId
      ? { ...request, axis: { datumFeatureId: featureId } }
      : null;
  }
  if (request.tool === 'transform') {
    const { axisRotation, ...rest } = request;
    if (!axisRotation) return rest;
    const axis =
      axisRotation.axis.type === 'new-axis' ? datum() : axisRotation.axis;
    return axis ? { ...rest, axisRotation: { ...axisRotation, axis } } : null;
  }
  if (request.tool === 'pattern') {
    const { axisRef, ...rest } = request;
    if (!axisRef) return rest;
    const axis = axisRef.type === 'new-axis' ? datum() : axisRef;
    return axis ? { ...rest, axisRef: axis } : null;
  }
  return request;
}

/** A handle the viewport draws for one value. */
export type HandleSpec = (
  | {
      valueId: string;
      kind: 'angle';
      key: string;
      params: {
        center: Vector3;
        axis: Vector3;
        startDirection: Vector3;
        radius: number;
      };
    }
  | {
      valueId: string;
      kind: 'linear';
      key: string;
      params: { origin: Vector3; direction: Vector3; scale?: number };
    }
  | {
      /**
       * A coil's free end, dragged along the coil to wind turns on or off
       * at the same spacing; its value is the number of turns.
       */
      valueId: string;
      kind: 'coil';
      key: string;
      params: {
        center: Vector3;
        axis: Vector3;
        startDirection: Vector3;
        radius: number;
        pitch: number;
      };
    }
  | {
      /** A value with no drag of its own (a count): just its chip. */
      valueId: string;
      kind: 'chip';
      key: string;
      params: { anchor: Vector3 };
    }
  | {
      /**
       * M02: one copy of a pattern, where it stands; a click skips it or
       * brings it back. Its value is 1 while skipped.
       */
      valueId: string;
      kind: 'instance';
      key: string;
      /** `label` is the skip key; `display`, when set, is its name. */
      params: {
        anchor: Vector3;
        label: string;
        display?: string;
        skipped: boolean;
      };
    }
) & {
  /**
   * The value's name on its chip and keypad when the picks decide it (a
   * grid's "X count" and "Y spacing", along the axes chosen), in place of
   * the value's fixed label.
   */
  label?: string;
  /**
   * What the chip reads in place of the value, while the value is not yet
   * what Done commits (an untouched tapped through-hole's thread, which
   * runs the whole bore: "whole bore"). A drag or an entry clears it.
   */
  reading?: string;
  /**
   * How far the handle drags when the picks bound it (a thread's length,
   * up to the face's end), in place of the value's own `max`.
   */
  max?: number;
  /**
   * The step a drag lands on (1 for a whole count), in place of tenths;
   * Shift does not lift it.
   */
  step?: number;
};

export interface InPlaceToolSpec {
  id: InPlaceToolId;
  title: string;
  /** The feature's default name, when it differs from the title (the card's). */
  featureName?: string;
  /** One profile, an ordered list of them (a loft's sections), or none. */
  profileMode: 'none' | 'one' | 'many';
  /**
   * Model faces it takes, all on one body; `planar` refuses curved ones.
   * `pair` takes two in order, the second on another body (Align's moving
   * face, then its target): a click on a picked face takes it back out.
   */
  faceMode?: 'one' | 'many' | 'pair';
  /**
   * Why a clicked face cannot join the picks as they stand (Align's curved
   * face, or a target on the moving body), else null: the click is refused
   * with this sentence on the status line.
   */
  refuseFace?(
    slots: InPlaceSlots,
    face: FacePick,
    ctx: InPlaceContext
  ): string | null;
  /** Whole bodies it takes, named by a click on any of their faces. */
  bodyMode?: 'one' | 'many';
  /**
   * The bodies an edit of one of its features takes, when fewer than a new
   * command's (a Mirror's edit is of one feature, so of one body).
   */
  editBodyMode?: 'one';
  /** Model edges it takes, all on one body (Shift is not needed). */
  edgeMode?: 'many';
  /** Takes a plane: a ghost principal plane, a datum plane or a flat face. */
  wantsPlane?: boolean;
  /**
   * M11 (D2): with the body picked, two straight edges clicked in turn are
   * the plane (`nextPlaneEdges`), stored by its numbers like a picked face.
   */
  planeFromEdges?: boolean;
  /**
   * A flat face's plane stands where it was clicked (a standard part), not
   * on the face's centroid (a new gear).
   */
  planeAtClick?: boolean;
  /** The datum sources its picks may be, and how a pick joins the others. */
  refKinds?: readonly RefKind[];
  /**
   * M10 (schema v168): while this option has this value, the command takes
   * these datum sources (through `takeRef`) instead of its faces: Align by
   * references.
   */
  refsWhen?: { optionId: string; value: string; kinds: readonly RefKind[] };
  /**
   * The kinds the next click may give, given the picks so far (an Align's
   * target is the moving pick's kind); absent is every kind it takes.
   */
  narrowRefKinds?(refs: readonly RefPick[]): readonly RefKind[];
  takeRef?(refs: readonly RefPick[], ref: RefPick): RefPick[];
  /**
   * Nothing for the kernel to build (a reference image): the request is
   * drawn as it stands, and Done adds it once it is ready.
   */
  instant?: boolean;
  /**
   * Values read from and written into others rather than held: a picture's
   * real distance between two picks is its width, measured. `write` returns
   * the values to set, or null to refuse the value.
   */
  linked?: Record<
    string,
    {
      read(slots: InPlaceSlots, numbers: Record<string, number>): number | null;
      write(
        slots: InPlaceSlots,
        numbers: Record<string, number>,
        value: number
      ): Record<string, number> | null;
    }
  >;
  /**
   * Placed by a press-drag on the ground or a flat face (a primitive): the
   * footprint the drag draws.
   */
  footprint?: 'rectangle' | 'circle';
  /**
   * Where its axis lines come from: the profile's sketch, datum axes, or the
   * world axes through the origin as well as datum axes.
   */
  axisSource?: 'sketch' | 'datum' | 'world';
  /**
   * A straight model edge or a cylinder's (or cone's) face may be the axis,
   * as well as the listed lines: the command adds it as a datum axis.
   */
  axisPicks?: boolean;
  /**
   * Why a picked line cannot be this command's axis (a revolve's must lie in
   * its profile's plane), else null.
   */
  refuseAxis?(
    slots: InPlaceSlots,
    axis: Pick<RevolveAxisCandidate, 'origin' | 'direction'>,
    ctx: InPlaceContext
  ): string | null;
  /**
   * A direction picked in the model (a straight edge, a flat face's normal,
   * an axis line) as the options and values it sets: a linear pattern's
   * repeat vector. Its axis lines are then directions, not an axis slot.
   */
  takeDirection?(direction: Vector3): {
    options: Record<string, string>;
    values: Record<string, number>;
  };
  /** `planar` refuses curved faces; `cylindrical` takes cylinders only. */
  /** `revolution` takes a cylinder or a cone. */
  faceFilter?: 'planar' | 'cylindrical' | 'revolution';
  /**
   * While this option has this value (a pattern's Repeat: Features), the
   * command takes faces, many on one body, each naming the feature that made
   * it, instead of the bodies `bodyMode` takes.
   */
  featureFaces?: { optionId: string; value: string };
  /**
   * While this option has this value, a click places a point (a draft's
   * clicked hinge): a picked face clicked again keeps its place in the set
   * and takes the point, rather than coming back out, and only the latest
   * click carries one.
   */
  clickPlacesPoint?: { optionId: string; value: string };
  options?: readonly OptionSpec[];
  /**
   * How the Options panel orders and groups its rows, by option and value
   * id; a row whose spec has a `when` shows only while that holds, and a
   * handle's value only while its handle stands. Without one, the options
   * come first, then the values.
   */
  layout?: readonly InPlacePanelSection[];
  /**
   * What the choices come to, read-only over the panel's rows (a gear's
   * module and pitch diameter when it is sized by pitch; what a thread's
   * picked face and dragged end decide), else null.
   */
  summary?(
    state: InPlacePanelState,
    units: UnitSystem,
    slots?: InPlaceSlots,
    context?: InPlaceValueContext
  ): string | null;
  /**
   * Values an option's change carries with it, from the values as they
   * were (a gear sized by another pitch keeps its tooth size), each with the
   * value it came `from`: it counts as set when that one was. Else null.
   */
  optionCarries?(
    optionId: string,
    value: string,
    state: InPlacePanelState,
    ctx: InPlaceContext,
    slots?: InPlaceSlots
  ): Record<string, { value: number; from: string }> | null;
  /**
   * Options an edit leaves unset for the model to decide, not the stored
   * data alone (a path pattern's Start, from the end its saved start stands
   * at); null until the picks read. Read again each render, they stand for
   * each such option until the user chooses it.
   */
  editOptions?(
    slots: InPlaceSlots,
    options: Readonly<Record<string, string>>,
    ctx: InPlaceContext
  ): Record<string, string> | null;
  wantsAxis: boolean;
  wantsPath: boolean;
  /**
   * Its path may hold curves of several sketches (a bend line in another
   * sketch on the blank's plane): a curve of another sketch joins the path
   * rather than starting it over.
   */
  pathAcrossSketches?: boolean;
  /**
   * False while its path's curves are not offered yet: they take a click
   * before any face, so a step that wants a face hides them (#2125).
   */
  offersPath?(
    slots: InPlaceSlots,
    options?: Readonly<Record<string, string>>
  ): boolean;
  /**
   * Entries the command keeps beyond its handles and Options values (a bend
   * table's fields): a refused one holds Done while this says it applies.
   */
  holdsEntry?(valueId: string, slots: InPlaceSlots): boolean;
  values: readonly ValueSpec[];
  /**
   * Values the picks (or other values) suggest, applied to any the user has
   * not set. `numbers` holds every value as a number.
   */
  defaults?(
    slots: InPlaceSlots,
    ctx: InPlaceContext,
    numbers: Record<string, number>,
    /** Each option's value (a thread's profile sets its length). */
    options?: Readonly<Record<string, string>>
  ): Record<string, number>;
  /**
   * Other values a value's change carries with it (a box hung under a face
   * keeps its top there, so its corner follows its height), from the
   * values as they were. Values held as typed expressions are left alone.
   */
  /**
   * M03: a stable key for each value bound to a picked edge's geometry (a
   * fillet's corner radii), for the current edge picks. When the picks
   * change, a value follows its key to whichever value id now holds it, and
   * a value whose key is gone returns to its default, so an edit never
   * lands on a corner the user did not set.
   */
  edgeValueKeys?(edges: readonly EdgePick[]): Readonly<Record<string, string>>;
  carries?(
    valueId: string,
    value: number,
    values: Readonly<Record<string, number>>,
    slots: InPlaceSlots,
    context?: InPlaceValueContext
  ): Record<string, number> | null;
  /**
   * Why `value` cannot stand beside the other values, when each alone is in
   * range (a cone's second zero radius), else null.
   */
  refuseValue?(
    valueId: string,
    value: number,
    values: Readonly<Record<string, number>>,
    /** The picks, for a bound they set (a thread's length, its face's). */
    slots?: Pick<InPlaceSlots, 'faces'>,
    /**
     * How the values are held: one the user set (or an edit stored, or an
     * expression) is held to, one they did not follows the picks (a
     * thread's untouched length).
     */
    context?: InPlaceValueContext
  ): string | null;
  /**
   * Why the values as they stand make nothing, when each was accepted on
   * its own (a typed plane's normal of 0, 0, 0), and the values that say
   * so; null while they make something. The bar says why in place of the
   * hint and marks those fields while Done waits. The picks and context
   * are for a refusal that also reads them (a Path pattern's fit, #2140).
   */
  standingRefusal?(
    numbers: Readonly<Record<string, number>>,
    options: Readonly<Record<string, string>>,
    slots?: InPlaceSlots,
    ctx?: InPlaceContext
  ): StandingRefusal | null;
  hint(
    slots: InPlaceSlots,
    options?: Record<string, string>,
    ctx?: InPlaceContext,
    request?: InPlaceRequest | null
  ): string;
  /**
   * Whether the picks (and, for a typed plane or axis, the options) suffice.
   * `ctx` lets a slot that names a plane require it to have resolved.
   */
  ready(
    slots: InPlaceSlots,
    options?: Record<string, string>,
    ctx?: InPlaceContext
  ): boolean;
  /**
   * `values` holds what is stored: a typed expression as typed, else the
   * number. `numbers` holds every value as a number, for whatever the
   * request derives from one (a hole's step sizes).
   */
  request(
    slots: InPlaceSlots,
    values: Record<string, ParamValue>,
    options: Record<string, string>,
    ctx: InPlaceContext,
    numbers?: Record<string, number>
  ): InPlaceRequest | null;
  handles(
    slots: InPlaceSlots,
    values: Record<string, number>,
    ctx: InPlaceContext,
    options: Record<string, string>
  ): HandleSpec[];
  /**
   * U11: the bar inputs, by the names they carry in the bar, that a refused
   * request changed from the last one that built, so a kernel refusal says
   * what to change back or again. A tool with this keeps that last built
   * frame on screen under the refusal instead of taking it down. `frames`
   * holds what each request was made from, for a tool whose request alone
   * does not tell its inputs apart (a Split's plane already slid by its
   * offset). Null when the request is of another target (a Split, Fillet,
   * Chamfer or Hole of another body): the last frame says nothing about it,
   * so it comes down as soon as that request is made, and is not kept under
   * any later refusal.
   */
  refusedInputs?(
    built: InPlaceRequest,
    refused: InPlaceRequest,
    frames?: { built: InPlaceFrameInputs; refused: InPlaceFrameInputs }
  ): string[] | null;
}

/** Values that together make nothing, and why (`standingRefusal`). */
export interface StandingRefusal {
  valueIds: readonly string[];
  message: string;
}

/** What a preview frame's request was made from. */
export interface InPlaceFrameInputs {
  /** Every value as a number. */
  values: Readonly<Record<string, number>>;
  options: Readonly<Record<string, string>>;
  slots: InPlaceSlots;
}

function section(pick: ProfilePick): SketchSectionReference {
  return { sketchId: pick.sketchId, profile: pick.reference };
}

function viewFor(
  ctx: Pick<InPlaceContext, 'sketchViews'>,
  sketchId: SketchId
): InPlaceSketchView | null {
  return ctx.sketchViews.find((view) => view.sketchId === sketchId) ?? null;
}

function toWorld(basis: PlaneBasis, point: { x: number; y: number }): Vector3 {
  return {
    x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
    y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
    z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
  };
}

/** The picked region's outline in world space (every region if it moved). */
export function profileOutline(
  ctx: InPlaceContext,
  pick: ProfilePick
): Vector3[] {
  const view = viewFor(ctx, pick.sketchId);
  if (!view) return [];
  // Found again by its entities when an undo or redo renumbered it. An
  // implicit pick (a revolve stored before profiles) builds the sketch's
  // first object only, so only that region places its handles: the one
  // seeded, else the sketch's first as it is now (hidden when seeded, or
  // renumbered since).
  const regions = pick.implicit
    ? (() => {
        const seeded = view.regions.filter(
          (region) => region.regionFingerprint === pick.regionFingerprint
        );
        return seeded.length > 0 ? seeded : view.regions.slice(0, 1);
      })()
    : revolveProfileRegions(view.regions, pick);
  return regions.flatMap((region) =>
    region.outer.map((point) => toWorld(view.basis, point))
  );
}

/**
 * The picked region's first cell in world space: its outline and its inner
 * loops (a washer's bore), each its own polyline. One cell, unlike
 * `profileOutline`: a pick naming several (a word's glyphs) has handles on
 * its first. An implicit pick (an extrude or revolve stored before profiles)
 * is the sketch's first region.
 */
export function profileRegionLoops(
  ctx: Pick<InPlaceContext, 'sketchViews'>,
  pick: ProfilePick
): { outline: Vector3[]; holes: Vector3[][] } | null {
  const view = ctx.sketchViews.find(
    (candidate) => candidate.sketchId === pick.sketchId
  );
  if (!view) return null;
  const region = pick.implicit
    ? view.regions[0]
    : revolveProfileRegions(view.regions, pick)[0];
  if (!region) return null;
  return {
    outline: region.outer.map((point) => toWorld(view.basis, point)),
    holes: (region.holes ?? []).map((loop) =>
      loop.map((point) => toWorld(view.basis, point))
    )
  };
}

/** The axes a profile's sketch offers: its own two, and in-plane datums. */
export function axisCandidatesFor(
  slots: InPlaceSlots,
  ctx: InPlaceContext,
  source: 'sketch' | 'datum' | 'world' = 'sketch',
  keep?: string | null
): RevolveAxisCandidate[] {
  if (source === 'datum' || source === 'world') {
    // Every resolved datum axis, wherever it runs.
    const datums: RevolveAxisCandidate[] = (
      Object.entries(ctx.datumAxes ?? {}) as [FeatureId, DatumAxisLine][]
    ).map(([featureId, line]) => ({
      id: `datum:${featureId}`,
      label: ctx.datumLabel(featureId),
      origin: line.origin,
      direction: line.direction,
      choice: { datumFeatureId: featureId }
    }));
    if (source === 'datum') return datums;
    const origin = { x: 0, y: 0, z: 0 };
    return [
      ...(['x', 'y', 'z'] as const).map((world) => ({
        id: `world-${world}`,
        label: `${world.toUpperCase()} axis`,
        origin,
        direction: AXIS_VECTORS[world]!,
        choice: { world }
      })),
      ...datums
    ];
  }
  const first = slots.profiles[0];
  const view = first ? viewFor(ctx, first.sketchId) : null;
  if (!view) return [];
  const own = revolveAxisCandidates(
    view.basis,
    ctx.datumAxes,
    ctx.datumLabel,
    keep
  );
  // A world axis in the sketch's plane that is not already one of its own
  // (a sketch on an offset or face plane through the origin).
  return [...own, ...principalAxesInPlane(view.basis, own)];
}

/**
 * The two principal planes each world axis is where they meet, in the order
 * whose normals' cross product runs along it.
 */
const PRINCIPAL_AXIS_PLANES = {
  x: ['XY', 'XZ'],
  y: ['XY', 'YZ'],
  z: ['XZ', 'YZ']
} as const;

/**
 * A world axis through the origin as a datum axis definition: the line two
 * principal planes meet in, turned to run along the axis. A turn about it
 * then needs no datum of the user's own.
 */
export function principalAxisDefinition(
  world: 'x' | 'y' | 'z'
): DatumAxisDefinition {
  const [a, b] = PRINCIPAL_AXIS_PLANES[world].map((plane) =>
    newCanonicalPlaneRef(plane, 0)
  ) as [
    ReturnType<typeof newCanonicalPlaneRef>,
    ReturnType<typeof newCanonicalPlaneRef>
  ];
  const line = planeIntersectionDatumAxis(
    canonicalPlaneBasis(a.plane, a.basisRevision),
    canonicalPlaneBasis(b.plane, b.basisRevision)
  );
  const reversed = dot(line.direction, AXIS_VECTORS[world]!) < 0;
  return {
    kind: 'plane-intersection',
    sources: [a, b],
    ...(reversed ? { reverseDirection: true } : {})
  };
}

/**
 * A turn's axis as the request names it: a datum axis by id, or a picked
 * line or world axis that Done adds as a datum axis first. Null for a
 * choice no turn stores (a sketch axis, a typed helix axis).
 */
function turnAxisRef(
  choice: RevolveAxisCandidate['choice']
): InPlaceAxisRef | null {
  if ('datumFeatureId' in choice) {
    return { type: 'datum-axis', datumFeatureId: choice.datumFeatureId };
  }
  if ('define' in choice)
    return { type: 'new-axis', definition: choice.define };
  if ('world' in choice) {
    return {
      type: 'new-axis',
      definition: principalAxisDefinition(choice.world)
    };
  }
  return null;
}

/** World axes lying in a sketch's plane that no other candidate runs along. */
function principalAxesInPlane(
  basis: PlaneBasis,
  others: readonly RevolveAxisCandidate[]
): RevolveAxisCandidate[] {
  const origin = { x: 0, y: 0, z: 0 };
  return (['x', 'y', 'z'] as const).flatMap((world) => {
    const line = { origin, direction: AXIS_VECTORS[world]! };
    if (!lineInPlane(line, basis)) return [];
    if (others.some((other) => collinear(other, line))) return [];
    return [
      {
        id: `world-${world}`,
        label: `${world.toUpperCase()} axis`,
        ...line,
        choice: { world }
      }
    ];
  });
}

function unit(vector: Vector3): Vector3 {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function keyOf(...parts: (string | number)[]): string {
  return parts
    .map((part) => (typeof part === 'number' ? part.toFixed(6) : part))
    .join(':');
}

const revolve: InPlaceToolSpec = {
  id: 'revolve',
  title: 'Revolve',
  profileMode: 'one',
  wantsAxis: true,
  axisPicks: true,
  wantsPath: false,
  values: [
    {
      id: 'angle',
      label: 'Angle',
      unit: 'angle',
      initial: 360,
      // Every angle the stored feature takes: more than 0°, up to a turn.
      min: 0,
      exclusive: 'min',
      max: 360
    }
  ],
  hint(slots) {
    if (slots.profiles.length === 0) return 'Pick a profile';
    if (!slots.axis) {
      return 'Pick an axis: datum axis, sketch line, edge or cylinder';
    }
    return 'Drag the angle, or click it to type';
  },
  ready: (slots) => slots.profiles.length > 0 && slots.axis !== null,
  refuseAxis(slots, axis, ctx) {
    const pick = slots.profiles[0];
    const view = pick ? viewFor(ctx, pick.sketchId) : null;
    if (!view) return 'Pick the profile first, then its axis';
    // The kernel's own test, so a line the preview takes the build takes.
    try {
      requireRevolveAxisInPlane(axis, view.basis, '');
      return null;
    } catch {
      return "That line leaves the profile's sketch plane; a revolve turns about a line in its plane";
    }
  },
  request(slots, values) {
    const pick = slots.profiles[0];
    const choice = slots.axis?.choice;
    if (!pick || !choice || 'saved' in choice) return null;
    // A sketch axis or a datum is stored as it is; a picked line or a world
    // axis becomes a datum axis Done adds first.
    let axis: Extract<InPlaceRequest, { tool: 'revolve' }>['axis'];
    if ('axis' in choice) axis = { axis: choice.axis };
    else {
      const ref = turnAxisRef(choice);
      if (!ref) return null;
      axis =
        ref.type === 'datum-axis'
          ? { datumFeatureId: ref.datumFeatureId }
          : { newAxis: ref.definition };
    }
    const angle = values.angle ?? 360;
    return {
      tool: 'revolve',
      sketchId: pick.sketchId,
      // An edited revolve that stores no profile keeps none.
      ...(pick.implicit ? {} : { profile: pick.reference }),
      axis,
      ...(angle === 360 ? {} : { angleDeg: angle })
    };
  },
  handles(slots, _values, ctx) {
    const pick = slots.profiles[0];
    if (!pick || !slots.axis) return [];
    const outline = profileOutline(ctx, pick);
    const placement = profileTurnRig(outline, slots.axis);
    if (!placement) {
      // A profile with nothing off its axis has no rig: its angle is typed.
      return [
        {
          valueId: 'angle',
          kind: 'chip',
          key: keyOf(pick.sketchId, pick.regionFingerprint, slots.axis.id),
          params: { anchor: outline[0] ?? slots.axis.origin }
        }
      ];
    }
    return [
      {
        valueId: 'angle',
        kind: 'angle',
        key: keyOf(
          pick.sketchId,
          pick.regionFingerprint,
          slots.axis.id,
          placement.center.x,
          placement.center.y,
          placement.center.z,
          placement.startDirection.x,
          placement.startDirection.y,
          placement.startDirection.z,
          // An undo can reverse a datum axis under the same id: the sweep
          // turns the other way, so the rig is rebuilt about it.
          placement.axis.x,
          placement.axis.y,
          placement.axis.z,
          placement.radius
        ),
        params: placement
      }
    ];
  }
};

const loft: InPlaceToolSpec = {
  id: 'loft',
  title: 'Loft',
  profileMode: 'many',
  wantsAxis: false,
  // M04 (v133): a sketch line picked as a guide fixes which vertices the
  // sections connect at (ruled lofts).
  wantsPath: true,
  values: [
    // How far the apex stands off the last section, along its normal.
    { id: 'apex', label: 'Apex', unit: 'length', initial: 10 },
    // Or the apex anywhere, as the card's X, Y and Z fields placed it.
    // Exact (#2327): an apex a micrometre off the closing plane builds, one
    // on it is refused, so the fields never round the one onto the other.
    {
      id: 'apexX',
      label: 'X',
      unit: 'length',
      initial: 0,
      vector: 'Point',
      exact: true
    },
    {
      id: 'apexY',
      label: 'Y',
      unit: 'length',
      initial: 0,
      vector: 'Point',
      exact: true
    },
    {
      id: 'apexZ',
      label: 'Z',
      unit: 'length',
      initial: 0,
      vector: 'Point',
      exact: true
    }
  ],
  options: [
    {
      id: 'end',
      label: 'End',
      choices: [
        { value: 'section', label: 'Last section' },
        { value: 'apex', label: 'Apex' },
        { value: 'point', label: 'Point' }
      ],
      initial: 'section'
    },
    {
      id: 'shape',
      label: 'Shape',
      // Ruled first and by default, as the card had it.
      choices: [
        { value: 'ruled', label: 'Ruled' },
        { value: 'smooth', label: 'Smooth' }
      ],
      initial: 'ruled'
    }
  ],
  hint(slots) {
    if (slots.profiles.length === 0) return 'Pick the first section';
    if (slots.profiles.length === 1) return 'Pick the next section';
    if (slots.path.length > 0) {
      return `${slots.profiles.length} sections · guided by a curve`;
    }
    return `${slots.profiles.length} sections · pick more, or a guide curve`;
  },
  // A point apex not yet set starts where the apex off the last section
  // stands.
  defaults(slots, ctx, numbers): Record<string, number> {
    const apex = loftApex(slots, ctx, numbers.apex ?? 10);
    // As computed, never tidied (#2327): the apex offset may stand it a
    // micrometre off the plane, where any rounding could put it on it.
    return apex
      ? { apexX: apex.point.x, apexY: apex.point.y, apexZ: apex.point.z }
      : {};
  },
  ready: (slots) => slots.profiles.length >= 2,
  request(slots, values, options, ctx, numbers) {
    if (slots.profiles.length < 2) return null;
    const apex =
      options.end === 'apex' ? loftApex(slots, ctx, numbers?.apex ?? 10) : null;
    // A point apex is stored as given, expressions and all.
    const point =
      options.end === 'point'
        ? {
            x: values.apexX ?? 0,
            y: values.apexY ?? 0,
            z: values.apexZ ?? 0
          }
        : undefined;
    return {
      tool: 'loft',
      sections: slots.profiles.map(section),
      mode: options.shape === 'smooth' ? 'smooth' : 'ruled',
      ...(slots.path[0]
        ? {
            guides: [
              {
                sketchId: slots.path[0].sketchId,
                entityIds: slots.path.map((curve) => curve.entityId)
              }
            ]
          }
        : {}),
      ...(point
        ? { endPoint: point }
        : apex
          ? {
              endPoint: {
                x: String(apex.point.x),
                y: String(apex.point.y),
                z: String(apex.point.z)
              }
            }
          : {})
    };
  },
  handles(slots, values, ctx, options) {
    const last = slots.profiles.at(-1);
    if (options.end === 'point' && last) {
      // Typed, each on its chip by the point (spread so none hides
      // another), as the card's three fields were.
      const point = {
        x: values.apexX ?? 0,
        y: values.apexY ?? 0,
        z: values.apexZ ?? 0
      };
      const spread = Math.max(profileSpan(ctx, last) / 4, 1e-3);
      return (['apexX', 'apexY', 'apexZ'] as const).map((valueId, index) => ({
        valueId,
        kind: 'chip' as const,
        key: `${last.sketchId}:${last.regionFingerprint}:${valueId}`,
        params: {
          anchor: {
            x: point.x + (index - 1) * spread,
            y: point.y,
            z: point.z + spread
          }
        }
      }));
    }
    if (options.end !== 'apex') return [];
    const apex = loftApex(slots, ctx, 0);
    if (!apex || !last) return [];
    return [
      {
        valueId: 'apex',
        kind: 'linear',
        key: `${last.sketchId}:${last.regionFingerprint}:apex`,
        params: { origin: apex.point, direction: apex.normal }
      }
    ];
  }
};

/** The widest extent of a picked section's outline. */
function profileSpan(ctx: InPlaceContext, pick: ProfilePick): number {
  const outline = profileOutline(ctx, pick);
  if (outline.length === 0) return 0;
  const extent = (axis: 'x' | 'y' | 'z') =>
    Math.max(...outline.map((point) => point[axis])) -
    Math.min(...outline.map((point) => point[axis]));
  return Math.max(extent('x'), extent('y'), extent('z'));
}

/**
 * The apex `distance` off the last section: from the middle of its outline,
 * along its sketch plane's normal.
 */
function loftApex(
  slots: InPlaceSlots,
  ctx: InPlaceContext,
  distance: number
): { point: Vector3; normal: Vector3 } | null {
  const last = slots.profiles.at(-1);
  const view = last ? viewFor(ctx, last.sketchId) : null;
  const outline = last ? profileOutline(ctx, last) : [];
  if (!view || outline.length === 0) return null;
  const middle = outline.reduce(
    (sum, point) => ({
      x: sum.x + point.x / outline.length,
      y: sum.y + point.y / outline.length,
      z: sum.z + point.z / outline.length
    }),
    { x: 0, y: 0, z: 0 }
  );
  const normal = unit(view.basis.normal);
  return {
    point: {
      x: middle.x + normal.x * distance,
      y: middle.y + normal.y * distance,
      z: middle.z + normal.z * distance
    },
    normal
  };
}

/**
 * M04: how a sweep is built. A new sweep is exact (`'in-place'`): the
 * profile is carried along the path's lines and arcs as exact surfaces, and
 * the kernel refuses a corner, a fold or a rail by name instead of sampling.
 * Only a sweep saved before that existed is `'sampled'`; editing one offers
 * Exact as an explicit rebuild, with its Mode and Rail rows kept while it
 * stays sampled. `saved` is never shown: it records which kind was opened.
 */
const SWEEP_BUILD_OPTIONS: OptionSpec[] = [
  {
    id: 'saved',
    label: 'Saved as',
    choices: [
      { value: 'exact', label: 'Exact' },
      { value: 'sampled', label: 'Sampled' }
    ],
    initial: 'exact',
    when: () => false
  },
  {
    id: 'build',
    label: 'Build',
    choices: [
      {
        value: 'exact',
        label: 'Exact',
        tip: 'Exact surfaces; a corner is mitred between straight lines only'
      },
      {
        value: 'sampled',
        label: 'Sampled',
        tip: 'As saved: built from flat facets'
      }
    ],
    initial: 'exact',
    when: (state) => state.options.saved === 'sampled'
  }
];

const sampledSweep = (state: InPlacePanelState) =>
  state.options.build === 'sampled';

/** A stored value that is exactly this literal (the absent default). */
const isLiteral = (value: ParamValue | undefined, literal: number) =>
  value === undefined || value === literal || value === String(literal);

const sweep: InPlaceToolSpec = {
  id: 'sweep',
  title: 'Sweep',
  profileMode: 'one',
  wantsAxis: false,
  wantsPath: true,
  // M04 (v132): the exact sweep's twist and end scale, along a straight
  // path with the profile square to it; the kernel refuses anything else by
  // name. The sampled sweep has neither.
  values: [
    {
      id: 'twist',
      label: 'Twist',
      unit: 'angle',
      initial: 0,
      note: 'How far the profile turns about the path by its end',
      when: (state) => !sampledSweep(state)
    },
    {
      id: 'endScale',
      label: 'End scale',
      unit: 'count',
      initial: 1,
      min: 0,
      exclusive: 'min',
      step: 0.1,
      suffix: '×',
      note: 'The profile’s size at the end of the path, against its start',
      when: (state) => !sampledSweep(state)
    },
    {
      id: 'cornerRadius',
      label: 'Corner radius',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true,
      note: 'The radius of the arc that rounds each corner of the path',
      // No handle of its own: typed in the bar's Options.
      inOptions: true,
      when: (state) =>
        !sampledSweep(state) &&
        state.options.corner === 'round' &&
        state.options.orientation !== 'parallel'
    }
  ],
  options: [
    ...SWEEP_BUILD_OPTIONS,
    {
      // M04 (v134): turn with the path, or keep the profile parallel to
      // itself (exact along splines and through corners).
      id: 'orientation',
      when: (state) => !sampledSweep(state),
      label: 'Orientation',
      choices: [
        {
          value: 'normal',
          label: 'Normal to path',
          tip: 'The profile turns with the path'
        },
        {
          value: 'parallel',
          label: 'Parallel',
          tip: 'The profile keeps its orientation: along splines and through corners'
        }
      ],
      initial: 'normal'
    },
    {
      // M04 (v135): mitre a corner between straight runs, or round every
      // corner (next to an arc too) with a tangent arc.
      id: 'corner',
      when: (state) =>
        !sampledSweep(state) && state.options.orientation !== 'parallel',
      label: 'Corners',
      choices: [
        { value: 'mitre', label: 'Mitre', tip: 'Cut on the bisector plane' },
        {
          value: 'round',
          label: 'Round',
          tip: 'Rounded by an arc of the corner radius, next to arcs too'
        }
      ],
      initial: 'mitre'
    },
    {
      // M04 (v136): where on the path the profile stands; from inside the
      // path the sweep runs both ways.
      id: 'position',
      when: (state) =>
        !sampledSweep(state) && state.options.orientation !== 'parallel',
      label: 'Profile at',
      choices: [
        {
          value: 'end',
          label: 'Path end',
          tip: 'From the path end nearer the profile'
        },
        {
          value: 'auto',
          label: 'Auto',
          tip: 'Where the path crosses the profile, else its nearest end'
        },
        {
          value: 'intersection',
          label: 'Crossing',
          tip: 'Where the path crosses the profile’s plane: both ways from there'
        },
        {
          value: 'closest-point',
          label: 'Closest point',
          tip: 'The path point nearest the profile: both ways from there'
        },
        {
          value: 'closest-endpoint',
          label: 'Closest end',
          tip: 'The path end nearest the profile'
        }
      ],
      initial: 'end'
    },
    {
      id: 'mode',
      when: sampledSweep,
      label: 'Mode',
      choices: [
        { value: 'standard', label: 'Standard' },
        {
          value: 'smooth',
          label: 'Smooth',
          // The card's own explanation, so Smooth is not taken for exact.
          tip: 'Finer sampling, not exact surfaces'
        }
      ],
      initial: 'standard'
    },
    {
      id: 'curves',
      // Exact sweeps follow a straight rail beside a straight path (M04).
      label: 'Picking',
      // A guide rail is the profile's up-vector track: curve clicks add to
      // it instead of the path while this is chosen.
      choices: [
        { value: 'path', label: 'Path' },
        {
          value: 'guide',
          label: 'Rail',
          tip: 'Sampled: the profile turns to face the rail. Exact: a straight rail beside a straight path scales the profile to follow it'
        }
      ],
      initial: 'path'
    }
  ],
  hint(slots, options) {
    if (slots.profiles.length === 0) return 'Pick a profile';
    if (options?.curves === 'guide') {
      return slots.guide.length === 0
        ? 'Pick the rail curves'
        : `Rail of ${slots.guide.length}${
            options.mode === 'smooth' ? ' · builds Standard' : ''
          } · pick more`;
    }
    if (slots.path.length === 0) return 'Pick the path curves';
    return `Path of ${slots.path.length} · pick more`;
  },
  ready: (slots) => slots.profiles.length > 0 && slots.path.length > 0,
  request(slots, values, options) {
    const pick = slots.profiles[0];
    const first = slots.path[0];
    if (!pick || !first) return null;
    if (options.build !== 'sampled') {
      // Exact: no rail and no sampling mode, both of which only sample. A
      // zero twist and a unit scale are none, and are not written.
      const twist = values.twist;
      const endScale = values.endScale;
      const exactRail = slots.guide[0];
      if (exactRail) {
        // A rail sets the end scale itself (M04). A twist or end scale typed
        // beside it still goes out, so validation refuses the pair by name
        // rather than the card dropping the typed values unseen.
        return {
          tool: 'sweep',
          profile: section(pick),
          path: {
            sketchId: first.sketchId,
            entityIds: slots.path.map((curve) => curve.entityId)
          },
          mode: 'standard',
          construction: 'in-place',
          guide: {
            sketchId: exactRail.sketchId,
            entityIds: slots.guide.map((curve) => curve.entityId)
          },
          ...(isLiteral(twist, 0) ? {} : { twistDeg: twist }),
          ...(isLiteral(endScale, 1) ? {} : { endScale }),
          // Parallel or a round corner beside a rail goes out too, to be
          // refused by name.
          ...(options.orientation === 'parallel'
            ? { orientation: 'parallel' as const }
            : {}),
          // Parallel hides the Corners row, so only a visible choice goes.
          ...(options.corner === 'round' && options.orientation !== 'parallel'
            ? { cornerRadius: values.cornerRadius ?? 2 }
            : {}),
          ...(options.position &&
          options.position !== 'end' &&
          options.orientation !== 'parallel'
            ? {
                profilePosition: options.position as
                  'auto' | 'intersection' | 'closest-point' | 'closest-endpoint'
              }
            : {})
        };
      }
      return {
        tool: 'sweep',
        profile: section(pick),
        path: {
          sketchId: first.sketchId,
          entityIds: slots.path.map((curve) => curve.entityId)
        },
        mode: 'standard',
        construction: 'in-place',
        ...(isLiteral(twist, 0) ? {} : { twistDeg: twist }),
        ...(isLiteral(endScale, 1) ? {} : { endScale }),
        // Parallel hides the Corners row, so a corner choice left from
        // before does not apply; a visible choice always goes out.
        ...(options.orientation === 'parallel'
          ? { orientation: 'parallel' as const }
          : {
              ...(options.corner === 'round'
                ? { cornerRadius: values.cornerRadius ?? 2 }
                : {}),
              ...(options.position && options.position !== 'end'
                ? {
                    profilePosition: options.position as
                      | 'auto'
                      | 'intersection'
                      | 'closest-point'
                      | 'closest-endpoint'
                  }
                : {})
            })
      };
    }
    const rail = slots.guide[0];
    return {
      tool: 'sweep',
      profile: section(pick),
      path: {
        sketchId: first.sketchId,
        entityIds: slots.path.map((curve) => curve.entityId)
      },
      // A guided sweep is Standard only; the hint says so when both are set.
      mode: options.mode === 'smooth' && !rail ? 'smooth' : 'standard',
      // #2841: the path runs from the profile's end whatever the pick order.
      pathOrder: 'chained',
      ...(rail
        ? {
            guide: {
              sketchId: rail.sketchId,
              entityIds: slots.guide.map((curve) => curve.entityId)
            }
          }
        : {})
    };
  },
  handles(slots, _values, ctx, options) {
    // The exact sweep's twist and end scale sit on chips beside the
    // profile; the sampled sweep has neither.
    const pick = slots.profiles[0];
    if (!pick || options.build === 'sampled') return [];
    const outline = profileOutline(ctx, pick);
    const anchor = outline[0];
    if (!anchor) return [];
    const key = keyOf(pick.sketchId, pick.regionFingerprint);
    const beside = outline[Math.floor(outline.length / 2)] ?? anchor;
    return [
      { valueId: 'twist', kind: 'chip', key, params: { anchor } },
      { valueId: 'endScale', kind: 'chip', key, params: { anchor: beside } }
    ];
  }
};

/** Choose between a picked axis and one typed by its origin and direction. */
const AXIS_MODE_OPTION: OptionSpec = {
  id: 'axisMode',
  label: 'Axis',
  choices: [
    { value: 'picked', label: 'Picked' },
    { value: 'typed', label: 'Typed' }
  ],
  initial: 'picked'
};

const TYPED_AXIS_VALUES: ValueSpec[] = [
  ...vectorValues('axisO', 'length', { x: 0, y: 0, z: 0 }, 'Origin'),
  ...vectorValues('axisD', 'count', { x: 0, y: 0, z: 1 }, 'Direction')
];

/**
 * How a coil is sized: its rise and turns (the pitch follows), or its pitch.
 * The rise is stored as `height` (#2118: shown as Rise, since the spring
 * stands taller by its profile).
 */
const HELIX_SIZE_OPTION: OptionSpec = {
  id: 'size',
  label: 'Size by',
  choices: [
    {
      value: 'height',
      label: 'Rise & turns',
      tip: 'How far the coil climbs along its axis; the pitch follows'
    },
    {
      value: 'pitch',
      label: 'Pitch & turns',
      tip: 'How far one turn climbs; the rise follows'
    }
  ],
  initial: 'height'
};

/** Which way along its axis a coil grows from its profile. */
const HELIX_GROW_OPTION: OptionSpec = {
  id: 'grow',
  label: 'Grows',
  choices: [
    { value: 'up', label: 'Up' },
    { value: 'down', label: 'Down' }
  ],
  initial: 'up'
};

/** A stored value with its sign turned, an expression kept as one. */
function negated(value: ParamValue): ParamValue {
  if (typeof value !== 'number') return `-(${value})`;
  return value === 0 ? 0 : -value;
}

/**
 * Whether the coil's pitch runs against its axis. A height is a size with
 * no direction, so a coil sized by height takes its direction from the pitch
 * it had: the one typed before the switch, or the one an edit stores.
 */
function pitchRunsBack(
  numbers: Readonly<Record<string, number>> | undefined
): boolean {
  return (numbers?.pitch ?? 0) < 0;
}

/** One stored value over another, an expression kept as one. */
function divided(top: ParamValue, bottom: ParamValue): ParamValue {
  return typeof top === 'number' && typeof bottom === 'number'
    ? top / bottom
    : `(${String(top)}) / (${String(bottom)})`;
}

/**
 * A picked line's direction, turned to point up: world +Z where it has any
 * Z, else +Y, else +X. A sketch's own axis can run either way, and a spring
 * should grow up from its profile unless asked otherwise.
 */
function pointedUp(direction: Vector3): Vector3 {
  return runsDown(direction) ? reversed(direction) : direction;
}

/** Whether a direction runs down, by the part {@link pointedUp} reads. */
export function runsDown(direction: Vector3): boolean {
  const lead =
    Math.abs(direction.z) > 1e-9
      ? direction.z
      : Math.abs(direction.y) > 1e-9
        ? direction.y
        : direction.x;
  return lead < 0;
}

/**
 * Whether Grows asks for the coil's axis turned round. A picked line is
 * pointed up first, so only Down turns it. An axis that is `kept` as it is
 * (a typed one, or the stored one of the coil being edited) already runs
 * the way the edit opened on, which `savedGrow` records: a coil saved
 * growing down reopens on Down, and only choosing Up turns it (#2119).
 * Before, it reopened on Up, and Down turned the saved axis back upward.
 */
function growTurnsAxis(
  options: Readonly<Record<string, string>>,
  kept: boolean
): boolean {
  const grow = options.grow ?? 'up';
  return kept ? grow !== (options.savedGrow ?? 'up') : grow === 'down';
}

/** A direction turned round, with no negative zeros in what is stored. */
function reversed(direction: Vector3): Vector3 {
  const flip = (part: number) => (part === 0 ? 0 : -part);
  return { x: flip(direction.x), y: flip(direction.y), z: flip(direction.z) };
}

/** Whether a helix stands on the stored axis of the helix being edited. */
function onSavedAxis(axis: RevolveAxisCandidate | null, ctx: InPlaceContext) {
  return (
    axis !== null &&
    'saved' in axis.choice &&
    ctx.saved?.featureKind === 'helical-sweep'
  );
}

/**
 * Which way the coil climbs, as a unit vector: the stored axis as stored, a
 * typed one as typed, a picked line pointed up; Grows turns each round as
 * {@link growTurnsAxis} reads it.
 */
function helixClimb(
  axisLine: RevolveAxisCandidate,
  options: Record<string, string>,
  ctx: InPlaceContext
): Vector3 {
  const direction = unit(axisLine.direction);
  const kept = options.axisMode === 'typed' || onSavedAxis(axisLine, ctx);
  const along = kept ? direction : pointedUp(direction);
  return growTurnsAxis(options, kept) ? reversed(along) : along;
}

/**
 * The profile's middle: its distance from the axis line, the unit direction
 * from the axis toward it (null when it is on the axis), and whether the
 * profile reaches the axis or past it.
 */
function profileOffAxis(
  outline: readonly Vector3[],
  axisLine: Pick<RevolveAxisCandidate, 'origin' | 'direction'>
): { distance: number; crosses: boolean; toward: Vector3 | null } | null {
  if (outline.length === 0) return null;
  const axis = unit(axisLine.direction);
  const radial = (point: Vector3) => {
    const offset = {
      x: point.x - axisLine.origin.x,
      y: point.y - axisLine.origin.y,
      z: point.z - axisLine.origin.z
    };
    const along = dot(offset, axis);
    return {
      x: offset.x - axis.x * along,
      y: offset.y - axis.y * along,
      z: offset.z - axis.z * along
    };
  };
  const middle = radial(
    outline.reduce(
      (sum, point) => ({
        x: sum.x + point.x / outline.length,
        y: sum.y + point.y / outline.length,
        z: sum.z + point.z / outline.length
      }),
      { x: 0, y: 0, z: 0 }
    )
  );
  const distance = Math.hypot(middle.x, middle.y, middle.z);
  if (distance <= 1e-9) return { distance, crosses: true, toward: null };
  // Crossed when any point lies on the far side of the axis, or on it.
  const side = unit(middle);
  const crosses = outline.some((point) => dot(radial(point), side) <= 1e-9);
  return { distance, crosses, toward: side };
}

/** A profile's height along an axis: what one turn must clear. */
function profileTallness(outline: readonly Vector3[], axis: Vector3): number {
  const heights = outline.map((point) => dot(point, axis));
  return Math.max(...heights) - Math.min(...heights);
}

/** Where a profile's middle stands on an axis line: the coil's start level. */
function axisFoot(
  outline: readonly Vector3[],
  axisLine: Pick<RevolveAxisCandidate, 'origin' | 'direction'>
): Vector3 {
  if (outline.length === 0) return { ...axisLine.origin };
  const axis = unit(axisLine.direction);
  const middle = outline.reduce(
    (sum, point) => ({
      x: sum.x + point.x / outline.length,
      y: sum.y + point.y / outline.length,
      z: sum.z + point.z / outline.length
    }),
    { x: 0, y: 0, z: 0 }
  );
  const along = dot(
    {
      x: middle.x - axisLine.origin.x,
      y: middle.y - axisLine.origin.y,
      z: middle.z - axisLine.origin.z
    },
    axis
  );
  return {
    x: axisLine.origin.x + axis.x * along,
    y: axisLine.origin.y + axis.y * along,
    z: axisLine.origin.z + axis.z * along
  };
}

/**
 * How the coil is built: a new one is wound in place (see the helical-sweep
 * `FeatureData`), and so is an edited one built that way. A faceted helix
 * saved before stays faceted unless its edit chooses Build: Exact, which
 * winds it in place from the profile (M04: an explicit, undoable rebuild).
 */
function coilConstruction(
  ctx: Pick<InPlaceContext, 'saved'>,
  options: Readonly<Record<string, string>>
): 'in-place' | undefined {
  if (ctx.saved?.featureKind !== 'helical-sweep') return 'in-place';
  if (ctx.saved.construction === 'in-place') return 'in-place';
  return options.build === 'exact' ? 'in-place' : undefined;
}

/**
 * Where the built coil runs, for the handle on its end: its start on the
 * axis, which way its first turn sets off, and its radius. Wound in place,
 * it starts at the profile: level with the profile's middle, toward it, at
 * its distance. The faceted helix the kernel's `helicalSweep` builds starts
 * at `origin + radius · u` instead, with `u` the climb crossed with world X
 * (world Y for a climb near X), whatever side of the axis the profile is
 * on. Null when the radius does not read.
 */
function coilPath(
  slots: InPlaceSlots,
  ctx: InPlaceContext,
  options: Record<string, string>,
  outline: readonly Vector3[],
  axisLine: RevolveAxisCandidate,
  climb: Vector3
): {
  center: Vector3;
  axis: Vector3;
  startDirection: Vector3;
  radius: number;
} | null {
  if (coilConstruction(ctx, options) === 'in-place') {
    const off = profileOffAxis(outline, axisLine);
    if (!off?.toward || off.crosses || !(off.distance > 0)) return null;
    return {
      center: axisFoot(outline, axisLine),
      axis: climb,
      startDirection: off.toward,
      radius: off.distance
    };
  }
  const saved =
    options.axisMode !== 'typed' &&
    onSavedAxis(slots.axis, ctx) &&
    ctx.saved?.featureKind === 'helical-sweep'
      ? ctx.saved
      : null;
  const radius = saved
    ? (ctx.evaluate?.(saved.radius) ?? null)
    : (profileOffAxis(outline, axisLine)?.distance ?? null);
  if (radius === null || !(radius > 0)) return null;
  const center =
    saved || options.axisMode === 'typed'
      ? { ...axisLine.origin }
      : axisFoot(outline, axisLine);
  const seed =
    Math.abs(climb.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const startDirection = unit({
    x: climb.y * seed.z - climb.z * seed.y,
    y: climb.z * seed.x - climb.x * seed.z,
    z: climb.x * seed.y - climb.y * seed.x
  });
  return { center, axis: climb, startDirection, radius };
}

/**
 * The regions a sweep's profile pick builds, as the kernel resolves them:
 * an entity-wide pick every region bounded only by its entities, a region
 * pick its fingerprint or else its same entities. Empty when that is unsure
 * (an implicit pick, or nothing matching), where a handle would fall back
 * to the whole sketch: a size read from it must not.
 */
function sweptRegions<Region extends InPlaceSketchView['regions'][number]>(
  regions: readonly Region[],
  pick: ProfilePick
): readonly Region[] {
  if (pick.implicit) return [];
  const wanted = new Set(pick.reference.sourceEntityIds ?? []);
  const bounded = (region: Region, exactly: boolean) => {
    const ids = region.sourceEntityIds ?? [];
    return (
      ids.length > 0 &&
      (!exactly || ids.length === wanted.size) &&
      ids.every((id) => wanted.has(id))
    );
  };
  if (pick.reference.all === true) {
    return regions.filter((region) => bounded(region, false));
  }
  const byFingerprint = regions.filter(
    (region) => region.regionFingerprint === pick.regionFingerprint
  );
  return byFingerprint.length > 0
    ? byFingerprint
    : regions.filter((region) => bounded(region, true));
}

const helicalSweep: InPlaceToolSpec = {
  id: 'helical-sweep',
  title: 'Helical sweep',
  profileMode: 'one',
  wantsAxis: true,
  // Any line it can coil round: a sketch axis, a datum or world axis, a
  // straight edge or a cylinder's axis. It stores the line's numbers.
  axisPicks: true,
  wantsPath: false,
  refuseAxis(slots, axis, ctx) {
    const pick = slots.profiles[0];
    if (!pick) return 'Pick the profile first, then the axis';
    const off = profileOffAxis(profileOutline(ctx, pick), axis);
    return off?.crosses
      ? 'That line runs through the profile; pick one beside it'
      : null;
  },
  values: [
    // Ranges here are what the stored feature takes, no narrower: a value
    // made elsewhere (an import, an older card) stays editable. The radius
    // is not one of them: the profile's distance from the axis is the
    // radius, so the coil always runs through the profile.
    {
      id: 'height',
      // #2118: the rise of the coil's path, pitch × turns. The spring is
      // taller than this by the profile's own height along the axis.
      label: 'Rise',
      unit: 'length',
      initial: 15,
      min: 0,
      exclusive: true,
      note: 'How far the coil climbs along its axis, from its first section to its last. The profile adds its own height to the spring.'
    },
    {
      id: 'pitch',
      label: 'Pitch',
      unit: 'length',
      initial: 5,
      note: 'How far one turn climbs'
    },
    {
      id: 'turns',
      label: 'Turns',
      unit: 'count',
      initial: 3,
      min: 0,
      exclusive: true,
      max: MAX_HELICAL_SWEEP_TURNS
    },
    ...TYPED_AXIS_VALUES
  ],
  options: [
    HELIX_SIZE_OPTION,
    HELIX_GROW_OPTION,
    AXIS_MODE_OPTION,
    ...SWEEP_BUILD_OPTIONS
  ],
  layout: [
    { items: ['size', 'grow', 'height', 'pitch', 'turns'] },
    {
      label: 'Axis',
      collapsed: true,
      items: [
        'axisMode',
        'axisOX',
        'axisOY',
        'axisOZ',
        'axisDX',
        'axisDY',
        'axisDZ'
      ]
    }
  ],
  carries(valueId, value, values) {
    // More turns wind on at the same spacing: the coil grows, as pulling
    // its end out does. (The arrow stretches the coil instead.)
    if (valueId !== 'turns') return null;
    const before = values.turns ?? 3;
    if (!(before > 0) || !(value > 0)) return null;
    return { height: ((values.height ?? 15) / before) * value };
  },
  summary(state, units, slots, context) {
    // The value the other two decide, so each row's effect reads at once.
    const turns = state.numbers.turns ?? 3;
    if (!(turns > 0)) return null;
    const round = (value: number) => Math.round(value * 1000) / 1000;
    const byPitch = state.options.size === 'pitch';
    const rise = byPitch
      ? Math.abs(state.numbers.pitch ?? 5) * turns
      : (state.numbers.height ?? 15);
    const text = byPitch
      ? `Climbs ${round(rise)} ${units} along its axis`
      : `Each turn climbs ${round(rise / turns)} ${units}`;
    // #2118: the spring end to end. Wound in place, each section is the
    // profile screwed along the axis, so the coil stands its rise plus the
    // profile's height along the axis. That height is read from the
    // profile's sampled outline, a little short on a curve the samples miss
    // the top of: hence "about", to four figures in any unit.
    const pick = slots?.profiles[0];
    const axis = slots && commandAxis(slots, state.numbers, state.options);
    const view =
      pick &&
      viewFor({ sketchViews: context?.sketchViews ?? [] }, pick.sketchId);
    if (
      !pick ||
      !axis ||
      !view ||
      coilConstruction(context ?? {}, state.options) !== 'in-place'
    )
      return text;
    // A sweep builds exactly one closed profile: two regions (a text's
    // glyphs, or a fingerprint two regions share) build no coil to size.
    const swept = sweptRegions(view.regions, pick);
    const outline =
      swept.length === 1
        ? swept[0]!.outer.map((point) => toWorld(view.basis, point))
        : [];
    return outline.length > 0
      ? `${text} · about ${Number((rise + profileTallness(outline, unit(axis.direction))).toPrecision(4))} ${units} overall`
      : text;
  },
  defaults(slots, ctx, numbers): Record<string, number> {
    const pick = slots.profiles[0];
    if (!pick || !slots.axis) return {};
    const outline = profileOutline(ctx, pick);
    if (outline.length === 0) return {};
    // Each turn climbs a little more than the profile is tall, so the
    // coils never touch; an unset height is that many turns of it.
    const pitch = Math.max(
      profileTallness(outline, unit(slots.axis.direction)) * 1.25,
      0.001
    );
    return { pitch, height: pitch * (numbers.turns ?? 3) };
  },
  optionCarries(optionId, value, state) {
    // A switch keeps the coil as it stands: its pitch from its height, or
    // its height from its pitch. The height has no sign, so the way the
    // pitch runs along the axis stays with the pitch (#2191).
    if (optionId !== 'size') return null;
    const turns = state.numbers.turns ?? 3;
    if (!(turns > 0)) return null;
    const carried: Record<string, { value: number; from: string }> = {};
    if (value === 'pitch') {
      const climb = (state.numbers.height ?? 15) / turns;
      carried.pitch = {
        value: pitchRunsBack(state.numbers) ? -climb : climb,
        from: 'height'
      };
    } else {
      carried.height = {
        value: Math.abs(state.numbers.pitch ?? 5) * turns,
        from: 'pitch'
      };
    }
    return carried;
  },
  hint(slots, options, ctx) {
    if (slots.profiles.length === 0) return 'Pick the profile to coil';
    if (options?.axisMode === 'typed') return 'Click the axis chips to type it';
    if (!slots.axis) {
      return 'Pick the axis to coil around: a dashed line, an edge or a cylinder';
    }
    const pick = slots.profiles[0]!;
    const off = ctx
      ? profileOffAxis(profileOutline(ctx, pick), slots.axis)
      : null;
    if (off?.crosses && ctx && !onSavedAxis(slots.axis, ctx)) {
      return 'The profile crosses this axis: pick a dashed line beside it';
    }
    return options?.size === 'pitch'
      ? 'Drag the arrow for the pitch · drag the coil’s end to wind turns'
      : 'Drag the arrow to stretch · drag the coil’s end to wind turns';
  },
  ready(slots, options, ctx) {
    if (slots.profiles.length === 0) return false;
    if (options?.axisMode === 'typed') return true;
    if (!slots.axis) return false;
    if (!ctx || onSavedAxis(slots.axis, ctx)) return true;
    const off = profileOffAxis(
      profileOutline(ctx, slots.profiles[0]!),
      slots.axis
    );
    return off !== null && !off.crosses;
  },
  request(slots, values, options, ctx, numbers) {
    const pick = slots.profiles[0];
    if (!pick) return null;
    const axisLine = commandAxis(slots, numbers ?? {}, options);
    if (!axisLine) return null;
    const saved =
      ctx.saved?.featureKind === 'helical-sweep' &&
      onSavedAxis(slots.axis, ctx) &&
      options.axisMode !== 'typed'
        ? ctx.saved
        : null;
    // The radius is the profile's distance from the axis: the coil runs
    // through the profile. A faceted helix edited on its own axis keeps the
    // radius it stores (one made before, or elsewhere, may differ); wound in
    // place, the radius is only a record, so it is measured afresh (or kept
    // when the profile cannot be read).
    const construction = coilConstruction(ctx, options);
    const off =
      saved && construction !== 'in-place'
        ? null
        : profileOffAxis(profileOutline(ctx, pick), axisLine);
    let radius: ParamValue;
    if (off) {
      if (off.crosses) return null;
      radius = off.distance;
    } else if (saved) {
      radius = saved.radius;
    } else {
      return null;
    }
    const turns = values.turns ?? 3;
    let pitch: ParamValue;
    if (options.size === 'pitch') {
      pitch = values.pitch ?? 5;
    } else {
      pitch = divided(values.height ?? 15, turns);
      // Sized by height, a coil whose pitch ran against its axis still
      // does: only the pitch says which way, so its sign is kept (#2191).
      if (pitchRunsBack(numbers)) pitch = negated(pitch);
      // An untouched edit writes the pitch back as stored, not as a
      // height divided again (which can drift in the last digit).
      const before = saved ? ctx.evaluate?.(saved.pitch) : null;
      const now =
        typeof pitch === 'number' ? pitch : (ctx.evaluate?.(pitch) ?? null);
      if (
        saved &&
        typeof before === 'number' &&
        typeof now === 'number' &&
        Math.abs(before - now) <= 1e-9 * Math.max(1, Math.abs(before))
      ) {
        pitch = saved.pitch;
      }
    }
    const down = growTurnsAxis(options, true);
    let axisOrigin: ParametricVector3;
    let axisDirection: ParametricVector3;
    if (options.axisMode === 'typed') {
      // A typed axis goes out as typed, expressions and all.
      axisOrigin = typedVector(values, 'axisO', { x: 0, y: 0, z: 0 });
      const typed = typedVector(values, 'axisD', { x: 0, y: 0, z: 1 });
      axisDirection = down
        ? { x: negated(typed.x), y: negated(typed.y), z: negated(typed.z) }
        : typed;
    } else if (saved) {
      // An edited helix's own axis goes back as stored, expressions and all.
      axisOrigin = { ...saved.axisOrigin };
      axisDirection = down
        ? {
            x: negated(saved.axisDirection.x),
            y: negated(saved.axisDirection.y),
            z: negated(saved.axisDirection.z)
          }
        : { ...saved.axisDirection };
    } else {
      // Level with the profile: the coil starts at the profile's height.
      axisOrigin = { ...axisFoot(profileOutline(ctx, pick), axisLine) };
      axisDirection = { ...helixClimb(axisLine, options, ctx) };
    }
    return {
      tool: 'helical-sweep',
      profile: section(pick),
      axisOrigin,
      axisDirection,
      radius,
      pitch,
      turns,
      ...(construction === undefined ? {} : { construction })
    };
  },
  handles(slots, values, ctx, options) {
    const pick = slots.profiles[0];
    if (!pick) return [];
    const outline = profileOutline(ctx, pick);
    const chips =
      options.axisMode === 'typed' ? typedAxisChips(pick, outline) : [];
    const axisLine = commandAxis(slots, values, options);
    if (!axisLine) return chips;
    const placement = helixRigPlacement(outline, axisLine);
    if (!placement) return chips;
    const { center, startDirection } = placement;
    const climb = helixClimb(axisLine, options, ctx);
    // One arrow climbing with the coil: its length is the height (or one
    // turn's pitch). It stands on the axis, level with the coil's start,
    // where the coil's end never comes: the end runs at the coil's radius,
    // and at whole turns it is above the profile. Beside the profile, just
    // outside it, when the coil's path does not read; turns then sit on a
    // chip there.
    let reach = 0;
    for (const point of outline) {
      reach = Math.max(
        reach,
        dot(
          {
            x: point.x - center.x,
            y: point.y - center.y,
            z: point.z - center.z
          },
          startDirection
        )
      );
    }
    const gap = Math.max(reach * 0.12, 0.5);
    const origin = {
      x: center.x + startDirection.x * (reach + gap),
      y: center.y + startDirection.y * (reach + gap),
      z: center.z + startDirection.z * (reach + gap)
    };
    const base = keyOf(
      pick.sketchId,
      pick.regionFingerprint,
      axisLine.id === 'typed'
        ? `typed:${[axisLine.origin, axisLine.direction].map((v) => `${v.x},${v.y},${v.z}`).join(':')}`
        : axisLine.id
    );
    const byPitch = options.size === 'pitch';
    const turns = values.turns ?? 3;
    // One turn's rise along `climb`, with its sign: a pitch that runs
    // against the axis builds the coil down it, still turning the same way
    // round, and the end's handle rides there (the preview's end cap is at
    // −4.2 for one turn of −4.2, not at +4.2). Sized by height, which has no
    // sign, the direction is the held pitch's, as `request` reads it.
    const back = pitchRunsBack(values);
    const pitch = byPitch
      ? (values.pitch ?? 5)
      : ((values.height ?? 15) / (turns > 0 ? turns : 1)) * (back ? -1 : 1);
    const coil = coilPath(slots, ctx, options, outline, axisLine, climb);
    const arrowOrigin = coil ? coil.center : origin;
    const turnsHandle: HandleSpec = coil
      ? {
          valueId: 'turns',
          kind: 'coil',
          // Rebuilt when the arrow restretches the coil: the end it rides
          // moves with the pitch, not with its own drag.
          key: keyOf(base, 'turns', pitch, coil.radius),
          params: { ...coil, pitch }
        }
      : {
          valueId: 'turns',
          kind: 'chip',
          key: `${base}:turns`,
          params: { anchor: origin }
        };
    return [
      ...chips,
      {
        valueId: byPitch ? 'pitch' : 'height',
        kind: 'linear',
        // The pitch carries its own sign along the axis. The height does
        // not, so its arrow turns to run the way the coil does.
        key: `${base}:${byPitch ? 'pitch' : back ? 'height:back' : 'height'}`,
        params: {
          origin: arrowOrigin,
          direction: !byPitch && back ? reversed(climb) : climb
        }
      },
      turnsHandle
    ];
  }
};

/** The axis a helix coils about: the picked one, or the typed one. */
function commandAxis(
  slots: InPlaceSlots,
  numbers: Record<string, number>,
  options: Record<string, string>
): RevolveAxisCandidate | null {
  if (options.axisMode !== 'typed') return slots.axis;
  const direction = typedNumbers(numbers, 'axisD', { x: 0, y: 0, z: 1 });
  if (Math.hypot(direction.x, direction.y, direction.z) === 0) return null;
  return {
    id: 'typed',
    label: 'Typed axis',
    origin: typedNumbers(numbers, 'axisO', { x: 0, y: 0, z: 0 }),
    direction,
    choice: { saved: true }
  };
}

/** A typed axis's six numbers, each on its chip beside the profile. */
function typedAxisChips(
  pick: ProfilePick,
  outline: readonly Vector3[]
): HandleSpec[] {
  if (outline.length === 0) return [];
  const min = boxOfPoints(outline, Math.min);
  const max = boxOfPoints(outline, Math.max);
  const centre = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: max.z };
  const spread = Math.max((max.x - min.x) / 4, (max.y - min.y) / 4, 1);
  const key = keyOf(pick.sketchId, pick.regionFingerprint, 'axis');
  return [
    ...vectorChips('axisO', key, centre, spread),
    ...vectorChips('axisD', key, { ...centre, z: centre.z + spread }, spread)
  ];
}

function boxOfPoints(
  points: readonly Vector3[],
  pick: (...values: number[]) => number
): Vector3 {
  return {
    x: pick(...points.map((point) => point.x)),
    y: pick(...points.map((point) => point.y)),
    z: pick(...points.map((point) => point.z))
  };
}

/**
 * Where a helix's handles stand: as a revolve's, or — for a profile centred
 * on its axis, which a stored helix may be (its radius then sets it off) —
 * level with the profile, pointing any way square to the axis.
 */
function helixRigPlacement(
  outline: readonly Vector3[],
  axisLine: RevolveAxisCandidate
): { center: Vector3; axis: Vector3; startDirection: Vector3 } | null {
  const placement = revolveRigPlacement(outline, axisLine);
  if (placement) return placement;
  if (outline.length === 0) return null;
  const axis = unit(axisLine.direction);
  const middle = outline.reduce(
    (sum, point) => ({
      x: sum.x + point.x / outline.length,
      y: sum.y + point.y / outline.length,
      z: sum.z + point.z / outline.length
    }),
    { x: 0, y: 0, z: 0 }
  );
  const along = dot(
    {
      x: middle.x - axisLine.origin.x,
      y: middle.y - axisLine.origin.y,
      z: middle.z - axisLine.origin.z
    },
    axis
  );
  const reference =
    Math.abs(axis.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return {
    center: {
      x: axisLine.origin.x + axis.x * along,
      y: axisLine.origin.y + axis.y * along,
      z: axisLine.origin.z + axis.z * along
    },
    axis,
    startDirection: unit({
      x: axis.y * reference.z - axis.z * reference.y,
      y: axis.z * reference.x - axis.x * reference.z,
      z: axis.x * reference.y - axis.y * reference.x
    })
  };
}

/**
 * The rig a body turns on about an axis (a turn, a circular pattern). An
 * axis through the body's middle has no side for the rig to start from: it
 * then starts square to the axis, out to the farthest corner. Null only for
 * a body with no extent off the axis.
 */
function bodyTurnRig(
  body: BodyPick,
  axis: RevolveAxisCandidate
): RevolveRigPlacement | null {
  const placement = revolveRigPlacement(
    [body.min, body.max, centre(body)],
    axis
  );
  if (placement) return placement;
  const corners = boxCornersOf(body);
  const centred = helixRigPlacement(corners, axis);
  const reach = Math.max(
    ...corners.map((corner) => radialDistance(corner, axis))
  );
  return centred && reach > 1e-9 ? { ...centred, radius: reach * 1.15 } : null;
}

/**
 * The rig a profile turns on about an axis: as `revolveRigPlacement` places
 * it, or, for a profile whose middle is on the axis (a symmetric pair of
 * regions), square to the axis out to its farthest point.
 */
function profileTurnRig(
  outline: readonly Vector3[],
  axis: RevolveAxisCandidate
): RevolveRigPlacement | null {
  const placement = revolveRigPlacement(outline, axis);
  if (placement) return placement;
  const centred = helixRigPlacement(outline, axis);
  const reach = Math.max(
    0,
    ...outline.map((point) => radialDistance(point, axis))
  );
  return centred && reach > 1e-9 ? { ...centred, radius: reach * 1.15 } : null;
}

/** A box's eight corners. */
function boxCornersOf(box: { min: Vector3; max: Vector3 }): Vector3[] {
  const corners: Vector3[] = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) corners.push({ x, y, z });
    }
  }
  return corners;
}

/** How far a point stands from an axis line. */
function radialDistance(
  point: Vector3,
  axis: Pick<RevolveAxisCandidate, 'origin' | 'direction'>
): number {
  const direction = unit(axis.direction);
  const offset = {
    x: point.x - axis.origin.x,
    y: point.y - axis.origin.y,
    z: point.z - axis.origin.z
  };
  const along = dot(offset, direction);
  return Math.hypot(
    offset.x - direction.x * along,
    offset.y - direction.y * along,
    offset.z - direction.z * along
  );
}

/** A value as the card's text field would hold it. */
function text(value: ParamValue | undefined, fallback: number): string {
  return value === undefined ? String(fallback) : String(value);
}

/** A stored vector as the card's three text fields. */
function vectorText(vector: ParametricVector3): {
  x: string;
  y: string;
  z: string;
} {
  return { x: String(vector.x), y: String(vector.y), z: String(vector.z) };
}

function scaled(vector: Vector3, by: number): Vector3 {
  return { x: vector.x * by, y: vector.y * by, z: vector.z * by };
}

function faceAnchor(face: FacePick): Vector3 | null {
  return face.point ?? face.centroid ?? face.center ?? null;
}

function faceKey(face: FacePick): string {
  return `${face.bodyId}:${face.hash}`;
}

/** A length handle standing on a face, along its normal (or against it). */
function normalHandle(
  valueId: string,
  face: FacePick | undefined,
  sense: 1 | -1
): HandleSpec[] {
  const origin = face ? (face.centroid ?? face.center ?? face.point) : null;
  if (!face || !origin || !face.normal) return [];
  return [
    {
      valueId,
      kind: 'linear',
      key: `${faceKey(face)}:${valueId}:${sense}`,
      params: { origin, direction: scaled(unit(face.normal), sense) }
    }
  ];
}

/** A gear type whose teeth may twist: the others have no helix of their own. */
function gearTwists(state: InPlacePanelState): boolean {
  const type = state.options.gearType;
  return (
    type === undefined ||
    type === 'external' ||
    type === 'internal' ||
    type === 'rack'
  );
}

/** A worm or its wheel: the worm's thread sets the helix and the hand. */
function gearIsWorm(state: InPlacePanelState): boolean {
  const type = state.options.gearType;
  return (
    type === 'worm' ||
    type === 'worm-wheel' ||
    type === 'enveloping-worm' ||
    type === 'enveloping-wheel'
  );
}

/**
 * A gear type whose teeth stand round a pitch circle of `module × teeth`
 * across, so its teeth drag on that circle: spur, helical and ring gears,
 * a bevel at its heel, and a worm's wheel. A worm counts starts and a rack
 * runs straight.
 */
export function gearTeethOnPitchCircle(
  options: Readonly<Record<string, string>>
): boolean {
  const type = options.gearType ?? 'external';
  return (
    type === 'external' ||
    type === 'internal' ||
    type === 'bevel' ||
    type === 'worm-wheel' ||
    type === 'enveloping-wheel'
  );
}

/** The value a gear's chosen sizing reads its pitch from. */
export function gearPitchValueId(
  options: Readonly<Record<string, string>>
): 'module' | 'circularPitch' | 'diametralPitch' {
  return options.sizing === 'circular-pitch'
    ? 'circularPitch'
    : options.sizing === 'diametral-pitch'
      ? 'diametralPitch'
      : 'module';
}

/**
 * A gear's module in document units, from its sizing's pitch: a diametral
 * pitch counts teeth per inch in every unit system (the kernel adapter's
 * `gearModule`, which the main thread may not import).
 */
export function gearModuleOf(
  options: Readonly<Record<string, string>>,
  numbers: Readonly<Record<string, number>>,
  units: UnitSystem = 'mm'
): number {
  const id = gearPitchValueId(options);
  const pitch = numbers[id] ?? GEAR_PITCH_INITIALS[id];
  if (id === 'circularPitch') return pitch / Math.PI;
  if (id === 'diametralPitch') {
    return UNIT_TO_MM.inch / millimetresPerUnit(units) / pitch;
  }
  return pitch;
}

/** A pitch in `id`'s terms for a module in document units. */
function gearPitchFor(
  id: 'module' | 'circularPitch' | 'diametralPitch',
  module: number,
  units: UnitSystem
): number {
  if (id === 'circularPitch') return module * Math.PI;
  if (id === 'diametralPitch') {
    return UNIT_TO_MM.inch / millimetresPerUnit(units) / module;
  }
  return module;
}

const GEAR_PITCH_INITIALS = {
  module: 2,
  circularPitch: 2 * Math.PI,
  diametralPitch: 12.7
} as const;

/** A length to a few places, as the panel's summary reads it. */
function gearLength(value: number, units: UnitSystem): string {
  return `${Math.round(value * 1000) / 1000} ${units}`;
}

/** Another sizing keeps the tooth the same size, in its own terms. */
function gearSizingCarries(
  optionId: string,
  value: string,
  state: InPlacePanelState,
  ctx: InPlaceContext
): Record<string, { value: number; from: string }> | null {
  if (optionId !== 'sizing' || value === state.options.sizing) return null;
  const from = gearPitchValueId(state.options);
  const to = gearPitchValueId({ sizing: value });
  const units = ctx.units ?? 'mm';
  const module = gearModuleOf(state.options, state.numbers, units);
  if (!(module > 0)) return null;
  return { [to]: { value: gearPitchFor(to, module, units), from } };
}

/** The module a gear comes to, and its pitch diameter where it is plain. */
function gearSummary(
  state: InPlacePanelState,
  units: UnitSystem
): string | null {
  // Kept to the face, the Fit row's note already says what sizes it.
  if (state.options.fit === 'keep-diameter') return null;
  const module = gearModuleOf(state.options, state.numbers, units);
  if (!(module > 0)) return null;
  const parts = [`Module ${gearLength(module, units)}`];
  const type = state.options.gearType;
  const teeth = state.numbers.teeth ?? 20;
  if (type === 'rack') {
    parts.push(`Pitch ${gearLength(module * Math.PI, units)}`);
  } else if (type === 'worm' || type === 'enveloping-worm') {
    // An enveloping worm's pitch diameter and lead are at its throat.
    const factor = state.numbers.diameterFactor ?? 10;
    const starts = state.numbers.starts ?? 1;
    parts.push(`Pitch Ø ${gearLength(module * factor, units)}`);
    parts.push(`Lead ${gearLength(Math.PI * module * starts, units)}`);
  } else if (!gearTwists(state) || (state.numbers.helixAngleDeg ?? 0) === 0) {
    // A helical gear's diameters depend on how the kernel reads its module.
    parts.push(`Pitch Ø ${gearLength(module * teeth, units)}`);
  }
  return parts.join(' · ');
}

/**
 * U11: what Gear teeth's picked face decides, read out in Options as a
 * thread's is: the diameter it keeps (or the module it is set to), then how
 * much of the face the teeth run. Before a pick, what the sizing comes to.
 */
export function gearTeethSummary(
  state: InPlacePanelState,
  units: UnitSystem = 'mm',
  slots?: Pick<InPlaceSlots, 'faces'>,
  context?: InPlaceValueContext
): string | null {
  const geometry = threadFace(slots?.faces[0]);
  if (!geometry) return gearSummary(state, units);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const parts = [
    state.options.fit === 'module'
      ? (gearSummary(state, units) ?? '')
      : `Sized from the Ø${round(2 * geometry.radius)} ${units} face`
  ].filter((part) => part !== '');
  const offset = state.numbers.offset ?? 0;
  const length =
    state.numbers.faceWidth ?? Math.max(geometry.length - offset, 0);
  const held = lengthIsExplicit(
    geometry,
    { ...state.numbers, ...(context?.raws ?? {}) },
    state.numbers,
    context ?? { touched: ['faceWidth'] },
    'faceWidth'
  );
  const reached = threadReach({ held, offset, length, face: geometry });
  parts.push(
    reached.near && reached.far
      ? `Teeth run the full ${round(geometry.length)} ${units}`
      : `Teeth run ${round(length)} of ${round(geometry.length)} ${units}`
  );
  return parts.join(' · ');
}

const GEAR_SIZING_OPTION: OptionSpec = {
  id: 'sizing',
  label: 'Size by',
  // Kept to the face's diameter, the tooth size is not chosen.
  when: (state) => state.options.fit !== 'keep-diameter',
  choices: [
    { value: 'module', label: 'Module' },
    { value: 'circular-pitch', label: 'Circular' },
    { value: 'diametral-pitch', label: 'Diametral' }
  ],
  initial: 'module'
};

/** Tooth size and form, shared by both gear commands. */
const GEAR_TOOTH_VALUES: ValueSpec[] = [
  {
    id: 'teeth',
    label: 'Teeth',
    unit: 'count',
    initial: 20,
    integer: true,
    min: 1,
    max: 1000
  },
  // The pitch the sizing reads is a chip of its own, so each shows in the
  // panel only while it is the one sized by.
  {
    id: 'module',
    label: 'Module',
    unit: 'length',
    initial: GEAR_PITCH_INITIALS.module,
    min: 0,
    exclusive: 'min',
    note: 'Pitch diameter over teeth: the tooth size'
  },
  {
    id: 'circularPitch',
    label: 'Circular pitch',
    unit: 'length',
    initial: GEAR_PITCH_INITIALS.circularPitch,
    min: 0,
    exclusive: 'min',
    note: 'Tooth to tooth along the pitch circle'
  },
  {
    id: 'diametralPitch',
    label: 'Diametral pitch',
    unit: 'count',
    initial: GEAR_PITCH_INITIALS.diametralPitch,
    min: 0,
    exclusive: 'min',
    suffix: '/in',
    note: 'Teeth per inch of pitch diameter, in every unit system'
  },
  {
    id: 'pressureAngleDeg',
    label: 'Pressure angle',
    unit: 'angle',
    initial: 20,
    min: 0,
    max: 45,
    exclusive: 'min',
    inOptions: true,
    note: 'The flank angle at the pitch circle; mating gears share it'
  },
  {
    id: 'profileShift',
    label: 'Profile shift',
    unit: 'count',
    initial: 0,
    min: -2,
    max: 2,
    inOptions: true,
    suffix: '× m',
    step: 0.05,
    note: 'Moves the teeth out (+) or in (−), in modules',
    when: (state) => gearTwists(state)
  },
  {
    id: 'backlash',
    label: 'Backlash',
    unit: 'length',
    initial: 0,
    min: 0,
    inOptions: true,
    note: 'Thins each tooth so a meshing pair has play'
  },
  {
    id: 'phaseDeg',
    label: 'Phase',
    unit: 'angle',
    initial: 0,
    inOptions: true,
    note: 'Turns the teeth about the axis, to line up with a mate'
  },
  {
    id: 'helixAngleDeg',
    label: 'Helix angle',
    unit: 'angle',
    initial: 0,
    min: 0,
    max: 45,
    inOptions: true,
    note: '0° is a spur gear; above it the teeth twist',
    when: (state) => gearTwists(state)
  }
];

/** Both gear commands' tooth form, folded shut: set once, seldom changed. */
const GEAR_FORM_SECTIONS: readonly InPlacePanelSection[] = [
  {
    label: 'Helix',
    boxed: true,
    compact: true,
    items: ['helixAngleDeg', 'hand', 'helix']
  },
  // Set once for a mate and rarely changed: folded, as the Thread's More.
  {
    label: 'More',
    collapsed: true,
    compact: true,
    items: ['pressureAngleDeg', 'profileShift', 'backlash', 'phaseDeg']
  }
];

/** A helical gear's hand; read only while the helix angle is above 0. */
const GEAR_HAND_OPTION: OptionSpec = {
  id: 'hand',
  label: 'Hand',
  choices: [
    {
      value: 'right',
      label: 'Right'
    },
    {
      value: 'left',
      label: 'Left'
    }
  ],
  initial: 'right',
  // A worm's hand winds its thread, with or without a helix angle.
  when: (state) =>
    gearIsWorm(state) ||
    (gearTwists(state) && (state.numbers.helixAngleDeg ?? 0) > 0)
};

/** A helical gear's helix: one hand, or both meeting at mid-width. */
const GEAR_HELIX_OPTION: OptionSpec = {
  id: 'helix',
  label: 'Helix',
  choices: [
    { value: 'single', label: 'Single' },
    {
      value: 'herringbone',
      label: 'Herringbone',
      tip: 'V-shaped teeth'
    }
  ],
  initial: 'single',
  when: (state) => gearTwists(state) && (state.numbers.helixAngleDeg ?? 0) > 0
};

/** A worm wheel's blank; read only on a worm wheel. */
const GEAR_THROAT_OPTION: OptionSpec = {
  id: 'throat',
  label: 'Throat',
  choices: [
    { value: 'plain', label: 'Plain' },
    {
      value: 'throated',
      label: 'Throated',
      tip: 'Tips wrap the worm'
    }
  ],
  initial: 'plain',
  when: (state) => state.options.gearType === 'worm-wheel'
};

/** Optional tooth-form fields: stored once set, else the kernel default. */
const GEAR_FORM_FIELDS = [
  'pressureAngleDeg',
  'profileShift',
  'backlash',
  'phaseDeg',
  'helixAngleDeg'
] as const;

/** The size and form fields of a gear request, from the bar's values. */
function gearToothFields(
  values: Record<string, ParamValue>,
  options: Record<string, string>,
  ctx: InPlaceContext,
  withPitch: boolean
): Pick<
  GearRequest,
  | 'sizing'
  | 'pitch'
  | 'teeth'
  | 'hand'
  | 'herringbone'
  | (typeof GEAR_FORM_FIELDS)[number]
> {
  const sizing =
    options.sizing === 'diametral-pitch' || options.sizing === 'circular-pitch'
      ? options.sizing
      : 'module';
  const saved = ctx.saved?.featureKind === 'gear' ? ctx.saved : null;
  const touched = new Set(ctx.touched ?? []);
  const form: Partial<Record<(typeof GEAR_FORM_FIELDS)[number], ParamValue>> =
    {};
  for (const field of GEAR_FORM_FIELDS) {
    const value = values[field];
    if (
      value !== undefined &&
      (touched.has(field) || saved?.[field] !== undefined)
    ) {
      form[field] = value;
    }
  }
  // The hand is stored with a helix once chosen, or as it was stored.
  const hand =
    form.helixAngleDeg !== undefined &&
    (options.hand === 'left' || saved?.hand !== undefined)
      ? {
          hand: options.hand === 'left' ? ('left' as const) : ('right' as const)
        }
      : {};
  const herringbone =
    form.helixAngleDeg !== undefined && options.helix === 'herringbone'
      ? { herringbone: true }
      : {};
  return {
    sizing,
    ...(withPitch
      ? {
          pitch:
            sizing === 'module'
              ? (values.module ?? GEAR_PITCH_INITIALS.module)
              : sizing === 'circular-pitch'
                ? (values.circularPitch ?? GEAR_PITCH_INITIALS.circularPitch)
                : (values.diametralPitch ?? GEAR_PITCH_INITIALS.diametralPitch)
        }
      : {}),
    teeth: values.teeth ?? 20,
    ...form,
    ...hand,
    ...herringbone
  };
}

/** Where a gear on a plane stands: its center, axis and a radial direction. */
function gearFrame(
  plane: PlanePick | null
): { origin: Vector3; normal: Vector3; radial: Vector3 } | null {
  if (!plane || plane.kind === 'datum') return null;
  const normal = unit(plane.normal);
  const seed =
    Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const along = dot(seed, normal);
  const radial = unit({
    x: seed.x - normal.x * along,
    y: seed.y - normal.y * along,
    z: seed.z - normal.z * along
  });
  return { origin: plane.origin, normal, radial };
}

/**
 * A new gear (M14) standing on a plane: its first cap on the plane, its
 * axis along the plane's normal.
 */
const gear: InPlaceToolSpec = {
  id: 'gear',
  title: 'Gear',
  profileMode: 'none',
  wantsPlane: true,
  wantsAxis: false,
  wantsPath: false,
  values: [
    ...GEAR_TOOTH_VALUES,
    {
      id: 'faceWidth',
      label: 'Face width',
      unit: 'length',
      initial: 10,
      min: 0,
      exclusive: 'min'
    },
    {
      id: 'boreDiameter',
      label: 'Bore',
      unit: 'length',
      initial: 0,
      min: 0,
      inOptions: true,
      note: 'A shaft hole through the gear; 0 leaves it solid',
      // A ring and a rack have no hub to bore.
      when: (state) =>
        state.options.gearType !== 'internal' &&
        state.options.gearType !== 'rack'
    },
    {
      id: 'rimDiameter',
      label: 'Rim diameter',
      unit: 'length',
      initial: 52,
      min: 0,
      exclusive: 'min',
      inOptions: true,
      note: 'The outside of the ring the inner teeth are cut in',
      when: (state) => state.options.gearType === 'internal'
    },
    {
      id: 'mateTeeth',
      label: 'Mate teeth',
      unit: 'count',
      initial: 20,
      integer: true,
      min: 4,
      max: 1000,
      inOptions: true,
      note: 'The teeth on the bevel gear this one meshes with',
      when: (state) => state.options.gearType === 'bevel'
    },
    {
      id: 'shaftAngleDeg',
      label: 'Shaft angle',
      unit: 'angle',
      initial: 90,
      min: 0,
      max: 180,
      exclusive: true,
      inOptions: true,
      note: 'The angle between the two gears’ shafts',
      when: (state) => state.options.gearType === 'bevel'
    },
    {
      id: 'starts',
      label: 'Starts',
      unit: 'count',
      initial: 1,
      integer: true,
      min: 1,
      max: 10,
      inOptions: true,
      note: 'Threads wound side by side on the worm',
      when: (state) => gearIsWorm(state)
    },
    {
      id: 'diameterFactor',
      label: 'Diameter factor',
      unit: 'count',
      initial: 10,
      min: 0,
      exclusive: 'min',
      inOptions: true,
      suffix: 'q',
      note: 'The worm’s pitch diameter over its module',
      when: (state) => gearIsWorm(state)
    },
    {
      // 0 leaves a throated wheel's outside diameter to the kernel default.
      id: 'outsideDiameter',
      label: 'Outside diameter',
      unit: 'length',
      initial: 0,
      min: 0,
      inOptions: true,
      note: 'Across the tips either side of the throat; 0 is the kernel’s default',
      when: (state) =>
        (state.options.gearType === 'worm-wheel' &&
          state.options.throat === 'throated') ||
        state.options.gearType === 'enveloping-wheel'
    },
    {
      // The worm that cuts an enveloping wheel, centered across its face.
      id: 'wormLength',
      label: 'Worm length',
      unit: 'length',
      initial: 24,
      min: 0,
      exclusive: 'min',
      inOptions: true,
      note: 'The enveloping worm that drives it, centered across its face',
      when: (state) => state.options.gearType === 'enveloping-wheel'
    }
  ],
  layout: [
    {
      label: 'Gear',
      boxed: true,
      compact: true,
      items: [
        'gearType',
        'sizing',
        'throat',
        'teeth',
        'starts',
        'module',
        'circularPitch',
        'diametralPitch',
        'faceWidth',
        'diameterFactor',
        'wormLength',
        'outsideDiameter'
      ]
    },
    {
      label: 'Mate',
      boxed: true,
      compact: true,
      items: ['mateTeeth', 'shaftAngleDeg']
    },
    {
      label: 'Hub',
      boxed: true,
      compact: true,
      items: ['boreDiameter', 'rimDiameter']
    },
    ...GEAR_FORM_SECTIONS
  ],
  summary: gearSummary,
  optionCarries: gearSizingCarries,
  options: [
    {
      id: 'gearType',
      label: 'Gear',
      choices: [
        {
          value: 'external',
          label: 'External',
          tip: 'Spur or helical'
        },
        {
          value: 'internal',
          label: 'Internal (ring)',
          tip: 'Teeth inside a rim'
        },
        {
          value: 'rack',
          label: 'Rack',
          tip: 'Straight teeth on the plane'
        },
        {
          value: 'bevel',
          label: 'Bevel',
          tip: 'Meshes at a shaft angle'
        },
        {
          value: 'worm',
          label: 'Worm',
          tip: 'Drives a worm wheel'
        },
        {
          value: 'worm-wheel',
          label: 'Worm wheel',
          tip: 'Meshes with a worm'
        },
        {
          value: 'enveloping-worm',
          label: 'Enveloping worm',
          tip: 'Hourglass worm'
        },
        {
          value: 'enveloping-wheel',
          label: 'Enveloping wheel',
          tip: 'Meshes with an enveloping worm'
        }
      ],
      initial: 'external'
    },
    GEAR_SIZING_OPTION,
    GEAR_HAND_OPTION,
    GEAR_HELIX_OPTION,
    GEAR_THROAT_OPTION
  ],
  defaults(_slots, _ctx, numbers): Record<string, number> {
    // A rim that clears an internal gear's roots with four modules to spare.
    const module = numbers.module ?? 2;
    const teeth = numbers.teeth ?? 20;
    return { rimDiameter: module * (teeth + 10.5) };
  },
  hint(slots, options) {
    // Module and teeth are on the placed gear: the summary names them
    // before there is a field to change them, so the hint says where it is.
    if (!slots.plane)
      return 'Pick a plane or flat face · then set module and teeth on the gear';
    if (slots.plane.kind === 'datum') {
      return 'Pick a ghost plane or flat face instead';
    }
    return gearTeethOnPitchCircle(options ?? {})
      ? 'Drag the teeth arrow to add teeth, or the face width · click a chip to type'
      : 'Drag the face width · click a chip to type';
  },
  ready: (slots) => gearFrame(slots.plane) !== null,
  request(slots, values, options, ctx, numbers) {
    const frame = gearFrame(slots.plane);
    if (!frame) return null;
    const gearType =
      options.gearType === 'internal' ||
      options.gearType === 'rack' ||
      options.gearType === 'bevel' ||
      options.gearType === 'worm' ||
      options.gearType === 'worm-wheel' ||
      options.gearType === 'enveloping-worm' ||
      options.gearType === 'enveloping-wheel'
        ? options.gearType
        : 'external';
    // An edited gear's own placement goes back as stored, expressions and
    // all, until another plane is picked.
    const saved =
      ctx.saved?.featureKind === 'gear' && slots.plane?.kind === 'saved'
        ? ctx.saved
        : null;
    const bore = numbers?.boreDiameter ?? 0;
    const toothFields = gearToothFields(values, options, ctx, true);
    if (gearType === 'bevel') {
      // The straight bevel form has no shift and no helix.
      const {
        profileShift: _shift,
        helixAngleDeg: _helix,
        hand: _hand,
        herringbone: _herringbone,
        ...bevelFields
      } = toothFields;
      return {
        tool: 'gear',
        gear: {
          gearType,
          ...bevelFields,
          mateTeeth: values.mateTeeth ?? 20,
          ...(values.shaftAngleDeg !== undefined &&
          (ctx.touched?.includes('shaftAngleDeg') ||
            (ctx.saved?.featureKind === 'gear' &&
              ctx.saved.shaftAngleDeg !== undefined))
            ? { shaftAngleDeg: values.shaftAngleDeg }
            : {}),
          faceWidth: values.faceWidth ?? 10,
          origin: saved?.origin ? { ...saved.origin } : { ...frame.origin },
          axis: saved?.axis ? { ...saved.axis } : { ...frame.normal },
          ...(saved?.xDirection ? { xDirection: { ...saved.xDirection } } : {}),
          ...(bore > 0 ? { boreDiameter: values.boreDiameter ?? bore } : {})
        }
      };
    }
    if (
      gearType === 'worm' ||
      gearType === 'worm-wheel' ||
      gearType === 'enveloping-worm' ||
      gearType === 'enveloping-wheel'
    ) {
      // The thread's lead sets the helix and the worm's hand winds it, so a
      // worm gear has no shift, helix angle or herringbone of its own.
      const {
        profileShift: _shift,
        helixAngleDeg: _helix,
        hand: _hand,
        herringbone: _herringbone,
        teeth,
        ...wormFields
      } = toothFields;
      const savedGear = ctx.saved?.featureKind === 'gear' ? ctx.saved : null;
      const starts = values.starts ?? 1;
      const throated =
        gearType === 'worm-wheel' && options.throat === 'throated';
      // An enveloping wheel always wraps its worm, so it takes an outside
      // diameter without a throat option, and the length of that worm.
      const enveloped = gearType === 'enveloping-wheel';
      const outside = numbers?.outsideDiameter ?? 0;
      return {
        tool: 'gear',
        gear: {
          gearType,
          ...wormFields,
          // A worm's teeth are its starts; an enveloping worm also carries
          // the teeth of the wheel it wraps, a wheel the starts of its worm.
          ...(gearType === 'worm'
            ? { teeth: starts }
            : gearType === 'enveloping-worm'
              ? { teeth: starts, mateTeeth: teeth }
              : { teeth, mateTeeth: starts }),
          diameterFactor: values.diameterFactor ?? 10,
          ...(throated ? { throated: true } : {}),
          ...((throated || enveloped) && outside > 0
            ? { outsideDiameter: values.outsideDiameter ?? outside }
            : {}),
          ...(enveloped ? { wormLength: values.wormLength ?? 24 } : {}),
          ...(options.hand === 'left' || savedGear?.hand !== undefined
            ? {
                hand:
                  options.hand === 'left'
                    ? ('left' as const)
                    : ('right' as const)
              }
            : {}),
          faceWidth: values.faceWidth ?? 10,
          origin: saved?.origin ? { ...saved.origin } : { ...frame.origin },
          axis: saved?.axis ? { ...saved.axis } : { ...frame.normal },
          ...(saved?.xDirection ? { xDirection: { ...saved.xDirection } } : {}),
          ...(bore > 0 ? { boreDiameter: values.boreDiameter ?? bore } : {})
        }
      };
    }
    return {
      tool: 'gear',
      gear: {
        gearType,
        ...toothFields,
        faceWidth: values.faceWidth ?? 10,
        origin: saved?.origin ? { ...saved.origin } : { ...frame.origin },
        axis: saved?.axis ? { ...saved.axis } : { ...frame.normal },
        ...(saved?.xDirection ? { xDirection: { ...saved.xDirection } } : {}),
        ...(gearType === 'external' && bore > 0
          ? { boreDiameter: values.boreDiameter ?? bore }
          : {}),
        ...(gearType === 'internal'
          ? { rimDiameter: values.rimDiameter ?? 52 }
          : {})
      }
    };
  },
  handles(slots, values, ctx, options) {
    const frame = gearFrame(slots.plane);
    if (!frame) return [];
    const { origin, normal, radial } = frame;
    const base = keyOf('gear', origin.x, origin.y, origin.z);
    // A worm's tip circle follows its diameter factor, and its count chip
    // is its starts.
    const worm =
      options.gearType === 'worm' || options.gearType === 'enveloping-worm';
    const pitch = gearPitchValueId(options);
    const reach =
      (gearModuleOf(options, values, ctx.units) *
        ((worm ? (values.diameterFactor ?? 10) : (values.teeth ?? 20)) + 2)) /
      2;
    const count = worm ? 'starts' : 'teeth';
    const at = (by: number): Vector3 => ({
      x: origin.x + radial.x * by,
      y: origin.y + radial.y * by,
      z: origin.z + radial.z * by
    });
    const module = gearModuleOf(options, values, ctx.units);
    // U11: the teeth drag on the gear itself. An arrow from the axis whose
    // head stands on the pitch circle (half a module out per tooth), so
    // dragging it out adds teeth at the same module and the gear grows, as a
    // coil's end winds turns at the same spacing. A worm's count is its
    // starts and a rack has no circle: those stay chips.
    const teethOnCircle = gearTeethOnPitchCircle(options) && module > 0;
    // A helical gear's module is its normal module: the kernel stands its
    // teeth on the transverse pitch circle, module / cos β per tooth across.
    const helix =
      gearTwists({ options, numbers: values }) &&
      (values.helixAngleDeg ?? 0) > 0
        ? ((values.helixAngleDeg ?? 0) * Math.PI) / 180
        : 0;
    const perTooth = module / (2 * Math.cos(helix));
    return [
      {
        valueId: 'faceWidth',
        kind: 'linear',
        key: `${base}:faceWidth`,
        params: { origin, direction: normal }
      },
      teethOnCircle
        ? {
            valueId: 'teeth',
            kind: 'linear',
            // Rebuilt when the module or helix changes: the arrow's scale
            // is the pitch radius per tooth.
            key: keyOf(base, 'teeth', radial.x, radial.y, radial.z, perTooth),
            params: { origin, direction: radial, scale: perTooth },
            step: 1
          }
        : {
            valueId: count,
            kind: 'chip',
            key: `${base}:${count}`,
            params: { anchor: at(reach * 1.15) }
          },
      {
        // The pitch the sizing reads, so the chip edits what is built.
        valueId: pitch,
        kind: 'chip',
        key: `${base}:${pitch}`,
        ...(pitch === 'diametralPitch' ? { label: 'Diametral pitch' } : {}),
        params: { anchor: at(-reach * 1.15) }
      }
    ];
  }
};

/**
 * Gear teeth (M14) on a body's cylindrical face, outside teeth on a boss and
 * inside teeth in a bore: along the whole face, or over part of it (schema
 * v55) from the end picked nearer, the rest left as collars. Their length
 * drags and types as a thread's does.
 */
const gearTeethSpan = faceSpan('faceWidth', 'Teeth here run');

const gearTeeth: InPlaceToolSpec = {
  id: 'gear-teeth',
  title: 'Gear teeth',
  profileMode: 'none',
  faceMode: 'one',
  faceFilter: 'cylindrical',
  wantsAxis: false,
  wantsPath: false,
  values: [
    ...GEAR_TOOTH_VALUES,
    {
      id: 'faceWidth',
      label: 'Length',
      unit: 'length',
      initial: 10,
      min: 0,
      exclusive: true,
      note: 'Stop short of the face’s end for partial teeth'
    },
    {
      id: 'offset',
      label: 'Offset',
      unit: 'length',
      initial: 0,
      min: 0,
      inOptions: true,
      note: 'Gap before the teeth'
    }
  ],
  options: [
    {
      id: 'side',
      label: 'Side',
      choices: [
        { value: 'outside', label: 'Outside' },
        { value: 'inside', label: 'Inside' }
      ],
      initial: 'outside'
    },
    {
      id: 'fit',
      label: 'Fit',
      choices: [
        {
          value: 'keep-diameter',
          label: 'Keep diameter',
          tip: 'Module follows the teeth'
        },
        {
          value: 'module',
          label: 'Set module',
          tip: 'Turns the boss down or opens the bore'
        }
      ],
      initial: 'keep-diameter'
    },
    GEAR_SIZING_OPTION,
    GEAR_HAND_OPTION,
    GEAR_HELIX_OPTION
  ],
  layout: [
    {
      label: 'Teeth',
      boxed: true,
      compact: true,
      items: [
        'side',
        'fit',
        'sizing',
        'teeth',
        'module',
        'circularPitch',
        'diametralPitch'
      ]
    },
    {
      label: 'Length',
      boxed: true,
      compact: true,
      items: ['faceWidth', 'offset']
    },
    ...GEAR_FORM_SECTIONS
  ],
  summary: gearTeethSummary,
  optionCarries: gearSizingCarries,
  ...gearTeethSpan.behaviour,
  hint(slots, options) {
    if (slots.faces.length === 0) return 'Pick a boss or bore';
    return options?.fit === 'module'
      ? 'Click the teeth or pitch to type'
      : 'Click the teeth to type';
  },
  ready: (slots) => slots.faces.length > 0,
  request(slots, values, options, ctx, numbers) {
    const face = slots.faces[0];
    if (!face) return null;
    const byModule = options.fit === 'module';
    // Over part of the face: its length once set short, its offset once
    // set, and the end it starts at whenever either is stored.
    const { partial, from, storedAnchor } = gearTeethSpan.extent(
      face,
      values,
      ctx,
      numbers
    );
    const offset = values.offset || undefined;
    const span = {
      ...(partial && { faceWidth: values.faceWidth ?? 10 }),
      ...(offset !== undefined && { offset }),
      ...((partial || offset !== undefined) &&
        (from === 'end' || storedAnchor === 'start') && { anchor: from! })
    };
    return {
      tool: 'gear',
      gear: {
        gearType: options.side === 'inside' ? 'internal' : 'external',
        ...gearToothFields(values, options, ctx, byModule),
        ...(byModule ? { fit: 'module' as const } : {}),
        ...span,
        targetBodyId: face.bodyId,
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {})
      }
    };
  },
  handles(slots, values, ctx, options) {
    const face = slots.faces[0];
    const anchor = face?.point ?? face?.centroid ?? face?.center;
    if (!face || !anchor) return [];
    const base = keyOf('gear-teeth', face.bodyId, face.hash);
    return [
      ...gearTeethSpan.arrow(face, values, ctx, 'gear-teeth'),
      {
        valueId: 'teeth',
        kind: 'chip',
        key: `${base}:teeth`,
        params: { anchor }
      },
      ...(options.fit === 'module'
        ? [
            {
              valueId: gearPitchValueId(options),
              kind: 'chip' as const,
              key: `${base}:${gearPitchValueId(options)}`,
              ...(gearPitchValueId(options) === 'diametralPitch'
                ? { label: 'Diametral pitch' }
                : {}),
              params: {
                anchor: { x: anchor.x, y: anchor.y, z: anchor.z + 1 }
              }
            }
          ]
        : [])
    ];
  }
};

const hole: InPlaceToolSpec = {
  id: 'hole',
  title: 'Hole',
  profileMode: 'none',
  faceMode: 'one',
  faceFilter: 'planar',
  refusedInputs: holeRefusedInputs,
  wantsAxis: false,
  // M01: its path is the sketch points it is drilled at, clicked one by one
  // under Position → Sketch points.
  wantsPath: true,
  values: [
    {
      id: 'diameter',
      label: '⌀',
      unit: 'length',
      initial: 6,
      min: 0,
      exclusive: true,
      // Its handle stands on the picked face; typed before there is one, the
      // first preview is already the size meant.
      inOptions: true,
      when: (state) => !holeStandardOn(state.options)
    },
    {
      id: 'depth',
      label: 'Depth',
      unit: 'length',
      initial: 10,
      min: 0,
      exclusive: true
    },
    // The step's sizes, on chips while its style is chosen. Until one is
    // set it follows the bore, as the card's defaults did.
    // Any positive size, as the card's validation takes it (a step's
    // diameter must also clear the bore, which the preview refuses by name).
    {
      id: 'counterboreDiameter',
      label: 'Counterbore ⌀',
      unit: 'length',
      initial: 10.8,
      min: 0,
      exclusive: true
    },
    {
      id: 'counterboreDepth',
      label: 'Counterbore depth',
      unit: 'length',
      initial: 3,
      min: 0,
      exclusive: true
    },
    {
      id: 'countersinkDiameter',
      label: 'Countersink ⌀',
      unit: 'length',
      initial: 12,
      min: 0,
      exclusive: true
    },
    {
      // The full included angle, strictly between 0° and 180°, as the
      // card's validation takes it.
      id: 'countersinkAngleDeg',
      label: 'Countersink angle',
      unit: 'angle',
      initial: 90,
      min: 0,
      max: 180,
      exclusive: true
    },
    // A typed position, measured on the face from its anchor.
    { id: 'positionU', label: 'U', unit: 'length', initial: 0 },
    { id: 'positionV', label: 'V', unit: 'length', initial: 0 },
    // M01 (schema v66): how far a tapped hole's thread runs from the entry;
    // the whole bore until it is dragged short.
    {
      id: 'tapLength',
      label: 'Thread',
      unit: 'length',
      initial: 10,
      min: 0,
      exclusive: true
    }
  ],
  options: [
    {
      id: 'place',
      label: 'Position',
      choices: [
        { value: 'clicked', label: 'Clicked' },
        { value: 'typed', label: 'Typed' },
        {
          value: 'points',
          label: 'Sketch points',
          tip: "One hole at each clicked point of a sketch on the face's plane"
        }
      ],
      initial: 'clicked'
    },
    {
      id: 'depthMode',
      label: 'Depth',
      choices: [
        { value: 'through', label: 'Through all' },
        { value: 'blind', label: 'Blind' }
      ],
      initial: 'through'
    },
    {
      id: 'style',
      label: 'Style',
      choices: [
        { value: 'simple', label: 'Simple' },
        { value: 'counterbore', label: 'Counterbore' },
        { value: 'countersink', label: 'Countersink' }
      ],
      initial: 'simple'
    },
    // M01 (schema v65): a standard size, whose table gives the diameter.
    {
      id: 'standard',
      label: 'Standard',
      choices: [
        {
          value: 'none',
          label: 'Any',
          tip: 'The diameter as dragged or typed'
        },
        { value: 'iso', label: 'ISO metric' },
        { value: 'ansi', label: 'ANSI inch' }
      ],
      initial: 'none'
    },
    {
      id: 'isoSize',
      label: 'Screw',
      choices: ISO_HOLE_SIZES.map((size) => ({ value: size, label: size })),
      initial: 'M6',
      when: (state) => state.options.standard === 'iso'
    },
    {
      id: 'ansiSize',
      label: 'Screw',
      choices: ANSI_HOLE_SIZES.map((size) => ({ value: size, label: size })),
      initial: '1/4',
      when: (state) => state.options.standard === 'ansi'
    },
    {
      id: 'holeFor',
      label: 'For',
      choices: [
        {
          value: 'clearance',
          label: 'Clearance',
          tip: 'The screw passes through'
        },
        {
          value: 'tap-drill',
          label: 'Tap drill',
          tip: 'Drilled to be tapped for the screw'
        }
      ],
      initial: 'clearance',
      when: (state) => holeStandardOn(state.options)
    },
    {
      id: 'fit',
      label: 'Fit',
      choices: [
        { value: 'close', label: 'Close' },
        { value: 'normal', label: 'Normal' },
        { value: 'loose', label: 'Loose' }
      ],
      initial: 'normal',
      when: (state) =>
        state.options.standard === 'iso' &&
        state.options.holeFor !== 'tap-drill'
    },
    {
      id: 'ansiFit',
      label: 'Fit',
      choices: [
        { value: 'close', label: 'Close' },
        { value: 'normal', label: 'Free' }
      ],
      initial: 'normal',
      when: (state) =>
        state.options.standard === 'ansi' &&
        state.options.holeFor !== 'tap-drill'
    },
    // M01 (schema v66): a tap drill tapped with its standard's thread.
    {
      id: 'tap',
      label: 'Thread',
      choices: [
        { value: 'none', label: 'Drill only' },
        {
          value: 'tapped',
          label: 'Tapped',
          tip: "Cuts the screw's thread into the bore"
        }
      ],
      initial: 'none',
      when: (state) =>
        holeStandardOn(state.options) && state.options.holeFor === 'tap-drill'
    },
    {
      id: 'tapFit',
      label: 'Thread fit',
      choices: [
        {
          value: 'document',
          label: 'Document',
          tip: "The document's print clearance, or none"
        },
        { value: 'exact', label: 'Exact', tip: 'No clearance' }
      ],
      initial: 'document',
      when: (state) =>
        holeTappedChosen(state.options) && state.options.tapForm !== 'cosmetic'
    },
    // M01 (schema v67): a thread cut, or described for drawings only.
    {
      id: 'tapForm',
      label: 'Thread form',
      choices: [
        { value: 'modeled', label: 'Modeled', tip: 'Cuts the thread' },
        {
          value: 'cosmetic',
          label: 'Cosmetic',
          tip: 'Keeps the tap-drill bore; drawings call the thread out'
        }
      ],
      initial: 'modeled',
      when: (state) => holeTappedChosen(state.options)
    }
  ],
  layout: [
    {
      boxed: true,
      compact: true,
      items: [
        'style',
        'depthMode',
        'place',
        'standard',
        'isoSize',
        'ansiSize',
        'holeFor',
        'fit',
        'ansiFit',
        'tap',
        'tapForm',
        'tapFit',
        'diameter',
        'depth',
        'counterboreDiameter',
        'counterboreDepth',
        'countersinkDiameter',
        'countersinkAngleDeg',
        'positionU',
        'positionV',
        'tapLength'
      ]
    }
  ],
  defaults: (slots, ctx, numbers, options) => ({
    ...((options && holeStandardStepSizes(options, ctx.units)) ??
      holeStepSizes(numbers.diameter ?? 6)),
    // A thread runs the whole bore until it is dragged short: below a
    // counterbore or countersink, to a blind floor or out the far side.
    ...(options && holeTappedChosen(options)
      ? { tapLength: holeWholeThreadLength(slots, ctx, numbers, options) }
      : {})
  }),
  optionCarries(optionId, value, state, ctx, slots) {
    // U01: a clicked hole switched to Typed stays where it stands, its U and
    // V reading the position it was built at, instead of jumping to (0, 0).
    // Typed chosen again keeps the U and V already typed.
    if (optionId !== 'place' || value !== 'typed') return null;
    if (state.options.place === 'typed') return null;
    const face = slots?.faces[0];
    if (!face || face.savedPosition) return null;
    const placed = holeClickedPosition(face, ctx);
    if (!placed) return null;
    return {
      positionU: { value: Number(placed.u), from: 'positionU' },
      positionV: { value: Number(placed.v), from: 'positionV' }
    };
  },
  hint(slots, options, ctx) {
    if (slots.faces.length === 0) return 'Click a flat face';
    // A standard size sets the diameter: there is none to drag. Its size
    // reads as the Options and chips read lengths: in the display unit,
    // named when that is not the stored one (I03).
    const shownUnits = ctx?.displayUnits ?? ctx?.units;
    const drag =
      options && holeStandardOn(options)
        ? ` · ${holeStandardLabel(holeStandardFromChoices(options)!)}${
            ctx?.units && shownUnits
              ? shownUnits === ctx.units
                ? ` ⌀ ${formatHoleDiameter(holeStandardChosenDiameter(options, ctx.units)!)}`
                : ` ⌀ ${roundShownLength(holeStandardChosenDiameter(options, shownUnits)!)} ${displayLengthName(shownUnits)}`
              : ''
          }`
        : ' · drag the diameter';
    if (options?.place === 'points') {
      // How many it will drill, so a batch can be checked before Done
      // (#2123): a click a chip took instead is missing from the count.
      const picked = holePointsPicked(slots)?.pointIds.length ?? 0;
      return picked === 0
        ? 'Click the sketch points to drill at'
        : `Click more points · ${picked} picked${drag}`;
    }
    if (options?.place === 'typed') {
      return `Click U and V to place it${drag}`;
    }
    return `Click to move it${drag}`;
  },
  ready: (slots, options) =>
    slots.faces.length > 0 &&
    (options?.place !== 'points' || holePointsPicked(slots) !== null),
  request(slots, values, options, ctx, numbers) {
    const face = slots.faces[0];
    if (!face || !face.normal) return null;
    // M01 (schema v64): the sketch points it is drilled at, if so placed.
    const points = options.place === 'points' ? holePointsPicked(slots) : null;
    if (options.place === 'points' && !points) return null;
    const saved = ctx.saved?.featureKind === 'hole' ? ctx.saved : null;
    // Rounded to the sketch snap, exactly as the card placed a clicked hole;
    // a typed one as typed, expressions and all.
    // On sketch points the position is stored as it was, but not read.
    const position =
      options.place === 'typed' ||
      (options.place === 'points' && !(face.savedPosition && saved))
        ? { u: text(values.positionU, 0), v: text(values.positionV, 0) }
        : face.savedPosition && saved
          ? {
              u: String(saved.position.u),
              v: String(saved.position.v)
            }
          : holeClickedPosition(face, ctx);
    // Unset step sizes derive from the bore's value, a typed expression's
    // too; a chip's value, typed or derived, is stored as it stands.
    // M01 (schema v65): a standard's table gives the diameter, stored too.
    const standard = holeStandardFromChoices(options);
    const standardDiameter = holeStandardChosenDiameter(options, ctx.units);
    const derived =
      holeStandardStepSizes(options, ctx.units) ??
      holeStepSizes(
        numbers?.diameter ??
          (typeof values.diameter === 'number' ? values.diameter : 6)
      );
    const step = (id: keyof typeof derived) => text(values[id], derived[id]);
    return {
      tool: 'modeling',
      state: {
        operation: 'hole',
        value: {
          name: 'Hole',
          targetBodyId: face.bodyId,
          faceHash: face.hash,
          ...savedReference(face),
          style: (options.style ?? 'simple') as
            'simple' | 'counterbore' | 'countersink',
          diameter:
            standardDiameter === null
              ? text(values.diameter, 6)
              : formatHoleDiameter(standardDiameter),
          depthMode: (options.depthMode ?? 'through') as 'blind' | 'through',
          depth: text(values.depth, 10),
          counterboreDiameter: step('counterboreDiameter'),
          counterboreDepth: step('counterboreDepth'),
          countersinkDiameter: step('countersinkDiameter'),
          countersinkAngleDeg: text(values.countersinkAngleDeg, 90),
          position: position ?? { u: '0', v: '0' },
          ...(points ? { points } : {}),
          ...(standard ? { standard } : {}),
          ...(standard && holeTappedChosen(options)
            ? { tapped: holeTappedRequest(values, options, ctx, saved) }
            : {})
        }
      }
    };
  },
  handles(slots, values, ctx, options) {
    const face = slots.faces[0];
    // With no click (a face chosen from the selection), a new hole stands
    // at (0, 0) from the anchor it is measured from, not the face centroid.
    const clicked = face
      ? (face.point ??
        (ctx.saved?.featureKind === 'hole'
          ? null
          : holeAnchorPoint(face, newHoleAnchor(face))) ??
        faceAnchor(face))
      : null;
    if (!face || !clicked || !face.normal) return [];
    const axes = holePositionAxes(face.normal);
    if (!axes) return [];
    const typed = options.place === 'typed';
    // A typed hole's handles stand where its U and V put it; one on sketch
    // points, on its first point. A clicked one's stand where the request
    // drills it: the click rounded to the sketch snap, not the raw click,
    // so the rim and arrows sit on the bore the preview and commit cut.
    const placed =
      !typed && options.place !== 'points' && !face.savedPosition
        ? holeClickedPosition(face, ctx)
        : null;
    const entry =
      options.place === 'points'
        ? holePointsEntry(slots, face, ctx)
        : typed
          ? typedHoleEntry(face, axes, values, ctx)
          : placed
            ? (typedHoleEntry(
                face,
                axes,
                { positionU: Number(placed.u), positionV: Number(placed.v) },
                ctx
              ) ?? clicked)
            : clicked;
    if (!entry) return [];
    const key = `${faceKey(face)}:${entry.x}:${entry.y}:${entry.z}`;
    // The bore's diameter, the table's for a standard, which spaces the
    // chips around it.
    const boreDiameter =
      holeStandardChosenDiameter(options, ctx.units) ?? values.diameter ?? 6;
    // A standard size's table sets the diameter, so it has no handle.
    const handles: HandleSpec[] = holeStandardOn(options)
      ? []
      : [
          {
            valueId: 'diameter',
            kind: 'linear',
            key: `${key}:diameter`,
            // A diameter's handle sits on the circle, at its radius.
            params: { origin: entry, direction: axes.u, scale: 0.5 }
          }
        ];
    if (options.depthMode === 'blind') {
      handles.push({
        valueId: 'depth',
        kind: 'linear',
        key: `${key}:depth`,
        params: { origin: entry, direction: scaled(unit(face.normal), -1) }
      });
    }
    // M01: a tapped hole's thread length, down beside the bore, a diameter
    // and a half off the depth's arrow so neither's chip covers the other.
    // It starts where the build starts the thread, at the bore's end nearer
    // the entry (under a counterbore's floor, where a countersink's cone
    // meets the bore), so its tip stands where the thread ends.
    if (holeTappedChosen(options)) {
      const reach = -Math.max(boreDiameter * 1.5, 1e-3);
      const down = unit(face.normal);
      const start = -holeBoreStart(options, values, boreDiameter);
      handles.push({
        valueId: 'tapLength',
        kind: 'linear',
        key: `${key}:tapLength`,
        params: {
          origin: {
            x: entry.x + axes.v.x * reach + down.x * start,
            y: entry.y + axes.v.y * reach + down.y * start,
            z: entry.z + axes.v.z * reach + down.z * start
          },
          direction: scaled(down, -1)
        },
        // U01: an untouched thread through the body runs the whole bore,
        // whose length only the exact build knows; the arrow reaches the
        // body's far side, but no number is shown for it.
        ...(options.depthMode !== 'blind' && !ctx.touched?.includes('tapLength')
          ? { reading: 'whole bore' }
          : {})
      });
    }
    const style = options.style;
    if (style === 'counterbore' || style === 'countersink') {
      // Two chips across the step's rim, clear of the diameter handle: its
      // size on one side, its depth or angle on the other.
      const ids =
        style === 'counterbore'
          ? (['counterboreDiameter', 'counterboreDepth'] as const)
          : (['countersinkDiameter', 'countersinkAngleDeg'] as const);
      const rim = Math.max((values[ids[0]] ?? 0) / 2, 0);
      const at = (side: 1 | -1): Vector3 => ({
        x: entry.x + axes.v.x * rim * side,
        y: entry.y + axes.v.y * rim * side,
        z: entry.z + axes.v.z * rim * side
      });
      handles.push(
        {
          valueId: ids[0],
          kind: 'chip',
          key: `${key}:${ids[0]}`,
          params: { anchor: at(1) }
        },
        {
          valueId: ids[1],
          kind: 'chip',
          key: `${key}:${ids[1]}`,
          params: { anchor: at(-1) }
        }
      );
    }
    if (typed) {
      // Its U and V across the hole, clear of the step's chips.
      const reach = Math.max(boreDiameter * 1.5, 1e-3);
      // Each chip names the world axis its field runs along: on a top face
      // U runs along −Y, which a bare "U" leaves the reader to guess.
      const labels = holePositionLabels(face.normal);
      const placement = {
        u: ['positionU', -1, labels.u],
        v: ['positionV', 1, labels.v]
      } as const;
      for (const field of holePositionFieldOrder(face.normal)) {
        const [valueId, side, label] = placement[field];
        handles.push({
          valueId,
          kind: 'chip',
          key: `${faceKey(face)}:${valueId}`,
          label,
          params: {
            anchor: {
              x: entry.x + axes.u.x * reach * side,
              y: entry.y + axes.u.y * reach * side,
              z: entry.z + axes.u.z * reach * side
            }
          }
        });
      }
    }
    return handles;
  }
};

/**
 * M01 (schema v64): the sketch points a hole is drilled at, the ones picked
 * on the first picked point's sketch, in order; null with none.
 */
function holePointsPicked(slots: InPlaceSlots): HolePoints | null {
  const sketchId = slots.path[0]?.sketchId;
  if (!sketchId) return null;
  const pointIds = [
    ...new Set(
      slots.path
        .filter((pick) => pick.sketchId === sketchId)
        .map((pick) => pick.entityId)
    )
  ];
  return pointIds.length > 0 ? { sketchId, pointIds } : null;
}

/**
 * Where a hole on sketch points enters its face at its first point: the
 * point dropped onto the face along its normal. Null until it resolves.
 */
function holePointsEntry(
  slots: InPlaceSlots,
  face: FacePick,
  ctx: InPlaceContext
): Vector3 | null {
  const first = slots.path[0];
  const planePoint = face.centroid ?? face.center ?? face.point;
  if (!first || !face.normal || !planePoint) return null;
  const spot = ctx
    .sketchPoints?.(first.sketchId)
    .find((candidate) => candidate.id === first.entityId);
  if (!spot) return null;
  const normal = unit(face.normal);
  const height =
    (spot.at.x - planePoint.x) * normal.x +
    (spot.at.y - planePoint.y) * normal.y +
    (spot.at.z - planePoint.z) * normal.z;
  return offset(spot.at, normal, -height);
}

/**
 * Where a click drills a hole, as its request stores it: the picked point
 * measured from the anchor the hole is drilled against and rounded to the
 * sketch snap. Null with no click or no anchor.
 */
function holeClickedPosition(
  face: FacePick,
  ctx: InPlaceContext
): { u: string; v: string } | null {
  if (!face.point) return null;
  const saved = ctx.saved?.featureKind === 'hole' ? ctx.saved : null;
  // A new hole measures from the centroid of the face's outer boundary,
  // which other holes in the face never move; an edited one keeps the
  // anchor it was drilled against, which no edit may change.
  const anchor = saved
    ? savedHoleAnchor(saved.positionAnchor)
    : newHoleAnchor(face);
  return holePositionFromPick(face, anchor, face.point, ctx.linearSnap ?? null);
}

/**
 * U11: the Hole inputs a refused request changed from the last one that
 * built, so the kept preview stays on screen and the bar names what to put
 * back. A step size that only followed a new bore is not named. A face of
 * another body is no change of an input on this one: null, as for a Split
 * of another body, so no frame of the old body stands for it.
 */
export function holeRefusedInputs(
  built: InPlaceRequest,
  refused: InPlaceRequest
): string[] | null {
  if (
    built.tool !== 'modeling' ||
    built.state.operation !== 'hole' ||
    refused.tool !== 'modeling' ||
    refused.state.operation !== 'hole'
  ) {
    return [];
  }
  const a = built.state.value;
  const b = refused.state.value;
  const changed = (key: keyof typeof b) => !sameParam(a[key], b[key]);
  if (changed('targetBodyId')) return null;
  const inputs: string[] = [];
  if (changed('faceHash')) inputs.push('Face');
  if (changed('points')) inputs.push('Sketch points');
  if (changed('style')) inputs.push('Style');
  if (changed('standard')) inputs.push('Standard');
  else if (changed('diameter')) inputs.push('⌀');
  if (changed('depthMode') || (b.depthMode === 'blind' && changed('depth'))) {
    inputs.push('Depth');
  }
  const bore = Number(b.diameter);
  const followed = Number.isFinite(bore) ? holeStepSizes(bore) : null;
  const boreMoved = changed('diameter') || changed('standard');
  const step = (
    key: 'counterboreDiameter' | 'counterboreDepth' | 'countersinkDiameter',
    label: string
  ) => {
    if (!changed(key)) return;
    if (boreMoved && followed && b[key] === String(followed[key])) return;
    inputs.push(label);
  };
  if (!changed('style') && b.style === 'counterbore') {
    step('counterboreDiameter', 'Counterbore ⌀');
    step('counterboreDepth', 'Counterbore depth');
  }
  if (!changed('style') && b.style === 'countersink') {
    step('countersinkDiameter', 'Countersink ⌀');
    if (changed('countersinkAngleDeg')) inputs.push('Countersink angle');
  }
  if (!b.points) {
    if (!sameParam(a.position.u, b.position.u)) inputs.push('U');
    if (!sameParam(a.position.v, b.position.v)) inputs.push('V');
  }
  if (changed('tapped')) inputs.push('Thread');
  return inputs;
}

/** M01: whether the Hole's options size it by a standard. */
function holeStandardOn(options: Readonly<Record<string, string>>): boolean {
  return options.standard === 'iso' || options.standard === 'ansi';
}

/** M01 (schema v65): the diameter the chosen standard gives, or null. */
function holeStandardChosenDiameter(
  options: Readonly<Record<string, string>>,
  units: UnitSystem | undefined
): number | null {
  const standard = holeStandardFromChoices(options);
  return standard ? holeStandardDiameter(standard, units ?? 'mm') : null;
}

/**
 * M01: the step sizes a standard's bore suggests, worked out and rounded in
 * millimetres as the card rounds them, then given in the document's units,
 * so a metre document's small screw does not round its steps to nothing.
 * Null for any size.
 */
function holeStandardStepSizes(
  options: Readonly<Record<string, string>>,
  units: UnitSystem | undefined
): ReturnType<typeof holeStepSizes> | null {
  const standard = holeStandardFromChoices(options);
  if (!standard) return null;
  const mm = millimetresPerUnit(units ?? 'mm');
  const steps = holeStepSizes(holeStandardDiameter(standard, 'mm'));
  const inUnits = (value: number) => Number((value / mm).toPrecision(12));
  return {
    counterboreDiameter: inUnits(steps.counterboreDiameter),
    counterboreDepth: inUnits(steps.counterboreDepth),
    countersinkDiameter: inUnits(steps.countersinkDiameter)
  };
}

/** A table diameter as stored: to a micrometre's worth of digits. */
function formatHoleDiameter(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

/**
 * M01: how far below its entry a hole's bore starts, which is where the
 * build starts a tapped hole's thread: the counterbore's depth, or where
 * the countersink's cone narrows to the bore (as `holeToolSolids` cuts it);
 * 0 for a simple hole. Lengths in document units, the angle in degrees.
 */
export function holeBoreStart(
  options: Readonly<Record<string, string>>,
  values: Readonly<Record<string, number>>,
  boreDiameter: number
): number {
  if (options.style === 'counterbore') {
    return Math.max(values.counterboreDepth ?? 0, 0);
  }
  if (options.style === 'countersink') {
    const halfTangent = Math.tan(
      ((values.countersinkAngleDeg ?? 90) * Math.PI) / 360
    );
    const sink =
      ((values.countersinkDiameter ?? 0) - boreDiameter) / 2 / halfTangent;
    return halfTangent > 0 && sink > 0 ? sink : 0;
  }
  return 0;
}

/**
 * M01: the length an untouched tapped hole's thread runs, which is the
 * whole bore: a blind bore's depth below where it starts (the build's
 * thread length, exactly, while the bore ends inside the body; one deeper
 * than the body stops at the body's reach), and for a through bore the
 * body's reach past
 * the entry plane below that start. The through reach is the bounding box
 * the build drills to, an upper bound on the bore where the body's far
 * side is not one plane square to it, so it only places the arrow: the
 * chip reads "whole bore" for it, not a number.
 */
function holeWholeThreadLength(
  slots: InPlaceSlots,
  ctx: InPlaceContext,
  numbers: Readonly<Record<string, number>>,
  options: Readonly<Record<string, string>>
): number {
  const boreDiameter =
    holeStandardChosenDiameter(options, ctx.units) ?? numbers.diameter ?? 6;
  const start = holeBoreStart(options, numbers, boreDiameter);
  const depth = numbers.depth ?? 10;
  const face = slots.faces[0];
  const on = face?.point ?? face?.centroid ?? face?.center;
  const box = face ? ctx.bodyBounds?.(face.bodyId) : null;
  let reach: number | null = null;
  if (face?.normal && on && box) {
    const n = unit(face.normal);
    reach = 0;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z])
          reach = Math.max(
            reach,
            (on.x - x) * n.x + (on.y - y) * n.y + (on.z - z) * n.z
          );
  }
  if (options.depthMode === 'blind') {
    // A blind bore deeper than the body breaks through: its bore ends
    // where the body does, never past it.
    return Math.max(Math.min(depth, reach ?? depth) - start, 0);
  }
  // With no reach to read, the arrow still starts below the step.
  const run = reach !== null && reach > start ? reach : depth;
  return Math.max(run - start, 0);
}

/** M01: whether the Hole's options tap its tap drill. */
function holeTappedChosen(options: Readonly<Record<string, string>>): boolean {
  return (
    holeStandardOn(options) &&
    options.holeFor === 'tap-drill' &&
    options.tap === 'tapped'
  );
}

/**
 * M01 (schema v66): the thread a tapped hole stores. Its length only once
 * dragged or typed (else the whole bore); its clearance none to read the
 * document's, 0 for an exact fit, or as an edit stored it; its hand as
 * stored.
 */
function holeTappedRequest(
  values: Readonly<Record<string, number | string>>,
  options: Readonly<Record<string, string>>,
  ctx: InPlaceContext,
  saved: Extract<FeatureData, { featureKind: 'hole' }> | null
): HoleTapped {
  const stored = saved?.tapped;
  // A cosmetic thread is not cut, so it keeps no clearance.
  const cosmetic = options.tapForm === 'cosmetic';
  const clearance = cosmetic
    ? undefined
    : options.tapFit === 'exact'
      ? 0
      : options.tapFit === 'document'
        ? undefined
        : stored?.clearance;
  return {
    ...(ctx.touched?.includes('tapLength') && values.tapLength !== undefined
      ? { length: text(values.tapLength, 10) }
      : {}),
    ...(clearance !== undefined ? { clearance } : {}),
    ...(stored?.hand ? { hand: stored.hand } : {}),
    ...(cosmetic ? { cosmetic: true as const } : {})
  };
}

/** Where a typed U and V put a hole on its face; null with no anchor. */
function typedHoleEntry(
  face: FacePick,
  axes: { u: Vector3; v: Vector3 },
  values: Record<string, number>,
  ctx: InPlaceContext
): Vector3 | null {
  const saved = ctx.saved?.featureKind === 'hole' ? ctx.saved : null;
  // The anchor it is measured from, as the request stores it.
  const anchor = holeAnchorPoint(
    face,
    saved ? savedHoleAnchor(saved.positionAnchor) : newHoleAnchor(face)
  );
  if (!anchor) return null;
  const u = values.positionU ?? 0;
  const v = values.positionV ?? 0;
  return {
    x: anchor.x + axes.u.x * u + axes.v.x * v,
    y: anchor.y + axes.u.y * u + axes.v.y * v,
    z: anchor.z + axes.u.z * u + axes.v.z * v
  };
}

/** The card's own step sizes for a bore, rounded as it rounded them. */
function holeStepSizes(diameter: number): {
  counterboreDiameter: number;
  counterboreDepth: number;
  countersinkDiameter: number;
} {
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    counterboreDiameter: round(diameter * 1.8),
    counterboreDepth: round(diameter * 0.5),
    countersinkDiameter: round(diameter * 2)
  };
}

/**
 * The saved references of the faces an edit kept, beside their hashes, so
 * each is bound by the lineage it was saved with (#2131, #2117); none when
 * no pick kept one. A click is bound by its hash, as it always was.
 */
function faceReferences<K extends string>(
  key: K,
  faces: readonly FacePick[]
): { [key in K]?: (FaceTopologyReferenceV5 | null)[] } {
  const saved = faces.map((face) => savedReference(face).faceReference);
  return saved.some(Boolean)
    ? ({ [key]: saved.map((reference) => reference ?? null) } as {
        [key in K]: (FaceTopologyReferenceV5 | null)[];
      })
    : {};
}

function savedReference(face: FacePick): {
  faceReference?: FaceTopologyReferenceV5;
} {
  const reference = keptSavedReference(face);
  return reference ? { faceReference: reference } : {};
}

const shell: InPlaceToolSpec = {
  id: 'shell',
  title: 'Shell',
  profileMode: 'none',
  faceMode: 'many',
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'thickness',
      label: 'Wall',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    }
  ],
  hint(slots) {
    if (slots.faces.length === 0) return 'Click the faces to open';
    return `${slots.faces.length} open · drag the wall`;
  },
  ready: (slots) => slots.faces.length > 0,
  request(slots, values) {
    const first = slots.faces[0];
    if (!first) return null;
    return {
      tool: 'modeling',
      state: {
        operation: 'shell',
        value: {
          name: 'Shell',
          targetBodyId: first.bodyId,
          thickness: text(values.thickness, 2),
          openingFaceHashes: slots.faces.map((face) => face.hash),
          ...faceReferences('openingFaceReferences', slots.faces)
        }
      }
    };
  },
  // The wall grows into the body, so its handle points inward.
  handles: (slots) => normalHandle('thickness', slots.faces[0], -1)
};

/**
 * M06 (schema v101): Rib in place. Its profile is clicks on sketch curves
 * (an open chain of lines and arcs), the body it braces a body click; the
 * thickness drags along the sketch's normal from the profile's middle.
 * `parallel` fills from the profile to the body in the sketch plane;
 * `normal` runs the thickened profile along the sketch normal to the body.
 */
const rib: InPlaceToolSpec = {
  id: 'rib',
  title: 'Rib',
  profileMode: 'none',
  bodyMode: 'one',
  wantsAxis: false,
  wantsPath: true,
  values: [
    {
      id: 'thickness',
      label: 'Thickness',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    }
  ],
  options: [
    {
      id: 'direction',
      label: 'Fills',
      choices: [
        {
          value: 'parallel',
          label: 'In the plane',
          tip: 'From the profile to the body, across the sketch plane'
        },
        {
          value: 'normal',
          label: 'Along the normal',
          tip: 'The thickened profile runs along the sketch normal to the body'
        }
      ],
      initial: 'parallel'
    },
    {
      id: 'side',
      label: 'Thickness',
      choices: [
        { value: 'symmetric', label: 'Centered' },
        { value: 'first', label: 'One side' },
        { value: 'second', label: 'Other side' }
      ],
      initial: 'symmetric'
    },
    {
      id: 'flip',
      label: 'Side',
      choices: [
        {
          value: 'as-drawn',
          label: 'Closing',
          tip: 'The side or way that closes against the body'
        },
        { value: 'flipped', label: 'Other', tip: 'The other side or way' }
      ],
      initial: 'as-drawn'
    }
  ],
  hint(slots) {
    if (slots.path.length === 0) return 'Pick the rib profile curves';
    if (slots.bodies.length === 0)
      return `Profile of ${slots.path.length} · click the body to brace`;
    return `Profile of ${slots.path.length} · drag the thickness`;
  },
  ready: (slots) => slots.path.length > 0 && slots.bodies.length > 0,
  request(slots, values, options) {
    const first = slots.path[0];
    const body = slots.bodies[0];
    if (!first || !body) return null;
    return {
      tool: 'rib',
      targetBodyId: body.bodyId,
      profile: {
        sketchId: first.sketchId,
        entityIds: slots.path.map((curve) => curve.entityId)
      },
      thickness: values.thickness ?? 2,
      thicknessSide:
        options.side === 'first' || options.side === 'second'
          ? options.side
          : 'symmetric',
      direction: options.direction === 'normal' ? 'normal' : 'parallel',
      ...(options.flip === 'flipped' ? { flip: true as const } : {})
    };
  },
  handles(slots, _values, ctx) {
    const first = slots.path[0];
    if (!first) return [];
    const middle = ctx.curveMiddle?.(first.sketchId, first.entityId);
    if (!middle) return [];
    return [
      {
        valueId: 'thickness',
        kind: 'linear',
        key: `rib:${first.sketchId}:${first.entityId}:${middle.at.x}:${middle.at.y}:${middle.at.z}`,
        params: { origin: middle.at, direction: unit(middle.normal) }
      }
    ];
  }
};

/** Whether every picked region is in the first one's sketch. */
function oneSketch(profiles: readonly { sketchId: string }[]): boolean {
  return profiles.every((pick) => pick.sketchId === profiles[0]?.sketchId);
}

/**
 * The unit direction from an axis's foot out to `at`, square to the axis;
 * any square direction when `at` lies on the axis (a saved face's vertex
 * mean can).
 */
function wrapRadial(at: Vector3, foot: Vector3, axis: Vector3): Vector3 {
  const out = { x: at.x - foot.x, y: at.y - foot.y, z: at.z - foot.z };
  const across = dot(out, axis);
  const radial = {
    x: out.x - axis.x * across,
    y: out.y - axis.y * across,
    z: out.z - axis.z * across
  };
  if (Math.hypot(radial.x, radial.y, radial.z) > 1e-9) return unit(radial);
  const other =
    Math.abs(axis.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return unit({
    x: axis.y * other.z - axis.z * other.y,
    y: axis.z * other.x - axis.x * other.z,
    z: axis.x * other.y - axis.y * other.x
  });
}

/**
 * M12 (schema v111): Wrap in place. Regions of a sketch drawn on a plane
 * parallel to a cylinder are clicked, then the cylinder's face; the depth
 * drags out of the face (emboss) or into it (engrave), the turn rides a
 * ring about the axis and the offset slides along it. Done embosses or
 * engraves the wrapped regions into the body, leaving one body.
 */
const wrap: InPlaceToolSpec = {
  id: 'wrap',
  title: 'Wrap',
  profileMode: 'many',
  faceMode: 'one',
  faceFilter: 'revolution',
  wantsAxis: false,
  wantsPath: false,
  // Typed in Options whether or not a handle stands for each (#2195): a
  // reopened wrap's handles wait on its face's geometry.
  values: [
    {
      id: 'depth',
      label: 'Depth',
      unit: 'length',
      initial: 1,
      min: 0,
      exclusive: true,
      inOptions: true
    },
    {
      id: 'rotation',
      label: 'Turn',
      unit: 'angle',
      initial: 0,
      inOptions: true
    },
    {
      id: 'offset',
      label: 'Along',
      unit: 'length',
      initial: 0,
      inOptions: true
    }
  ],
  options: [
    {
      id: 'mode',
      label: 'Wrap',
      choices: [
        { value: 'emboss', label: 'Emboss', tip: 'Stand the regions out' },
        { value: 'engrave', label: 'Engrave', tip: 'Cut the regions in' }
      ],
      initial: 'emboss'
    }
  ],
  hint(slots) {
    if (slots.profiles.length === 0) return 'Click the sketch regions to wrap';
    if (!oneSketch(slots.profiles))
      return 'Regions of one sketch wrap together · keep the regions of one sketch';
    if (slots.faces.length === 0)
      return `${slots.profiles.length} region${slots.profiles.length === 1 ? '' : 's'} · click the cylinder or cone`;
    return 'Drag the depth, turn or slide along';
  },
  ready: (slots) =>
    slots.profiles.length > 0 &&
    oneSketch(slots.profiles) &&
    slots.faces.length === 1 &&
    slots.faces[0]!.reference !== undefined,
  request(slots, values, options) {
    const face = slots.faces[0];
    const first = slots.profiles[0];
    // A wrap reads one sketch: regions of another are refused, never
    // dropped.
    if (!face?.reference || !first || !oneSketch(slots.profiles)) return null;
    return {
      tool: 'wrap',
      targetBodyId: face.bodyId,
      faceReference: face.reference,
      sketchId: first.sketchId,
      profiles: slots.profiles.map((pick) => pick.reference),
      depth: values.depth ?? 1,
      mode: options.mode === 'engrave' ? 'engrave' : 'emboss',
      ...(values.rotation ? { rotationDeg: values.rotation } : {}),
      ...(values.offset ? { axialOffset: values.offset } : {})
    };
  },
  handles(slots, values, _ctx, options) {
    const face = slots.faces[0];
    // A saved wrap reopens with no click: its face's vertex mean stands in,
    // carried onto the exact surface below, as a curved face has no
    // centroid (#2195).
    const at = face?.point ?? face?.centroid ?? face?.center;
    if (!face || !at) return [];
    // The axis, the axis foot under the click, the click's point on the
    // face and the face's outward normal there.
    let axis: Vector3;
    let foot: Vector3;
    let surface: Vector3;
    let normal: Vector3;
    let reach: number;
    if (face.cylinder) {
      const cylinder = face.cylinder;
      axis = unit({
        x: cylinder.axisEnd.x - cylinder.axisStart.x,
        y: cylinder.axisEnd.y - cylinder.axisStart.y,
        z: cylinder.axisEnd.z - cylinder.axisStart.z
      });
      const along =
        (at.x - cylinder.axisStart.x) * axis.x +
        (at.y - cylinder.axisStart.y) * axis.y +
        (at.z - cylinder.axisStart.z) * axis.z;
      foot = {
        x: cylinder.axisStart.x + axis.x * along,
        y: cylinder.axisStart.y + axis.y * along,
        z: cylinder.axisStart.z + axis.z * along
      };
      normal = wrapRadial(at, foot, axis);
      surface = {
        x: foot.x + normal.x * cylinder.radius,
        y: foot.y + normal.y * cylinder.radius,
        z: foot.z + normal.z * cylinder.radius
      };
      reach = cylinder.radius;
    } else if (face.cone) {
      const { apex, halfAngle } = face.cone;
      axis = unit(face.cone.axis);
      const toward = {
        x: at.x - apex.x,
        y: at.y - apex.y,
        z: at.z - apex.z
      };
      // Into the cone, toward the face.
      if (toward.x * axis.x + toward.y * axis.y + toward.z * axis.z < 0)
        axis = scaled(axis, -1);
      const along = toward.x * axis.x + toward.y * axis.y + toward.z * axis.z;
      foot = {
        x: apex.x + axis.x * along,
        y: apex.y + axis.y * along,
        z: apex.z + axis.z * along
      };
      const radial = wrapRadial(at, foot, axis);
      const [sin, cos] = [Math.sin(halfAngle), Math.cos(halfAngle)];
      normal = unit({
        x: radial.x * sin - axis.x * cos,
        y: radial.y * sin - axis.y * cos,
        z: radial.z * sin - axis.z * cos
      });
      // The nearest point of the cone along its generator: the click itself,
      // or a saved face's vertex mean, which is off its surface.
      const distance = Math.hypot(at.x - foot.x, at.y - foot.y, at.z - foot.z);
      const slant = Math.max(0, distance * cos + along * sin);
      reach = slant * cos;
      foot = {
        x: apex.x + axis.x * slant * sin,
        y: apex.y + axis.y * slant * sin,
        z: apex.z + axis.z * slant * sin
      };
      surface = {
        x: foot.x + radial.x * reach,
        y: foot.y + radial.y * reach,
        z: foot.z + radial.z * reach
      };
    } else {
      return [];
    }
    const radial = unit({
      x: surface.x - foot.x,
      y: surface.y - foot.y,
      z: surface.z - foot.z
    });
    // Out of the face is away from its material: toward the axis in a bore,
    // when the pick says which way the face looks. A curved face carries no
    // normal; a cylinder's mesh says which side its material is on.
    const bore =
      face.cylinder?.boss === false ||
      (face.normal !== undefined &&
        face.normal.x * radial.x +
          face.normal.y * radial.y +
          face.normal.z * radial.z <
          0);
    const inward = (options.mode === 'engrave') !== bore ? -1 : 1;
    const key = `wrap:${face.bodyId}:${face.hash}`;
    return [
      {
        valueId: 'depth',
        kind: 'linear',
        key: `${key}:depth:${inward}`,
        params: { origin: surface, direction: scaled(normal, inward) }
      },
      {
        valueId: 'rotation',
        kind: 'angle',
        key: `${key}:turn`,
        params: {
          center: foot,
          axis,
          startDirection: radial,
          radius: reach * 1.3 + (values.depth ?? 1)
        }
      },
      {
        valueId: 'offset',
        kind: 'linear',
        key: `${key}:along`,
        params: { origin: surface, direction: axis }
      }
    ];
  }
};

const thicken: InPlaceToolSpec = {
  id: 'thicken',
  title: 'Thicken',
  profileMode: 'none',
  faceMode: 'one',
  wantsAxis: false,
  wantsPath: false,
  // Typed in Options whether or not a handle stands for it (#2199): a
  // curved face (a cone) publishes no normal to drag along.
  values: [
    {
      id: 'thickness',
      label: 'Thickness',
      unit: 'length',
      initial: 2,
      inOptions: true
    }
  ],
  hint(slots) {
    if (slots.faces.length === 0) return 'Click the face to thicken';
    return slots.faces[0]?.normal
      ? 'Drag the thickness, either side'
      : 'Set the thickness in Options, either side';
  },
  ready: (slots) => slots.faces.length > 0,
  request(slots, values) {
    const face = slots.faces[0];
    if (!face) return null;
    return {
      tool: 'modeling',
      state: {
        operation: 'thicken',
        value: {
          name: 'Thicken',
          targetBodyId: face.bodyId,
          faceHash: face.hash,
          ...savedReference(face),
          thickness: text(values.thickness, 2)
        }
      }
    };
  },
  handles: (slots) => normalHandle('thickness', slots.faces[0], 1)
};

const solidOffset: InPlaceToolSpec = {
  id: 'solid-offset',
  title: 'Solid offset',
  profileMode: 'none',
  faceMode: 'one',
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'distance',
      label: 'Offset',
      unit: 'length',
      initial: 1,
      min: 0,
      exclusive: true
    }
  ],
  hint(slots) {
    if (slots.faces.length === 0) return 'Click the body to offset';
    return 'Drag the offset';
  },
  ready: (slots) => slots.faces.length > 0,
  request(slots, values) {
    const face = slots.faces[0];
    if (!face) return null;
    return {
      tool: 'modeling',
      state: {
        operation: 'solid-offset',
        value: {
          name: 'Solid offset',
          targetBodyId: face.bodyId,
          distance: text(values.distance, 1)
        }
      }
    };
  },
  handles(slots, _values, ctx) {
    const face = slots.faces[0];
    const onFace = normalHandle('distance', face, 1);
    if (onFace.length > 0 || !face) return onFace;
    // A curved-only body (a sphere) publishes no face normal: the offset
    // still has a handle, rising from the top of the body's box, since
    // every face moves outward by the same distance.
    const box = ctx.bodyBounds?.(face.bodyId);
    if (!box) return [];
    return [
      {
        valueId: 'distance',
        kind: 'linear',
        key: `${face.bodyId}:distance:box`,
        params: {
          origin: {
            x: (box.min.x + box.max.x) / 2,
            y: (box.min.y + box.max.y) / 2,
            z: box.max.z
          },
          direction: { x: 0, y: 0, z: 1 }
        }
      }
    ];
  }
};

const PULL_DIRECTIONS: Record<string, Vector3> = {
  '+Z': { x: 0, y: 0, z: 1 },
  '-Z': { x: 0, y: 0, z: -1 },
  '+X': { x: 1, y: 0, z: 0 },
  '-X': { x: -1, y: 0, z: 0 },
  '+Y': { x: 0, y: 1, z: 0 },
  '-Y': { x: 0, y: -1, z: 0 }
};

/**
 * Where a draft hinges: a point on its neutral plane, which stands square to
 * the pull. `base` is the body's far side against the pull (the parting line
 * of a part pulled from a mould), `top` its near side, `point` where the
 * first face was clicked, `origin` the world origin (the card's default).
 */
function draftNeutralPoint(
  choice: string | undefined,
  pull: Vector3,
  face: FacePick,
  ctx: InPlaceContext
): Vector3 {
  if (choice === 'origin') return { x: 0, y: 0, z: 0 };
  if (choice === 'point' && face.point) return face.point;
  const bounds = ctx.bodyBounds?.(face.bodyId);
  if (!bounds) return face.point ?? { x: 0, y: 0, z: 0 };
  const top = choice === 'top';
  // Pulls are along one axis, so one bounding-box side is the extreme.
  const side = (axis: 'x' | 'y' | 'z') => {
    const toward = pull[axis] > 0 !== top;
    return pull[axis] === 0
      ? (bounds.min[axis] + bounds.max[axis]) / 2
      : toward
        ? bounds.min[axis]
        : bounds.max[axis];
  };
  return { x: side('x'), y: side('y'), z: side('z') };
}

/**
 * The picked face whose click places the hinge: the only one carrying a
 * point while the hinge is clicked (an edited draft's seeded faces carry
 * none).
 */
function clickedFace(slots: InPlaceSlots): FacePick | undefined {
  return slots.faces.find((face) => face.point !== undefined);
}

/** A draft's pull and the point its neutral plane passes through. */
function draftFrame(
  slots: InPlaceSlots,
  numbers: Record<string, number>,
  options: Record<string, string>,
  ctx: InPlaceContext
): { pull: Vector3; neutral: Vector3 } | null {
  const first = slots.faces[0];
  if (!first) return null;
  const clicked = clickedFace(slots);
  const pull =
    options.pull === 'custom'
      ? typedNumbers(numbers, 'pull', { x: 0, y: 0, z: 1 })
      : (PULL_DIRECTIONS[options.pull ?? '+Z'] ?? PULL_DIRECTIONS['+Z']!);
  if (Math.hypot(pull.x, pull.y, pull.z) === 0) return null;
  const neutral =
    options.neutral === 'custom'
      ? typedNumbers(numbers, 'neutral', { x: 0, y: 0, z: 0 })
      : draftNeutralPoint(
          options.neutral,
          pull,
          options.neutral === 'point' && clicked ? clicked : first,
          ctx
        );
  return { pull, neutral };
}

/**
 * The angle rig a drafted face turns on: hinged where the face meets the
 * neutral plane, its arm running up the face from there toward the face's
 * middle. Zero is the face as it stands; a positive drag leans the face out
 * of the body away from the neutral plane, as a positive draft angle does.
 * Null for a face with no normal to tilt (a curved one) or one square to the
 * pull, which a draft cannot lean.
 */
export function draftHingeRig(
  face: FacePick,
  pull: Vector3,
  neutral: Vector3,
  size: number
): {
  center: Vector3;
  axis: Vector3;
  startDirection: Vector3;
  radius: number;
} | null {
  const middle = face.centroid ?? face.center ?? face.point;
  if (!face.normal || !middle) return null;
  const normal = unit(face.normal);
  const along = unit(pull);
  // The pull's part in the face: the way up the face from its hinge.
  const across = dot(along, normal);
  const up = {
    x: along.x - normal.x * across,
    y: along.y - normal.y * across,
    z: along.z - normal.z * across
  };
  const climb = dot(up, along);
  if (climb < 1e-6) return null;
  // Slide the face's middle down (or up) the face onto the neutral plane.
  const rise =
    dot(
      {
        x: middle.x - neutral.x,
        y: middle.y - neutral.y,
        z: middle.z - neutral.z
      },
      along
    ) / climb;
  const center = {
    x: middle.x - up.x * rise,
    y: middle.y - up.y * rise,
    z: middle.z - up.z * rise
  };
  const upward = unit(up);
  const reach = Math.hypot(
    middle.x - center.x,
    middle.y - center.y,
    middle.z - center.z
  );
  // Below the hinge the arm runs down the face: the same turn leans that
  // part of it inward, as the kernel's draft does.
  const startDirection = reach > 1e-9 && rise < 0 ? scaled(upward, -1) : upward;
  return {
    center,
    axis: unit({
      x: upward.y * normal.z - upward.z * normal.y,
      y: upward.z * normal.x - upward.x * normal.z,
      z: upward.x * normal.y - upward.y * normal.x
    }),
    startDirection,
    radius: Math.max(reach, size / 2, 1e-3)
  };
}

const draft: InPlaceToolSpec = {
  id: 'draft',
  title: 'Draft',
  profileMode: 'none',
  faceMode: 'many',
  clickPlacesPoint: { optionId: 'neutral', value: 'point' },
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'angle',
      label: 'Draft',
      unit: 'angle',
      initial: 3,
      // Either way and up to a right angle, as the kernel takes it: an
      // edited draft keeps the range it was made with.
      min: -90,
      max: 90,
      exclusive: true
    },
    ...vectorValues('pull', 'count', { x: 0, y: 0, z: 1 }, 'Pull'),
    ...vectorValues('neutral', 'length', { x: 0, y: 0, z: 0 }, 'Hinge')
  ],
  options: [
    {
      id: 'pull',
      label: 'Pull',
      choices: [
        ...Object.keys(PULL_DIRECTIONS).map((value) => ({
          value,
          label: value
        })),
        { value: 'custom', label: 'Custom' }
      ],
      initial: '+Z'
    },
    {
      id: 'neutral',
      label: 'Hinge',
      choices: [
        { value: 'base', label: 'Base' },
        { value: 'top', label: 'Top' },
        { value: 'point', label: 'Clicked point' },
        { value: 'origin', label: 'Origin' },
        { value: 'custom', label: 'Typed point' }
      ],
      initial: 'base'
    }
  ],
  hint(slots, options) {
    if (slots.faces.length === 0) return 'Click the faces to draft';
    if (options?.neutral === 'point' && !clickedFace(slots)) {
      return 'Click where the hinge goes';
    }
    const count = slots.faces.length;
    return `${count} ${count === 1 ? 'face' : 'faces'} · click the angle to type`;
  },
  ready: (slots, options) =>
    slots.faces.length > 0 &&
    // A clicked hinge needs its click: an edited draft's faces carry none.
    (options?.neutral !== 'point' || clickedFace(slots) !== undefined),
  request(slots, values, options, ctx, numbers) {
    const first = slots.faces[0];
    if (!first) return null;
    const clicked = clickedFace(slots);
    if (options.neutral === 'point' && !clicked) return null;
    // A typed pull and hinge go out as typed, expressions and all.
    const customPull = options.pull === 'custom';
    const pull = customPull
      ? typedNumbers(numbers ?? {}, 'pull', { x: 0, y: 0, z: 1 })
      : (PULL_DIRECTIONS[options.pull ?? '+Z'] ?? PULL_DIRECTIONS['+Z']!);
    if (Math.hypot(pull.x, pull.y, pull.z) === 0) return null;
    const neutral = draftNeutralPoint(
      options.neutral,
      pull,
      options.neutral === 'point' && clicked ? clicked : first,
      ctx
    );
    return {
      tool: 'modeling',
      state: {
        operation: 'draft',
        value: {
          name: 'Draft',
          targetBodyId: first.bodyId,
          faceHashes: slots.faces.map((face) => face.hash),
          ...faceReferences('faceReferences', slots.faces),
          pullDirection: vectorText(
            customPull ? typedVector(values, 'pull', pull) : pull
          ),
          neutralPoint: vectorText(
            options.neutral === 'custom'
              ? typedVector(values, 'neutral', neutral)
              : neutral
          ),
          angleDeg: text(values.angle, 3)
        }
      }
    };
  },
  handles(slots, values, ctx, options) {
    const face = slots.faces[0];
    const anchor = face ? (face.centroid ?? face.center ?? face.point) : null;
    if (!face || !anchor) return [];
    // A typed pull's and hinge's numbers, a row of chips each above the
    // angle's.
    const bounds = ctx.bodyBounds?.(face.bodyId);
    const spread = bounds
      ? Math.max((bounds.max.x - bounds.min.x) / 4, 1e-3)
      : 5;
    const row = (index: number) => ({
      ...anchor,
      z: anchor.z + spread * index
    });
    // The angle turns the face on its hinge; a face it cannot lean (curved,
    // or square to the pull) keeps a typed chip.
    const frame = draftFrame(slots, values, options, ctx);
    const rig = frame
      ? draftHingeRig(face, frame.pull, frame.neutral, spread * 2)
      : null;
    return [
      rig
        ? {
            valueId: 'angle',
            kind: 'angle',
            key: keyOf(
              faceKey(face),
              'angle',
              rig.center.x,
              rig.center.y,
              rig.center.z,
              rig.axis.x,
              rig.axis.y,
              rig.axis.z,
              rig.startDirection.x,
              rig.startDirection.y,
              rig.startDirection.z,
              rig.radius
            ),
            params: rig
          }
        : {
            valueId: 'angle',
            kind: 'chip',
            key: `${faceKey(face)}:angle`,
            params: { anchor }
          },
      ...(options.pull === 'custom'
        ? vectorChips('pull', faceKey(face), row(1), spread)
        : []),
      ...(options.neutral === 'custom'
        ? vectorChips('neutral', faceKey(face), row(2), spread)
        : [])
    ];
  }
};

function centre(body: BodyPick): Vector3 {
  return {
    x: (body.min.x + body.max.x) / 2,
    y: (body.min.y + body.max.y) / 2,
    z: (body.min.z + body.max.z) / 2
  };
}

function bodyKey(body: BodyPick): string {
  return String(body.bodyId);
}

/**
 * Where a picked plane's offset handle stands: on the plane, level with the
 * body's middle, so sliding it reads against the part. Null for a datum
 * plane, which its feature names by id and does not offset.
 */
function planeHandleOrigin(
  plane: PlanePick,
  body: BodyPick | undefined
): Vector3 | null {
  if (plane.kind === 'datum') return null;
  const normal = unit(plane.normal);
  const middle = body ? centre(body) : plane.origin;
  const apart = dot(
    {
      x: middle.x - plane.origin.x,
      y: middle.y - plane.origin.y,
      z: middle.z - plane.origin.z
    },
    normal
  );
  return {
    x: middle.x - normal.x * apart,
    y: middle.y - normal.y * apart,
    z: middle.z - normal.z * apart
  };
}

/** The plane handle every plane-taking tool shares. */
function planeHandles(
  slots: InPlaceSlots,
  values: Record<string, number>,
  _ctx: InPlaceContext,
  options: Record<string, string>
): HandleSpec[] {
  const body = slots.bodies[0];
  const typed = options.planeMode === 'typed';
  // A typed plane's six numbers, each on its chip above the body.
  const chips =
    typed && body
      ? (() => {
          const centre = {
            x: (body.min.x + body.max.x) / 2,
            y: (body.min.y + body.max.y) / 2,
            z: body.max.z
          };
          const spread = Math.max((body.max.x - body.min.x) / 4, 1e-3);
          return [
            ...vectorChips('planeO', bodyKey(body), centre, spread),
            ...vectorChips(
              'planeN',
              bodyKey(body),
              { ...centre, z: centre.z + spread },
              spread
            )
          ];
        })()
      : [];
  const plane = commandPlane(slots, values, values, options);
  if (!plane || plane.kind === 'datum' || !body) return chips;
  const origin = planeHandleOrigin(plane, body);
  if (!origin) return chips;
  return [
    ...chips,
    {
      valueId: 'offset',
      kind: 'linear',
      key: `${bodyKey(body)}:${plane.kind}:${plane.origin.x}:${plane.origin.y}:${plane.origin.z}:${plane.normal.x}:${plane.normal.y}:${plane.normal.z}`,
      params: { origin, direction: unit(plane.normal) }
    }
  ];
}

/** The picked plane, slid `offset` along its normal. */
function offsetPlane(plane: PlanePick, offset: number): PlanePick {
  if (plane.kind === 'datum' || offset === 0) return plane;
  const normal = unit(plane.normal);
  const origin = {
    x: plane.origin.x + normal.x * offset,
    y: plane.origin.y + normal.y * offset,
    z: plane.origin.z + normal.z * offset
  };
  // A slid stored plane is a new plane: its numbers, not its old text.
  return plane.kind === 'principal'
    ? { ...plane, origin }
    : { kind: 'face', origin, normal: plane.normal };
}

/**
 * A picked plane slid `offset` along its normal, as the card's plane fields.
 * A typed offset stays an expression in each coordinate it moves; a plane
 * stored by its fields keeps them as written, each coordinate the slide
 * does not move untouched and each it moves composed from its own text.
 */
function offsetPlaneFields(
  plane: PlanePick,
  offset: ParamValue | undefined
): ReturnType<typeof planeFields> {
  if (plane.kind === 'datum') return planeFields(plane);
  const amount = offset ?? 0;
  if (amount === 0) return planeFields(plane);
  if (plane.kind !== 'saved' && typeof amount === 'number') {
    return planeFields(offsetPlane(plane, amount));
  }
  const normal = unit(plane.normal);
  const base = (axis: 'x' | 'y' | 'z') =>
    plane.kind === 'saved'
      ? plane.fields.origin[axis]
      : String(plane.origin[axis]);
  const term = (n: number): string => {
    if (typeof amount === 'number') return String(amount * n);
    return Math.abs(n - 1) < 1e-12
      ? `(${amount})`
      : Math.abs(n + 1) < 1e-12
        ? `-(${amount})`
        : `(${amount}) * ${n}`;
  };
  const along = (axis: 'x' | 'y' | 'z'): string => {
    const n = normal[axis];
    const from = base(axis);
    if (Math.abs(n) < 1e-12) return from;
    // Plain numbers on both sides add up; text is kept and added to.
    const literal = Number(from);
    if (
      typeof amount === 'number' &&
      from.trim() !== '' &&
      Number.isFinite(literal)
    ) {
      return String(literal + amount * n);
    }
    return from.trim() === '0' ? term(n) : `${from} + ${term(n)}`;
  };
  return {
    ...planeFields(plane),
    origin: { x: along('x'), y: along('y'), z: along('z') }
  };
}

const PLANE_OFFSET: ValueSpec = {
  id: 'offset',
  label: 'Offset',
  unit: 'length',
  initial: 0
};

/**
 * Three values for a typed point or vector, `prefix`X, Y and Z: what the
 * retired cards took as three fields, a chip each in place.
 */
function vectorValues(
  prefix: string,
  unit: ValueSpec['unit'],
  initial: Vector3,
  vector: string
): ValueSpec[] {
  return (['x', 'y', 'z'] as const).map((axis) => ({
    id: `${prefix}${axis.toUpperCase()}`,
    label: `${axis.toUpperCase()}`,
    unit,
    initial: initial[axis],
    vector
  }));
}

/** A typed vector as stored: each part as typed, expressions and all. */
function typedVector(
  values: Record<string, ParamValue>,
  prefix: string,
  fallback: Vector3
): ParametricVector3 {
  return {
    x: values[`${prefix}X`] ?? fallback.x,
    y: values[`${prefix}Y`] ?? fallback.y,
    z: values[`${prefix}Z`] ?? fallback.z
  };
}

/** A typed vector as numbers. */
function typedNumbers(
  values: Record<string, number>,
  prefix: string,
  fallback: Vector3
): Vector3 {
  return {
    x: values[`${prefix}X`] ?? fallback.x,
    y: values[`${prefix}Y`] ?? fallback.y,
    z: values[`${prefix}Z`] ?? fallback.z
  };
}

/** A typed vector's three chips, side by side at `anchor`. */
function vectorChips(
  prefix: string,
  key: string,
  anchor: Vector3,
  spread: number
): HandleSpec[] {
  return (['X', 'Y', 'Z'] as const).map((axis, index) => ({
    valueId: `${prefix}${axis}`,
    kind: 'chip' as const,
    key: `${key}:${prefix}${axis}`,
    params: {
      anchor: {
        x: anchor.x + (index - 1) * spread,
        y: anchor.y,
        z: anchor.z
      }
    }
  }));
}

/** Choose between a picked plane and one typed by its origin and normal. */
const PLANE_MODE_OPTION: OptionSpec = {
  id: 'planeMode',
  label: 'Plane',
  choices: [
    { value: 'picked', label: 'Picked' },
    { value: 'typed', label: 'Typed' }
  ],
  initial: 'picked'
};

const TYPED_PLANE_VALUES: ValueSpec[] = [
  ...vectorValues('planeO', 'length', { x: 0, y: 0, z: 0 }, 'Origin'),
  ...vectorValues('planeN', 'count', { x: 0, y: 0, z: 1 }, 'Normal')
];

/**
 * The plane a Mirror or Split stands on: the picked one, or the typed one
 * (kept as typed, a `saved` plane, so it slides like any other).
 */
function commandPlane(
  slots: InPlaceSlots,
  values: Record<string, ParamValue>,
  numbers: Record<string, number>,
  options: Record<string, string>
): PlanePick | null {
  if (options.planeMode !== 'typed') return slots.plane;
  const text = (vector: ParametricVector3) => ({
    x: String(vector.x),
    y: String(vector.y),
    z: String(vector.z)
  });
  const normal = typedNumbers(numbers, 'planeN', { x: 0, y: 0, z: 1 });
  if (Math.hypot(normal.x, normal.y, normal.z) === 0) return null;
  return {
    kind: 'saved',
    origin: typedNumbers(numbers, 'planeO', { x: 0, y: 0, z: 0 }),
    normal,
    fields: {
      origin: text(typedVector(values, 'planeO', { x: 0, y: 0, z: 0 })),
      normal: text(typedVector(values, 'planeN', { x: 0, y: 0, z: 1 }))
    }
  };
}

/** The card's plane fields for a picked plane. */
function planeFields(plane: PlanePick): {
  origin: { x: string; y: string; z: string };
  normal: { x: string; y: string; z: string };
  datumFeatureId?: FeatureId;
} {
  const strings = (v: Vector3) => ({
    x: String(v.x),
    y: String(v.y),
    z: String(v.z)
  });
  if (plane.kind === 'datum') {
    return {
      origin: { x: '0', y: '0', z: '0' },
      normal: { x: '0', y: '0', z: '1' },
      datumFeatureId: plane.featureId
    };
  }
  if (plane.kind === 'saved') {
    return {
      origin: { ...plane.fields.origin },
      normal: { ...plane.fields.normal }
    };
  }
  return { origin: strings(plane.origin), normal: strings(plane.normal) };
}

function planeHint(
  slots: InPlaceSlots,
  what: string,
  options?: Record<string, string>,
  fromEdges = false
): string | null {
  if (slots.bodies.length === 0) return `Click the body to ${what}`;
  if (options?.planeMode === 'typed') {
    return 'Slide the plane, or click its chips to type';
  }
  if (!slots.plane) {
    if (!fromEdges) return 'Pick a plane or flat face';
    return slots.planeEdges?.length === 1
      ? 'Pick a second edge for the plane (a straight one)'
      : 'Pick a plane or flat face, or two straight edges';
  }
  return null;
}

/**
 * The hint once a plane is picked: one with a slide handle is slid, a
 * datum plane (stored by reference, with no handle) is moved by its own
 * feature, or swapped for another plane.
 */
function pickedPlaneHint(plane: PlanePick | null): string {
  return plane?.kind === 'datum'
    ? 'Pick another plane, or edit the datum plane to move it'
    : 'Slide the plane, or pick another';
}

/** The typed plane's normal fields, which together set its direction. */
const TYPED_NORMAL_IDS = ['planeNX', 'planeNY', 'planeNZ'] as const;

/**
 * #2393: a typed normal of 0, 0, 0 gives no plane. Each field alone may be
 * 0, so the three are refused together, while they stand.
 */
function typedPlaneRefusal(
  numbers: Readonly<Record<string, number>>,
  options: Readonly<Record<string, string>>
): StandingRefusal | null {
  if (options.planeMode !== 'typed') return null;
  const normal = typedNumbers(numbers, 'planeN', { x: 0, y: 0, z: 1 });
  if (Math.hypot(normal.x, normal.y, normal.z) !== 0) return null;
  return {
    valueIds: TYPED_NORMAL_IDS,
    message:
      'The plane normal needs at least one nonzero component: type a nonzero Normal X, Y or Z.'
  };
}

/**
 * M11 (D4): Mirror takes several bodies about one plane. Each body is its own
 * Mirror feature, editable and deletable on its own, and Done commits them
 * all as one step. One body is the Mirror it always was. With a body picked,
 * a plain click on a flat face is the plane; Shift (the viewport's additive
 * pick, as the touch multi-select toggle) adds or removes the clicked body,
 * as a click on its Objects row does. The plane is stored by
 * its numbers, so a face of one of the picked bodies is a plane like any
 * other, and that body's copy meets it on that face.
 */
const mirror: InPlaceToolSpec = {
  id: 'mirror',
  title: 'Mirror',
  profileMode: 'none',
  bodyMode: 'many',
  editBodyMode: 'one',
  wantsPlane: true,
  wantsAxis: false,
  wantsPath: false,
  values: [PLANE_OFFSET, ...TYPED_PLANE_VALUES],
  options: [PLANE_MODE_OPTION],
  hint: (slots, options) => {
    const hint =
      planeHint(slots, 'mirror', options) ?? pickedPlaneHint(slots.plane);
    return slots.bodies.length > 1
      ? `${slots.bodies.length} bodies · ${hint}`
      : hint;
  },
  standingRefusal: typedPlaneRefusal,
  ready: (slots, options) =>
    slots.bodies.length > 0 &&
    (slots.plane !== null || options?.planeMode === 'typed'),
  request(slots, values, options, _ctx, numbers) {
    const plane = commandPlane(slots, values, numbers ?? {}, options);
    if (slots.bodies.length === 0 || !plane) return null;
    // Each body's own copy of the plane, so no two features share one.
    const states = slots.bodies.map((body): ModelingOperationFormState => ({
      operation: 'mirror',
      value: {
        name: 'Mirror',
        targetBodyId: body.bodyId,
        ...offsetPlaneFields(plane, values.offset)
      }
    }));
    return states.length === 1
      ? { tool: 'modeling', state: states[0]! }
      : { tool: 'modeling-each', states };
  },
  handles: planeHandles
};

/**
 * M11 (schema v170): how the Split bar lists a tool: a datum plane, a plane
 * square to a world axis by where it crosses it ("X = 5"), or a plane.
 */
export function splitToolLabel(fields: SplitToolHold['fields']): string {
  if (fields.datumFeatureId) return 'Datum plane';
  const normal = (['x', 'y', 'z'] as const).map((axis) =>
    Number(fields.normal[axis])
  );
  if (normal.every(Number.isFinite)) {
    const along = normal.flatMap((value, index) =>
      Math.abs(value) > 0 ? [index] : []
    );
    if (along.length === 1) {
      const axis = (['x', 'y', 'z'] as const)[along[0]!]!;
      return `${axis.toUpperCase()} = ${fields.origin[axis]}`;
    }
  }
  return 'Plane';
}

/**
 * M11 (schema v170): the Split's current plane, slid by its offset, as a
 * held tool, so another can be picked after it; null with no plane to hold.
 */
export function holdSplitTool(
  slots: InPlaceSlots,
  values: Record<string, ParamValue>,
  options: Record<string, string>,
  numbers: Record<string, number>
): SplitToolHold | null {
  const plane = commandPlane(slots, values, numbers, options);
  if (!plane) return null;
  const fields = offsetPlaneFields(plane, values.offset);
  return { fields, label: splitToolLabel(fields) };
}

/** Every tool a Split request cuts by: the held ones, then the plane. */
function splitRequestPlanes(
  slots: InPlaceSlots,
  values: Record<string, ParamValue>,
  options: Record<string, string>,
  numbers: Record<string, number>
): SplitToolHold['fields'][] {
  const plane = commandPlane(slots, values, numbers, options);
  return [
    ...(slots.splitTools ?? []).map((tool) => tool.fields),
    ...(plane ? [offsetPlaneFields(plane, values.offset)] : [])
  ];
}

const split: InPlaceToolSpec = {
  id: 'split',
  title: 'Split',
  profileMode: 'none',
  bodyMode: 'one',
  wantsPlane: true,
  planeFromEdges: true,
  wantsAxis: false,
  wantsPath: false,
  values: [PLANE_OFFSET, ...TYPED_PLANE_VALUES],
  options: [
    PLANE_MODE_OPTION,
    {
      id: 'keepOriginal',
      label: 'Original',
      choices: [
        { value: 'no', label: 'Replace' },
        { value: 'yes', label: 'Keep' }
      ],
      initial: 'no'
    }
  ],
  hint: (slots, options) => {
    const held = slots.splitTools?.length ?? 0;
    if (held > 0 && slots.bodies.length > 0 && !slots.plane) {
      return options?.planeMode === 'typed'
        ? 'Slide the plane, or click its chips to type'
        : `${held} ${held === 1 ? 'tool' : 'tools'} · Pick another plane or flat face, or Done`;
    }
    return (
      planeHint(slots, 'split', options, true) ?? pickedPlaneHint(slots.plane)
    );
  },
  standingRefusal: typedPlaneRefusal,
  ready: (slots, options) =>
    slots.bodies.length > 0 &&
    (slots.plane !== null ||
      options?.planeMode === 'typed' ||
      (slots.splitTools?.length ?? 0) > 0),
  request(slots, values, options, _ctx, numbers) {
    const body = slots.bodies[0];
    // M11 (v170): the held tools first, then the plane being picked.
    const [first, ...rest] = splitRequestPlanes(
      slots,
      values,
      options,
      numbers ?? {}
    );
    if (!body || !first) return null;
    return {
      tool: 'modeling',
      state: {
        operation: 'split',
        value: {
          name: 'Split',
          targetBodyId: body.bodyId,
          ...first,
          ...(options.keepOriginal === 'yes' ? { keepOriginal: true } : {}),
          ...(rest.length ? { tools: rest } : {})
        }
      }
    };
  },
  handles: planeHandles,
  refusedInputs: splitRefusedInputs
};

/**
 * M11 (owner decision D5): the Split inputs a refused request changed from
 * the last one that built, so the kept two-halves frame stays on screen and
 * the bar names what to put back. The request stores the plane already slid
 * by its offset, so the plane and the offset are told apart by what each
 * frame was made from. A plane picked again starts unslid: the offset that
 * only followed the new pick is not named. A different body is no change of
 * an input on this one: null, so no frame of the old body stands for it.
 */
export function splitRefusedInputs(
  built: InPlaceRequest,
  refused: InPlaceRequest,
  frames?: { built: InPlaceFrameInputs; refused: InPlaceFrameInputs }
): string[] | null {
  if (
    !frames ||
    built.tool !== 'modeling' ||
    built.state.operation !== 'split' ||
    refused.tool !== 'modeling' ||
    refused.state.operation !== 'split'
  ) {
    return [];
  }
  const a = built.state.value;
  const b = refused.state.value;
  if (a.targetBodyId !== b.targetBodyId) return null;
  const was = frames.built;
  const now = frames.refused;
  const typed = (inputs: InPlaceFrameInputs) =>
    inputs.options.planeMode === 'typed';
  const changed = (id: string) => !sameParam(was.values[id], now.values[id]);
  const inputs: string[] = [];
  let repicked = false;
  if (typed(was) !== typed(now)) {
    inputs.push('Plane');
  } else if (typed(now)) {
    const vector = (prefix: string) =>
      (['X', 'Y', 'Z'] as const).some((axis) => changed(`${prefix}${axis}`));
    if (vector('planeO')) inputs.push('Origin');
    if (vector('planeN')) inputs.push('Normal');
  } else if (!sameParam(was.slots.plane, now.slots.plane)) {
    inputs.push('Plane');
    repicked = true;
  }
  const unslid = (now.values.offset ?? 0) === PLANE_OFFSET.initial;
  if (changed('offset') && !(repicked && unslid)) inputs.push('Offset');
  if (Boolean(a.keepOriginal) !== Boolean(b.keepOriginal)) {
    inputs.push('Original');
  }
  return inputs;
}

const COPY_OPTION: OptionSpec = {
  id: 'copy',
  label: 'Result',
  choices: [
    { value: 'no', label: 'Move it' },
    { value: 'yes', label: 'Copy' }
  ],
  initial: 'no'
};

const scale: InPlaceToolSpec = {
  id: 'scale',
  title: 'Scale',
  profileMode: 'none',
  bodyMode: 'one',
  wantsAxis: false,
  wantsPath: false,
  values: [
    // Any positive factor, as the kernel takes it (a unit conversion's
    // 0.001 or 1000 included).
    {
      id: 'factor',
      label: '×',
      unit: 'count',
      initial: 1,
      min: 0,
      exclusive: true
    },
    ...vectorValues('pivot', 'length', { x: 0, y: 0, z: 0 }, 'Pivot')
  ],
  options: [
    {
      id: 'pivot',
      label: 'About',
      choices: [
        { value: 'centre', label: 'Body center' },
        { value: 'origin', label: 'Origin' },
        { value: 'typed', label: 'Point' }
      ],
      // About the body's own centre, not the world origin, so it grows in
      // place rather than drifting away.
      initial: 'centre'
    },
    COPY_OPTION
  ],
  hint: (slots, options) =>
    slots.bodies.length === 0
      ? 'Click the body to scale'
      : options?.pivot === 'typed'
        ? 'Click the pivot chips · drag the corner'
        : 'Drag the corner, or click the value to type',
  ready: (slots) => slots.bodies.length > 0,
  request(slots, values, options) {
    const body = slots.bodies[0];
    if (!body) return null;
    // The origin is the absent pivot, as a scale has always stored it; a
    // typed one goes out as typed, expressions and all.
    const pivot =
      options.pivot === 'origin'
        ? undefined
        : options.pivot === 'typed'
          ? typedVector(values, 'pivot', { x: 0, y: 0, z: 0 })
          : centre(body);
    return {
      tool: 'transform',
      targetBodyId: body.bodyId,
      translation: { x: 0, y: 0, z: 0 },
      scale: values.factor ?? 1,
      ...(pivot ? { pivot } : {}),
      ...(options.copy === 'yes' ? { copy: true } : {})
    };
  },
  handles(slots, values, ctx, options) {
    const body = slots.bodies[0];
    if (!body) return [];
    // From the pivot the result scales about, so the handle rides a corner
    // of the preview.
    const origin =
      options.pivot === 'origin'
        ? { x: 0, y: 0, z: 0 }
        : options.pivot === 'typed'
          ? typedNumbers(values, 'pivot', { x: 0, y: 0, z: 0 })
          : centre(body);
    const chips =
      options.pivot === 'typed'
        ? vectorChips(
            'pivot',
            bodyKey(body),
            {
              x: (body.min.x + body.max.x) / 2,
              y: (body.min.y + body.max.y) / 2,
              z: body.max.z
            },
            Math.max((body.max.x - body.min.x) / 4, 1e-3)
          )
        : [];
    const toCorner = (point: Vector3) => ({
      x: point.x - origin.x,
      y: point.y - origin.y,
      z: point.z - origin.z
    });
    const [far, near] = [toCorner(body.max), toCorner(body.min)];
    const corner =
      Math.hypot(far.x, far.y, far.z) >= Math.hypot(near.x, near.y, near.z)
        ? far
        : near;
    const reach = Math.hypot(corner.x, corner.y, corner.z);
    if (ctx.reshapedLater || body.reshapedLater) {
      // A box that is only approximate would mismeasure a drag.
      return [
        ...chips,
        {
          valueId: 'factor',
          kind: 'chip',
          key: `${bodyKey(body)}:factor-chip`,
          params: { anchor: body.max }
        }
      ];
    }
    if (reach <= 1e-9) return chips;
    return [
      ...chips,
      {
        valueId: 'factor',
        kind: 'linear',
        key: `${bodyKey(body)}:factor:${origin.x}:${origin.y}:${origin.z}`,
        // One unit of value is the centre-to-corner reach: 1 sits on the
        // corner, 2 twice as far out.
        params: { origin, direction: unit(corner), scale: reach }
      }
    ];
  }
};

const axisRotate: InPlaceToolSpec = {
  id: 'axis-rotate',
  title: 'Rotate about axis',
  featureName: 'Rotate',
  profileMode: 'none',
  bodyMode: 'one',
  wantsAxis: true,
  axisSource: 'world',
  axisPicks: true,
  wantsPath: false,
  values: [
    {
      id: 'angle',
      label: 'Angle',
      unit: 'angle',
      initial: 90
      // Signed and unbounded, as the Transform card allowed: a negative
      // angle turns the body the other way, and more than a turn is kept.
    }
  ],
  options: [COPY_OPTION],
  hint(slots) {
    if (slots.bodies.length === 0) return 'Click the body to rotate';
    if (!slots.axis) return 'Pick an axis: edge, cylinder, X/Y/Z or datum';
    return 'Drag the angle, or click it to type';
  },
  ready: (slots) => slots.bodies.length > 0 && slots.axis !== null,
  request(slots, values, options) {
    const body = slots.bodies[0];
    const axis = slots.axis ? turnAxisRef(slots.axis.choice) : null;
    if (!body || !axis) return null;
    return {
      tool: 'transform',
      targetBodyId: body.bodyId,
      translation: { x: 0, y: 0, z: 0 },
      axisRotation: { axis, angleDeg: values.angle ?? 90 },
      ...(options.copy === 'yes' ? { copy: true } : {})
    };
  },
  handles(slots) {
    const body = slots.bodies[0];
    if (!body || !slots.axis) return [];
    const key = `${bodyKey(body)}:${slots.axis.id}`;
    const placement = bodyTurnRig(body, slots.axis);
    if (!placement) {
      // Nothing to turn a rig around (a body with no extent): the angle is
      // typed on its chip.
      return [
        { valueId: 'angle', kind: 'chip', key, params: { anchor: body.max } }
      ];
    }
    return [{ valueId: 'angle', kind: 'angle', key, params: placement }];
  }
};

const BOOLEAN_OPERATIONS: readonly BooleanOperation[] = [
  'union',
  'subtract',
  'intersect'
];

function isBooleanOperation(tool: string | null): tool is BooleanOperation {
  return (BOOLEAN_OPERATIONS as readonly (string | null)[]).includes(tool);
}

/**
 * The operation a boolean tool's launch switches the running boolean command
 * to, or null when it is no such switch. U, X and I over a running Union,
 * Subtract or Intersect change its Operation option, as its Options menu
 * does, and keep the bodies it holds: opening the tool afresh counted the
 * bodies left on screen, and a saved boolean being edited has consumed its
 * sources into one result, so the shortcut refused it (#1654).
 */
export function booleanOperationSwitch(
  running: InPlaceToolId | null,
  launched: string
): BooleanOperation | null {
  return isBooleanOperation(running) && isBooleanOperation(launched)
    ? launched
    : null;
}

/**
 * A boolean operand's role by its pick order: the first body picked is the
 * Base (what a subtract cuts from), every later one a Tool.
 */
export function booleanOperandRole(index: number): 'Base' | 'Tool' {
  return index === 0 ? 'Base' : 'Tool';
}

/**
 * U11: each picked body's role, by body id, with its name and the box it
 * was picked with, for the viewport to name the picks as Options lists
 * them, even where a preview has consumed one.
 */
export function booleanOperandRoles(
  bodies: readonly BodyPick[],
  name: (bodyId: BodyId) => string | undefined
): Record<
  string,
  { role: 'Base' | 'Tool'; name: string; min: Vector3; max: Vector3 }
> {
  const roles: Record<
    string,
    { role: 'Base' | 'Tool'; name: string; min: Vector3; max: Vector3 }
  > = {};
  bodies.forEach((body, index) => {
    roles[body.bodyId] = {
      role: booleanOperandRole(index),
      name: name(body.bodyId) ?? 'Body',
      min: body.min,
      max: body.max
    };
  });
  return roles;
}

/**
 * What the picks come to, by name: which body is cut and which cuts it was
 * nowhere in "2 bodies". Three bodies or more, or one with no name, count.
 */
function booleanSentence(
  id: BooleanOperation,
  names: readonly (string | undefined)[]
): string {
  const [base, tool] = names;
  const count = `${names.length} bodies`;
  if (id === 'subtract' && base) {
    const tools = names.length === 2 ? tool : `${names.length - 1} bodies`;
    if (tools) return `Cut ${tools} from ${base}`;
  }
  const pair =
    names.length === 2 && base && tool ? `${base} and ${tool}` : null;
  if (id === 'union') return `Join ${pair ?? count}`;
  if (id === 'intersect') return `Keep what ${pair ?? count} share`;
  return count;
}

const BOOLEAN_ORIGINAL_CHOICES = [
  { value: 'none', label: 'None' },
  { value: 'target', label: 'Base body' },
  { value: 'tools', label: 'Tool bodies' },
  { value: 'all', label: 'All bodies' }
];

function booleanSpec(
  id: 'union' | 'subtract' | 'intersect',
  title: string
): InPlaceToolSpec {
  return {
    id,
    title,
    profileMode: 'none',
    bodyMode: 'many',
    wantsAxis: false,
    wantsPath: false,
    values: [],
    options: [
      {
        // The operation, as a choice that keeps the picked bodies: the
        // command becomes that tool.
        id: 'operation',
        label: 'Operation',
        choices: [
          { value: 'union', label: 'Union' },
          { value: 'subtract', label: 'Subtract' },
          { value: 'intersect', label: 'Intersect' }
        ],
        initial: id,
        switchesTool: true
      },
      {
        id: 'keepOriginals',
        label: 'Keep originals',
        choices: BOOLEAN_ORIGINAL_CHOICES,
        initial: 'none'
      }
    ],
    hint(slots, options, ctx) {
      if (slots.bodies.length === 0) {
        return id === 'subtract'
          ? 'Click the body to cut from'
          : 'Click the first body';
      }
      if (slots.bodies.length === 1) {
        return id === 'subtract'
          ? 'Click the bodies to cut away'
          : 'Click the next body';
      }
      const keep = BOOLEAN_ORIGINAL_CHOICES.find(
        (choice) => choice.value === options?.keepOriginals
      );
      const names = slots.bodies.map((body) => ctx?.bodyName?.(body.bodyId));
      return `${booleanSentence(id, names)} · ${
        keep && keep.value !== 'none'
          ? `Keep originals: ${keep.label}`
          : 'pick more'
      }`;
    },
    ready: (slots) => slots.bodies.length >= 2,
    request(slots, _values, options) {
      if (slots.bodies.length < 2) return null;
      const keep = options.keepOriginals;
      return {
        tool: 'boolean',
        operation: id,
        targetBodyIds: slots.bodies.map((body) => body.bodyId),
        ...(keep && keep !== 'none'
          ? { keepOriginals: keep as BooleanKeepOriginals }
          : {})
      };
    },
    handles: () => []
  };
}

const AXIS_OPTION = (
  initial: 'x' | 'y' | 'z',
  id = 'axis',
  label = 'Along'
): OptionSpec => ({
  id,
  label,
  choices: [
    { value: 'x', label: 'X' },
    { value: 'y', label: 'Y' },
    { value: 'z', label: 'Z' }
  ],
  initial
});

const AXIS_VECTORS: Record<string, Vector3> = {
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 }
};

function axisOf(value: string | undefined): 'x' | 'y' | 'z' {
  return value === 'y' || value === 'z' ? value : 'x';
}

/** Float noise a picked direction drops, so an edge along X reads as X. */
const DIRECTION_QUANTUM = 1e-9;

/**
 * The faces a command takes as its options now stand: its own face list, or
 * a feature pattern's picks while Repeat is Features (M02).
 */
export function inPlaceFaceMode(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined
): 'one' | 'many' | 'pair' | undefined {
  if (!spec) return undefined;
  if (takesFeatureFaces(spec, options)) return 'many';
  if (takesRefsByOption(spec, options)) return undefined;
  return spec.faceMode;
}

function takesRefsByOption(
  spec: InPlaceToolSpec,
  options: Readonly<Record<string, string>> | undefined
): boolean {
  const rule = spec.refsWhen;
  return rule !== undefined && options?.[rule.optionId] === rule.value;
}

/**
 * The datum sources a command takes as its options now stand: its own list,
 * or Align's while it aligns by references (M10). Undefined when it takes
 * none.
 */
export function inPlaceRefKinds(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined
): readonly RefKind[] | undefined {
  if (!spec) return undefined;
  if (takesRefsByOption(spec, options)) return spec.refsWhen!.kinds;
  return spec.refKinds;
}

const CYLINDER_SURFACES = ['cylinder'] as const;
const REVOLUTION_SURFACES = ['cylinder', 'cone'] as const;

/**
 * The surfaces a command waiting for faces takes, for the viewport to pick
 * through what it does not: a click on a host's top over a bore gives Thread
 * the bore's wall behind it. Null when the command takes no faces now, or
 * any face. A flat face is never picked through: Hole places itself where
 * the click lands, and a hidden face would take it out of sight. The arrays
 * are shared, so a host passing one keeps its identity.
 */
export function inPlaceFacePickSurfaces(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined
): readonly string[] | null {
  if (!spec?.faceFilter || !inPlaceFaceMode(spec, options)) return null;
  switch (spec.faceFilter) {
    case 'cylindrical':
      return CYLINDER_SURFACES;
    case 'revolution':
      return REVOLUTION_SURFACES;
    case 'planar':
      return null;
  }
}

/**
 * Whether a command takes faces and nothing an edge could be: no edges, no
 * datum sources, no axis or direction lines, no plane from two edges and no
 * bodies. A click led by an edge then takes the face under it instead
 * (ModelViewer's `facePickOverEdges`): a small face lies wholly inside a
 * finger's edge band, and a tap on it picked an edge the command ignores.
 */
export function inPlaceFacesOverEdges(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined
): boolean {
  if (!spec || !inPlaceFaceMode(spec, options)) return false;
  return (
    spec.edgeMode === undefined &&
    inPlaceRefKinds(spec, options) === undefined &&
    !spec.axisPicks &&
    !spec.wantsAxis &&
    spec.takeDirection === undefined &&
    !spec.planeFromEdges &&
    inPlaceBodyMode(spec, options) === undefined
  );
}

/**
 * The bodies a command takes as its options now stand, and whether it is
 * editing a stored feature.
 */
export function inPlaceBodyMode(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined,
  editing = false
): 'one' | 'many' | undefined {
  if (!spec || takesFeatureFaces(spec, options)) return undefined;
  if (editing && spec.bodyMode && spec.editBodyMode) return spec.editBodyMode;
  return spec.bodyMode;
}

/**
 * Whether every click the command takes names a whole body (a boolean, a
 * scale), so the viewport preselects bodies rather than the face or edge
 * under the pointer. A command that also reads a face or an edge, as a
 * plane, an axis or a direction, keeps those.
 */
export function inPlaceTakesWholeBodies(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined,
  editing = false
): boolean {
  return Boolean(
    spec &&
    inPlaceBodyMode(spec, options, editing) &&
    !spec.wantsPlane &&
    !spec.wantsAxis &&
    !spec.axisPicks &&
    !spec.takeDirection &&
    !spec.edgeMode &&
    !inPlaceFaceMode(spec, options) &&
    !inPlaceRefKinds(spec, options)?.length
  );
}

/** Whether a face click names the feature that made it (M02). */
export function takesFeatureFaces(
  spec: InPlaceToolSpec | null | undefined,
  options: Readonly<Record<string, string>> | undefined
): boolean {
  const rule = spec?.featureFaces;
  return rule !== undefined && options?.[rule.optionId] === rule.value;
}

/** M02: what a pattern repeats, the whole body or features on it. */
const REPEAT_OPTION: OptionSpec = {
  id: 'repeat',
  label: 'Repeat',
  choices: [
    { value: 'body', label: 'Body', tip: 'Copies the whole body' },
    {
      value: 'features',
      label: 'Features',
      tip: 'Copies holes, bosses and cuts on the body'
    }
  ],
  initial: 'body'
};

const REPEAT_FEATURES = { optionId: 'repeat', value: 'features' } as const;

function repeatsFeatures(options?: Readonly<Record<string, string>>): boolean {
  return options?.repeat === 'features';
}

/** The features a pattern repeats, once each, in pick order. */
function patternFeatureIds(slots: InPlaceSlots): FeatureId[] {
  const ids: FeatureId[] = [];
  for (const face of slots.faces) {
    const id = face.feature?.featureId;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Where a pattern's handles stand: its body's box, or a box about the
 * features it repeats, on their body. Null while nothing is picked.
 */
function patternSeed(
  slots: InPlaceSlots,
  options?: Readonly<Record<string, string>>,
  ctx?: InPlaceContext
): BodyPick | null {
  if (!repeatsFeatures(options)) return slots.bodies[0] ?? null;
  const faces = slots.faces.filter((face) => face.feature);
  const points = faces.flatMap((face) => {
    const point = face.centroid ?? face.center ?? face.point;
    return point ? [point] : [];
  });
  if (points.length === 0) {
    // An edit whose repeated features show no face stands on their body.
    const source = patternSource(slots, options, ctx);
    const box = source && ctx?.bodyBounds?.(source.targetBodyId);
    return source && box ? { bodyId: source.targetBodyId, ...box } : null;
  }
  const reach = Math.max(2, ...faces.map((face) => face.cylinder?.radius ?? 0));
  const bound = (
    part: 'x' | 'y' | 'z',
    pick: (...values: number[]) => number
  ) => pick(...points.map((point) => point[part]));
  return {
    bodyId: faces[0]!.bodyId,
    min: {
      x: bound('x', Math.min) - reach,
      y: bound('y', Math.min) - reach,
      z: bound('z', Math.min) - reach
    },
    max: {
      x: bound('x', Math.max) + reach,
      y: bound('y', Math.max) + reach,
      z: bound('z', Math.max) + reach
    }
  };
}

/**
 * The spacing a new pattern starts from along a direction or a path. Read
 * again as the picks and the way it runs change, until the user sets the
 * value; null for an edit, which keeps what its pattern stores.
 */
function newPatternSpacing(
  slots: InPlaceSlots,
  options: Readonly<Record<string, string>>,
  ctx: InPlaceContext,
  along: Vector3 | PatternRun | null,
  count: number
): number | null {
  if (ctx.saved) return null;
  const units = ctx.units ?? 'mm';
  const measure = { along, units, shown: ctx.displayUnits ?? units, count };
  if (!repeatsFeatures(options)) {
    return defaultPatternSpacing({ ...measure, boxes: slots.bodies });
  }
  // A feature is measured by its own faces, never by the part it is on. One
  // the mesh cannot size stands as the point picked, or as wide as its bore:
  // the box its handles stand on is at least 2 units either way, 4 m of a
  // part in metres.
  const faces = slots.faces.filter((face) => face.feature);
  const boxes = faces.flatMap((face) => {
    if (face.feature?.bounds) return [face.feature.bounds];
    const at = face.centroid ?? face.center ?? face.point;
    if (!at) return [];
    const reach = face.cylinder?.radius ?? 0;
    const corner = (by: number) => ({
      x: at.x + by,
      y: at.y + by,
      z: at.z + by
    });
    return [{ min: corner(-reach), max: corner(reach) }];
  });
  return defaultPatternSpacing({
    ...measure,
    boxes,
    part: (faces[0] && ctx.bodyBounds?.(faces[0].bodyId)) ?? null
  });
}

/**
 * The repeated features an edit keeps although the model shows none of
 * their faces to pick (a boss a later cut removed): they cannot be clicked
 * out, so they are written back as stored rather than silently dropped.
 */
function keptPatternSources(
  options?: Readonly<Record<string, string>>
): FeatureId[] {
  return (options?.keepSources ?? '')
    .split(',')
    .filter((id) => id !== '') as FeatureId[];
}

/** The pattern's target and repeated features, as the request stores them. */
function patternSource(
  slots: InPlaceSlots,
  options?: Readonly<Record<string, string>>,
  ctx?: InPlaceContext
): { targetBodyId: BodyId; sourceFeatureIds?: FeatureId[] } | null {
  if (!repeatsFeatures(options)) {
    const body = slots.bodies[0];
    return body ? { targetBodyId: body.bodyId } : null;
  }
  const picked = patternFeatureIds(slots);
  const face = slots.faces.find((candidate) => candidate.feature);
  const savedTarget =
    ctx?.saved?.featureKind === 'pattern' ? ctx.saved.targetBodyId : null;
  // Kept only while the pattern stays on the body they were made on: a
  // feature picked on another body starts the set over there.
  const kept =
    savedTarget !== null && (!face || face.bodyId === savedTarget)
      ? keptPatternSources(options).filter((id) => !picked.includes(id))
      : [];
  const sourceFeatureIds = [...picked, ...kept];
  const targetBodyId =
    face?.bodyId ?? (kept.length > 0 ? (savedTarget ?? undefined) : undefined);
  return targetBodyId && sourceFeatureIds.length > 0
    ? { targetBodyId, sourceFeatureIds }
    : null;
}

function patternHint(
  slots: InPlaceSlots,
  options: Readonly<Record<string, string>> | undefined
): string | null {
  if (repeatsFeatures(options)) {
    return patternFeatureIds(slots).length === 0 &&
      keptPatternSources(options).length === 0
      ? 'Click a hole, boss or cut to repeat'
      : null;
  }
  return slots.bodies.length === 0 ? 'Click the body to repeat' : null;
}

/** The skip list as the command holds it: labels, comma-separated. */
export function skippedPatternLabels(
  options?: Readonly<Record<string, string>>
): string[] {
  return (options?.skip ?? '').split(',').filter((label) => label !== '');
}

/** The skip list with `label` skipped, or brought back if it was. */
export function toggledPatternSkip(
  skip: string | undefined,
  label: string
): string {
  const labels = (skip ?? '').split(',').filter((entry) => entry !== '');
  return (
    labels.includes(label)
      ? labels.filter((entry) => entry !== label)
      : [...labels, label]
  ).join(',');
}

/**
 * The skip list a request stores: only copies the counts now reach, so a
 * lowered count leaves no stale label behind.
 */
function skipRequest(
  options: Readonly<Record<string, string>> | undefined,
  /** Null while a count is an expression that does not resolve: all kept. */
  copies: readonly { label: string }[] | null
): { skippedInstances?: string[] } {
  const live = copies && new Set(copies.map((copy) => copy.label));
  const skipped = skippedPatternLabels(options).filter(
    (label) => !live || live.has(label)
  );
  return skipped.length > 0 ? { skippedInstances: skipped } : {};
}

/** A copy's label needs no position: where the request lists labels. */
const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };

/** Most copies a pattern draws a skip toggle for. */
const MAX_INSTANCE_TOGGLES = 100;

function wholeCount(value: number | undefined, fallback: number): number {
  const count = Math.round(value ?? fallback);
  return Number.isFinite(count) ? Math.min(Math.max(count, 1), 100) : 1;
}

function offset(point: Vector3, by: Vector3, times: number): Vector3 {
  return {
    x: point.x + by.x * times,
    y: point.y + by.y * times,
    z: point.z + by.z * times
  };
}

/** A turn of `angleDeg` about the line, right-handed (Rodrigues). */
function turnAbout(
  origin: Vector3,
  direction: Vector3,
  angleDeg: number
): (point: Vector3) => Vector3 {
  const k = unit(direction);
  const angle = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return (point) => {
    const v = {
      x: point.x - origin.x,
      y: point.y - origin.y,
      z: point.z - origin.z
    };
    const along = dot(k, v) * (1 - cos);
    const cross = {
      x: k.y * v.z - k.z * v.y,
      y: k.z * v.x - k.x * v.z,
      z: k.x * v.y - k.y * v.x
    };
    return {
      x: origin.x + v.x * cos + cross.x * sin + k.x * along,
      y: origin.y + v.y * cos + cross.y * sin + k.y * along,
      z: origin.z + v.z * cos + cross.z * sin + k.z * along
    };
  };
}

/** `point` turned `angleDeg` about the line. */
function turnedAbout(
  point: Vector3,
  origin: Vector3,
  direction: Vector3,
  angleDeg: number
): Vector3 {
  return turnAbout(origin, direction, angleDeg)(point);
}

interface PatternCopySpot {
  /**
   * The copy's key: what the skip list stores (`skippedInstances`) and the
   * handle's value id carries. A sketch point's entity id for Point pattern,
   * so it must not be changed for display.
   */
  label: string;
  /**
   * What the chip reads and is announced by, when the key is no name for a
   * person: Point pattern's keys are `ent_<uuid>` ids (UX-008).
   */
  display?: string;
  point: Vector3;
}

/** Each copy's label along a row, the original's left out. */
function rowCopies(count: number, at: (index: number) => Vector3) {
  return Array.from({ length: Math.max(count - 1, 0) }, (_unused, index) => ({
    label: String(index + 1),
    point: at(index + 1)
  }));
}

/**
 * Each copy of a grid, column-major as the build labels them, layer by
 * layer: the first layer's copies are `c-r`, a third direction's layer `k`
 * (k ≥ 1) adds `-k` (M02, schema v163).
 */
function gridCopies(
  columns: number,
  rows: number,
  at: (column: number, row: number, layer: number) => Vector3,
  layers = 1
): PatternCopySpot[] {
  const copies: PatternCopySpot[] = [];
  for (let layer = 0; layer < layers; layer += 1) {
    for (let column = 0; column < columns; column += 1) {
      for (let row = 0; row < rows; row += 1) {
        if (layer === 0 && column === 0 && row === 0) continue;
        copies.push({
          label: layer === 0 ? `${column}-${row}` : `${column}-${row}-${layer}`,
          point: at(column, row, layer)
        });
      }
    }
  }
  return copies;
}

/**
 * What a copy's skip chip reads and is announced by. A copy with a name
 * (Point pattern's "Point 2") reads that name; one keyed by its position
 * along the pattern ("3", "1-2") reads the key. The key itself is never
 * the name of an entity id (UX-008).
 */
export function patternCopyChip(params: {
  label: string;
  display?: string;
  skipped: boolean;
}): { text: string; name: string } {
  const { label, display, skipped } = params;
  const copy = display ? `Copy at ${display}` : `Copy ${label}`;
  return {
    text: display ?? label,
    name: skipped ? `${copy}, skipped · bring it back` : `${copy} · skip it`
  };
}

/** A skip toggle on every copy, where it stands. */
function instanceHandles(
  seed: BodyPick,
  copies: readonly PatternCopySpot[],
  options: Readonly<Record<string, string>>
): HandleSpec[] {
  if (copies.length > MAX_INSTANCE_TOGGLES) return [];
  const skipped = new Set(skippedPatternLabels(options));
  return copies.map(({ label, display, point }) => {
    const off = skipped.has(label);
    return {
      valueId: `instance:${label}`,
      kind: 'instance' as const,
      // Toggling the copy keeps its button. A new pick-order name replaces it.
      key: `${bodyKey(seed)}:instance:${label}:${display ?? ''}`,
      params: {
        anchor: point,
        label,
        ...(display ? { display } : {}),
        skipped: off
      }
    };
  });
}

/** Where a linear pattern's copies stand. */
function linearCopies(
  seed: BodyPick,
  vector: Vector3,
  spacing: number,
  count: number
): PatternCopySpot[] {
  const origin = centre(seed);
  return rowCopies(count, (index) => offset(origin, vector, spacing * index));
}

/** The counts a new pattern starts with. */
const PATTERN_COUNT = 3;
const PATTERN_LAYERS = 2;

/** The way a linear pattern runs: its axis, or a custom vector. */
function linearDirection(
  options: Readonly<Record<string, string>>,
  values: Readonly<Record<string, number | undefined>>
): Vector3 {
  const typed = {
    x: values.dirX ?? 1,
    y: values.dirY ?? 0,
    z: values.dirZ ?? 0
  };
  return options.axis === 'custom' && Math.hypot(typed.x, typed.y, typed.z) > 0
    ? unit(typed)
    : AXIS_VECTORS[axisOf(options.axis)]!;
}

/** The length `count` copies cover, `spacing` apart, original to last. */
function totalOver(
  spacing: number,
  count: number | undefined,
  fallback: number
): number {
  const gaps = Math.max(wholeCount(count, fallback) - 1, 1);
  return Number((spacing * gaps).toPrecision(12));
}

/** M02 (schema v120): how a linear pattern's length is given. */
const LINEAR_EXTENT_OPTION: OptionSpec = {
  id: 'extent',
  label: 'Spacing',
  choices: [
    {
      value: 'spacing',
      label: 'Between copies',
      tip: 'Each copy stands this far from the last'
    },
    {
      value: 'total',
      label: 'Total length',
      tip: 'The copies share this length out, original to last'
    }
  ],
  initial: 'spacing'
};

const linearPattern: InPlaceToolSpec = {
  id: 'linear-pattern',
  title: 'Linear pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  // Datum axes are drawn to pick as a direction, as an edge or a flat face
  // is; none is an axis slot the pattern needs.
  wantsAxis: true,
  axisSource: 'datum',
  takeDirection(direction): {
    options: Record<string, string>;
    values: Record<string, number>;
  } {
    const length = Math.hypot(direction.x, direction.y, direction.z);
    const parts = (['x', 'y', 'z'] as const).map((part) => {
      const value = direction[part] / (length || 1);
      return Math.abs(value) <= DIRECTION_QUANTUM ? 0 : value;
    });
    // Along a world axis, it is that axis, as the card would have stored it:
    // only when nothing is left across it (a slight tilt is still a tilt).
    const world = (['x', 'y', 'z'] as const).find(
      (_axis, index) =>
        Math.abs(parts[index]! - 1) <= DIRECTION_QUANTUM &&
        parts.every((part, other) => other === index || part === 0)
    );
    if (world) return { options: { axis: world }, values: {} };
    return {
      options: { axis: 'custom' },
      values: { dirX: parts[0]!, dirY: parts[1]!, dirZ: parts[2]! }
    };
  },
  wantsPath: false,
  values: [
    // Signed: a negative spacing repeats the other way, as the card allowed.
    // Zero is the kernel's to refuse, in the bar.
    {
      id: 'spacing',
      label: 'Spacing',
      unit: 'length',
      initial: 20,
      when: (state) => state.options.extent !== 'total'
    },
    // M02 (schema v120): the row's whole length, original to last copy.
    {
      id: 'total',
      label: 'Total',
      unit: 'length',
      initial: 40,
      when: (state) => state.options.extent === 'total'
    },
    {
      id: 'count',
      label: 'Count',
      unit: 'count',
      initial: 3,
      min: 2,
      max: 100,
      integer: true
    },
    // A custom repeat direction, as the card's X, Y and Z fields gave it.
    { id: 'dirX', label: 'X', unit: 'count', initial: 1, vector: 'Direction' },
    { id: 'dirY', label: 'Y', unit: 'count', initial: 0, vector: 'Direction' },
    { id: 'dirZ', label: 'Z', unit: 'count', initial: 0, vector: 'Direction' }
  ],
  options: [
    REPEAT_OPTION,
    {
      ...AXIS_OPTION('x'),
      choices: [
        ...AXIS_OPTION('x').choices,
        { value: 'custom', label: 'Custom' }
      ]
    },
    LINEAR_EXTENT_OPTION
  ],
  // Spacing starts wide enough that the copies stay apart, and Total at the
  // same step over the count, so choosing it moves no copy. A body's count
  // changes the total, not the step; a feature's copies close up where one
  // more would leave the part.
  defaults(slots, ctx, numbers, options = {}): Record<string, number> {
    const spacing = newPatternSpacing(
      slots,
      options,
      ctx,
      linearDirection(options, numbers),
      wholeCount(numbers.count, PATTERN_COUNT)
    );
    return spacing === null
      ? {}
      : { spacing, total: totalOver(spacing, numbers.count, PATTERN_COUNT) };
  },
  hint: (slots, options) =>
    patternHint(slots, options) ??
    (options?.extent === 'total'
      ? 'Drag the last copy · click a copy to skip it'
      : 'Drag the spacing · click a copy to skip it'),
  ready: (slots, options, ctx) => patternSource(slots, options, ctx) !== null,
  request(slots, values, options, ctx, numbers) {
    const source = patternSource(slots, options, ctx);
    if (!source) return null;
    // A custom vector is stored as given, expressions and all; a picked
    // direction is one too, as its numbers.
    const direction =
      options.axis === 'custom'
        ? {
            x: values.dirX ?? 1,
            y: values.dirY ?? 0,
            z: values.dirZ ?? 0
          }
        : null;
    const count = numbers?.count;
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'linear',
      count: values.count ?? 3,
      axis:
        direction && ctx.saved?.featureKind === 'pattern'
          ? ctx.saved.axis
          : axisOf(options.axis),
      ...(options.extent === 'total'
        ? { spacing: values.total ?? 40, spacingMode: 'total' as const }
        : { spacing: values.spacing ?? 20 }),
      ...(direction ? { direction } : {}),
      ...skipRequest(
        options,
        count === undefined
          ? null
          : rowCopies(wholeCount(count, 3), () => ORIGIN)
      )
    };
  },
  handles(slots, values, ctx, options) {
    const body = patternSeed(slots, options, ctx);
    if (!body) return [];
    const custom = options.axis === 'custom';
    const vector = linearDirection(options, values);
    const origin = centre(body);
    const width = Math.max(body.max.x - body.min.x, 1e-3);
    // M02 (schema v120): over a total length the arrow is the last copy.
    const total = options.extent === 'total';
    const count = wholeCount(values.count, 3);
    const step = total
      ? (values.total ?? 40) / Math.max(count - 1, 1)
      : (values.spacing ?? 20);
    return [
      {
        valueId: total ? 'total' : 'spacing',
        kind: 'linear',
        key: `${bodyKey(body)}:${total ? 'total' : 'spacing'}:${custom ? 'custom' : axisOf(options.axis)}`,
        params: { origin, direction: vector }
      },
      {
        valueId: 'count',
        kind: 'chip',
        key: `${bodyKey(body)}:count`,
        // Above the body, or under it when the copies run up: a short step
        // there put the arrow under this chip.
        params: {
          anchor: {
            x: origin.x,
            y: origin.y,
            z: vector.z > Math.SQRT1_2 ? body.min.z : body.max.z
          }
        }
      },
      // The vector's parts under the body, side by side.
      ...(custom
        ? (['dirX', 'dirY', 'dirZ'] as const).map((valueId, index) => ({
            valueId,
            kind: 'chip' as const,
            key: `${bodyKey(body)}:${valueId}`,
            params: {
              anchor: {
                x: origin.x + (index - 1) * (width / 3),
                y: origin.y,
                z: body.min.z
              }
            }
          }))
        : []),
      ...instanceHandles(body, linearCopies(body, vector, step, count), options)
    ];
  }
};

/**
 * M02 (schema v163): whether a circular pattern's copies turn with the ring
 * or keep the original's orientation, only moved round it.
 */
const CIRCULAR_ORIENTATION_OPTION: OptionSpec = {
  id: 'orientation',
  label: 'Copies',
  choices: [
    {
      value: 'rotated',
      label: 'Turned',
      tip: 'Each copy turns with the ring'
    },
    {
      value: 'uniform',
      label: 'Uniform',
      tip: "Each copy keeps the original's orientation, only moved round"
    }
  ],
  initial: 'rotated'
};

/** M02 (schema v163): a grid's third direction, or none. */
const GRID_THIRD_AXIS_OPTION: OptionSpec = {
  id: 'axis3',
  // Under its own "Third" heading, as First's reads (preview: "Then along"
  // ran past the box's narrow label column).
  label: 'Along',
  choices: [
    { value: 'none', label: 'None', tip: 'One layer' },
    ...AXIS_OPTION('z').choices
  ],
  initial: 'none'
};

/** M02 (schema v163): how a grid's third direction's depth is given. */
const GRID_THIRD_EXTENT_OPTION: OptionSpec = {
  id: 'extent3',
  label: 'Spacing',
  choices: [
    {
      value: 'spacing',
      label: 'Between layers',
      tip: 'Each layer stands this far from the last'
    },
    {
      value: 'total',
      label: 'Total depth',
      tip: 'The layers share this depth out, first to last'
    }
  ],
  initial: 'spacing',
  when: (state) => gridHasThirdAxis(state.options)
};

function gridHasThirdAxis(options: Readonly<Record<string, string>>): boolean {
  return (
    options.axis3 === 'x' || options.axis3 === 'y' || options.axis3 === 'z'
  );
}

/**
 * The third direction a grid request stores, or null when it has none; a
 * third direction in the plane of the other two is no request (the hint
 * says so).
 */
function gridThirdAxis(
  options: Readonly<Record<string, string>>
): 'x' | 'y' | 'z' | null {
  if (!gridHasThirdAxis(options)) return null;
  return options.axis3 as 'x' | 'y' | 'z';
}

function gridThirdAxisClashes(
  options: Readonly<Record<string, string>>,
  /**
   * The edited grid: a stored free first direction replaces `axis`, which
   * the tool keeps as stored, so only the second direction can clash then
   * (review); the build checks the free one.
   */
  saved?: FeatureData
): boolean {
  const third = gridThirdAxis(options);
  const freeFirst =
    saved?.featureKind === 'pattern' &&
    saved.patternKind === 'grid' &&
    saved.direction !== undefined;
  return (
    third !== null &&
    ((!freeFirst && third === axisOf(options.axis)) ||
      third === axisOf(options.axis2 ?? 'y'))
  );
}

/** A grid's layer spacing, shared out over a total depth where so given. */
function gridLayerStep(
  options: Readonly<Record<string, string>>,
  values: Readonly<Record<string, number | undefined>>,
  layers: number
): number {
  return options.extent3 === 'total'
    ? (values.total3 ?? 40) / Math.max(layers - 1, 1)
    : (values.spacing3 ?? 20);
}

const circularPattern: InPlaceToolSpec = {
  id: 'circular-pattern',
  title: 'Circular pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  wantsAxis: true,
  axisSource: 'world',
  axisPicks: true,
  wantsPath: false,
  values: [
    {
      id: 'angle',
      label: 'Total',
      unit: 'angle',
      initial: 360
      // Signed and unbounded, as the pattern itself takes it: a negative
      // total turns the copies the other way.
    },
    // Fixed step: the turn from each copy to the next, which a count change
    // keeps (the total follows).
    { id: 'step', label: 'Step', unit: 'angle', initial: 60 },
    {
      id: 'count',
      label: 'Count',
      unit: 'count',
      initial: 6,
      min: 2,
      max: 100,
      integer: true
    }
  ],
  options: [
    REPEAT_OPTION,
    {
      id: 'spacing',
      label: 'Spacing',
      choices: [
        {
          value: 'equal',
          label: 'Equal',
          tip: 'Copies share the total angle'
        },
        {
          value: 'step',
          label: 'Fixed step',
          tip: 'Each copy turns one step'
        }
      ],
      initial: 'equal'
    },
    // M02 (schema v163).
    CIRCULAR_ORIENTATION_OPTION
  ],
  hint(slots, options) {
    const pick = patternHint(slots, options);
    if (pick) return pick;
    if (!slots.axis) return 'Pick an axis: edge, cylinder, X/Y/Z or datum';
    return options?.spacing === 'step'
      ? 'Drag the step · click the count'
      : 'Drag the angle · click the count';
  },
  ready: (slots, options, ctx) =>
    patternSource(slots, options, ctx) !== null && slots.axis !== null,
  request(slots, values, options, ctx, numbers) {
    const source = patternSource(slots, options, ctx);
    const choice = slots.axis?.choice;
    if (!source || !choice) return null;
    // A datum axis, or a picked line Done adds as one, replaces the world
    // axis the card stores beside it.
    const axisRef = 'world' in choice ? null : turnAxisRef(choice);
    if (!('world' in choice) && !axisRef) return null;
    const count = values.count ?? 6;
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'circular',
      count,
      axis: 'world' in choice ? choice.world : 'z',
      ...(axisRef ? { axisRef } : {}),
      angleDeg:
        options.spacing === 'step'
          ? stepTotal(values.step ?? 60, count)
          : (values.angle ?? 360),
      ...(options.orientation === 'uniform'
        ? { orientation: 'uniform' as const }
        : {}),
      ...skipRequest(
        options,
        numbers?.count === undefined
          ? null
          : rowCopies(wholeCount(numbers.count, 6), () => ORIGIN)
      )
    };
  },
  handles(slots, values, ctx, options) {
    const body = patternSeed(slots, options, ctx);
    if (!body || !slots.axis) return [];
    const placement = bodyTurnRig(body, slots.axis);
    const valueId = options.spacing === 'step' ? 'step' : 'angle';
    const key = `${bodyKey(body)}:${valueId}:${slots.axis.id}`;
    const count = wholeCount(values.count, 6);
    const total =
      options.spacing === 'step'
        ? (values.step ?? 60) * count
        : (values.angle ?? 360);
    // The build's step: a closed ring shares the turn among all copies,
    // any other sweep among the gaps between them.
    const step =
      options.spacing === 'step'
        ? (values.step ?? 60)
        : Math.abs(Math.abs(total) - 360) <= 1e-9
          ? total / count
          : total / Math.max(count - 1, 1);
    const axis = slots.axis;
    const copies = rowCopies(count, (index) =>
      turnedAbout(centre(body), axis.origin, axis.direction, step * index)
    );
    return [
      // A body with no extent to turn a rig around types its angle.
      placement
        ? { valueId, kind: 'angle', key, params: placement }
        : {
            valueId,
            kind: 'chip',
            key,
            params: { anchor: body.max }
          },
      {
        valueId: 'count',
        kind: 'chip',
        key: `${bodyKey(body)}:count`,
        params: { anchor: centre(body) }
      },
      ...instanceHandles(body, copies, options)
    ];
  }
};

/**
 * M02 (schema v63): a pattern on sketch points. The original stands on one
 * point of the sketch, the one nearest it (an edit keeps the one stored),
 * and each picked point takes a copy moved there from it. Picks are the
 * body, or features under Repeat Features, then the points; each copy wears
 * a chip that skips it.
 */
function pointPatternPlan(
  slots: InPlaceSlots,
  options: Readonly<Record<string, string>>,
  ctx: InPlaceContext | undefined
): {
  seed: BodyPick;
  points: PatternPoints;
  copies: PatternCopySpot[];
} | null {
  const seed = patternSeed(slots, options, ctx);
  const sketchId = slots.path[0]?.sketchId;
  if (!seed || !sketchId) return null;
  const all = ctx?.sketchPoints?.(sketchId) ?? [];
  if (all.length === 0) return null;
  const saved =
    ctx?.saved?.featureKind === 'pattern' &&
    ctx.saved.points?.sketchId === sketchId
      ? ctx.saved.points.referencePointId
      : undefined;
  const middle = centre(seed);
  const distance = (spot: SketchPointSpot) =>
    Math.hypot(
      spot.at.x - middle.x,
      spot.at.y - middle.y,
      spot.at.z - middle.z
    );
  const reference =
    all.find((spot) => spot.id === saved) ??
    all.reduce((best, spot) => (distance(spot) < distance(best) ? spot : best));
  const picked = slots.path.flatMap((pick) => {
    if (pick.entityId === reference.id) return [];
    const spot = all.find((candidate) => candidate.id === pick.entityId);
    return spot ? [spot] : [];
  });
  if (picked.length === 0) return null;
  return {
    seed,
    points: {
      sketchId,
      pointIds: [reference.id, ...picked.map((spot) => spot.id)],
      referencePointId: reference.id
    },
    // Named in the order they were picked; the id stays the skip key.
    copies: picked.map((spot, index) => ({
      label: spot.id,
      display: `Point ${index + 1}`,
      point: offset(
        middle,
        {
          x: spot.at.x - reference.at.x,
          y: spot.at.y - reference.at.y,
          z: spot.at.z - reference.at.z
        },
        1
      )
    }))
  };
}

const pointPattern: InPlaceToolSpec = {
  id: 'point-pattern',
  title: 'Point pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  wantsAxis: false,
  // Its path is the sketch points it repeats at, clicked one by one.
  wantsPath: true,
  // Only once the seed is picked: a point drawn over a hole would take
  // the click meant for the hole.
  offersPath: (slots, options) => !patternHint(slots, options),
  values: [],
  options: [REPEAT_OPTION],
  hint(slots, options, ctx) {
    const pick = patternHint(slots, options ?? {});
    if (pick) return pick;
    if (slots.path.length === 0) return 'Click the sketch points to repeat at';
    return pointPatternPlan(slots, options ?? {}, ctx)
      ? 'Click more points · click a copy to skip it'
      : 'Click a point besides the one the original stands on';
  },
  ready: (slots, options, ctx) =>
    patternSource(slots, options, ctx) !== null &&
    pointPatternPlan(slots, options ?? {}, ctx) !== null,
  request(slots, _values, options, ctx) {
    const source = patternSource(slots, options, ctx);
    const plan = pointPatternPlan(slots, options, ctx);
    if (!source || !plan) return null;
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'points',
      count: plan.points.pointIds.length,
      axis: 'x',
      points: plan.points,
      ...skipRequest(options, plan.copies)
    };
  },
  handles(slots, _values, ctx, options) {
    const plan = pointPatternPlan(slots, options, ctx);
    return plan ? instanceHandles(plan.seed, plan.copies, options) : [];
  }
};

/**
 * The total a fixed step stores. A pattern spreads `count` copies over its
 * total (a whole turn's step is total ÷ count, any other's total ÷ (count −
 * 1)), so a step that closes the ring stores the whole turn and any other
 * step × (count − 1). Typed expressions stay expressions.
 */
export function stepTotal(step: ParamValue, count: ParamValue): ParamValue {
  if (typeof step === 'number' && typeof count === 'number') {
    const ring = step * count;
    if (Math.abs(Math.abs(ring) - 360) <= 1e-9) return Math.sign(ring) * 360;
    return step * (count - 1);
  }
  // An expression's step × (count − 1) lands its copies where a whole
  // turn's would when the step closes the ring, so it needs no case.
  return `(${String(step)}) * ((${String(count)}) - 1)`;
}

/**
 * M02 (schema v112): a pattern along a sketch path. Picks are the body, or
 * features under Repeat Features, then the path's lines and arcs. The path
 * starts at the end nearer the original (an edit keeps the stored start);
 * Options' Start can take the other end, and Orientation turns the copies
 * with the path. One arrow drags the spacing along the path's first
 * direction; each copy wears a chip that skips it.
 */
interface PathPatternPlan {
  seed: BodyPick;
  path: PatternPath;
  chain: PathChain;
  basis: PlaneBasis;
  /** Why the copies do not fit the path, else null. */
  problem: string | null;
  copies: PatternCopySpot[];
  /**
   * Where the copy `distance` along the path puts a point of the original:
   * moved as its start is, and first turned about it as the path has turned
   * where the copies follow it, as the exact build places them.
   */
  placeAt(distance: number): (point: Vector3) => Vector3;
  /** The path's first direction, in the world. */
  heading: Vector3;
}

const PATH_START_OPTION: OptionSpec = {
  id: 'start',
  label: 'Start',
  choices: [
    {
      value: 'near',
      label: 'Near end',
      tip: 'Runs from the end of the path nearer the original'
    },
    { value: 'far', label: 'Other end', tip: 'Runs from the other end' }
  ],
  initial: 'near'
};

const PATH_ORIENT_OPTION: OptionSpec = {
  id: 'orient',
  label: 'Orientation',
  choices: [
    {
      value: 'moved',
      label: 'Moved',
      tip: 'Every copy stays square to the original'
    },
    {
      value: 'tangent',
      label: 'Follow path',
      tip: 'Each copy turns as the path turns'
    }
  ],
  initial: 'moved'
};

function samePathCurves(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

function pathPatternPlan(
  slots: InPlaceSlots,
  values: Readonly<Record<string, number>>,
  options: Readonly<Record<string, string>>,
  ctx: InPlaceContext | undefined
): PathPatternPlan | string | null {
  const seed = patternSeed(slots, options, ctx);
  const sketchId = slots.path[0]?.sketchId;
  if (!seed || !sketchId) return null;
  const picked = slots.path
    .filter((pick) => pick.sketchId === sketchId)
    .map((pick) => pick.entityId);
  const saved =
    ctx?.saved?.featureKind === 'pattern' &&
    ctx.saved.path?.sketchId === sketchId &&
    samePathCurves(ctx.saved.path.entityIds, picked)
      ? ctx.saved.path
      : undefined;
  // An edit that picks the same curves keeps their stored order: the
  // stored start is read from that order (the earliest-listed end curve of
  // an open path, the first-listed curve of a closed one), so removing and
  // re-picking a curve must not move the start to another end (#2128).
  const entityIds = saved ? [...saved.entityIds] : picked;
  const read = ctx?.sketchPath?.(sketchId, entityIds);
  if (read === null || read === undefined) return null;
  if (typeof read === 'string') return read;
  const forward = chainPathCurves(read.curves, false);
  if (typeof forward === 'string') return forward;
  const { basis } = read;
  const world = (point: { x: number; y: number }): Vector3 => ({
    x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
    y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
    z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
  });
  const middle = centre(seed);
  const reach = (point: Vector3) =>
    Math.hypot(point.x - middle.x, point.y - middle.y, point.z - middle.z);
  // Start names an end as it stands: the one nearer the original, or the
  // other. An edit keeps its stored start until its Start is read from it
  // (#2127), so the choice shown is the end in use.
  const near =
    reach(world(pathStationAt(forward, forward.length)!.point)) <
    reach(world(pathStationAt(forward, 0)!.point));
  const reversed =
    saved && options.start === undefined
      ? saved.reversed === true
      : (options.start === 'far') !== near;
  const chain = reversed ? chainPathCurves(read.curves, true) : forward;
  if (typeof chain === 'string') return chain;
  const turning = options.orient === 'tangent';
  const count = wholeCount(values.count, 3);
  const spacing = values.spacing ?? 20;
  // Said in the display unit where it is not the stored one (#3208).
  const shownUnits = ctx?.displayUnits ?? ctx?.units;
  const problem = pathPatternFitWarning(
    chain,
    count,
    spacing,
    ctx?.units && shownUnits && shownUnits !== ctx.units
      ? {
          scale: convertLength(1, ctx.units, shownUnits),
          unit: displayLengthName(shownUnits)
        }
      : undefined
  );
  const start = pathStationAt(chain, 0)!;
  const from = world(start.point);
  const normal = unit({
    x: basis.u.y * basis.v.z - basis.u.z * basis.v.y,
    y: basis.u.z * basis.v.x - basis.u.x * basis.v.z,
    z: basis.u.x * basis.v.y - basis.u.y * basis.v.x
  });
  const placeAt = (distance: number) => {
    const station: PathStation = pathStationAt(chain, distance) ?? start;
    const to = world(station.point);
    const by = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    const turned = turning
      ? turnAbout(from, normal, pathTurnDeg(start, station))
      : (point: Vector3) => point;
    return (point: Vector3) => offset(turned(point), by, 1);
  };
  const copies = problem
    ? []
    : rowCopies(count, (index) => placeAt(spacing * index)(middle));
  const heading = unit({
    x:
      basis.u.x * Math.cos(start.tangent) + basis.v.x * Math.sin(start.tangent),
    y:
      basis.u.y * Math.cos(start.tangent) + basis.v.y * Math.sin(start.tangent),
    z: basis.u.z * Math.cos(start.tangent) + basis.v.z * Math.sin(start.tangent)
  });
  return {
    seed,
    path: {
      sketchId,
      entityIds,
      ...(reversed ? { reversed: true } : {}),
      ...(turning ? { orientation: 'tangent' as const } : {})
    },
    chain,
    basis,
    problem,
    copies,
    placeAt,
    heading
  };
}

const pathPattern: InPlaceToolSpec = {
  id: 'path-pattern',
  title: 'Path pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  wantsAxis: false,
  // Its path is the sketch lines and arcs it repeats along.
  wantsPath: true,
  values: [
    // Measured along the path. Fewer copies than fit is fine; more is the
    // bar's to refuse, with the path's length.
    { id: 'spacing', label: 'Spacing', unit: 'length', initial: 20 },
    {
      id: 'count',
      label: 'Count',
      unit: 'count',
      initial: 3,
      min: 2,
      max: 100,
      integer: true
    }
  ],
  options: [REPEAT_OPTION, PATH_ORIENT_OPTION, PATH_START_OPTION],
  // The copies share the path out, however many there are and however long it
  // is: at one fixed step they would run into each other or off its end. Not
  // worked out while a spacing the user set stands.
  defaults(slots, ctx, numbers, options = {}): Record<string, number> {
    if (ctx.saved || ctx.touched?.includes('spacing')) return {};
    const plan = pathPatternPlan(slots, numbers, options, ctx);
    const spacing = newPatternSpacing(
      slots,
      options,
      ctx,
      plan && typeof plan !== 'string'
        ? {
            length: plan.chain.length,
            closed: plan.chain.closed,
            // The last copy stands at the end, not a rounding past it.
            at: (distance) =>
              plan.placeAt(Math.min(distance, plan.chain.length))
          }
        : null,
      wholeCount(numbers.count, PATTERN_COUNT)
    );
    return spacing === null ? {} : { spacing };
  },
  editOptions(slots, options, ctx) {
    // The end the stored start stands at, as Start names it.
    const stored = ctx.saved?.featureKind === 'pattern' && ctx.saved.path;
    const plan =
      stored && pathPatternPlan(slots, {}, { ...options, start: 'near' }, ctx);
    return plan &&
      typeof plan !== 'string' &&
      samePathCurves(stored.entityIds, plan.path.entityIds)
      ? { start: !plan.path.reversed === !stored.reversed ? 'near' : 'far' }
      : null;
  },
  hint(slots, options, ctx, request) {
    const pick = patternHint(slots, options ?? {});
    if (pick) return pick;
    if (slots.path.length === 0) {
      return 'Click the sketch lines and arcs to repeat along';
    }
    // The values reach the hint through the request, as numbers once they
    // resolve; an expression's fit is the build's to check.
    const numeric = (value: ParamValue | undefined) =>
      typeof value === 'number' ? value : undefined;
    const counted =
      request?.tool === 'pattern'
        ? {
            ...(numeric(request.count) !== undefined
              ? { count: numeric(request.count)! }
              : {}),
            ...(numeric(request.spacing) !== undefined
              ? { spacing: numeric(request.spacing)! }
              : {})
          }
        : {};
    const plan = pathPatternPlan(slots, counted, options ?? {}, ctx);
    if (typeof plan === 'string') return plan;
    if (plan?.problem) return plan.problem;
    return 'Drag the spacing · click a copy to skip it';
  },
  // The fit, said in the tool's words over the exact preview's plain
  // refusal of the same values (#2140), and Done held while it stands.
  // Only for a count the build takes: an expression's fraction rounds as
  // the build rounds it (9.5 is 10), but one that rounds outside 2 to 100
  // is the preview's to refuse as out of range, not as the clamped count.
  standingRefusal(numbers, options, slots, ctx) {
    const plan =
      slots &&
      numbers.count! >= 1.5 &&
      numbers.count! < 100.5 &&
      pathPatternPlan(slots, numbers, options, ctx);
    return plan && typeof plan !== 'string' && plan.problem
      ? { valueIds: ['count', 'spacing'], message: plan.problem }
      : null;
  },
  ready(slots, options, ctx) {
    if (patternSource(slots, options, ctx) === null) return false;
    const plan = pathPatternPlan(slots, {}, options ?? {}, ctx);
    return plan !== null && typeof plan !== 'string';
  },
  request(slots, values, options, ctx, numbers) {
    const source = patternSource(slots, options, ctx);
    const plan = pathPatternPlan(slots, numbers ?? {}, options, ctx);
    if (!source || !plan || typeof plan === 'string') return null;
    const count = numbers?.count;
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'path',
      count: values.count ?? 3,
      axis: ctx.saved?.featureKind === 'pattern' ? ctx.saved.axis : 'x',
      spacing: values.spacing ?? 20,
      path: plan.path,
      ...skipRequest(
        options,
        count === undefined
          ? null
          : rowCopies(wholeCount(count, 3), () => ORIGIN)
      )
    };
  },
  handles(slots, values, ctx, options) {
    const plan = pathPatternPlan(slots, values, options, ctx);
    if (!plan || typeof plan === 'string') return [];
    const { seed } = plan;
    const origin = centre(seed);
    return [
      {
        valueId: 'spacing',
        kind: 'linear',
        key: `${bodyKey(seed)}:path-spacing:${plan.path.entityIds.join(',')}:${plan.path.reversed ? 'r' : 'f'}`,
        params: { origin, direction: plan.heading }
      },
      {
        valueId: 'count',
        kind: 'chip',
        key: `${bodyKey(seed)}:count`,
        params: { anchor: { x: origin.x, y: origin.y, z: seed.max.z } }
      },
      ...instanceHandles(seed, plan.copies, options)
    ];
  }
};

/**
 * M02 (schema v119): a mirror pattern. Picks are the body, or features
 * under Repeat Features, then the plane: a principal or datum plane, or a
 * flat face (with features, one no repeated feature made), slid by the
 * same offset arrow as Mirror's, or typed in Options. The one copy is the
 * reflection; it cannot be skipped, so it wears no chip.
 */
function mirrorPatternPlane(
  slots: InPlaceSlots,
  values: Record<string, ParamValue>,
  numbers: Record<string, number>,
  options: Record<string, string>
): ModelingPlaneReference | null {
  const plane = commandPlane(slots, values, numbers, options);
  if (!plane) return null;
  const fields = offsetPlaneFields(plane, values.offset);
  if (fields.datumFeatureId) {
    return { type: 'datum', datumFeatureId: fields.datumFeatureId };
  }
  // A number written as a number stays one; anything else (an expression,
  // or a number written otherwise, such as "50.0") is kept as typed, so an
  // untouched edit stores what it reopened with (review).
  const param = (text: string): ParamValue => {
    const number = Number(text);
    return Number.isFinite(number) && String(number) === text.trim()
      ? number
      : text;
  };
  const vector = (v: { x: string; y: string; z: string }) => ({
    x: param(v.x),
    y: param(v.y),
    z: param(v.z)
  });
  return { origin: vector(fields.origin), normal: vector(fields.normal) };
}

const mirrorPattern: InPlaceToolSpec = {
  id: 'mirror-pattern',
  title: 'Mirror pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  wantsPlane: true,
  wantsAxis: false,
  wantsPath: false,
  values: [PLANE_OFFSET, ...TYPED_PLANE_VALUES],
  options: [REPEAT_OPTION, PLANE_MODE_OPTION],
  hint(slots, options) {
    const pick = patternHint(slots, options ?? {});
    if (pick) return pick;
    if (options?.planeMode === 'typed') {
      return 'Slide the plane, or click its chips to type';
    }
    if (!slots.plane) return 'Pick a plane or flat face to mirror in';
    return pickedPlaneHint(slots.plane);
  },
  standingRefusal: typedPlaneRefusal,
  ready: (slots, options, ctx) =>
    patternSource(slots, options, ctx) !== null &&
    (slots.plane !== null || options?.planeMode === 'typed'),
  request(slots, values, options, ctx, numbers) {
    const source = patternSource(slots, options, ctx);
    const mirrorPlane = mirrorPatternPlane(
      slots,
      values,
      numbers ?? {},
      options
    );
    if (!source || !mirrorPlane) return null;
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'mirror',
      count: 2,
      axis: ctx.saved?.featureKind === 'pattern' ? ctx.saved.axis : 'x',
      mirrorPlane
    };
  },
  handles(slots, values, ctx, options) {
    // The offset arrow and typed chips stand on what is repeated.
    const seed = patternSeed(slots, options, ctx);
    return seed
      ? planeHandles({ ...slots, bodies: [seed] }, values, ctx, options)
      : [];
  }
};

const gridPattern: InPlaceToolSpec = {
  id: 'grid-pattern',
  title: 'Grid pattern',
  profileMode: 'none',
  bodyMode: 'one',
  featureFaces: REPEAT_FEATURES,
  wantsAxis: false,
  wantsPath: false,
  values: [
    { id: 'spacing', label: 'Spacing', unit: 'length', initial: 20 },
    {
      id: 'count',
      label: 'Count',
      unit: 'count',
      initial: 3,
      min: 2,
      max: 100,
      integer: true
    },
    {
      id: 'spacing2',
      label: 'Spacing 2',
      unit: 'length',
      initial: 20
    },
    {
      id: 'count2',
      label: 'Count 2',
      unit: 'count',
      initial: 3,
      min: 2,
      max: 100,
      integer: true
    },
    // M02 (schema v163): the third direction's layers.
    {
      id: 'spacing3',
      label: 'Spacing 3',
      unit: 'length',
      initial: 20,
      when: (state) =>
        gridHasThirdAxis(state.options) && state.options.extent3 !== 'total'
    },
    {
      id: 'total3',
      label: 'Total 3',
      unit: 'length',
      initial: 40,
      when: (state) =>
        gridHasThirdAxis(state.options) && state.options.extent3 === 'total'
    },
    {
      id: 'count3',
      label: 'Count 3',
      unit: 'count',
      initial: 2,
      min: 2,
      max: 100,
      integer: true,
      when: (state) => gridHasThirdAxis(state.options)
    }
  ],
  options: [
    REPEAT_OPTION,
    { ...AXIS_OPTION('x'), distinctFrom: 'axis2' },
    { ...AXIS_OPTION('y', 'axis2', 'Then along'), distinctFrom: 'axis' },
    GRID_THIRD_AXIS_OPTION,
    GRID_THIRD_EXTENT_OPTION
  ],
  layout: [
    { items: ['repeat'] },
    {
      label: 'First',
      boxed: true,
      compact: true,
      items: ['axis', 'spacing', 'count']
    },
    {
      label: 'Second',
      boxed: true,
      compact: true,
      items: ['axis2', 'spacing2', 'count2']
    },
    {
      label: 'Third',
      boxed: true,
      compact: true,
      items: ['axis3', 'extent3', 'spacing3', 'total3', 'count3']
    }
  ],
  hint: (slots, options, ctx) =>
    patternHint(slots, options) ??
    (options && gridThirdAxisClashes(options, ctx?.saved)
      ? 'Choose a third direction off the other two'
      : 'Drag the spacings · click a copy to skip it'),
  // A new grid's spacings start wide enough that its copies stay apart in
  // each direction. An edited grid whose second spacing or count is absent
  // took the first's: until the user sets it, it still follows the first.
  defaults(slots, ctx, numbers, options = {}): Record<string, number> {
    const saved = ctx.saved;
    if (!saved) {
      const along = (axis: string, count: number | undefined, first: number) =>
        newPatternSpacing(
          slots,
          options,
          ctx,
          AXIS_VECTORS[axis]!,
          wholeCount(count, first)
        );
      const third = gridThirdAxis(options);
      const spacing = along(axisOf(options.axis), numbers.count, PATTERN_COUNT);
      const spacing2 = along(
        axisOf(options.axis2 ?? 'y'),
        numbers.count2,
        PATTERN_COUNT
      );
      const spacing3 = third
        ? along(third, numbers.count3, PATTERN_LAYERS)
        : null;
      return {
        ...(spacing === null ? {} : { spacing }),
        ...(spacing2 === null ? {} : { spacing2 }),
        ...(spacing3 === null
          ? {}
          : {
              spacing3,
              total3: totalOver(spacing3, numbers.count3, PATTERN_LAYERS)
            })
      };
    }
    if (saved.featureKind !== 'pattern' || saved.patternKind !== 'grid') {
      return {};
    }
    return {
      ...(saved.spacing2 === undefined && numbers.spacing !== undefined
        ? { spacing2: numbers.spacing }
        : {}),
      ...(saved.count2 === undefined && numbers.count !== undefined
        ? { count2: numbers.count }
        : {})
    };
  },
  ready: (slots, options, ctx) =>
    patternSource(slots, options, ctx) !== null &&
    !gridThirdAxisClashes(options ?? {}, ctx?.saved),
  request(slots, values, options, ctx, numbers) {
    const source = patternSource(slots, options, ctx);
    if (!source || gridThirdAxisClashes(options, ctx.saved)) return null;
    const third = gridThirdAxis(options);
    // A second value still following the first (an edit's absent one, not
    // set since) is left out, so the edit keeps it absent.
    const saved = ctx.saved?.featureKind === 'pattern' ? ctx.saved : undefined;
    const follows = (second: 'spacing2' | 'count2', first: string) =>
      saved !== undefined &&
      saved[second] === undefined &&
      !ctx.touched?.includes(second) &&
      numbers?.[second] !== undefined &&
      numbers[second] === numbers[first];
    return {
      tool: 'pattern',
      ...source,
      patternKind: 'grid',
      count: values.count ?? 3,
      axis: axisOf(options.axis),
      spacing: values.spacing ?? 20,
      axis2: axisOf(options.axis2 ?? 'y'),
      ...(follows('spacing2', 'spacing')
        ? {}
        : { spacing2: values.spacing2 ?? 20 }),
      ...(follows('count2', 'count') ? {} : { count2: values.count2 ?? 3 }),
      // M02 (schema v163): the third direction, with its count and spacing
      // or total depth.
      ...(third
        ? {
            axis3: third,
            count3: values.count3 ?? 2,
            ...(options.extent3 === 'total'
              ? {
                  spacing3: values.total3 ?? 40,
                  spacingMode3: 'total' as const
                }
              : { spacing3: values.spacing3 ?? 20 })
          }
        : {}),
      ...skipRequest(
        options,
        numbers?.count === undefined ||
          (third !== null && numbers.count3 === undefined)
          ? null
          : gridCopies(
              wholeCount(numbers.count, 3),
              wholeCount(numbers.count2 ?? numbers.count, 3),
              () => ORIGIN,
              third === null ? 1 : wholeCount(numbers.count3, 2)
            )
      )
    };
  },
  handles(slots, values, ctx, options) {
    const body = patternSeed(slots, options, ctx);
    if (!body) return [];
    const first = axisOf(options.axis);
    const second = axisOf(options.axis2 ?? 'y');
    const third = gridThirdAxisClashes(options, ctx?.saved)
      ? null
      : gridThirdAxis(options);
    const layers = third ? wholeCount(values.count3, 2) : 1;
    const layerStep = gridLayerStep(options, values, layers);
    const origin = centre(body);
    // Each chip names its direction by the axis chosen for it: "3 count 2"
    // and "Spacing 2 20 mm" left which way the second ran to a guess (F019).
    const along = (axis: string, what: string) =>
      `${axis.toUpperCase()} ${what}`;
    return [
      {
        valueId: 'spacing',
        kind: 'linear',
        key: `${bodyKey(body)}:spacing:${first}`,
        label: along(first, 'spacing'),
        params: { origin, direction: AXIS_VECTORS[first]! }
      },
      {
        valueId: 'spacing2',
        kind: 'linear',
        key: `${bodyKey(body)}:spacing2:${second}`,
        label: along(second, 'spacing'),
        params: { origin, direction: AXIS_VECTORS[second]! }
      },
      {
        valueId: 'count',
        kind: 'chip',
        key: `${bodyKey(body)}:count`,
        label: along(first, 'count'),
        params: { anchor: body.max }
      },
      {
        valueId: 'count2',
        kind: 'chip',
        key: `${bodyKey(body)}:count2`,
        label: along(second, 'count'),
        params: { anchor: body.min }
      },
      // M02 (schema v163): the third direction's arrow and count, off the
      // body's far corner.
      ...(third
        ? [
            {
              valueId: options.extent3 === 'total' ? 'total3' : 'spacing3',
              kind: 'linear' as const,
              key: `${bodyKey(body)}:${options.extent3 === 'total' ? 'total3' : 'spacing3'}:${third}`,
              label: along(
                third,
                options.extent3 === 'total' ? 'total' : 'spacing'
              ),
              params: { origin, direction: AXIS_VECTORS[third]! }
            },
            {
              valueId: 'count3',
              kind: 'chip' as const,
              key: `${bodyKey(body)}:count3`,
              label: along(third, 'count'),
              params: {
                anchor: { x: body.min.x, y: body.max.y, z: body.max.z }
              }
            }
          ]
        : []),
      ...instanceHandles(
        body,
        gridCopies(
          wholeCount(values.count, 3),
          wholeCount(values.count2, 3),
          (column, row, layer) =>
            offset(
              offset(
                offset(
                  origin,
                  AXIS_VECTORS[first]!,
                  (values.spacing ?? 20) * column
                ),
                AXIS_VECTORS[second]!,
                (values.spacing2 ?? values.spacing ?? 20) * row
              ),
              AXIS_VECTORS[third ?? 'z']!,
              third ? layerStep * layer : 0
            ),
          layers
        ),
        options
      )
    ];
  }
};

/** Every picked edge's lineage name, or none: a set is named all or nothing. */
function edgeReferences(
  edges: readonly EdgePick[]
): EdgeTopologyReferenceV5[] | undefined {
  return edges.length > 0 && edges.every((edge) => edge.reference)
    ? edges.map((edge) => edge.reference!)
    : undefined;
}

function edgeHint(slots: InPlaceSlots, what: string, drag: string): string {
  const count = slots.edges.length;
  // The size has no field until an edge is picked: its handle stands on the
  // first edge, and Options lists it from then on. The hint said "Options
  // sets the radius" over an Options panel with no radius in it.
  if (count === 0)
    return `Click the edges to ${what} · then drag or type the ${what === 'fillet' ? 'radius' : 'distance'}`;
  return `${count} ${count === 1 ? 'edge' : 'edges'} · drag the ${drag}`;
}

/**
 * The size handle on the first picked edge: from its middle, into the body,
 * so the arrow is as long as the blend is wide.
 */
function edgeSizeHandle(valueId: string, slots: InPlaceSlots): HandleSpec[] {
  const edge = slots.edges[0];
  if (!edge?.middle || !edge.outward) return [];
  return [
    {
      valueId,
      kind: 'linear',
      key: `${edge.bodyId}:${edge.hash}:${valueId}`,
      params: { origin: edge.middle, direction: scaled(unit(edge.outward), -1) }
    }
  ];
}

/** A second value's chip, at the far end of the last picked edge. */
function edgeEndChip(valueId: string, slots: InPlaceSlots): HandleSpec[] {
  const edge = slots.edges.at(-1);
  const anchor = edge?.end ?? edge?.middle;
  if (!edge || !anchor) return [];
  return [
    {
      valueId,
      kind: 'chip',
      key: `${edge.bodyId}:${edge.hash}:${valueId}`,
      params: { anchor }
    }
  ];
}

/** Two stored values the same: a number, or the expression it was typed as. */
function sameParam(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The inputs an edge tool's refused request changed from the last one that
 * built, in the bar's order: the picked edges, the option that changes which
 * values apply, then each value by its bar label. A value an option brought
 * in or took away is the option's change, not the value's. Edges of another
 * body are no change of an input on this one: null, as for a Split of
 * another body, so no frame of the old body stands for them.
 */
export function edgeRefusedInputs(
  built: InPlaceRequest,
  refused: InPlaceRequest
): string[] | null {
  if (built.tool !== 'edge-modifier' || refused.tool !== 'edge-modifier') {
    return [];
  }
  if (built.targetBodyId !== refused.targetBodyId) return null;
  const inputs: string[] = [];
  if (!sameParam(built.edgeHashes, refused.edgeHashes)) inputs.push('Edges');
  const field = (key: keyof typeof refused, label: string) => {
    if (!sameParam(built[key], refused[key])) inputs.push(label);
  };
  if (refused.kind === 'fillet') {
    const lawChanged =
      (built.radiusLaw ?? null) !== (refused.radiusLaw ?? null);
    if (lawChanged) inputs.push('Radius');
    field('size', 'R');
    if (!lawChanged) field('endRadius', 'End R');
    // M03 (v151): the corners, as one input; the bar names each R1, R2, …
    if (!lawChanged && !sameParam(built.vertexRadii, refused.vertexRadii))
      inputs.push('Corner radii');
    if (!lawChanged && !sameParam(built.radiusStations, refused.radiusStations))
      inputs.push('Mid R');
    return inputs;
  }
  const shape = (request: typeof refused) =>
    request.angleDeg !== undefined
      ? 'angle'
      : request.distance2 !== undefined
        ? 'two'
        : 'equal';
  const shapeChanged = shape(built) !== shape(refused);
  if (shapeChanged) inputs.push('Shape');
  field('size', 'Distance');
  if (!shapeChanged) {
    field('angleDeg', 'Angle');
    field('distance2', 'Second distance');
  }
  return inputs;
}

const VARIABLE_RADIUS_NOTE = 'Experimental · R at the start, End R at the end';

/** M03: the most picked-edge corners the per-vertex radii cover. */
export const FILLET_VERTEX_SLOTS = 8;

/** The value holding the radius at picked-edge corner `index` (from 0). */
export function filletVertexValueId(index: number): string {
  return `vertex${index + 1}`;
}

/**
 * M03: the distinct corners of the picked edges, in pick order, each with
 * the edge ends that meet there (by pick index and witness end) and the way
 * into the body from the first of those edges. Two picked edges that share a
 * corner share its radius. Null when an edge carries no open lineage witness
 * to name its ends by.
 */
export function filletSelectionVertices(
  edges: readonly Pick<EdgePick, 'reference' | 'outward'>[]
):
  | {
      point: Vector3;
      inward?: Vector3;
      ends: { edge: number; end: 0 | 1 }[];
    }[]
  | null {
  const vertices: {
    key: string;
    point: Vector3;
    inward?: Vector3;
    ends: { edge: number; end: 0 | 1 }[];
  }[] = [];
  for (const [edge, pick] of edges.entries()) {
    const witness = pick.reference?.witness;
    if (!witness || witness.closed) return null;
    for (const end of [0, 1] as const) {
      const [x, y, z] = witness.endpoints[end];
      const key = `${x},${y},${z}`;
      let vertex = vertices.find((candidate) => candidate.key === key);
      if (!vertex) {
        vertex = {
          key,
          point: { x: x * 1e-6, y: y * 1e-6, z: z * 1e-6 },
          ...(pick.outward ? { inward: scaled(unit(pick.outward), -1) } : {}),
          ends: []
        };
        vertices.push(vertex);
      }
      vertex.ends.push({ edge, end });
    }
  }
  return vertices.map(({ key: _key, ...vertex }) => vertex);
}

/** A variable fillet with one interior radius along its edges. */
function alongEdge(options: Readonly<Record<string, string>>): boolean {
  return (
    (options.law === 'linear' || options.law === 'scurve') &&
    options.radiusAt === 'along'
  );
}

/**
 * M03: for each picked edge, whether it runs from its witness end 0 to end 1
 * as the kernel built it (its drawn far end, `end`, at witness end 1). Null
 * when an edge has no drawn end or no open witness.
 *
 * Read, as the build reads it, from the way the edge is drawn against the
 * way its witness runs: a reopened edit's witness may be from before an
 * upstream resize, and a far end measured against its ends would read an
 * edge shrunk past half its stored length as turned (#2286). Only an edge
 * without a drawn near end falls back to the nearer witness end. A run a
 * reopened edit kept (`run`) stands until the edge is picked again.
 */
export function filletEdgeRuns(
  edges: readonly Pick<EdgePick, 'reference' | 'start' | 'end' | 'run'>[]
): boolean[] | null {
  const runs: boolean[] = [];
  for (const pick of edges) {
    const witness = pick.reference?.witness;
    const far = pick.end;
    if (!witness || witness.closed || !far) return null;
    if (pick.run !== undefined) {
      runs.push(pick.run);
      continue;
    }
    const [a, b] = witness.endpoints;
    const near = pick.start;
    const along = near
      ? (far.x - near.x) * (b[0] - a[0]) +
        (far.y - near.y) * (b[1] - a[1]) +
        (far.z - near.z) * (b[2] - a[2])
      : 0;
    const distance = ([x, y, z]: typeof a) =>
      Math.hypot(far.x - x * 1e-6, far.y - y * 1e-6, far.z - z * 1e-6);
    runs.push(along !== 0 ? along > 0 : distance(b) < distance(a));
  }
  return runs;
}

/**
 * #2285: why a variable radius cannot run along the picked edges, naming the
 * first that is not straight: the exact variable path needs a straight
 * spine, as Constant does not. Null for straight edges, and for edges whose
 * curve the body does not name, which the kernel then judges.
 */
export function filletVariableSpineProblem(
  edges: readonly Pick<EdgePick, 'reference' | 'curve'>[]
): string | null {
  for (const pick of edges) {
    const witness = pick.curve ?? pick.reference?.witness;
    const type = witness?.curveType.toUpperCase();
    if (!type || type === 'LINE') continue;
    const curve =
      type === 'CIRCLE' ? (witness?.closed ? 'circle' : 'arc') : 'curved edge';
    // Led by what to do, which the compact tray's chip keeps ("Use
    // Constant") where it hides the rest of the hint (review).
    return `Use Constant on ${edges.length === 1 ? 'this' : 'a picked'} ${curve}: Linear and Eased need straight edges.`;
  }
  return null;
}

/** A variable-radius law: Linear or Eased. */
function variableLaw(options: Readonly<Record<string, string>> | undefined) {
  return options?.law === 'linear' || options?.law === 'scurve';
}

/** A per-vertex fillet: the law is variable and its radius is set by corner. */
function perVertex(options: Readonly<Record<string, string>>): boolean {
  return (
    (options.law === 'linear' || options.law === 'scurve') &&
    options.radiusAt === 'vertices'
  );
}

const fillet: InPlaceToolSpec = {
  id: 'fillet',
  title: 'Fillet',
  profileMode: 'none',
  edgeMode: 'many',
  refusedInputs: edgeRefusedInputs,
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'radius',
      label: 'R',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    },
    {
      id: 'endRadius',
      label: 'End R',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    },
    // M03 (v152): one interior radius along every picked edge, and where it
    // stands, under Radius at: Along the edge.
    {
      id: 'midRadius',
      label: 'Mid R',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    },
    {
      id: 'midAt',
      label: 'Mid at',
      unit: 'count',
      suffix: '%',
      initial: 50,
      min: 0,
      max: 100,
      exclusive: true,
      inOptions: true,
      when: (state) =>
        (state.options.law === 'linear' || state.options.law === 'scurve') &&
        state.options.radiusAt === 'along'
    },
    // M03 (v151): the radius at each picked-edge corner, shown with its
    // handle there under Radius at: Each corner.
    ...Array.from({ length: FILLET_VERTEX_SLOTS }, (_, index) => ({
      id: filletVertexValueId(index),
      label: `R${index + 1}`,
      unit: 'length' as const,
      initial: 2,
      min: 0,
      exclusive: true as const
    }))
  ],
  options: [
    {
      id: 'law',
      label: 'Radius',
      // Constant by default, as a blank End radius was on the card.
      choices: [
        { value: 'constant', label: 'Constant' },
        { value: 'linear', label: 'Linear', tip: VARIABLE_RADIUS_NOTE },
        {
          value: 'scurve',
          label: 'Eased',
          tip: VARIABLE_RADIUS_NOTE
        }
      ],
      initial: 'constant'
    },
    {
      // M03 (v151): a variable radius set at each corner of the picked
      // edges, instead of at each edge's start and end.
      id: 'radiusAt',
      label: 'Radius at',
      choices: [
        { value: 'ends', label: 'Start and end' },
        {
          value: 'along',
          label: 'Along the edge',
          tip: 'Experimental · a third radius partway along each edge'
        },
        {
          value: 'vertices',
          label: 'Each corner',
          tip: 'Experimental · drag or type the radius at each corner'
        }
      ],
      initial: 'ends',
      when: (state) =>
        state.options.law === 'linear' || state.options.law === 'scurve'
    }
  ],
  // A variable fillet starts with its end radius, and every corner, at the
  // radius until set.
  defaults: (_slots, _ctx, numbers) => ({
    endRadius: numbers.radius ?? 2,
    midRadius: numbers.radius ?? 2,
    ...Object.fromEntries(
      Array.from({ length: FILLET_VERTEX_SLOTS }, (_, index) => [
        filletVertexValueId(index),
        numbers.radius ?? 2
      ])
    )
  }),
  hint: (slots, options) => {
    const spine = variableLaw(options)
      ? filletVariableSpineProblem(slots.edges)
      : null;
    if (spine) return spine;
    if (
      options &&
      (perVertex(options) || alongEdge(options)) &&
      slots.edges.length > 0
    ) {
      const vertices = filletSelectionVertices(slots.edges);
      // A station is placed from the edge's named end, so an edge the body
      // does not name cannot hold one; Start and end needs no name (#2282).
      if (!vertices && alongEdge(options))
        return 'Along the edge needs an edge the body names, to measure the station from; choose Start and end for this edge.';
      if (!vertices)
        return 'Each corner needs edges the body names; pick them again on the rebuilt body.';
      if (vertices.length > FILLET_VERTEX_SLOTS)
        return `Each corner covers up to ${FILLET_VERTEX_SLOTS} corners; pick fewer edges.`;
    }
    return edgeHint(slots, 'fillet', 'radius');
  },
  ready: (slots, options) => {
    if (slots.edges.length === 0) return false;
    if (variableLaw(options) && filletVariableSpineProblem(slots.edges))
      return false;
    if (!options || !(perVertex(options) || alongEdge(options))) return true;
    const vertices = filletSelectionVertices(slots.edges);
    return (
      vertices !== null &&
      (!perVertex(options) || vertices.length <= FILLET_VERTEX_SLOTS) &&
      filletEdgeRuns(slots.edges) !== null
    );
  },
  request(slots, values, options, _ctx, numbers) {
    const first = slots.edges[0];
    if (!first) return null;
    const along = alongEdge(options);
    // Stations, like corners, are placed from witness end 0, so they record
    // the way each edge ran too (review).
    const runs =
      perVertex(options) || along ? filletEdgeRuns(slots.edges) : null;
    if (along && (!filletSelectionVertices(slots.edges) || !runs)) return null;
    const law = options.law;
    const variable = law === 'linear' || law === 'scurve';
    const references = edgeReferences(slots.edges);
    const vertices = perVertex(options)
      ? filletSelectionVertices(slots.edges)
      : null;
    if (
      perVertex(options) &&
      (!vertices || !runs || vertices.length > FILLET_VERTEX_SLOTS)
    )
      return null;
    const radius = values.radius ?? 2;
    return {
      tool: 'edge-modifier',
      kind: 'fillet',
      targetBodyId: first.bodyId,
      // An edge that keeps its stored run goes back by the hash its stored
      // name carries, as an untouched edit stores it, so Done keeps that
      // name beside the run measured against it: a rebuilt edge's hash
      // would have Done write the body's current name instead (#2286
      // review). Only while the request carries both the runs and the
      // names: without them the build finds each edge by its hash now.
      edgeHashes: slots.edges.map((edge) =>
        runs &&
        references &&
        edge.run !== undefined &&
        edge.reference?.lineageName
          ? edge.reference.currentHash
          : edge.hash
      ),
      ...(references ? { edgeReferences: references } : {}),
      size: radius,
      ...(variable
        ? {
            endRadius: values.endRadius ?? radius,
            radiusLaw: law,
            ...(vertices
              ? {
                  vertexRadii: vertices.flatMap((vertex, index) =>
                    vertex.ends.map(({ edge, end }) => ({
                      edge,
                      end,
                      radius: values[filletVertexValueId(index)] ?? radius
                    }))
                  )
                }
              : {}),
            ...(runs ? { edgeRuns: runs } : {}),
            ...(along
              ? {
                  radiusStations: [
                    {
                      at: (numbers?.midAt ?? 50) / 100,
                      radius: values.midRadius ?? radius
                    }
                  ]
                }
              : {})
          }
        : {})
    };
  },
  // Each corner value is keyed by its body and where its corner stands, so
  // it follows the corner as edges are picked or dropped, and never passes
  // to another body's corner at the same point (review).
  edgeValueKeys: (edges) => {
    const keys: Record<string, string> = {};
    const body = edges[0]?.bodyId ?? '';
    (filletSelectionVertices(edges) ?? [])
      .slice(0, FILLET_VERTEX_SLOTS)
      .forEach((vertex, index) => {
        keys[filletVertexValueId(index)] =
          `${body}:${vertex.point.x},${vertex.point.y},${vertex.point.z}`;
      });
    return keys;
  },
  handles: (slots, values, _ctx, options) => {
    // A variable radius the edges cannot take shows no end or station
    // handles to set, only R, for the Constant fillet the hint offers.
    if (variableLaw(options) && filletVariableSpineProblem(slots.edges))
      return edgeSizeHandle('radius', slots);
    if (alongEdge(options)) {
      const station = filletStationPoint(
        slots.edges[0],
        (values.midAt ?? 50) / 100
      );
      const first = slots.edges[0];
      return [
        ...edgeSizeHandle('radius', slots),
        ...edgeEndChip('endRadius', slots),
        ...(station && first
          ? [
              {
                valueId: 'midRadius',
                kind: 'linear' as const,
                key: `${first.bodyId}:${first.hash}:midRadius`,
                params: { origin: station.point, direction: station.inward }
              }
            ]
          : [])
      ];
    }
    if (perVertex(options)) {
      const vertices = filletSelectionVertices(slots.edges) ?? [];
      const first = slots.edges[0];
      return vertices.slice(0, FILLET_VERTEX_SLOTS).flatMap((vertex, index) =>
        first && vertex.inward
          ? [
              {
                valueId: filletVertexValueId(index),
                kind: 'linear' as const,
                key: `${first.bodyId}:vertex:${index}`,
                params: { origin: vertex.point, direction: vertex.inward }
              }
            ]
          : []
      );
    }
    return [
      ...edgeSizeHandle('radius', slots),
      ...(options.law === 'linear' || options.law === 'scurve'
        ? edgeEndChip('endRadius', slots)
        : [])
    ];
  }
};

const chamfer: InPlaceToolSpec = {
  id: 'chamfer',
  title: 'Chamfer',
  profileMode: 'none',
  edgeMode: 'many',
  refusedInputs: edgeRefusedInputs,
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'distance',
      label: 'Distance',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    },
    {
      // The bevel's angle off the first face, strictly between 0° and 90°.
      id: 'angle',
      label: 'Angle',
      unit: 'angle',
      initial: 45,
      min: 0,
      max: 90,
      exclusive: true
    },
    {
      id: 'distance2',
      label: 'Second distance',
      unit: 'length',
      initial: 2,
      min: 0,
      exclusive: true
    }
  ],
  options: [
    {
      id: 'shape',
      label: 'Shape',
      // Equal setbacks by default, as blank Angle and Second distance were.
      choices: [
        { value: 'equal', label: 'Equal' },
        { value: 'angle', label: 'Angle' },
        {
          value: 'two',
          label: 'Two distances',
          tip: 'Swap them if they land on the wrong faces'
        }
      ],
      initial: 'equal'
    }
  ],
  // A second distance starts at the first until set.
  defaults: (_slots, _ctx, numbers) => ({
    distance2: numbers.distance ?? 2
  }),
  hint: (slots) => edgeHint(slots, 'chamfer', 'distance'),
  ready: (slots) => slots.edges.length > 0,
  request(slots, values, options) {
    const first = slots.edges[0];
    if (!first) return null;
    const references = edgeReferences(slots.edges);
    return {
      tool: 'edge-modifier',
      kind: 'chamfer',
      targetBodyId: first.bodyId,
      edgeHashes: slots.edges.map((edge) => edge.hash),
      ...(references ? { edgeReferences: references } : {}),
      size: values.distance ?? 2,
      // An angle and a second distance are exclusive: only the chosen
      // shape's is stored.
      ...(options.shape === 'angle' ? { angleDeg: values.angle ?? 45 } : {}),
      ...(options.shape === 'two'
        ? { distance2: values.distance2 ?? values.distance ?? 2 }
        : {})
    };
  },
  // #2273: each distance named by the face it lands on.
  summary: chamferSetbackSummary,
  handles: (slots, _values, _ctx, options) =>
    chamferSetbackLabels(
      [
        ...edgeSizeHandle('distance', slots),
        ...(options.shape === 'angle' ? edgeEndChip('angle', slots) : []),
        ...(options.shape === 'two' ? edgeEndChip('distance2', slots) : [])
      ],
      slots.edges,
      options.shape
    )
};

const PRIMITIVE_TITLES: Record<PrimitiveKind, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  cone: 'Cone',
  sphere: 'Sphere',
  torus: 'Torus'
};

/**
 * Each primitive's sizes, in the plane it stands on: a box's width and depth
 * run along the footprint and its height off the plane, so on the ground
 * they are the card's X, Y and Z. Starting values are the card's.
 */
const PRIMITIVE_SIZES: Record<
  PrimitiveKind,
  readonly { id: string; label: string; key: string; zero?: boolean }[]
> = {
  box: [
    { id: 'width', label: 'Width', key: 'width' },
    { id: 'depth', label: 'Depth', key: 'height' },
    { id: 'height', label: 'Height', key: 'depth' }
  ],
  cylinder: [
    { id: 'radius', label: 'Radius', key: 'radius' },
    { id: 'height', label: 'Height', key: 'height' }
  ],
  cone: [
    // Either end may come to a point, as the card allowed (never both).
    {
      id: 'bottomRadius',
      label: 'Bottom radius',
      key: 'bottomRadius',
      zero: true
    },
    { id: 'topRadius', label: 'Top radius', key: 'topRadius', zero: true },
    { id: 'height', label: 'Height', key: 'height' }
  ],
  sphere: [{ id: 'radius', label: 'Radius', key: 'radius' }],
  torus: [
    { id: 'majorRadius', label: 'Ring radius', key: 'majorRadius' },
    { id: 'minorRadius', label: 'Tube radius', key: 'minorRadius' }
  ]
};

function primitiveSpec(kind: PrimitiveKind): InPlaceToolSpec {
  const anchor = PRIMITIVE_ANCHORS[kind].label;
  const initial = (key: string) =>
    Number(PRIMITIVE_FIELDS[kind].find((field) => field.key === key)?.initial);
  return {
    id: kind,
    title: PRIMITIVE_TITLES[kind],
    profileMode: 'none',
    footprint: footprintShape(kind),
    wantsAxis: false,
    wantsPath: false,
    values: [
      ...PRIMITIVE_SIZES[kind].map((size): ValueSpec => ({
        id: size.id,
        label: size.label,
        unit: 'length',
        initial: initial(size.key),
        min: size.zero ? 0 : 0.001
      })),
      // The point the kernel builds from (a box's corner, a cylinder's base
      // centre), where the press landed; typed exactly from Options.
      ...(['x', 'y', 'z'] as const).map((axis): ValueSpec => ({
        id: axis,
        label: `${anchor} ${axis.toUpperCase()}`,
        unit: 'length',
        initial: 0,
        inOptions: true
      }))
    ],
    layout: [
      {
        label: 'Size',
        boxed: true,
        compact: true,
        items: PRIMITIVE_SIZES[kind].map((size) => size.id)
      },
      { label: 'Position', boxed: true, compact: true, items: ['x', 'y', 'z'] }
    ],
    hint(slots, _options, ctx) {
      if (slots.placement) return 'Drag the arrows, or click a size to type';
      // It previews at the origin, inside whatever stands there already:
      // nothing said Done would make a separate body where it shows.
      return (ctx?.liveBodyIds?.().length ?? 0) > 0
        ? 'Drag a footprint on the ground or a face · Done adds it as a separate body where it shows'
        : 'Drag a footprint on the ground or a face';
    },
    // It stands on the ground at the origin until a drag places it, so
    // Enter alone makes the card's default primitive.
    ready: () => true,
    request(slots, values) {
      const build = primitiveBuild(kind, slots.placement, values, {
        x: values.x ?? 0,
        y: values.y ?? 0,
        z: values.z ?? 0
      });
      return {
        tool: 'primitive',
        kind,
        dimensions: build.dimensions,
        position: build.position,
        ...(build.rotationDeg ? { rotationDeg: build.rotationDeg } : {})
      };
    },
    refuseValue(valueId, value, values) {
      // One end of a cone may come to a point, never both: the edit card's
      // own rule.
      if (kind !== 'cone' || value !== 0) return null;
      const other = valueId === 'bottomRadius' ? 'topRadius' : 'bottomRadius';
      if (valueId !== 'bottomRadius' && valueId !== 'topRadius') return null;
      return values[other] === 0
        ? 'At least one radius must be greater than zero.'
        : null;
    },
    carries(valueId, value, values, slots) {
      // Under a face the box hangs from it: a new height moves its lowest
      // corner, so its top stays on the face.
      const hangs = slots.placement?.hangs;
      if (kind !== 'box' || !hangs || valueId !== 'height') return null;
      const was = values.height ?? value;
      return { [hangs]: (values[hangs] ?? 0) + was - value };
    },
    handles(slots, values) {
      return primitiveHandles(kind, slots.placement ?? null, values);
    }
  };
}

/**
 * A primitive's arrows: each from the middle of the face or edge it pushes,
 * so the tip rides the side it sizes. A rig is rebuilt only when its key
 * changes, and its key is the line it stands on. A box hung under a face
 * measures from the face, its height arrow pointing away from it.
 */
function primitiveHandles(
  kind: PrimitiveKind,
  placement: PlacementPick | null,
  values: Record<string, number>
): HandleSpec[] {
  const { u, v, normal } = placement?.frame ?? GROUND_FRAME;
  const along = scaled(u, placement?.signU ?? 1);
  const across = scaled(v, placement?.signV ?? 1);
  const corner = { x: values.x ?? 0, y: values.y ?? 0, z: values.z ?? 0 };
  const hangs = kind === 'box' ? placement?.hangs : undefined;
  // The footprint's plane: the face a box hangs from is its top.
  const at = hangs
    ? { ...corner, [hangs]: corner[hangs] + (values.height ?? 0) }
    : corner;
  const offset = (...steps: [Vector3, number][]): Vector3 =>
    steps.reduce(
      (point, [direction, distance]) => ({
        x: point.x + direction.x * distance,
        y: point.y + direction.y * distance,
        z: point.z + direction.z * distance
      }),
      at
    );
  const linear = (
    valueId: string,
    origin: Vector3,
    direction: Vector3
  ): HandleSpec => ({
    valueId,
    kind: 'linear',
    key: keyOf(
      kind,
      valueId,
      origin.x,
      origin.y,
      origin.z,
      direction.x,
      direction.y,
      direction.z
    ),
    params: { origin, direction }
  });
  switch (kind) {
    case 'box': {
      const width = values.width ?? 0;
      const depth = values.depth ?? 0;
      return [
        linear('width', offset([across, depth / 2]), along),
        linear('depth', offset([along, width / 2]), across),
        linear(
          'height',
          offset([along, width / 2], [across, depth / 2]),
          hangs
            ? { x: -normal.x || 0, y: -normal.y || 0, z: -normal.z || 0 }
            : normal
        )
      ];
    }
    case 'cylinder':
      return [linear('radius', at, u), linear('height', at, normal)];
    case 'cone': {
      const height = values.height ?? 0;
      return [
        linear('bottomRadius', at, u),
        linear('height', at, normal),
        linear('topRadius', offset([normal, height]), u)
      ];
    }
    case 'sphere':
      return [linear('radius', at, u)];
    case 'torus': {
      const ring = values.majorRadius ?? 0;
      return [
        linear('majorRadius', at, u),
        linear('minorRadius', offset([u, ring]), normal)
      ];
    }
  }
}

export const IN_PLACE_TOOL_SPECS: Record<InPlaceToolId, InPlaceToolSpec> = {
  revolve,
  loft,
  sweep,
  'helical-sweep': helicalSweep,
  hole,
  gear,
  'gear-teeth': gearTeeth,
  thread: threadSpec,
  'sheet-metal': sheetMetalSpec,
  bend: bendSpec,
  'standard-part': standardPartSpec,
  shell,
  rib,
  wrap,
  thicken,
  'solid-offset': solidOffset,
  draft,
  mirror,
  split,
  scale,
  'axis-rotate': axisRotate,
  align: faceAlignSpec,
  union: booleanSpec('union', 'Union'),
  subtract: booleanSpec('subtract', 'Subtract'),
  intersect: booleanSpec('intersect', 'Intersect'),
  'linear-pattern': linearPattern,
  'circular-pattern': circularPattern,
  'grid-pattern': gridPattern,
  'point-pattern': pointPattern,
  'path-pattern': pathPattern,
  'mirror-pattern': mirrorPattern,
  fillet,
  chamfer,
  box: primitiveSpec('box'),
  cylinder: primitiveSpec('cylinder'),
  cone: primitiveSpec('cone'),
  sphere: primitiveSpec('sphere'),
  torus: primitiveSpec('torus'),
  'datum-plane': datumPlane,
  'datum-axis': datumAxis,
  'datum-point': datumPoint,
  'datum-csys': datumCsys,
  'reference-image': referenceImage
};

/**
 * Whether a typed value is one the spec takes as it is: finite, whole if it
 * must be, and inside its range (strictly, for an open range).
 */
export function valueInRange(spec: ValueSpec, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (spec.integer && !Number.isInteger(value)) return false;
  const { min, max } = spec;
  const openMax = spec.exclusive === true;
  const aboveMin =
    min === undefined || (spec.exclusive ? value > min : value >= min);
  const belowMax = max === undefined || (openMax ? value < max : value <= max);
  return aboveMin && belowMax;
}

/**
 * The range a typed value fell outside, as one sentence for the keypad that
 * stays open on it: "Width must be more than 0 mm." The status lane's own
 * refusal ("Box width takes at least 0.001.") gave no unit, and closed the
 * keypad, so the typed value was shown nowhere (13 November review I4).
 * `unit` is what follows a number: "mm", "°", or "" for a count.
 */
export function valueRangeSentence(spec: ValueSpec, unit: string): string {
  const amount = (value: number) =>
    unit === '' ? `${value}` : unit === '°' ? `${value}°` : `${value} ${unit}`;
  const min = spec.min ?? 0;
  const openMin = spec.exclusive === true || spec.exclusive === 'min';
  const openMax = spec.exclusive === true;
  const whole = spec.integer ? 'a whole number ' : '';
  if (spec.max === undefined) {
    return `${spec.label} must be ${whole}${openMin ? 'more than' : 'at least'} ${amount(min)}.`;
  }
  if (!openMin && !openMax) {
    return `${spec.label} must be ${whole}from ${amount(min)} to ${amount(spec.max)}.`;
  }
  return `${spec.label} must be ${whole}${openMin ? 'more than' : 'at least'} ${amount(min)} and ${openMax ? 'less than' : 'at most'} ${amount(spec.max)}.`;
}

/**
 * A value as a chip or the keypad shows it: to two places, unless that
 * would show a value the spec refuses (179.9999995° is not 180°), when it
 * is shown in full. An exact spec's value is never rounded to places.
 */
export function displayedValue(
  spec: ValueSpec | undefined,
  value: number
): number {
  if (spec?.exact) return value;
  const rounded = Math.round(value * 100) / 100;
  // Two places only where they keep the value: a typed 0.005 is not 0.01,
  // and a valid 179.9999995° is not the refused 180°.
  const close = Math.abs(rounded - value) <= Math.abs(value) * 1e-3;
  const valid =
    !spec || valueInRange(spec, rounded) || !valueInRange(spec, value);
  if (close && valid) return rounded;
  // Ten places, unless even they would cross into what the spec refuses
  // (179.9999999999° rounds to 180°): then the value as it is.
  const shortened = Number(value.toPrecision(10));
  return !spec || valueInRange(spec, shortened) || !valueInRange(spec, value)
    ? shortened
    : value;
}

/**
 * The text a value's Options field shows, in the unit shown: three places
 * as numbers are written elsewhere, but an exact spec's value exactly
 * (#2327: −40.000002 is not the refused −40).
 */
export function panelValueText(
  spec: ValueSpec,
  value: number,
  inShownUnit: (amount: number) => number = (amount) => amount
): string {
  if (spec.exact) {
    const shown = inShownUnit(value);
    return Number.isFinite(shown) ? String(shown) : formatNumber(shown);
  }
  return formatNumber(inShownUnit(displayedValue(spec, value)));
}

/**
 * A value as the keypad opens on it: exactly, so reopening it and pressing
 * Enter never changes what is stored.
 */
export function keypadText(value: number): string {
  // The shortest text that reads back as the same number: a short form only
  // where it is exact, never a truncation (1.0000000000004 is not 1).
  const short = Number(value.toPrecision(12));
  return String(short === value ? short : value);
}

/**
 * A dragged value brought inside its spec's range, finite. An open range's
 * ends are kept just inside it; a typed value is checked with
 * {@link valueInRange} instead, so no valid entry is nudged.
 */
export function clampValue(spec: ValueSpec, value: number): number {
  if (!Number.isFinite(value)) return spec.initial;
  const whole = spec.integer ? Math.round(value) : value;
  const minInset = spec.exclusive ? EXCLUSIVE_INSET : 0;
  const maxInset = spec.exclusive === true ? EXCLUSIVE_INSET : 0;
  return Math.min(
    (spec.max ?? Infinity) - maxInset,
    Math.max((spec.min ?? -Infinity) + minInset, whole)
  );
}

/** How far inside an exclusive range's ends a clamped value is kept. */
const EXCLUSIVE_INSET = 1e-6;
