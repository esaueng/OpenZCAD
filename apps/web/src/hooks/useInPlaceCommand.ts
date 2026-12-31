import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { MAX_SPLIT_TOOLS, ownEntry } from '@openzcad/shared';
import type {
  BodyId,
  FeatureData,
  FeatureId,
  FeatureWarning,
  ParamValue,
  ParametricVector3,
  ProjectDocument,
  ProfileOperationData,
  UnitSystem,
  Vector3
} from '@openzcad/shared';
import type { AnyCommand } from '@openzcad/command-system';
import { GEOMETRY_PREVIEW_SCHEDULING, LivePreview } from '../lib/livePreview';
import {
  IN_PLACE_TOOL_SPECS,
  axisCandidatesFor,
  clampValue,
  valueInRange,
  type BodyPick,
  type CurvePick,
  type EdgePick,
  type FacePick,
  type HandleSpec,
  type ImagePlacement,
  type ImageSlot,
  type InPlaceContext,
  type InPlaceFrameInputs,
  type InPlaceRequest,
  type InPlaceSlots,
  type InPlaceToolId,
  type InPlaceToolSpec,
  type InPlaceValueContext,
  type OptionSpec,
  type PlanePick,
  type ProfilePick,
  type RefPick,
  type SplitToolHold,
  type StandingRefusal,
  holdSplitTool as heldSplitTool,
  inPlaceBodyMode,
  inPlaceFaceMode,
  inPlaceRefKinds,
  clickOnPickedFace
} from '../lib/inPlace/tools';
import { placeImage as placedImage } from '../lib/inPlace/image';
import type { RevolveAxisCandidate } from '../lib/inPlace/revolve';
import type { InPlaceEditSeed } from '../lib/inPlace/edit';
import { inPlacePanelState } from '../lib/inPlace/panel';
import { toolValueName } from '../lib/inPlace/valueName';
import { blendRefusalText } from '../lib/inPlace/sizeRefusal';
import { findFeature } from '@openzcad/document-core';
import type { PlacementPick } from '../lib/inPlace/primitives';
import {
  newBlockingFeatureWarnings,
  newExactWarnings
} from '../lib/exactWarnings';
import { refusingWarningDetail } from '../lib/featureValidation';
import { COMMAND_END } from '../lib/statusLifetime';
import {
  nextPlaneEdges,
  type PlaneEdgePick,
  type PlaneEdgeState
} from '../lib/inPlace/splitEdgePlane';
import {
  SPLIT_EDGE_PLANE_SENTENCES,
  editTargetMissingSentence
} from '../lib/refusalLanguage';

/**
 * Runs whichever in-place command (U09) is active.
 *
 * A command has no form. Its slots fill from picks — a region click for a
 * profile, a click on a drawn axis line, a click on a sketch curve — and as
 * soon as the required slots are filled an exact preview runs through the
 * same command factory the commit uses, so what Done saves is what was
 * shown. Its numbers come from handles, or from the keypad their chips open.
 */

/** A built command, reduced to what preview and commit need from it. */
export interface InPlaceBuiltCommand {
  resolvePreview?(signal?: AbortSignal): Promise<{
    command: AnyCommand;
    document: ProjectDocument;
    derived: ProjectDocument['derived'];
    /** A revolve, sweep or loft's inferred Add or Cut; absent otherwise. */
    profileOperation?: ProfileOperationData;
  }>;
  validate(document: ProjectDocument): void;
  apply(document: ProjectDocument): ProjectDocument;
  resultBodyId: BodyId | undefined;
  /**
   * Proves a result that adds no body (a datum) built: throws the refusal
   * when it did not. A command with it is judged by it, not by a body.
   */
  check?(derived: ProjectDocument['derived']): void;
  /**
   * M11 (D4): which of several picks a refused frame refused (a Mirror of
   * many bodies names the body), and what to do about it, as data: the bar
   * names it ahead of the kernel's own sentence, which keeps its typed
   * record, and closes with the advice. Null when no pick is to blame.
   */
  refusedPick?(
    derived: ProjectDocument['derived'],
    shown: InPlaceShownRefusal
  ): InPlaceRefusedPick | null;
  /**
   * The host's own command behind this frame, handed back to `commit` with
   * the frame (see {@link InPlacePreviewedFrame}). The hook never reads it.
   */
  command?: AnyCommand;
}

/**
 * Whose words a refusal shows: the feature its attributed warning names, a
 * warning no feature is named for, or none (the command's own check). A pick
 * named ahead of the refusal must be that feature's, so the name, the
 * sentence and its typed record all speak of one feature.
 */
export type InPlaceShownRefusal =
  { featureId: FeatureId } | 'unattributed' | null;

/** The pick a refusal is about, and what the user can do about it. */
export interface InPlaceRefusedPick {
  name: string;
  advice: string;
}

/**
 * The valid frame on screen when Done was pressed, when it shows exactly
 * what Done commits: the same request, built on the base version the model
 * is still at. Its command carries the ids and names the frame was built
 * with, so committing that command lands the document the frame rebuilt,
 * and `derived` is that rebuild.
 */
export interface InPlacePreviewedFrame {
  built: InPlaceBuiltCommand;
  document: ProjectDocument;
  derived: ProjectDocument['derived'];
  /** The base document's version the frame was built on. */
  baseVersion: number;
}

export interface UseInPlaceCommandOptions extends InPlaceContext {
  /** The live document the preview builds on (the command manager's). */
  baseDocument(): ProjectDocument | null;
  /**
   * The base document's version: an undo or redo replaces it, and a frame
   * built on the old one must not stand for what Done would now commit.
   */
  baseVersion?: number | null;
  /**
   * Whether the model's geometry for this version has settled: a reseed
   * read before it (a face's new lineage against the old topology) is read
   * again once it has.
   */
  geometrySettled?: boolean;
  /**
   * An edit's seed read again from the feature as the model has it now, so
   * a value the user has not changed follows a change made to it since (an
   * undo, a collaborator), with the command that now edits it; null once
   * no in-place command edits it (it was deleted, or made into a Move),
   * undefined when there is nothing to read it from.
   */
  reseed?(
    edit: InPlaceEditSeed
  ): { tool: InPlaceToolId; seed: InPlaceEditSeed } | null | undefined;
  /**
   * The exact rebuild of a frame. `signal` aborts once the frame is no
   * longer wanted (the command closed or replaced it), so the host can stop
   * the worker job rather than let it run on unseen.
   */
  derive(
    document: ProjectDocument,
    signal?: AbortSignal
  ): Promise<ProjectDocument['derived']>;
  /**
   * Builds the same command the commit runs, named for the tool so a kernel
   * refusal names it as the commit would. With `edit`, that is the feature's
   * `updateFeature`, not a new feature.
   */
  buildCommand(
    request: InPlaceRequest,
    title: string,
    edit: InPlaceEditSeed | null,
    inputs?: { slots: InPlaceSlots; context: InPlaceContext }
  ): InPlaceBuiltCommand;
  /**
   * Commits a request through the validated-feature path. An edit reports
   * back through `settleEdit`; a new feature may return whether it landed,
   * and the command stays open until then (nothing returned: it has).
   */
  commit(
    request: InPlaceRequest,
    title: string,
    edit: InPlaceEditSeed | null,
    /**
     * True once the command is closed or replaced while this commit still
     * validates: the host withdraws the candidate rather than land it.
     */
    withdrawn: () => boolean,
    /**
     * The frame Done was pressed on, when it is exactly what this commits;
     * null otherwise (an edit, or a frame no longer current).
     */
    previewed: InPlacePreviewedFrame | null
  ): Promise<boolean> | void;
  publishPreview(preview: ProjectDocument | null): void;
  /**
   * U11: what an edit shows while its picks build nothing (a Boolean with
   * an operand taken out): the model as it stood before the feature, so
   * the inputs the feature consumed are on screen to be picked again.
   * Null for an edit that shows the model as it is.
   */
  editRestDocument?(
    base: ProjectDocument,
    edit: InPlaceEditSeed
  ): ProjectDocument | null;
  onStatus(message: string, options?: { commandEnd?: boolean }): void;
  /**
   * Takes `message` off the status line if it still shows it: a notice this
   * command put up that has since turned false (the bodies it named as
   * missing are built again). Without it such a notice expires on its own.
   */
  retireStatus?(message: string): void;
}

const SLOT_KEYS = [
  'profiles',
  'axisId',
  'path',
  'guide',
  'faces',
  'bodies',
  'plane',
  'edges'
] as const;

/** Where a pick stands or what it measures, not what it references. */
const PLACEMENT_KEYS = new Set([
  'min',
  'max',
  'point',
  'clicked',
  'centroid',
  'outerCentroid',
  'center',
  'normal',
  'origin',
  'direction',
  'middle',
  'outward',
  'end',
  'fields',
  'regionFingerprint',
  'surfaceType'
]);

/**
 * What a slot references, for telling a user's repick from the same picks
 * read again (a re-measured box, a renumbered region).
 */
function slotIdentity(slot: unknown): string {
  return JSON.stringify(
    slot ?? null,
    function (this: unknown, key: string, value: unknown) {
      if (PLACEMENT_KEYS.has(key)) return undefined;
      // A face or edge named by its lineage is that lineage: the hash it
      // resolves to now changes with every upstream rebuild.
      const holder = this as { reference?: unknown } | null;
      if (
        (key === 'hash' || key === 'topologyId') &&
        holder?.reference !== undefined
      ) {
        return undefined;
      }
      return value;
    }
  );
}

/** An edit's session, armed from its seed. */
function sessionFromSeed(
  tool: InPlaceToolId,
  seed: InPlaceEditSeed,
  id: number
): Session {
  return {
    id,
    tool,
    edit: seed,
    slots: {
      profiles: seed.slots.profiles,
      axisId: seed.slots.axisId,
      path: seed.slots.path,
      guide: seed.slots.guide,
      faces: seed.slots.faces,
      bodies: seed.slots.bodies,
      plane: seed.slots.plane,
      edges: seed.slots.edges,
      axisLine: null,
      // A picture or a primitive is never edited here: no image, no
      // placement. A datum point holds the earlier point it stands on.
      placement: null,
      refs: seed.slots.refs ? [...seed.slots.refs] : [],
      image: null
    },
    options: { ...seed.options },
    values: { ...seed.values },
    raws: { ...seed.raws },
    touched: [...seed.touched],
    ...(seed.slots.splitTools?.length
      ? { splitTools: [...seed.slots.splitTools] }
      : {})
  };
}

/** A typed entry refused, and why, held against its value. */
export interface EntryRefusal {
  valueId: string;
  message: string;
}

/**
 * M03: `latest` with its edges set to `edges`, and every edge-bound value
 * (the tool's `edgeValueKeys`) moved to the value id that now holds the same
 * key; a value whose key is gone is dropped back to its default.
 */
function withEdges(latest: Session, edges: EdgePick[]): Session {
  const spec = IN_PLACE_TOOL_SPECS[latest.tool];
  const next = { ...latest, slots: { ...latest.slots, edges } };
  if (!spec.edgeValueKeys) return next;
  const before = spec.edgeValueKeys(latest.slots.edges);
  const after = spec.edgeValueKeys(edges);
  const keyed = new Set([...Object.keys(before), ...Object.keys(after)]);
  const values = { ...latest.values };
  const raws = { ...latest.raws };
  const touched = latest.touched.filter((id) => !keyed.has(id));
  for (const id of keyed) {
    delete values[id];
    delete raws[id];
  }
  for (const [id, key] of Object.entries(after)) {
    const from = Object.keys(before).find((old) => before[old] === key);
    if (from === undefined) continue;
    if (latest.values[from] !== undefined) values[id] = latest.values[from]!;
    if (latest.raws[from] !== undefined) raws[id] = latest.raws[from]!;
    if (latest.touched.includes(from)) touched.push(id);
  }
  return { ...next, values, raws, touched };
}

interface Session {
  /** Which start this is: a new one each time a command starts. */
  id: number;
  tool: InPlaceToolId;
  slots: {
    profiles: ProfilePick[];
    axisId: string | null;
    /**
     * A line picked in the model as the axis (a straight edge, a cylinder),
     * offered beside the listed ones until the slot it fills empties.
     */
    axisLine: RevolveAxisCandidate | null;
    path: CurvePick[];
    guide: CurvePick[];
    faces: FacePick[];
    bodies: BodyPick[];
    plane: PlanePick | null;
    edges: EdgePick[];
    placement: PlacementPick | null;
    refs: RefPick[];
    image: ImageSlot | null;
  };
  options: Record<string, string>;
  values: Record<string, number>;
  /** Expressions typed into the keypad, stored instead of their numbers. */
  raws: Record<string, string>;
  /** Values the user has set, which the picks' defaults leave alone. */
  touched: string[];
  /** The stored feature this command edits; null while creating one. */
  edit: InPlaceEditSeed | null;
  /**
   * M11 (D2): the straight edges held for a plane picked as two edges, and
   * why the last edge pick gave none. Absent until an edge is picked.
   */
  planeEdges?: PlaneEdgeState;
  /**
   * M11 (schema v170): a Split's tools held before its plane, in order.
   * Absent until one is held.
   */
  splitTools?: readonly SplitToolHold[];
  /**
   * Whether a later direct edit reshapes the edited body, as the feature
   * stands now (its seed said so when armed; an undo may change it).
   */
  reshapedLater?: boolean;
  /**
   * The edited feature's missing-target refusal as the model has it now:
   * its seed's when armed, then each live reseed's, so a body restored
   * while the edit is open (its feature resumed, the marker moved past it)
   * unblocks the edit, and one lost blocks it. Null once a reseed found the
   * body built; absent, the seed's stands.
   */
  targetMissing?: InPlaceEditSeed['targetMissing'] | null;
  /**
   * A boolean's missing operands as the model has them now (its seed's when
   * armed, then each live reseed's), and the notice naming them, set when a
   * reseed finds a different set: the host shows the seed's notice only as
   * the edit opens, so one opened before the model settled would otherwise
   * never name them.
   */
  missingOperands?: readonly BodyId[] | null;
  operandsNotice?: string | null;
}

/**
 * What an edit blocked on its missing body calls its feature ("This
 * chamfer's body …"): the tool's own name, in lower case, except where that
 * reads as a verb or a part rather than a feature.
 */
const EDIT_TARGET_NOUNS: Partial<Record<InPlaceToolId, string>> = {
  thicken: 'thickening',
  'axis-rotate': 'rotation',
  'gear-teeth': 'gear'
};

function editTargetNoun(spec: InPlaceToolSpec): string {
  return (
    EDIT_TARGET_NOUNS[spec.id] ?? (spec.featureName ?? spec.title).toLowerCase()
  );
}

/** The missing-target refusal a session stands under now, if any. */
function sessionTargetMissing(
  session: Session | null | undefined
): InPlaceEditSeed['targetMissing'] | null {
  if (!session) return null;
  return session.targetMissing !== undefined
    ? session.targetMissing
    : (session.edit?.targetMissing ?? null);
}

/**
 * A command another tool took over from, as it stood: its picks, values and
 * options, good for the model they were made on.
 */
export interface HeldInPlaceCommand {
  title: string;
  picks: number;
  session: Session;
  baseVersion: number | null | undefined;
}

export interface InPlaceCommand {
  active: boolean;
  /**
   * The running command's identity, new on every start (even of the same
   * tool), so a gesture begun under one is never finished by the next.
   */
  sessionId: number | null;
  tool: InPlaceToolId | null;
  spec: InPlaceToolSpec | null;
  slots: InPlaceSlots;
  axisCandidates: RevolveAxisCandidate[];
  handles: HandleSpec[];
  values: Record<string, number>;
  /** Values held as typed expressions, by id. */
  raws: Record<string, string>;
  options: Record<string, string>;
  /** The Options menu: the spec's, with an edit's own choices, unlocked. */
  optionSpecs: OptionSpec[];
  /** The feature being edited, or null while creating. */
  editing: InPlaceEditSeed | null;
  /** What Done would build now, or null while a slot is still empty. */
  request: InPlaceRequest | null;
  inferredProfileOperation?: ProfileOperationData;
  hint: string;
  /** What the preview is missing on screen only, for Technical details. */
  previewDetail: string | null;
  refusal: string | null;
  /**
   * The kernel's typed record of {@link refusal}, when the rebuild that
   * refused recorded one: what the bar translates the sentence by, as the
   * diagnostics card does. Null for any other refusal.
   */
  refusalClassification: FeatureWarning['kernelRefusal'] | null;
  /**
   * The name of the feature whose `Feature "<name>": ` lead {@link refusal}
   * opens with, when the rebuild attributed it: the bar removes the lead as
   * this name, exactly, before it writes units into the sizes. Null when no
   * attribution names it.
   */
  refusalFeatureName: string | null;
  /**
   * U11: the input (or inputs) the kernel's refusal is about, named ahead of
   * it in the bar: what changed since the last request that built, which
   * stays on screen. Null for an entry refusal, which names its own value.
   */
  refusalInput: string | null;
  /**
   * M11: the pick the refusal is about (the body a Mirror of several could
   * not mirror) and what to do about it, named in the bar around the
   * kernel's sentence. Null for any other refusal.
   */
  refusalPick: InPlaceRefusedPick | null;
  /**
   * While {@link refusalInput} is said, the values the frame still on
   * screen built from: a handle's arrow stands on its kept value, at the
   * model, while its chip reads the refused one. Null otherwise.
   */
  keptValues: Readonly<Record<string, number>> | null;
  /**
   * Every refused entry that stands, by value id, each with its own reason:
   * `refusal` says one thing, which may be another value's or a warning
   * over them all.
   */
  entryRefusals: readonly EntryRefusal[];
  /**
   * #2393: values each accepted alone that together make nothing (a typed
   * plane's normal of 0, 0, 0): {@link refusal} says why and Done waits,
   * and the bar marks these fields until one changes. Null otherwise.
   */
  standingRefusal: StandingRefusal | null;
  canFinish: boolean;
  /** Re-arms the command that made a stored feature, seeded from it. */
  edit(tool: InPlaceToolId, seed: InPlaceEditSeed): void;
  start(
    tool: InPlaceToolId,
    profiles?: ProfilePick[],
    faces?: FacePick[],
    bodies?: BodyPick[],
    extra?: { refs?: RefPick[]; image?: ImageSlot; edges?: EdgePick[] }
  ): void;
  pickProfile(pick: ProfilePick, additive?: boolean): void;
  /**
   * Replaces the profiles (an edit's that no longer resolve, dropped). With
   * `from`, only while the slot still holds those picks: one the live reseed
   * replaced meanwhile is newer than what the re-check read.
   */
  setProfiles(
    profiles: readonly ProfilePick[],
    from?: readonly ProfilePick[]
  ): void;
  /**
   * Replaces the path, guide or face picks, as a re-check leaves them; with
   * `from`, each only while its slot still holds what the re-check read.
   */
  setPicks(
    picks: {
      path?: readonly CurvePick[];
      guide?: readonly CurvePick[];
      faces?: readonly FacePick[];
      bodies?: readonly BodyPick[];
      edges?: readonly EdgePick[];
    },
    from?: Pick<InPlaceSlots, 'path' | 'guide' | 'faces' | 'bodies' | 'edges'>
  ): void;
  pickAxis(axisId: string): void;
  /**
   * A line picked in the model (a straight edge, a cylinder's axis) as the
   * axis, or as the direction of a command that takes one; a picked line
   * clicked again comes back out. Refused (false) when the tool takes none.
   */
  pickAxisLine(line: RevolveAxisCandidate): boolean;
  /** A direction picked in the model (a flat face's normal); false if none is taken. */
  pickDirection(direction: Vector3): boolean;
  pickCurve(curve: CurvePick, additive?: boolean): void;
  /** A face click: refused (false) when the tool takes no such face. */
  pickFace(face: FacePick): boolean;
  /**
   * A box sweep's faces, added to a many-face command without toggling any
   * back out. Faces stay on one body: the body already picked, else the one
   * the sweep caught most of. Returns how many faces the command now holds,
   * or null when the command takes no face list.
   */
  addFaces(faces: readonly FacePick[]): number | null;
  /** A body click (any of its faces): refused when the tool takes none. */
  pickBody(body: BodyPick): boolean;
  /** A boolean's Base and first Tool, each in the other's place. */
  swapBodies(): void;
  /**
   * An edge click: it joins the command's edges, or a picked one comes back
   * out; an edge of another body starts the set over. Refused (false) when
   * the tool takes no edges.
   */
  pickEdge(edge: EdgePick): boolean;
  /** Replaces the command's edges (Select all, Clear); false without any. */
  setEdges(edges: readonly EdgePick[]): boolean;
  /**
   * M11 (schema v170): a Split holds its plane, slid as it stands, as a
   * tool and takes another; false when there is no plane to hold or the
   * Split already has its most tools.
   */
  holdSplitTool(): boolean;
  /** M11 (schema v170): lets go of the held Split tool at `index`. */
  removeSplitTool(index: number): boolean;
  pickPlane(plane: PlanePick): boolean;
  /**
   * M11 (D2): a straight edge toward a plane through two edges (a curved one
   * refused by name); false when the tool takes no such plane or no body
   * is picked yet. See `nextPlaneEdges`.
   */
  pickPlaneEdge(edge: PlaneEdgePick | { refused: 'curved-edge' }): boolean;
  /**
   * A primitive's footprint drag: where it was drawn, and the values it set
   * (the pressed point and the footprint's sizes). Refused (false) when the
   * command is placed some other way.
   */
  placeFootprint(
    placement: PlacementPick,
    values: Record<string, number>
  ): boolean;
  /** A datum source: refused (false) when the tool takes no such source. */
  pickRef(ref: RefPick): boolean;
  /** A plane or a point for the picture being placed. */
  placeImage(placement: ImagePlacement): boolean;
  setOption(optionId: string, value: string): void;
  previewValue(valueId: string, value: number): void;
  /** False when a typed expression is refused, leaving the value as it was. */
  setValue(valueId: string, value: number, raw?: string): boolean;
  /**
   * A refused entry of this value given up, its field put back to the value
   * held (Escape, leaving the field, or the held value entered again): the
   * refusal goes, and Done no longer waits on it.
   */
  dropRefusal(valueId: string): void;
  /**
   * A typed entry of this value that does not evaluate (an undefined name,
   * a syntax error): refused like an entry out of range, so Done waits
   * rather than taking the value held while the field shows another.
   */
  refuseValue(valueId: string, message: string): void;
  /** Values the user has set, which the picks' or values' defaults leave alone. */
  touched: readonly string[];
  /**
   * A value put back as it was before an entry was canceled: its number,
   * its expression, and whether it was set, so a default it followed still
   * applies to it.
   */
  restoreValue(
    valueId: string,
    value: number,
    raw: string | undefined,
    touched: boolean
  ): void;
  done(): boolean;
  /**
   * An edit's Done waits on its validated commit: `true` ends the edit,
   * `false` (refused) leaves it open to correct and retry.
   */
  settleEdit(edit: InPlaceEditSeed, committed: boolean): void;
  /**
   * The new feature the last quiet {@link cancel} ended with work in it (two
   * picks or more, or a value set by hand), once: null for one cheap to
   * start over, and for an edit, whose feature stands.
   */
  takeDropped(): HeldInPlaceCommand | null;
  /**
   * Starts a dropped command again as it was, `clear` first closing what
   * took its place. False, with nothing closed, once the model has changed
   * under its picks.
   */
  resume(held: HeldInPlaceCommand, clear: () => void): boolean;
  /** Ends the command; false while a Done is still validating (not quiet). */
  cancel(quiet?: boolean): boolean;
  /**
   * A Done is validating now (read live, not from the last render): a quiet
   * `cancel` would withdraw it.
   */
  isCommitting(): boolean;
}

const EMPTY_RAWS: Record<string, string> = {};
const EMPTY_TOUCHED: readonly string[] = [];

const EMPTY_SLOTS: InPlaceSlots = {
  profiles: [],
  axis: null,
  path: [],
  guide: [],
  faces: [],
  bodies: [],
  plane: null,
  edges: [],
  placement: null,
  refs: [],
  image: null
};

function sameProfile(a: ProfilePick, b: ProfilePick): boolean {
  return (
    a.sketchId === b.sketchId && a.regionFingerprint === b.regionFingerprint
  );
}

/**
 * Whether a tool's face filter takes this face. A face whose surface is not
 * known yet is taken; the kernel refuses it at preview if it must.
 */
function faceFilterAccepts(
  filter: InPlaceToolSpec['faceFilter'],
  face: FacePick
): boolean {
  if (filter === undefined || face.surfaceType === undefined) return true;
  const surface = face.surfaceType.toLowerCase();
  if (filter === 'planar') return surface === 'plane';
  if (filter === 'revolution')
    return surface === 'cylinder' || surface === 'cone';
  return surface === 'cylinder';
}

/**
 * `latest` with its plane slot set. A new plane starts unslid: an offset
 * measured from the old one means nothing on it.
 */
function withPlane(latest: Session, plane: PlanePick | null): Session {
  const offsetSpec = IN_PLACE_TOOL_SPECS[latest.tool].values.find(
    (value) => value.id === 'offset'
  );
  return {
    ...latest,
    slots: { ...latest.slots, plane },
    ...(offsetSpec
      ? {
          values: { ...latest.values, offset: offsetSpec.initial },
          // A typed offset goes too, or it would still stand in for the
          // reset value on the new plane.
          raws: Object.fromEntries(
            Object.entries(latest.raws).filter(([id]) => id !== 'offset')
          ),
          touched: latest.touched.filter((id) => id !== 'offset')
        }
      : {})
  };
}

/** The kernel adapter's advisory for a valid solid drawn with gaps. */
const DRAWN_GAPS = /is a valid solid, but its display mesh has gaps/;

export function useInPlaceCommand(
  options: UseInPlaceCommandOptions
): InPlaceCommand {
  const [session, setSession] = useState<Session | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  /**
   * The typed record of the preview refusal it was read with. Kept beside
   * the sentence rather than in it, and offered only while that sentence is
   * still the refusal shown, so no other path that sets a refusal has to
   * clear it.
   */
  /** The pick a frame's refusal names, for that refusal only (M11). */
  const [refusalPickFor, setRefusalPickFor] = useState<{
    message: string;
    pick: InPlaceRefusedPick;
  } | null>(null);
  const [typedRefusal, setTypedRefusal] = useState<{
    message: string;
    record: NonNullable<FeatureWarning['kernelRefusal']>;
  } | null>(null);
  /** The attributed feature a refusal's lead names, with that refusal. */
  const [refusalLead, setRefusalLead] = useState<{
    message: string;
    featureName: string;
  } | null>(null);
  /**
   * U11: the inputs the refused request changed from the last one that
   * built, by their bar names, for a tool that names them.
   */
  const [refusalInputs, setRefusalInputs] = useState<readonly string[]>([]);
  /** The values the frame kept under a named refusal built from. */
  const [keptValues, setKeptValues] = useState<Readonly<
    Record<string, number>
  > | null>(null);
  /**
   * The preview's new advisories, as the rebuild raised them. Their sizes
   * get the display unit when the hint is written (`blendRefusalText`).
   */
  const [previewAdvisory, setPreviewAdvisory] = useState<
    readonly FeatureWarning[] | null
  >(null);
  // A typed value the tool refused: it stands until the next accepted
  // value, and Done waits with it, since the chip went back to the value
  // before and finishing would commit that instead of what was typed.
  const [committing, setCommittingState] = useState(false);
  // While an edit's Done is validating, its inputs hold still: a change made
  // meanwhile would be closed away unseen by that commit's success.
  const committingRef = useRef(false);
  /** Which Done is committing: a command started or ended since is not it. */
  const commitToken = useRef(0);
  const setCommitting = useCallback((value: boolean) => {
    committingRef.current = value;
    setCommittingState(value);
  }, []);
  /**
   * What an edit's values and options were seeded from, kept for each one
   * the user has not changed: the user's own changes differ from it.
   */
  const seededRef = useRef<{
    values: Record<string, number>;
    raws: Record<string, string>;
    options: Record<string, string>;
    slots: InPlaceEditSeed['slots'];
  } | null>(null);
  /**
   * Refused entries, one per value, oldest first: each holds Done until that
   * value is taken, put back, or no longer applies. The bar shows the last.
   */
  const [entryRefusals, setEntryRefusals] = useState<readonly EntryRefusal[]>(
    []
  );
  const entryRefusal = entryRefusals.at(-1) ?? null;
  /**
   * Whether a refusal is on screen, as the last render said it: a frame of
   * a superseded request is never drawn under one.
   */
  const refusalShown = useRef(false);
  refusalShown.current = refusal !== null || entryRefusal !== null;
  /** Refuses an entry of one value, replacing only that value's refusal. */
  const refuseEntry = useCallback((refused: EntryRefusal) => {
    setEntryRefusals((current) => [
      ...current.filter((other) => other.valueId !== refused.valueId),
      refused
    ]);
  }, []);
  /** Lets go of the refusals of these values, and no other. */
  const clearEntryRefusals = useCallback(
    (cleared: (valueId: string) => boolean) => {
      setEntryRefusals((current) => {
        const kept = current.filter((refused) => !cleared(refused.valueId));
        return kept.length === current.length ? current : kept;
      });
    },
    []
  );
  const [previewValid, setPreviewValid] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const spec = session ? IN_PLACE_TOOL_SPECS[session.tool] : null;
  const specRef = useRef(spec);
  specRef.current = spec;
  const editSeed = session?.edit ?? null;
  /**
   * An edit of a feature whose target body is not built (its typed
   * `target_body_unavailable`): it takes no picks and builds nothing, and
   * this sentence, read from the code, stands in the bar instead of a pick
   * prompt.
   */
  const targetMissing = sessionTargetMissing(session);
  const targetMissingSentence =
    targetMissing && spec
      ? editTargetMissingSentence(targetMissing, editTargetNoun(spec))
      : null;
  const editRef = useRef(editSeed);
  editRef.current = editSeed;
  const sessionTouched = session?.touched ?? EMPTY_TOUCHED;
  // The edited feature's data in the model now, else as it armed: what the
  // command passes through unchanged (a hole's position, a draft's pull)
  // follows a change made to it since (an undo, a collaborator).
  const baseNow = options.baseDocument();
  const savedData = useMemo(() => {
    if (!editSeed) return undefined;
    const live = baseNow?.nodes
      ? findFeature(baseNow, editSeed.featureId)
      : undefined;
    return live && live.data.featureKind === editSeed.data.featureKind
      ? live.data
      : editSeed.data;
  }, [editSeed, baseNow]);
  const savedDataRef = useRef(savedData);
  savedDataRef.current = savedData;
  const ctx: InPlaceContext = useMemo(
    () => ({
      sketchViews: options.sketchViews,
      datumAxes: options.datumAxes,
      datumLabel: (featureId) => optionsRef.current.datumLabel(featureId),
      linearSnap: options.linearSnap ?? null,
      bodyBounds: (bodyId) => optionsRef.current.bodyBounds?.(bodyId) ?? null,
      bodyName: (bodyId) => optionsRef.current.bodyName?.(bodyId),
      liveBodyIds: () => optionsRef.current.liveBodyIds?.() ?? [],
      evaluate: (value) => optionsRef.current.evaluate?.(value) ?? null,
      touched: sessionTouched,
      ...(savedData ? { saved: savedData } : {}),
      ...((session?.reshapedLater ?? editSeed?.reshapedLater)
        ? { reshapedLater: true }
        : {}),
      imagePlaneBasis: (plane) =>
        optionsRef.current.imagePlaneBasis?.(plane) ?? null,
      sketchPoints: (sketchId) =>
        optionsRef.current.sketchPoints?.(sketchId) ?? [],
      sketchPath: (sketchId, entityIds) =>
        optionsRef.current.sketchPath?.(sketchId, entityIds) ?? null,
      curveMiddle: (sketchId, entityId) =>
        optionsRef.current.curveMiddle?.(sketchId, entityId) ?? null,
      holeFeature: (featureId) =>
        optionsRef.current.holeFeature?.(featureId) ?? null,
      ...(options.units ? { units: options.units } : {}),
      ...(options.displayUnits ? { displayUnits: options.displayUnits } : {})
    }),
    [
      options.units,
      options.displayUnits,
      options.sketchViews,
      options.datumAxes,
      options.linearSnap,
      sessionTouched,
      savedData,
      editSeed,
      session?.reshapedLater
    ]
  );

  const profiles = session?.slots.profiles;
  const axisLine = session?.slots.axisLine ?? null;
  const bodyCount = session?.slots.bodies.length ?? 0;
  const axisCandidates = useMemo(() => {
    if (!spec?.wantsAxis || !profiles) return [];
    // An edited feature's own axis line (a helix's typed one) comes first,
    // read again from what it stores whenever the model changes under the
    // edit (an undo, a collaborator's parameter edit).
    const saved = savedData;
    const read = (vector: ParametricVector3) => {
      const parts = [vector.x, vector.y, vector.z].map((part) =>
        typeof part === 'number'
          ? part
          : (optionsRef.current.evaluate?.(part) ?? null)
      );
      return parts.some((part) => part === null)
        ? null
        : { x: parts[0]!, y: parts[1]!, z: parts[2]! };
    };
    const own = (editSeed?.axes ?? []).map((candidate) => {
      if (candidate.id !== 'saved' || saved?.featureKind !== 'helical-sweep') {
        return candidate;
      }
      const origin = read(saved.axisOrigin);
      const direction = read(saved.axisDirection);
      return origin && direction
        ? { ...candidate, origin, direction }
        : candidate;
    });
    // A helix whose stored axis did not read when the edit armed (its
    // parameter unresolved) gets its saved axis once it reads now.
    if (
      editSeed &&
      saved?.featureKind === 'helical-sweep' &&
      !own.some((candidate) => candidate.id === 'saved')
    ) {
      const origin = read(saved.axisOrigin);
      const direction = read(saved.axisDirection);
      if (origin && direction) {
        own.push({
          id: 'saved',
          label: 'Its saved axis',
          origin,
          direction,
          choice: { saved: true }
        });
      }
    }
    // A line picked in the model stands first, beside the listed ones.
    if (axisLine) own.unshift(axisLine);
    if (spec.axisSource === 'datum' || spec.axisSource === 'world') {
      // A body's turn: its axis lines, once the body is picked.
      return bodyCount > 0
        ? [...own, ...axisCandidatesFor(EMPTY_SLOTS, ctx, spec.axisSource)]
        : [];
    }
    // A listed line the command would refuse (a helix's axis through its
    // own profile) is not offered: every line drawn is one that works.
    const listed = axisCandidatesFor(
      { ...EMPTY_SLOTS, profiles },
      ctx,
      'sketch',
      editSeed?.slots.axisId
    ).filter(
      (candidate) =>
        !spec.refuseAxis?.({ ...EMPTY_SLOTS, profiles }, candidate, ctx)
    );
    return [...own, ...listed];
    // The base version re-reads the saved axis's expressions, as the effect
    // below does for typed values: a parameter can change with no change
    // to the feature itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    spec,
    profiles,
    axisLine,
    bodyCount,
    ctx,
    editSeed,
    savedData,
    options.baseVersion
  ]);
  const slots: InPlaceSlots = useMemo(
    () =>
      session
        ? {
            profiles: session.slots.profiles,
            axis:
              axisCandidates.find(
                (candidate) => candidate.id === session.slots.axisId
              ) ?? null,
            path: session.slots.path,
            guide: session.slots.guide,
            faces: session.slots.faces,
            bodies: session.slots.bodies,
            plane: session.slots.plane,
            edges: session.slots.edges,
            placement: session.slots.placement,
            refs: session.slots.refs,
            image: session.slots.image,
            ...(session.planeEdges
              ? { planeEdges: session.planeEdges.picks }
              : {}),
            ...(session.splitTools?.length
              ? { splitTools: session.splitTools }
              : {})
          }
        : EMPTY_SLOTS,
    [session, axisCandidates]
  );
  // Read by the pick callbacks, which outlive a render.
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const axisCandidatesRef = useRef(axisCandidates);
  axisCandidatesRef.current = axisCandidates;

  const sessionValues = useMemo(() => session?.values ?? {}, [session?.values]);
  // Defaults the picks suggest (a helix radius through the profile), or
  // another value does (a hole step from its bore), land on every value the
  // user has not set, each time they change.
  const defaultsKey = spec?.defaults
    ? JSON.stringify(
        spec.defaults(
          slots,
          ctx,
          valuesAsNumbers(spec, sessionValues),
          session?.options ?? {}
        )
      )
    : '';
  // Read over the session's values at once, not a render later, so the first
  // request of a pick already has them: a pattern would otherwise build its
  // copies at the tool's own spacing first, and again at the body's.
  const heldValues = useMemo(() => {
    if (!defaultsKey) return sessionValues;
    const pending = Object.entries(
      JSON.parse(defaultsKey) as Record<string, number>
    ).filter(
      ([id, value]) =>
        !sessionTouched.includes(id) &&
        // One the session let go of (a corner no longer picked) stays gone.
        sessionValues[id] !== undefined &&
        sessionValues[id] !== value
    );
    return pending.length > 0
      ? { ...sessionValues, ...Object.fromEntries(pending) }
      : sessionValues;
  }, [defaultsKey, sessionValues, sessionTouched]);
  /** Every value as a number, its initial one where none is set. */
  const numbers = useMemo(
    () => (spec ? valuesAsNumbers(spec, heldValues) : {}),
    [spec, heldValues]
  );
  // A linked value is read from the others each time, never held.
  const values = useMemo(() => {
    if (!spec?.linked) return heldValues;
    const out = { ...heldValues };
    for (const [id, link] of Object.entries(spec.linked)) {
      const read = link.read(slots, numbers);
      if (read !== null) out[id] = read;
    }
    return out;
  }, [spec, heldValues, slots, numbers]);

  /** The defaults as they stand now, for a value put back unset. */
  const defaultsRef = useRef<Record<string, number>>({});
  defaultsRef.current = defaultsKey
    ? (JSON.parse(defaultsKey) as Record<string, number>)
    : {};
  useEffect(() => {
    if (!defaultsKey) return;
    const defaults = JSON.parse(defaultsKey) as Record<string, number>;
    setSession((current) => {
      if (!current) return current;
      const next = { ...current.values };
      let changed = false;
      for (const [id, value] of Object.entries(defaults)) {
        if (!current.touched.includes(id) && next[id] !== value) {
          next[id] = value;
          changed = true;
          // A default is not the user's: the reseed's baseline takes it, so
          // a value the feature comes to store still lands over it.
          const baseline = seededRef.current;
          if (baseline && baseline.raws[id] === undefined) {
            seededRef.current = {
              ...baseline,
              values: { ...baseline.values, [id]: value }
            };
          }
        }
      }
      return changed ? { ...current, values: next } : current;
    });
  }, [defaultsKey]);

  const paramValues = useMemo(() => {
    const out: Record<string, ParamValue> = { ...heldValues };
    for (const [id, raw] of Object.entries(session?.raws ?? {})) out[id] = raw;
    return out;
  }, [heldValues, session?.raws]);
  // An option an edit leaves unset (a path pattern's Start) is the model's
  // to decide, read again each render and never held: only a choice the
  // user makes is stored.
  const own = session?.options;
  const decidedKey = JSON.stringify(
    (editSeed && spec?.editOptions?.(slots, own ?? {}, ctx)) ?? null
  );
  const chosen = useMemo(() => {
    const decided = JSON.parse(decidedKey) as Record<string, string> | null;
    const unset = Object.entries(decided ?? {}).filter(
      ([id]) => own?.[id] === undefined
    );
    return unset.length > 0
      ? { ...own, ...Object.fromEntries(unset) }
      : (own ?? {});
  }, [own, decidedKey]);
  const request = useMemo<InPlaceRequest | null>(() => {
    if (!spec || targetMissingSentence || !spec.ready(slots, chosen, ctx))
      return null;
    const request = spec.request(slots, paramValues, chosen, ctx, numbers);
    if (!request || !('profileOperation' in chosen)) return request;
    if (
      request.tool !== 'revolve' &&
      request.tool !== 'loft' &&
      request.tool !== 'sweep'
    )
      return request;
    const operation = chosen.profileOperation;
    if (operation === 'new-body')
      return { ...request, profileOperation: { operation } };
    if (operation !== 'add' && operation !== 'cut') return request;
    return {
      ...request,
      profileOperation: {
        operation,
        targetBodyId: (chosen.profileTarget || undefined) as BodyId | undefined
      }
    };
  }, [spec, targetMissingSentence, slots, paramValues, chosen, ctx, numbers]);
  const requestRef = useRef(request);
  requestRef.current = request;
  /** The values {@link request} was made from, read with it at a build. */
  const requestValues = useMemo(
    () => ({ ...numbers, ...values }),
    [numbers, values]
  );
  const requestValuesRef = useRef(requestValues);
  requestValuesRef.current = requestValues;
  /** The options and picks {@link request} was made from, likewise. */
  const requestPicksRef = useRef({ options: chosen, slots });
  requestPicksRef.current = { options: chosen, slots };
  const requestKey = request ? JSON.stringify(request) : null;
  const requestKeyRef = useRef(requestKey);
  requestKeyRef.current = requestKey;
  /** The request the last valid preview showed; Done commits only that. */
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);
  const [previewedBaseVersion, setPreviewedBaseVersion] = useState<
    number | null
  >(null);
  const [inferredProfileOperation, setInferredProfileOperation] =
    useState<ProfileOperationData>();
  /**
   * The request each built document was built for, and the body it adds. A
   * frame LivePreview republishes from its cache is that same document, so
   * both travel with it rather than being read from whichever build started
   * last.
   */
  const builtFrames = useRef(
    new WeakMap<
      ProjectDocument,
      {
        key: string;
        /**
         * The request generation the frame was built for: what makes it the
         * current request's frame. Its key alone does not, since a value
         * typed away and back (A, B, A) is a new request with A's key.
         */
        generation: number;
        bodyId: BodyId | undefined;
        /** The base version the frame was built on. */
        base: number | null | undefined;
        built: InPlaceBuiltCommand;
        resolvedDocument?: ProjectDocument;
        profileOperation?: ProfileOperationData;
        request: InPlaceRequest;
        /** The values the request was made from. */
        values: Readonly<Record<string, number>>;
        /** The options and picks it was made from. */
        options: InPlaceFrameInputs['options'];
        slots: InPlaceFrameInputs['slots'];
      }
    >()
  ).current;
  /**
   * U11: an edit's rest frames (see `editRestDocument`), by the request
   * generation and base each was built for. A rest frame is never a
   * request's verdict: it enables no Done and shows no refusal.
   */
  const restFrames = useRef(
    new WeakMap<
      ProjectDocument,
      { generation: number; base: number | null | undefined }
    >()
  ).current;
  /**
   * The last request that built in this session, and the base it built on:
   * what a refusal is measured against, and, for a tool that names the
   * refused input, the frame left on screen under it. Only the frame of
   * the request current when it landed is recorded, never a superseded one.
   */
  const lastBuilt = useRef<{
    session: number | undefined;
    base: number | null | undefined;
    request: InPlaceRequest;
    values: Readonly<Record<string, number>>;
    options: InPlaceFrameInputs['options'];
    slots: InPlaceFrameInputs['slots'];
    /** The frame as it was published, to put back under a refusal. */
    preview: ProjectDocument;
  } | null>(null);
  /**
   * True while a superseded request's frame is what the viewport shows, in
   * place of {@link lastBuilt}'s: a refusal that keeps the last frame then
   * puts that frame back.
   */
  const supersededDrawn = useRef(false);
  /**
   * What the target frame on screen was made from, whichever path drew it
   * (the current request's, a superseded one's, or the kept one put back
   * under a refusal); null while none is (no frame, or an edit's rest
   * frame). A pick on another target takes it down by this, not by
   * {@link lastBuilt}, which a superseded frame never becomes.
   */
  const drawnFrame = useRef<
    (InPlaceFrameInputs & { request: InPlaceRequest }) | null
  >(null);
  /** Publishes a frame, recording which target frame (if any) it is. */
  const draw = (
    shown: ProjectDocument | null,
    inputs: (InPlaceFrameInputs & { request: InPlaceRequest }) | null = null
  ) => {
    drawnFrame.current = shown ? inputs : null;
    optionsRef.current.publishPreview(shown);
  };
  /**
   * A refused request: a tool that names what changed keeps the last frame
   * that built on screen (it is no longer this request's, and the bar says
   * which input to change back), else the preview comes down.
   */
  const showRefused = (
    refused: InPlaceRequest | null,
    made: InPlaceFrameInputs
  ) => {
    const tool = specRef.current;
    const kept = lastBuilt.current;
    const named =
      tool?.refusedInputs &&
      refused &&
      kept &&
      kept.session === sessionRef.current?.id &&
      kept.base === optionsRef.current.baseVersion
        ? tool.refusedInputs(kept.request, refused, {
            built: kept,
            refused: made
          })
        : [];
    const inputs = named ?? [];
    setRefusalInputs(inputs);
    // The handles stand on the values the kept frame built from, so a
    // refused size (a 1000 mm radius) leaves its arrow and chip at the edge
    // being edited rather than that far along the arrow, off the model.
    setKeptValues(inputs.length > 0 && kept ? kept.values : null);
    if (inputs.length === 0) {
      draw(null);
      // An input is named only over the frame it is measured from. Once
      // that frame is down, no later refusal is measured from it: not one of
      // another target (a Split's other body, a Fillet's edges on another
      // body), and not one after a refused retry of the very request that
      // built it. Drawn again there, it would show a shape the kernel has
      // just refused for those same inputs, and the name over it would say
      // to put back a value that no longer builds.
      lastBuilt.current = null;
    } else if (kept && supersededDrawn.current) draw(kept.preview, kept);
    supersededDrawn.current = false;
  };
  /**
   * Whether a frame was built for another target than the request now
   * made (a Split or Fillet of the body picked before): nothing it shows is about
   * the current request, so it is never drawn for it, refusal or not.
   */
  const ofAnotherTarget = (
    frame: InPlaceFrameInputs & { request: InPlaceRequest }
  ) => {
    const tool = specRef.current;
    const current = requestRef.current;
    return Boolean(
      tool?.refusedInputs &&
      current &&
      tool.refusedInputs(frame.request, current, {
        built: frame,
        refused: {
          values: requestValuesRef.current,
          ...requestPicksRef.current
        }
      }) === null
    );
  };
  /**
   * The request the frame or refusal now on screen was published for. A
   * superseded frame is drawn only while that is not the current request:
   * once the current request has had its say (a value put back to one
   * already shown), a frame of the value passed on the way says nothing.
   */
  const shownKey = useRef<string | null>(null);
  // Every change of what would be built previews at once, as a request of
  // its own generation: the solid is on screen the frame after the pick
  // that completes it.
  const generation = useRef(0);
  /** The last frame published as valid; see {@link InPlacePreviewedFrame}. */
  const lastValidFrame = useRef<
    (InPlacePreviewedFrame & { key: string }) | null
  >(null);

  const preview = useRef(
    new LivePreview<ProjectDocument, ProjectDocument['derived']>({
      build: (requested) => {
        const current = requestRef.current;
        const base = optionsRef.current.baseDocument();
        const title =
          specRef.current?.featureName ?? specRef.current?.title ?? 'Preview';
        if (!current && base && editRef.current) {
          const rest = optionsRef.current.editRestDocument?.(
            base,
            editRef.current
          );
          if (!rest) return null;
          // Its own object, so the frame is told apart from the model's.
          const frame = { ...rest };
          restFrames.set(frame, {
            generation: requested,
            base: optionsRef.current.baseVersion
          });
          return frame;
        }
        if (!current || !base) return null;
        const context = optionsRef.current;
        const edit = editRef.current;
        const tool = current.tool;
        const command =
          !edit &&
          (tool === 'revolve' || tool === 'sweep' || tool === 'loft') &&
          !current.profileOperation
            ? context.buildCommand(current, title, edit, {
                slots: requestPicksRef.current.slots,
                context
              })
            : context.buildCommand(current, title, edit);
        command.validate(base);
        const built = command.apply(base);
        builtFrames.set(built, {
          base: optionsRef.current.baseVersion,
          key: JSON.stringify(current),
          generation: requested,
          bodyId: command.resultBodyId,
          built: command,
          request: current,
          values: requestValuesRef.current,
          ...requestPicksRef.current
        });
        return built;
      },
      derive: async (document, signal) => {
        const frame = builtFrames.get(document);
        if (!frame?.built.resolvePreview) {
          return optionsRef.current.derive(document, signal);
        }
        const resolved = await frame.built.resolvePreview(signal);
        frame.built.command = resolved.command;
        frame.resolvedDocument = resolved.document;
        frame.profileOperation = resolved.profileOperation;
        return resolved.derived;
      },
      publish: (result) => {
        const rest = result ? restFrames.get(result.document) : undefined;
        if (rest) {
          // Shown only while it is still what the edit rests on: no request
          // since, and the model it was built from.
          if (
            rest.generation !== generation.current ||
            requestKeyRef.current !== null ||
            rest.base !== optionsRef.current.baseVersion
          ) {
            return;
          }
          shownKey.current = null;
          draw({
            ...result!.document,
            derived: result!.derived
          });
          return;
        }
        const built = result ? builtFrames.get(result.document) : undefined;
        // A frame built on a base the model has since moved past (an undo,
        // a collaborator's edit landing mid-build) is not what Done would
        // commit now: it is not shown, and the frame on the new base is.
        const frame =
          built && built.base === optionsRef.current.baseVersion
            ? built
            : undefined;
        if (built && !frame) return;
        if (result && frame?.resolvedDocument) {
          result = { ...result, document: frame.resolvedDocument };
        }
        const bodyId = frame?.bodyId;
        // Use the same attributed, occurrence-counted rule as other commit
        // gates: advisories describe usable geometry; only failures and
        // refusals block. An edited feature's own failure still blocks even
        // when it was already present in the baseline (a failed replacement
        // can now publish a pass-through body under its result id).
        const base = optionsRef.current.baseDocument();
        const edit = editRef.current;
        // The refusing warning is kept whole, so its typed record goes with
        // the sentence on either path: an edit's own repeated failure is
        // reported without its `Feature "…":` lead, and matching the record
        // back by text would lose it there.
        const attributed =
          result && base
            ? newBlockingFeatureWarnings(base, result.derived)?.[0]
            : undefined;
        const exact =
          attributed?.message ??
          (result && base ? newExactWarnings(base, result.derived)[0] : null);
        const editRefusal =
          !exact && result && base && edit
            ? refusingWarningDetail(
                edit.name,
                result.derived.warnings,
                result.derived.featureWarnings,
                edit.featureId
              )
            : null;
        const fresh = exact ?? editRefusal?.reason ?? null;
        const freshRecord = exact
          ? attributed?.kernelRefusal
          : editRefusal?.kernelRefusal;
        // A datum adds no body: its own check proves it resolved.
        let unresolved: string | null = null;
        if (result && frame?.built.check) {
          try {
            frame.built.check(result.derived);
          } catch (error) {
            unresolved =
              error instanceof Error ? error.message : 'This did not resolve.';
          }
        }
        // An edit of a suppressed feature previews it built (the host's
        // command does so), so its body is looked for like any other.
        const valid = Boolean(
          result &&
          base &&
          (frame?.built.check
            ? unresolved === null
            : bodyId && ownEntry(result.derived.bodyRepresentations, bodyId)) &&
          !fresh
        );
        // A frame of a request since replaced (a value typed over, an axis
        // picked again, a handle dragged on, or a value typed away and back,
        // which is a new request with the old key) is not the verdict on the
        // request now on screen, whose own frame is still building. It sets
        // and clears no refusal, takes nothing down, enables no Done, and is
        // never the frame kept under a refusal: the current request's own
        // frame decides all of those. One that built is still drawn while no
        // refusal is shown, so a handle drag keeps following the hand.
        if (
          frame &&
          (frame.generation !== generation.current ||
            frame.key !== requestKeyRef.current)
        ) {
          if (
            !valid ||
            !result ||
            refusalShown.current ||
            shownKey.current === requestKeyRef.current ||
            ofAnotherTarget(frame)
          )
            return;
          shownKey.current = frame.key;
          supersededDrawn.current = true;
          draw(
            {
              ...result.document,
              derived: result.derived
            },
            frame
          );
          return;
        }
        shownKey.current = result ? (frame?.key ?? null) : null;
        setPreviewValid(valid);
        setPreviewedKey(valid ? (frame?.key ?? null) : null);
        setPreviewedBaseVersion(valid ? (frame?.base ?? null) : null);
        setInferredProfileOperation(
          valid ? frame?.profileOperation : undefined
        );
        lastValidFrame.current =
          valid && result && frame && typeof frame.base === 'number'
            ? {
                key: frame.key,
                built: frame.built,
                document: result.document,
                derived: result.derived,
                baseVersion: frame.base
              }
            : null;
        if (!result) return;
        const shown = { ...result.document, derived: result.derived };
        if (valid && frame) {
          lastBuilt.current = {
            session: sessionRef.current?.id,
            base: frame.base,
            request: frame.request,
            values: frame.values,
            options: frame.options,
            slots: frame.slots,
            preview: shown
          };
        }
        if (valid) {
          supersededDrawn.current = false;
          refusalShown.current = false;
          setRefusal(null);
          setRefusalInputs([]);
          setKeptValues(null);
          const key = (warning: { featureId: string; message: string }) =>
            JSON.stringify([warning.featureId, warning.message]);
          const known = new Set(
            (base?.derived.featureWarnings ?? [])
              .filter((warning) => warning.kind === 'advisory')
              .map(key)
          );
          const notes = (result.derived.featureWarnings ?? []).filter(
            (warning) =>
              warning.kind === 'advisory' &&
              (warning.featureId === edit?.featureId ||
                !known.has(key(warning)))
          );
          setPreviewAdvisory(notes.length ? notes : null);
          draw(shown, frame ?? null);
        } else {
          refusalShown.current = true;
          setPreviewAdvisory(null);
          // The last frame that built is not this request: left on screen
          // under a bare refusal, it reads as the value that was refused, so
          // only a tool that names the changed input keeps it.
          showRefused(
            frame?.request ?? null,
            frame ?? {
              values: requestValuesRef.current,
              ...requestPicksRef.current
            }
          );
          setTypedRefusal(
            fresh && freshRecord
              ? { message: fresh, record: freshRecord }
              : null
          );
          setRefusalLead(
            fresh && attributed && fresh === attributed.message
              ? { message: fresh, featureName: attributed.featureName }
              : null
          );
          const message =
            fresh ??
            unresolved ??
            (result.derived.featureWarnings === undefined
              ? result.derived.warnings.at(-1)
              : null) ??
            'This did not produce a valid body.';
          const shownBy: InPlaceShownRefusal =
            exact && attributed
              ? { featureId: attributed.featureId }
              : fresh !== null ||
                  (unresolved === null &&
                    result.derived.featureWarnings === undefined)
                ? 'unattributed'
                : null;
          const pick =
            frame?.built.refusedPick?.(result.derived, shownBy) ?? null;
          setRefusalPickFor(pick ? { message, pick } : null);
          setRefusal(message);
        }
      },
      onFailure: ({ error }) => {
        // A rest frame that did not build is no refusal of anything picked:
        // the model is shown as it is.
        if (requestKeyRef.current === null) {
          draw(null);
          return;
        }
        // LivePreview reports only the current request's failure.
        shownKey.current = requestKeyRef.current;
        refusalShown.current = true;
        lastValidFrame.current = null;
        setPreviewValid(false);
        setPreviewAdvisory(null);
        showRefused(requestRef.current, {
          values: requestValuesRef.current,
          ...requestPicksRef.current
        });
        setRefusal(
          error instanceof Error ? error.message : 'Unable to preview this.'
        );
      },
      ...GEOMETRY_PREVIEW_SCHEDULING
    })
  ).current;

  const editIdentity = session?.edit ?? null;
  // A refused entry belongs to the edit it was typed in: one re-armed from
  // a changed feature (a Linear pattern made Grid) starts without it.
  useEffect(() => {
    setEntryRefusals([]);
  }, [editIdentity]);
  const instant = spec?.instant === true;
  // A frame that says nothing about the new request (a Split's other body,
  // a Fillet's edges or a Hole's face on another) comes down with the
  // request, in the same paint: a layout effect, so no frame shows the new
  // pick over the old body's halves or fillet, and the viewer installs the
  // take-down in that commit too. As a passive effect it ran a paint late,
  // and the viewer's own install one more: the preview check of #2242
  // caught the halves under "Checking…" in that gap. A frame kept under a
  // refusal ("Offset", "R") comes down with its refusal and kept values; one
  // that built, with its advisory (U01): left up while the other body is
  // checked, the viewer still drew it for a paint under that body's own
  // refusal. It runs before the build below is asked for, so no reply for
  // the new request can land ahead of it. A late frame of the old target is
  // not drawn in its place either (`ofAnotherTarget`, which reads the
  // frame, not the refusal shown).
  useLayoutEffect(() => {
    if (!requestKey) return;
    const kept = lastBuilt.current;
    const drawn = drawnFrame.current;
    // The frame on screen may be a superseded one, which is never
    // `lastBuilt` (review of #2280): either of another target retargets.
    if (
      !(kept && ofAnotherTarget(kept)) &&
      !(drawn && ofAnotherTarget(drawn))
    ) {
      return;
    }
    lastBuilt.current = null;
    supersededDrawn.current = false;
    shownKey.current = null;
    setRefusal(null);
    setTypedRefusal(null);
    setRefusalLead(null);
    setRefusalInputs([]);
    setKeptValues(null);
    setPreviewAdvisory(null);
    draw(null);
    // Only a new request can retarget; the refs say the rest.
  }, [requestKey]);
  useEffect(() => {
    if (!requestKey || instant) {
      // Nothing to build (a pick taken back out): no frame, and no refusal
      // left over from the request that was.
      preview.clear();
      setPreviewValid(false);
      setRefusal(null);
      setRefusalInputs([]);
      setKeptValues(null);
      // The frame comes down, so none is left to keep under a later refusal.
      lastBuilt.current = null;
      shownKey.current = null;
      draw(null);
      // U11: an edit whose picks build nothing shows what it rests on.
      if (!instant && editIdentity && optionsRef.current.editRestDocument) {
        generation.current += 1;
        preview.request(generation.current);
      }
      return;
    }
    // A new request is not shown yet: Done waits for its own frame, never
    // the previous request's (which a profile or axis change replaces).
    setPreviewValid(false);
    generation.current += 1;
    preview.request(generation.current);
    // A re-armed edit is a new request even when it builds the same thing
    // (two like Scales of one body): its own frame, so Done is not held.
  }, [requestKey, instant, options.baseVersion, preview, editIdentity]);

  /**
   * The model state (version, and whether its geometry settled) the live
   * reseed last read. A change made while a Done was validating is not read
   * then (the session holds still), so it is read once that Done settles:
   * refused, the edit stays open on the model as it is now (a target body
   * lost meanwhile blocks it), not as it was when Done was pressed.
   */
  const modelKey = `${options.baseVersion}|${options.geometrySettled}`;
  const reseededFor = useRef<string | null>(null);
  const endCheckedFor = useRef<string | null>(null);

  // A typed expression is stored as typed and evaluated against the model:
  // when the model changes under the command (an undo, a collaborator's
  // parameter edit), its number is read again, so the chip and the handle
  // stand where the preview builds.
  useEffect(() => {
    if (committingRef.current || reseededFor.current === modelKey) return;
    reseededFor.current = modelKey;
    setSession((current) => {
      if (!current) return current;
      // A Done still validating commits the request it took: the session
      // holds still until it settles, so what lands is what was shown.
      if (committingRef.current) return current;
      let changed = false;
      // An edited feature's own plane, stored as written, likewise: the
      // numbers a slide starts from are its fields read again.
      const plane = current.slots.plane;
      let slots = current.slots;
      // M11 (v170): a Split's held tools, followed like any slot below.
      let splitTools = current.splitTools;
      if (plane?.kind === 'saved') {
        // Its fields as the feature stores them now: a collaborator may
        // have retyped the plane itself.
        const stored = savedDataRef.current;
        const storedPlane =
          stored &&
          (stored.featureKind === 'mirror' || stored.featureKind === 'split') &&
          'origin' in stored.plane
            ? stored.plane
            : null;
        const text = (vector: ParametricVector3) => ({
          x: String(vector.x),
          y: String(vector.y),
          z: String(vector.z)
        });
        const fields = storedPlane
          ? {
              origin: text(storedPlane.origin),
              normal: text(storedPlane.normal)
            }
          : plane.fields;
        const read = (text: { x: string; y: string; z: string }) => {
          const [x, y, z] = [text.x, text.y, text.z].map(
            (part) => optionsRef.current.evaluate?.(part) ?? null
          );
          return x == null || y == null || z == null ? null : { x, y, z };
        };
        const origin = read(fields.origin);
        const normal = read(fields.normal);
        if (
          origin &&
          normal &&
          JSON.stringify([origin, normal, fields]) !==
            JSON.stringify([plane.origin, plane.normal, plane.fields])
        ) {
          slots = { ...slots, plane: { ...plane, origin, normal, fields } };
          changed = true;
        }
      }
      const values = { ...current.values };
      let raws = current.raws;
      let tool = current.tool;
      let chosen = current.options;
      let touched = current.touched;
      let reshapedLater = current.reshapedLater;
      let targetMissing = current.targetMissing;
      let missingOperands = current.missingOperands;
      let operandsNotice = current.operandsNotice;
      // A stored value or option the user has not changed since it was
      // seeded takes the feature's as it is now. One the user changed keeps
      // its old baseline, so it stays theirs even if the feature later comes
      // to match it.
      const baseline = seededRef.current;
      const reseeded =
        current.edit && baseline
          ? optionsRef.current.reseed?.(current.edit)
          : null;
      // A feature now made by another command (a linear pattern turned
      // circular, a scale turned into a turn) is edited by that command:
      // the edit re-arms from it. A Boolean's operations are one command's
      // choices, followed below like any option.
      if (
        reseeded &&
        reseeded.tool !== current.tool &&
        !committingRef.current &&
        !(IN_PLACE_TOOL_SPECS[current.tool].options ?? []).some(
          (option) =>
            option.switchesTool &&
            option.choices.some((choice) => choice.value === reseeded.tool)
        )
      ) {
        seededRef.current = {
          values: reseeded.seed.values,
          raws: reseeded.seed.raws,
          options: reseeded.seed.options,
          slots: reseeded.seed.slots
        };
        // A start of its own, as a new command's is.
        sessionCount.current += 1;
        return sessionFromSeed(
          reseeded.tool,
          reseeded.seed,
          sessionCount.current
        );
      }
      const live = reseeded?.seed ?? null;
      if (live && baseline) {
        const nextBaseline = {
          values: { ...baseline.values },
          raws: { ...baseline.raws },
          options: { ...baseline.options },
          slots: baseline.slots
        };
        const ids = new Set([
          ...Object.keys(live.values),
          ...Object.keys(live.raws),
          ...Object.keys(baseline.values),
          ...Object.keys(baseline.raws)
        ]);
        const nextRaws = { ...raws };
        const take = <T>(
          target: Record<string, T>,
          id: string,
          value: T | undefined
        ) => {
          if (value === undefined) delete target[id];
          else target[id] = value;
        };
        for (const id of ids) {
          // A written value is the user's own until its text changes; its
          // number moves with the model.
          const untouched =
            baseline.raws[id] !== undefined
              ? raws[id] === baseline.raws[id]
              : raws[id] === undefined && values[id] === baseline.values[id];
          if (!untouched) continue;
          // Whether the feature stores it at all follows the feature too: a
          // size it now stores is no default to replace, and one it dropped
          // is left absent again.
          const stored = live.touched.includes(id);
          if (stored !== touched.includes(id)) {
            touched = stored
              ? [...touched, id]
              : touched.filter((other) => other !== id);
            changed = true;
          }
          take(nextBaseline.values, id, live.values[id]);
          take(nextBaseline.raws, id, live.raws[id]);
          if (live.values[id] === values[id] && live.raws[id] === raws[id]) {
            continue;
          }
          take(values, id, live.values[id]);
          take(nextRaws, id, live.raws[id]);
          changed = true;
        }
        raws = nextRaws;
        const optionSpecs = IN_PLACE_TOOL_SPECS[current.tool].options ?? [];
        for (const [id, value] of Object.entries(live.options)) {
          if (chosen[id] !== baseline.options[id]) continue;
          nextBaseline.options[id] = value;
          if (chosen[id] === value) continue;
          chosen = { ...chosen, [id]: value };
          // A Boolean's operation is its tool.
          const optionSpec = optionSpecs.find((spec) => spec.id === id);
          if (optionSpec?.switchesTool && value in IN_PLACE_TOOL_SPECS) {
            tool = value as InPlaceToolId;
          }
          changed = true;
        }
        // So do its picks: an untouched slot takes what the feature
        // references now (an undo may have re-pointed its path or bodies).
        // A point a click placed (a draft's clicked hinge) is the user's own,
        // though a point is otherwise only where a face stands: the faces
        // still follow the feature, and the point stays on its face while
        // that face is still drafted (gone, the hinge asks for a click).
        const placing = IN_PLACE_TOOL_SPECS[current.tool].clickPlacesPoint;
        const placed =
          placing !== undefined && chosen[placing.optionId] === placing.value
            ? slots.faces.find((face) => face.point !== undefined)
            : undefined;
        const sameFace = (a: FacePick, b: FacePick) =>
          a.bodyId === b.bodyId &&
          (a.reference !== undefined && b.reference !== undefined
            ? slotIdentity(a.reference) === slotIdentity(b.reference)
            : a.hash === b.hash);
        const takeSlot = <K extends (typeof SLOT_KEYS)[number]>(key: K) => {
          const now = slotIdentity(slots[key]);
          if (now !== slotIdentity(baseline.slots[key])) return;
          nextBaseline.slots = {
            ...nextBaseline.slots,
            [key]: live.slots[key]
          };
          if (slotIdentity(live.slots[key]) === now) return;
          let next = live.slots[key];
          if (key === 'faces') {
            // A face the user clicked stays a click, bound by its hash, as
            // the reseed hands it the feature's pick (#2131, #2117).
            const point = placed?.point;
            next = live.slots.faces.map((face) => {
              const hinge =
                placed && point && sameFace(face, placed) ? { point } : {};
              // Matched by its hash as well: a saved reference the reseed
              // brings may name the face otherwise than the click did, and
              // marking one face too many only binds it as main does.
              const clicked = slots.faces.some(
                (pick) =>
                  pick.clicked &&
                  (sameFace(face, pick) ||
                    (pick.bodyId === face.bodyId && pick.hash === face.hash))
              )
                ? { clicked: true as const }
                : {};
              return { ...face, ...hinge, ...clicked };
            }) as typeof next;
          }
          slots = { ...slots, [key]: next };
          changed = true;
        };
        for (const key of SLOT_KEYS) takeSlot(key);
        // M11 (v170): so do a Split's held tools, while the user has not
        // changed them: a collaborator's tool replaced since is not written
        // back over by an edit that never touched it.
        // Compared whole: a held tool's `fields` are its plane, which
        // `slotIdentity` would drop as placement.
        const heldIdentity = (held: readonly SplitToolHold[] | undefined) =>
          JSON.stringify(held ?? []);
        const heldNow = heldIdentity(splitTools);
        if (heldNow === heldIdentity(baseline.slots.splitTools)) {
          const liveHeld = live.slots.splitTools ?? [];
          nextBaseline.slots = { ...nextBaseline.slots, splitTools: liveHeld };
          if (heldIdentity(liveHeld) !== heldNow) {
            splitTools = liveHeld.length ? [...liveHeld] : undefined;
            changed = true;
          }
        }
        // #2346: so does a datum point's source point while the user has
        // not picked another, and where it stands now (an undo may have
        // moved it). Compared whole, its place included.
        const refsIdentity = (refs: readonly RefPick[] | undefined) =>
          JSON.stringify(refs ?? []);
        if (
          refsIdentity(slots.refs) === refsIdentity(baseline.slots.refs) &&
          refsIdentity(live.slots.refs) !== refsIdentity(slots.refs)
        ) {
          const liveRefs = live.slots.refs ?? [];
          nextBaseline.slots = { ...nextBaseline.slots, refs: liveRefs };
          slots = { ...slots, refs: [...liveRefs] };
          changed = true;
        }
        // Whether a later edit reshapes the body is the feature's now too.
        const reshaped = live.reshapedLater === true;
        if (
          reshaped !==
          (current.reshapedLater ?? current.edit?.reshapedLater === true)
        ) {
          reshapedLater = reshaped;
          changed = true;
        }
        // So does whether its target body is built: restored while the edit
        // is open, the edit unblocks (its picks were taken above), and lost,
        // it blocks, without reopening either way.
        const missingNow = live.targetMissing ?? null;
        if (
          (missingNow?.code ?? null) !==
          (sessionTargetMissing(current)?.code ?? null)
        ) {
          targetMissing = missingNow;
          changed = true;
        }
        // And which of a boolean's operands are missing, named again when
        // the set changes (found once the model settles, or another lost).
        const operandsNow = live.missingOperands ?? null;
        const operandsBefore =
          current.missingOperands !== undefined
            ? current.missingOperands
            : (current.edit?.missingOperands ?? null);
        if ((operandsNow ?? []).join() !== (operandsBefore ?? []).join()) {
          missingOperands = operandsNow;
          operandsNotice = operandsNow ? live.notice : null;
          changed = true;
        }
        seededRef.current = nextBaseline;
      }
      for (const [valueId, raw] of Object.entries(raws)) {
        const number = optionsRef.current.evaluate?.(raw);
        if (
          number !== null &&
          number !== undefined &&
          Number.isFinite(number) &&
          number !== values[valueId]
        ) {
          values[valueId] = number;
          changed = true;
        }
      }
      if (!changed) return current;
      const next: Session = {
        ...current,
        tool,
        options: chosen,
        slots,
        values,
        raws,
        touched,
        ...(reshapedLater !== undefined ? { reshapedLater } : {}),
        ...(targetMissing !== undefined ? { targetMissing } : {}),
        ...(missingOperands !== undefined ? { missingOperands } : {}),
        ...(operandsNotice !== undefined ? { operandsNotice } : {})
      };
      if (splitTools?.length) next.splitTools = splitTools;
      else delete next.splitTools;
      return next;
    });
  }, [modelKey, committing]);

  // A boolean's missing operands found by a reseed are named on the status
  // line, as the notice the edit opened with would have named them; a
  // smaller set is named in its place, and none takes the notice off the
  // line (only while the line still shows it), so it never says a body is
  // missing once it is built again.
  const namedNotice = !session
    ? null
    : session.operandsNotice !== undefined
      ? session.operandsNotice
      : session.edit?.missingOperands
        ? session.edit.notice
        : null;
  const namedSession = session?.id ?? null;
  const namedShown = useRef<{ session: number | null; notice: string | null }>({
    session: null,
    notice: null
  });
  useEffect(() => {
    const before = namedShown.current;
    namedShown.current = { session: namedSession, notice: namedNotice };
    // A new edit starts from its own notice, which its host put up.
    if (before.session !== namedSession) return;
    if (before.notice === namedNotice) return;
    if (namedNotice) optionsRef.current.onStatus(namedNotice);
    else if (before.notice) optionsRef.current.retireStatus?.(before.notice);
  }, [namedSession, namedNotice]);

  const end = useCallback(() => {
    commitToken.current += 1;
    lastValidFrame.current = null;
    lastBuilt.current = null;
    shownKey.current = null;
    preview.clear();
    setSession(null);
    setCommitting(false);
    setRefusal(null);
    setRefusalInputs([]);
    setKeptValues(null);
    setEntryRefusals([]);
    setPreviewValid(false);
    draw(null);
  }, [preview, setCommitting]);

  // An edit of a feature no in-place command edits any more (an undo made
  // its Scale a Move) ends: its old request would be written back over it.
  // Read, like the reseed, once a Done that held it settles.
  useEffect(() => {
    if (committingRef.current || endCheckedFor.current === modelKey) return;
    endCheckedFor.current = modelKey;
    const armed = sessionRef.current?.edit;
    if (!armed || !optionsRef.current.reseed) return;
    if (optionsRef.current.reseed(armed) !== null) return;
    end();
    optionsRef.current.onStatus(
      `${armed.name}: it is no longer edited here · its edit closed.`
    );
  }, [modelKey, committing, end]);

  const sessionCount = useRef(0);
  const start = useCallback(
    (
      tool: InPlaceToolId,
      initial: ProfilePick[] = [],
      initialFaces: FacePick[] = [],
      initialBodies: BodyPick[] = [],
      extra: { refs?: RefPick[]; image?: ImageSlot; edges?: EdgePick[] } = {}
    ) => {
      const toolSpec = IN_PLACE_TOOL_SPECS[tool];
      commitToken.current += 1;
      preview.clear();
      draw(null);
      setRefusal(null);
      setEntryRefusals([]);
      setCommitting(false);
      setPreviewValid(false);
      sessionCount.current += 1;
      setSession({
        id: sessionCount.current,
        tool,
        edit: null,
        slots: {
          profiles:
            toolSpec.profileMode === 'none'
              ? []
              : toolSpec.profileMode === 'one'
                ? initial.slice(0, 1)
                : initial,
          axisId: null,
          axisLine: null,
          path: [],
          guide: [],
          faces: toolSpec.faceMode
            ? toolSpec.faceMode === 'one'
              ? initialFaces.slice(0, 1)
              : toolSpec.faceMode === 'pair'
                ? // A selected face is the one to move, if it may be.
                  initialFaces
                    .slice(0, 1)
                    .filter(
                      (face) =>
                        !toolSpec.refuseFace?.(
                          EMPTY_SLOTS,
                          face,
                          ctxRef.current
                        )
                    )
                : initialFaces
            : [],
          bodies: toolSpec.bodyMode
            ? toolSpec.bodyMode === 'one'
              ? initialBodies.slice(0, 1)
              : initialBodies
            : [],
          plane: null,
          edges: toolSpec.edgeMode ? sameBodyEdges(extra.edges ?? []) : [],
          placement: null,
          refs: toolSpec.takeRef
            ? (extra.refs ?? []).reduce<RefPick[]>(
                (refs, ref) => toolSpec.takeRef!(refs, ref),
                []
              )
            : [],
          image: extra.image ?? null
        },
        options: Object.fromEntries(
          (toolSpec.options ?? []).map((option) => [option.id, option.initial])
        ),
        values: Object.fromEntries(
          toolSpec.values.map((value) => [value.id, value.initial])
        ),
        raws: {},
        touched: []
      });
    },
    [preview, setCommitting]
  );

  const edit = useCallback(
    (tool: InPlaceToolId, seed: InPlaceEditSeed) => {
      seededRef.current = {
        values: seed.values,
        raws: seed.raws,
        options: seed.options,
        slots: seed.slots
      };
      commitToken.current += 1;
      preview.clear();
      draw(null);
      setRefusal(null);
      setEntryRefusals([]);
      setCommitting(false);
      setPreviewValid(false);
      sessionCount.current += 1;
      setSession(sessionFromSeed(tool, seed, sessionCount.current));
    },
    [preview, setCommitting]
  );

  const pickProfile = useCallback((pick: ProfilePick) => {
    if (committingRef.current) return;
    // An edit whose target body is not built takes no pick of any kind.
    if (sessionTargetMissing(sessionRef.current)) return;
    setSession((current) => {
      if (!current) return current;
      const toolSpec = IN_PLACE_TOOL_SPECS[current.tool];
      if (toolSpec.profileMode === 'none') return current;
      const existing = current.slots.profiles;
      if (toolSpec.profileMode === 'many') {
        // Sections run in click order; clicking a picked one takes it out.
        const without = existing.filter((other) => !sameProfile(other, pick));
        const profilesNext =
          without.length < existing.length ? without : [...existing, pick];
        return {
          ...current,
          slots: { ...current.slots, profiles: profilesNext }
        };
      }
      // Another region of the same sketch keeps the axis: it is still in
      // that plane. A new sketch has its own axes, so that slot empties.
      const sameSketch = existing[0]?.sketchId === pick.sketchId;
      return {
        ...current,
        slots: {
          ...current.slots,
          profiles: [pick],
          axisId: sameSketch ? current.slots.axisId : null,
          axisLine: sameSketch ? current.slots.axisLine : null
        }
      };
    });
  }, []);

  const setProfiles = useCallback(
    (profiles: readonly ProfilePick[], from?: readonly ProfilePick[]) => {
      setSession((current) =>
        current && (!from || current.slots.profiles === from)
          ? {
              ...current,
              slots: { ...current.slots, profiles: [...profiles] }
            }
          : current
      );
    },
    []
  );

  const setPicks = useCallback(
    (
      picks: {
        path?: readonly CurvePick[];
        guide?: readonly CurvePick[];
        faces?: readonly FacePick[];
        bodies?: readonly BodyPick[];
        edges?: readonly EdgePick[];
      },
      from?: Pick<InPlaceSlots, 'path' | 'guide' | 'faces' | 'bodies' | 'edges'>
    ) => {
      setSession((current) => {
        if (!current) return current;
        // A slot the live reseed replaced since the re-check read it keeps
        // the newer picks; the next re-check reads those.
        const take = <
          K extends 'path' | 'guide' | 'faces' | 'bodies' | 'edges'
        >(
          key: K
        ) =>
          picks[key] !== undefined &&
          (!from || current.slots[key] === from[key]);
        const next = {
          ...current,
          slots: {
            ...current.slots,
            ...(take('path') ? { path: [...picks.path!] } : {}),
            ...(take('guide') ? { guide: [...picks.guide!] } : {}),
            ...(take('faces') ? { faces: [...picks.faces!] } : {}),
            ...(take('bodies') ? { bodies: [...picks.bodies!] } : {})
          }
        };
        // Edge-bound values follow their corners through a live refresh as
        // through a pick (review).
        return take('edges') ? withEdges(next, [...picks.edges!]) : next;
      });
    },
    []
  );

  /** A picked direction as the options and values its tool sets from it. */
  const takeDirection = useCallback((direction: Vector3) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built takes no pick of any kind.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const taken = current
      ? IN_PLACE_TOOL_SPECS[current.tool].takeDirection?.(direction)
      : undefined;
    if (!current || !taken) return false;
    setSession((latest) => {
      if (!latest || latest.tool !== current.tool) return latest;
      const ids = Object.keys(taken.values);
      return {
        ...latest,
        options: { ...latest.options, ...taken.options },
        values: { ...latest.values, ...taken.values },
        // Set as picked, they replace any expression typed for them.
        raws: Object.fromEntries(
          Object.entries(latest.raws).filter(([id]) => !ids.includes(id))
        ),
        touched: [...latest.touched.filter((id) => !ids.includes(id)), ...ids]
      };
    });
    return true;
  }, []);

  const pickAxis = useCallback(
    (axisId: string) => {
      if (committingRef.current) return;
      // An edit whose target body is not built takes no pick of any kind.
      if (sessionTargetMissing(sessionRef.current)) return;
      // A command taking a direction reads a listed line as one.
      const line = axisCandidatesRef.current.find(
        (candidate) => candidate.id === axisId
      );
      if (line && takeDirection(line.direction)) return;
      setSession((current) =>
        current ? { ...current, slots: { ...current.slots, axisId } } : current
      );
    },
    [takeDirection]
  );

  const pickAxisLine = useCallback(
    (line: RevolveAxisCandidate) => {
      if (committingRef.current) return false;
      // An edit whose target body is not built takes no pick of any kind.
      if (sessionTargetMissing(sessionRef.current)) return false;
      const current = sessionRef.current;
      const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
      if (!current || !toolSpec) return false;
      if (toolSpec.takeDirection) return takeDirection(line.direction);
      if (!toolSpec.axisPicks) return false;
      const reason = toolSpec.refuseAxis?.(
        slotsRef.current,
        line,
        ctxRef.current
      );
      if (reason) {
        optionsRef.current.onStatus(reason);
        return true;
      }
      setSession((latest) => {
        if (!latest || latest.tool !== current.tool) return latest;
        const again = latest.slots.axisId === line.id;
        return {
          ...latest,
          slots: {
            ...latest.slots,
            axisLine: again ? null : line,
            axisId: again ? null : line.id
          }
        };
      });
      return true;
    },
    [takeDirection]
  );

  const pickCurve = useCallback((curve: CurvePick, additive = true) => {
    if (committingRef.current) return;
    // An edit whose target body is not built takes no pick of any kind.
    if (sessionTargetMissing(sessionRef.current)) return;
    setSession((current) => {
      if (!current) return current;
      // While Options say so, clicks build a sweep's guide rail instead
      // (a sampled sweep's, or an exact one's straight rail, M04).
      const slot = current.options.curves === 'guide' ? 'guide' : 'path';
      const path = current.slots[slot];
      const picked = path.some(
        (other) =>
          other.sketchId === curve.sketchId && other.entityId === curve.entityId
      );
      // A path lives in one sketch: a curve from another starts it over
      // (bend lines may come from any sketch on the blank's plane).
      const sameSketch =
        path[0]?.sketchId === curve.sketchId ||
        IN_PLACE_TOOL_SPECS[current.tool].pathAcrossSketches === true;
      const next = picked
        ? path.filter(
            (other) =>
              other.entityId !== curve.entityId ||
              other.sketchId !== curve.sketchId
          )
        : additive && sameSketch
          ? [...path, curve]
          : [curve];
      return { ...current, slots: { ...current.slots, [slot]: next } };
    });
  }, []);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const pickFace = useCallback((face: FacePick) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built has nothing to pick on it.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    const faceMode = inPlaceFaceMode(toolSpec, current?.options);
    if (!current || !toolSpec || !faceMode) return false;
    if (!faceFilterAccepts(toolSpec.faceFilter, face)) {
      return false;
    }
    const reason = toolSpec.refuseFace?.(
      slotsRef.current,
      face,
      ctxRef.current
    );
    if (reason) {
      optionsRef.current.onStatus(reason);
      return true;
    }
    // M02: a feature pattern's faces stand for the features that made them,
    // so another face of a picked feature is that feature clicked again.
    const same = (other: FacePick) =>
      face.feature && other.feature
        ? other.feature.featureId === face.feature.featureId
        : other.hash === face.hash;
    // Whatever a click puts in the slot is a click, bound by its hash, even
    // once a reseed hands it a saved reference (#2131, #2117).
    const asClick: FacePick = { ...face, clicked: true };
    setSession((latest) => {
      if (!latest) return latest;
      const faces = latest.slots.faces;
      const sameBody = faces[0]?.bodyId === face.bodyId;
      let next: FacePick[];
      if (faceMode === 'one') {
        // One face: a click replaces it, or (on the same face) moves where
        // it was clicked, which is how a hole is repositioned.
        next = [asClick];
      } else if (faceMode === 'pair') {
        // Two faces in order: the moving face clicked again takes both back
        // (the target was chosen for it), the target clicked again only
        // itself, and another face is the target, replacing one picked.
        const [moving, target] = faces;
        const clicked = (other: FacePick) =>
          other.bodyId === face.bodyId && other.hash === face.hash;
        next = !moving
          ? [asClick]
          : clicked(moving)
            ? []
            : target && clicked(target)
              ? [moving]
              : [moving, asClick];
      } else {
        const picked = faces.some(same);
        const placing =
          toolSpec.clickPlacesPoint !== undefined &&
          latest.options[toolSpec.clickPlacesPoint.optionId] ===
            toolSpec.clickPlacesPoint.value;
        if (placing && sameBody) {
          // The click places the point: a picked face keeps its place and
          // takes it, another joins with it, and no other face keeps one.
          const unplaced = faces.map((other) => {
            const { point: _point, ...rest } = other;
            return rest;
          });
          next = picked
            ? unplaced.map((other) =>
                other.hash === face.hash
                  ? clickOnPickedFace(other, face)
                  : other
              )
            : [...unplaced, asClick];
        } else {
          // Faces of one body: a face of another starts the set over, and
          // a picked face clicked again comes back out.
          next = !sameBody
            ? [asClick]
            : picked
              ? faces.filter((other) => !same(other))
              : [...faces, asClick];
        }
      }
      return { ...latest, slots: { ...latest.slots, faces: next } };
    });
    return true;
  }, []);

  const addFaces = useCallback((faces: readonly FacePick[]) => {
    if (committingRef.current) return null;
    if (sessionTargetMissing(sessionRef.current)) return null;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    // A sweep's faces name no feature, so a feature pattern takes none.
    if (!current || !toolSpec?.faceMode || toolSpec.faceMode !== 'many')
      return null;
    const accepted = faces.filter((face) =>
      faceFilterAccepts(toolSpec.faceFilter, face)
    );
    const next = mergeSweptFaces(
      current.slots.faces,
      accepted.map((face) => ({ ...face, clicked: true as const }))
    );
    const merged = { ...current, slots: { ...current.slots, faces: next } };
    sessionRef.current = merged;
    setSession(merged);
    return next.length;
  }, []);

  const pickBody = useCallback((body: BodyPick) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built has nothing to pick on it.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    const bodyMode = inPlaceBodyMode(
      toolSpec,
      current?.options,
      editRef.current !== null
    );
    if (!current || !bodyMode) return false;
    setSession((latest) => {
      if (!latest) return latest;
      const bodies = latest.slots.bodies;
      const picked = bodies.some((other) => other.bodyId === body.bodyId);
      const next =
        bodyMode === 'one'
          ? [body]
          : picked
            ? bodies.filter((other) => other.bodyId !== body.bodyId)
            : [...bodies, body];
      // A new body has its own axis to turn about.
      const sameFirst = next[0]?.bodyId === bodies[0]?.bodyId;
      return {
        ...latest,
        slots: {
          ...latest.slots,
          bodies: next,
          axisId: sameFirst ? latest.slots.axisId : null,
          axisLine: sameFirst ? latest.slots.axisLine : null
        }
      };
    });
    return true;
  }, []);

  const swapBodies = useCallback(() => {
    if (committingRef.current) return;
    setSession((latest) => {
      const [base, tool, ...rest] = latest?.slots.bodies ?? [];
      return latest && base && tool
        ? {
            ...latest,
            slots: { ...latest.slots, bodies: [tool, base, ...rest] }
          }
        : latest;
    });
  }, []);

  const pickEdge = useCallback((edge: EdgePick) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built has nothing to pick on it.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    if (!current || !toolSpec?.edgeMode) return false;
    setSession((latest) => {
      if (!latest) return latest;
      const edges = latest.slots.edges;
      const sameBody = edges[0]?.bodyId === edge.bodyId;
      const picked = edges.some((other) => other.hash === edge.hash);
      // Edges of one body, in pick order: an edge of another starts the set
      // over, and a picked one clicked again comes back out.
      const next = !sameBody
        ? [edge]
        : picked
          ? edges.filter((other) => other.hash !== edge.hash)
          : [...edges, edge];
      return withEdges(latest, next);
    });
    return true;
  }, []);

  const setEdges = useCallback((edges: readonly EdgePick[]) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built has nothing to pick on it.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    if (!current || !toolSpec?.edgeMode) return false;
    setSession((latest) =>
      latest ? withEdges(latest, sameBodyEdges(edges)) : latest
    );
    return true;
  }, []);

  const holdSplitTool = useCallback(() => {
    if (committingRef.current) return false;
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    if (!current || current.tool !== 'split') return false;
    const values: Record<string, ParamValue> = { ...numbersFor(current) };
    for (const [id, raw] of Object.entries(current.raws)) values[id] = raw;
    const hold = heldSplitTool(
      slotsOf(current),
      values,
      { ...current.options },
      numbersFor(current)
    );
    if (!hold || (current.splitTools?.length ?? 0) + 2 > MAX_SPLIT_TOOLS) {
      return false;
    }
    setSession((latest) => {
      if (!latest || latest.id !== current.id) return latest;
      // The next plane is picked afresh: no plane, no slide, no typed one.
      const next = withPlane(latest, null);
      delete next.planeEdges;
      const typedIds = new Set(
        ['planeO', 'planeN'].flatMap((prefix) =>
          ['X', 'Y', 'Z'].map((axis) => `${prefix}${axis}`)
        )
      );
      return {
        ...next,
        splitTools: [...(latest.splitTools ?? []), hold],
        options: { ...next.options, planeMode: 'picked' },
        values: Object.fromEntries(
          Object.entries(next.values).filter(([id]) => !typedIds.has(id))
        ),
        raws: Object.fromEntries(
          Object.entries(next.raws).filter(([id]) => !typedIds.has(id))
        ),
        touched: next.touched.filter((id) => !typedIds.has(id))
      };
    });
    return true;
  }, []);

  const removeSplitTool = useCallback((index: number) => {
    if (committingRef.current) return false;
    const current = sessionRef.current;
    if (!current?.splitTools || !current.splitTools[index]) return false;
    setSession((latest) => {
      if (!latest?.splitTools || latest.id !== current.id) return latest;
      const splitTools = latest.splitTools.filter((_, at) => at !== index);
      const next = { ...latest };
      if (splitTools.length) next.splitTools = splitTools;
      else delete next.splitTools;
      return next;
    });
    return true;
  }, []);

  const pickPlane = useCallback((plane: PlanePick) => {
    if (committingRef.current) return false;
    // An edit whose target body is not built takes no pick of any kind.
    if (sessionTargetMissing(sessionRef.current)) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    if (!current || !toolSpec?.wantsPlane) return false;
    setSession((latest) => {
      if (!latest) return latest;
      // Any other plane picked lets go of edges held for one.
      const next = withPlane(latest, plane);
      delete next.planeEdges;
      return next;
    });
    return true;
  }, []);

  const pickPlaneEdge = useCallback(
    (edge: PlaneEdgePick | { refused: 'curved-edge' }) => {
      if (committingRef.current) return false;
      // An edit whose target body is not built takes no pick of any kind.
      if (sessionTargetMissing(sessionRef.current)) return false;
      const current = sessionRef.current;
      const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
      if (
        !current ||
        !toolSpec?.planeFromEdges ||
        current.slots.bodies.length === 0 ||
        current.options.planeMode === 'typed'
      ) {
        return false;
      }
      setSession((latest) => {
        if (!latest) return latest;
        const next = nextPlaneEdges(latest.planeEdges, edge);
        const held = { ...latest, planeEdges: next.state };
        if (next.plane === 'keep') return held;
        return withPlane(
          held,
          next.plane ? { kind: 'face', ...next.plane } : null
        );
      });
      return true;
    },
    []
  );

  const placeFootprint = useCallback(
    (placement: PlacementPick, placed: Record<string, number>) => {
      const current = sessionRef.current;
      const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
      if (!current || !toolSpec?.footprint) return false;
      // A drawn value replaces a refused typed one, and its refusal with it.
      clearEntryRefusals((valueId) => valueId in placed);
      setSession((latest) => {
        if (!latest) return latest;
        const specs = IN_PLACE_TOOL_SPECS[latest.tool].values;
        const values = { ...latest.values };
        const raws = { ...latest.raws };
        const touched = [...latest.touched];
        for (const [id, value] of Object.entries(placed)) {
          const valueSpec = specs.find((candidate) => candidate.id === id);
          if (!valueSpec) continue;
          // A drawn size replaces a typed one: the drag is the newer word.
          values[id] = clampValue(valueSpec, value);
          delete raws[id];
          if (!touched.includes(id)) touched.push(id);
        }
        return {
          ...latest,
          slots: { ...latest.slots, placement },
          values,
          raws,
          touched
        };
      });
      return true;
    },
    [clearEntryRefusals]
  );

  const pickRef = useCallback((ref: RefPick) => {
    if (committingRef.current) return false;
    const current = sessionRef.current;
    const toolSpec = current ? IN_PLACE_TOOL_SPECS[current.tool] : null;
    if (
      !current ||
      !toolSpec?.takeRef ||
      !inPlaceRefKinds(toolSpec, current.options)?.includes(ref.kind)
    )
      return false;
    setSession((latest) =>
      latest
        ? {
            ...latest,
            slots: {
              ...latest.slots,
              refs: toolSpec.takeRef!(latest.slots.refs, ref)
            }
          }
        : latest
    );
    return true;
  }, []);

  const placeImage = useCallback(
    (placement: ImagePlacement) => {
      if (committingRef.current) return false;
      const current = sessionRef.current;
      if (!current?.slots.image) return false;
      // A plane that has not resolved has nowhere to put the picture.
      if (placement.plane && !ctx.imagePlaneBasis?.(placement.plane)) {
        setRefusal(
          'This plane has not resolved, so the picture cannot lie on it. Pick another.'
        );
        return true;
      }
      setRefusal(null);
      // New picks are measured afresh: a distance refused for the old
      // pair no longer stands.
      const linked = IN_PLACE_TOOL_SPECS[current.tool].linked ?? {};
      clearEntryRefusals((valueId) => valueId in linked);
      setSession((latest) => {
        const image = latest?.slots.image;
        if (!latest || !image) return latest;
        const next = placedImage(image, placement, latest.options.clicks, ctx, {
          ...numbersFor(latest)
        });
        // A plane picked (even the same one) means clicks place again.
        const options =
          placement.plane && latest.options.clicks === 'plane'
            ? { ...latest.options, clicks: 'place' }
            : latest.options;
        if (next === image && options === latest.options) return latest;
        const replaned = next.plane !== image.plane;
        return {
          ...latest,
          options,
          slots: { ...latest.slots, image: next },
          ...(replaned
            ? {
                // A new plane starts unslid.
                values: { ...latest.values, offset: 0 },
                raws: Object.fromEntries(
                  Object.entries(latest.raws).filter(([id]) => id !== 'offset')
                ),
                touched: latest.touched.filter((id) => id !== 'offset')
              }
            : {})
        };
      });
      return true;
    },
    [ctx, clearEntryRefusals]
  );

  const setOptionShown = useCallback(
    (
      optionId: string,
      value: string,
      /** What the model decided as the clicked panel was drawn. */
      shown?: { sessionId: number; decided: Record<string, string> | null }
    ) => {
      if (committingRef.current) return;
      setSession((current) => {
        if (!current) return current;
        const decided = shown?.sessionId === current.id ? shown.decided : null;
        const specs = IN_PLACE_TOOL_SPECS[current.tool].options ?? [];
        const optionSpec = specs.find((candidate) => candidate.id === optionId);
        // An option an edit leaves for the model to decide (a path pattern's
        // Start) shows its initial choice until the model reads: choosing
        // that is no change, and leaves it to be decided.
        if (
          current.options[optionId] === undefined &&
          decided?.[optionId] === undefined &&
          value === optionSpec?.initial
        )
          return current;
        // The operation of a boolean is its tool: the bodies stay picked.
        if (optionSpec?.switchesTool && value in IN_PLACE_TOOL_SPECS) {
          return {
            ...current,
            tool: value as InPlaceToolId,
            options: { ...current.options, [optionId]: value }
          };
        }
        const options = { ...current.options, [optionId]: value };
        // Two options that may not match (a grid's directions) trade places
        // rather than leave a pair the kernel refuses.
        const other = optionSpec?.distinctFrom;
        const otherSpec = specs.find((candidate) => candidate.id === other);
        if (other && otherSpec) {
          const otherValue = current.options[other] ?? otherSpec.initial;
          if (otherValue === value) {
            options[other] = current.options[optionId] ?? optionSpec.initial;
          }
        }
        // Values the choice carries (a gear's pitch in its new terms) land as
        // numbers, set if what they came from was.
        const spec = IN_PLACE_TOOL_SPECS[current.tool];
        const carried = spec.optionCarries?.(
          optionId,
          value,
          inPlacePanelState(spec, current.options, numbersFor(current)),
          ctxRef.current,
          slotsOf(current)
        );
        if (!carried) return { ...current, options };
        const values = { ...current.values };
        const raws = { ...current.raws };
        const touched = new Set(current.touched);
        for (const [id, { value: number, from }] of Object.entries(carried)) {
          const target = spec.values.find((candidate) => candidate.id === id);
          values[id] = target ? clampValue(target, number) : number;
          delete raws[id];
          if (touched.has(from)) touched.add(id);
          else touched.delete(id);
        }
        return { ...current, options, values, raws, touched: [...touched] };
      });
    },
    []
  );
  // Bound to what this render shows: a render React later abandons cannot
  // change what a click on the panel drawn here meant.
  const sessionId = session?.id;
  const setOption = useCallback(
    (optionId: string, value: string) =>
      setOptionShown(
        optionId,
        value,
        sessionId === undefined
          ? undefined
          : {
              sessionId,
              decided: JSON.parse(decidedKey) as Record<string, string> | null
            }
      ),
    [setOptionShown, sessionId, decidedKey]
  );

  const writeValue = useCallback(
    (
      valueId: string,
      value: number,
      raw: string | undefined,
      typed: boolean
    ) => {
      if (committingRef.current) return false;
      const current = sessionRef.current;
      const valueSpec = current
        ? IN_PLACE_TOOL_SPECS[current.tool].values.find(
            (candidate) => candidate.id === valueId
          )
        : undefined;
      const link = current
        ? IN_PLACE_TOOL_SPECS[current.tool].linked?.[valueId]
        : undefined;
      if (current && link) {
        // Written into the values it is read from, as numbers: what it
        // measures is not parametric.
        const latest = sessionRef.current!;
        const slotsNow = slotsOf(latest);
        const written =
          valueSpec && clampValue(valueSpec, value) === value
            ? link.write(slotsNow, numbersFor(latest), value)
            : null;
        if (!written) {
          // An entry refusal, so Done waits: the value shown was refused,
          // and the width it would have set is not what was asked for.
          refuseEntry({
            valueId,
            message: `${IN_PLACE_TOOL_SPECS[current.tool].title} cannot take ${raw ?? value} for its ${valueSpec?.label.toLowerCase() ?? 'value'}.`
          });
          return false;
        }
        clearEntryRefusals((refused) => refused === valueId);
        setSession((latestSession) => {
          if (!latestSession) return latestSession;
          const specs = IN_PLACE_TOOL_SPECS[latestSession.tool].values;
          const next = { ...latestSession.values };
          const raws = { ...latestSession.raws };
          for (const [id, number] of Object.entries(written)) {
            const target = specs.find((candidate) => candidate.id === id);
            next[id] = target ? clampValue(target, number) : number;
            delete raws[id];
          }
          return {
            ...latestSession,
            values: next,
            raws,
            touched: [
              ...latestSession.touched,
              ...Object.keys(written).filter(
                (id) => !latestSession.touched.includes(id)
              )
            ]
          };
        });
        return true;
      }
      // A typed value must already be one the tool accepts. An expression
      // is stored as typed, so clamping it for the preview would show one
      // value and commit another; a typed number clamped would build what
      // was not asked for (a −5 width as a sliver), and a typed end of an
      // open range nudged inside it would leave its chip reading as the
      // refused end. Only a drag clamps.
      if (current && valueSpec && typed && !valueInRange(valueSpec, value)) {
        const whole = valueSpec.integer ? 'whole numbers ' : '';
        const units = optionsRef.current.units;
        // The limit with its unit, as the keypad over the value says it.
        const limit = (bound: number) =>
          valueSpec.unit === 'angle'
            ? `${bound}°`
            : valueSpec.unit === 'length' && units
              ? `${bound} ${units === 'inch' ? 'in' : units}`
              : `${bound}`;
        const min = limit(valueSpec.min ?? 0);
        const range = valueSpec.exclusive
          ? `more than ${min}${
              valueSpec.max === undefined
                ? ''
                : valueSpec.exclusive === 'min'
                  ? ` and at most ${limit(valueSpec.max)}`
                  : ` and less than ${limit(valueSpec.max)}`
            }`
          : valueSpec.max === undefined
            ? `${whole ? `${whole}of ` : ''}at least ${min}`
            : `${whole}${min} to ${limit(valueSpec.max)}`;
        refuseEntry({
          valueId,
          message: `${raw === undefined ? value : `${raw} is ${value}`}; ${toolValueName(IN_PLACE_TOOL_SPECS[current.tool].title, valueSpec.label)} takes ${range}.`
        });
        return false;
      }
      // In range alone, a value may still not stand beside the others (a
      // cone's second zero radius): typed, it is refused; dragged, it stays.
      const crossed =
        current && valueSpec
          ? (IN_PLACE_TOOL_SPECS[current.tool].refuseValue?.(
              valueId,
              value,
              current.values,
              { faces: current.slots.faces },
              valueContext(
                current,
                savedDataRef.current,
                optionsRef.current.units
              )
            ) ?? null)
          : null;
      if (crossed) {
        if (typed) {
          refuseEntry({
            valueId,
            message: `${raw === undefined ? value : `${raw} is ${value}`}; ${crossed}`
          });
        }
        return false;
      }
      // Only the refused value, taken now, lifts its refusal: another value
      // changing leaves the refused one still not what was typed.
      clearEntryRefusals((refused) => refused === valueId);
      setSession((current) => {
        if (!current) return current;
        const valueSpec = IN_PLACE_TOOL_SPECS[current.tool].values.find(
          (candidate) => candidate.id === valueId
        );
        if (!valueSpec) return current;
        const raws = { ...current.raws };
        if (raw === undefined) delete raws[valueId];
        else raws[valueId] = raw;
        // In range, a value stands as given: only one outside it (a drag
        // past an end) is brought back inside.
        const next = valueInRange(valueSpec, value)
          ? value
          : clampValue(valueSpec, value);
        return {
          ...current,
          values: {
            ...current.values,
            ...carriedValues(
              current,
              valueId,
              next,
              savedDataRef.current,
              optionsRef.current.units
            ),
            [valueId]: next
          },
          raws,
          touched: current.touched.includes(valueId)
            ? current.touched
            : [...current.touched, valueId]
        };
      });
      return true;
    },
    [clearEntryRefusals, refuseEntry]
  );
  const dropRefusal = useCallback(
    (valueId: string) => {
      clearEntryRefusals((refused) => refused === valueId);
    },
    [clearEntryRefusals]
  );
  const refuseValue = useCallback(
    (valueId: string, message: string) => refuseEntry({ valueId, message }),
    [refuseEntry]
  );
  const previewValue = useCallback(
    (valueId: string, value: number) =>
      writeValue(valueId, value, undefined, false),
    [writeValue]
  );
  const setValue = useCallback(
    (valueId: string, value: number, raw?: string) =>
      writeValue(valueId, value, raw, true),
    [writeValue]
  );
  const restoreValue = useCallback(
    (
      valueId: string,
      value: number,
      raw: string | undefined,
      wasTouched: boolean
    ) => {
      // Unset, it takes its default as the default stands now: the value
      // it followed may have moved while the entry was open (a bore dragged
      // under an open step chip).
      const restored =
        !wasTouched && valueId in defaultsRef.current
          ? defaultsRef.current[valueId]!
          : value;
      setSession((current) => {
        if (!current) return current;
        const raws = { ...current.raws };
        if (raw === undefined) delete raws[valueId];
        else raws[valueId] = raw;
        const others = current.touched.filter((id) => id !== valueId);
        return {
          ...current,
          // What moved with the entry's previews goes back with it (a hung
          // box's corner, with its height).
          values: {
            ...current.values,
            ...carriedValues(
              current,
              valueId,
              restored,
              savedDataRef.current,
              optionsRef.current.units
            ),
            [valueId]: restored
          },
          raws,
          touched: wasTouched ? [...others, valueId] : others
        };
      });
    },
    []
  );

  // Done waits for a valid preview of exactly what it would commit: a pick
  // that changed the request since the last frame has not been shown yet.
  // M11 (D2): an edge pick that gave no plane holds Done like a refusal.
  const planeEdgeRefusal =
    session?.planeEdges?.refused && session.options.planeMode !== 'typed'
      ? SPLIT_EDGE_PLANE_SENTENCES[session.planeEdges.refused]
      : null;
  // #2393: values that together make nothing hold Done and say why, once
  // the picks are in: before then the hint names the pick still wanted,
  // and the fields to blame are not shown (a typed plane's chips wait for
  // a body).
  const standingRefusal = useMemo(
    () =>
      spec?.standingRefusal && spec.ready(slots, chosen, ctx)
        ? spec.standingRefusal(numbers, chosen, slots, ctx)
        : null,
    [spec, slots, numbers, chosen, ctx]
  );
  const previewIsCurrent =
    previewValid &&
    previewedKey !== null &&
    previewedKey === requestKey &&
    previewedBaseVersion === (options.baseVersion ?? null);
  const canFinish = Boolean(
    !committing &&
    entryRefusals.length === 0 &&
    planeEdgeRefusal === null &&
    standingRefusal === null &&
    request &&
    (instant || previewIsCurrent)
  );

  const done = useCallback(() => {
    const current = requestRef.current;
    if (!current || !spec || !canFinish) return false;
    if (!spec.instant && requestKeyRef.current !== previewedKey) return false;
    const editing = editRef.current;
    // A command stays open until its commit is validated, so a refusal (the
    // model moved meanwhile, another exact operation held the lock) leaves
    // it there to correct or retry rather than gone with its picks.
    setCommitting(true);
    commitToken.current += 1;
    const token = commitToken.current;
    const frame = lastValidFrame.current;
    const landed = optionsRef.current.commit(
      current,
      editing?.name ?? spec.featureName ?? spec.title,
      editing,
      () => commitToken.current !== token,
      !editing &&
        frame &&
        frame.key === requestKeyRef.current &&
        frame.baseVersion === optionsRef.current.baseVersion
        ? {
            built: frame.built,
            document: frame.document,
            derived: frame.derived,
            baseVersion: frame.baseVersion
          }
        : null
    );
    if (!editing) {
      if (!landed) {
        end();
      } else {
        void landed.then(
          (committed) => {
            // Only the command that was committing: one started since is
            // its own.
            if (commitToken.current !== token) return;
            if (committed) end();
            else setCommitting(false);
          },
          () => {
            if (commitToken.current === token) setCommitting(false);
          }
        );
      }
    }
    return true;
  }, [spec, canFinish, previewedKey, end, setCommitting]);

  const settleEdit = useCallback(
    (edit: InPlaceEditSeed, committed: boolean) => {
      // Only the edit that was committing: one armed since is its own.
      if (editRef.current !== edit) return;
      setCommitting(false);
      if (committed) end();
    },
    [end, setCommitting]
  );

  const isCommitting = useCallback(() => committingRef.current, []);

  const takeDropped = useCallback(() => {
    const dropped = droppedRef.current;
    droppedRef.current = null;
    return dropped;
  }, []);

  const resume = useCallback(
    (held: HeldInPlaceCommand, clear: () => void) => {
      // Its picks name faces and bodies of the model as it was.
      if (held.baseVersion !== optionsRef.current.baseVersion) return false;
      clear();
      end();
      sessionCount.current += 1;
      setSession({ ...held.session, id: sessionCount.current });
      return true;
    },
    [end]
  );

  const droppedRef = useRef<HeldInPlaceCommand | null>(null);
  const cancel = useCallback(
    (quiet = false) => {
      if (!spec) return true;
      const editing = editRef.current;
      // A Done still validating is not taken back by Cancel, which would say
      // nothing was added (or changed) while the commit could still land:
      // it waits for the outcome. A quiet close (another command, a new
      // selection, a replaced document) withdraws the candidate instead,
      // which the host's validated run checks before it commits.
      if (committingRef.current && !quiet) {
        optionsRef.current.onStatus(
          editing
            ? `${editing.name} is still being saved · wait for it to finish.`
            : `${spec.title} is still being added · wait for it to finish.`
        );
        return false;
      }
      droppedRef.current =
        quiet && !committingRef.current
          ? heldCommand(sessionRef.current, optionsRef.current.baseVersion)
          : null;
      end();
      if (!quiet) {
        optionsRef.current.onStatus(
          editing
            ? `Edit canceled; ${editing.name} is unchanged.`
            : `${spec.title} canceled; nothing was added.`,
          COMMAND_END
        );
      }
      return true;
    },
    [spec, end]
  );

  // While a refusal keeps the last frame that built, the handles stand on
  // the values that frame built from (a hole's step chips on the kept
  // counterbore's rim, not on the refused one's), as their arrows do.
  const heldFrameValues =
    refusal === null || refusalInputs.length === 0 ? null : keptValues;
  const handles = useMemo(
    () =>
      spec
        ? spec.handles(
            slots,
            heldFrameValues ? { ...values, ...heldFrameValues } : values,
            ctx,
            chosen
          )
        : [],
    [spec, slots, values, heldFrameValues, ctx, chosen]
  );
  // A refused entry holds Done until its value is taken, or until the value
  // no longer applies: a choice (a hole's style) that hides its chip, or its
  // Options row (a value typed only there, a thread's offset).
  useEffect(() => {
    if (entryRefusals.length === 0) return;
    const state = spec ? inPlacePanelState(spec, chosen, heldValues) : null;
    const applies = (valueId: string) => {
      if (handles.some((handle) => handle.valueId === valueId)) return true;
      if (spec?.holdsEntry?.(valueId, slots)) return true;
      const valueSpec = spec?.values.find(
        (candidate) => candidate.id === valueId
      );
      return (
        state !== null &&
        valueSpec?.inOptions === true &&
        (valueSpec.when?.(state) ?? true)
      );
    };
    clearEntryRefusals((valueId) => !applies(valueId));
  }, [
    entryRefusals,
    handles,
    spec,
    slots,
    chosen,
    heldValues,
    clearEntryRefusals
  ]);
  const optionSpecs = useMemo(
    () =>
      (spec?.options ?? [])
        .filter((option) => !editSeed?.lockedOptions.includes(option.id))
        .map((option) => {
          const own = editSeed?.choices[option.id];
          return own
            ? { ...option, choices: [...option.choices, ...own] }
            : option;
        }),
    [spec, editSeed]
  );

  // An edit with no target body to pick on shows no pick mode: the viewer
  // neither offers its edges, faces, planes, axes or curves nor sweeps them
  // into the command, so a click (a datum plane's History row, say) cannot
  // quietly replace a stored pick the bar says is not there to make.
  const shownSpec = useMemo((): InPlaceToolSpec | null => {
    if (!spec || !targetMissingSentence) return spec;
    const {
      edgeMode: _edges,
      faceMode: _faces,
      bodyMode: _bodies,
      editBodyMode: _editBodies,
      wantsPlane: _plane,
      planeFromEdges: _planeEdges,
      axisPicks: _axisPicks,
      takeDirection: _direction,
      ...picksNothing
    } = spec;
    return {
      ...picksNothing,
      profileMode: 'none',
      wantsAxis: false,
      wantsPath: false
    };
  }, [spec, targetMissingSentence]);

  const previewNotes =
    previewValid && previewedKey === requestKey ? (previewAdvisory ?? []) : [];
  // Gaps in the drawing of a sound solid are nothing to act on, and the
  // sentence buried the step it followed: it waits under Technical details.
  const meshNotes = previewNotes.filter((note) =>
    DRAWN_GAPS.test(note.message)
  );
  const stepNotes = previewNotes.filter((note) => !meshNotes.includes(note));
  const previewNoteText = (warning: FeatureWarning) =>
    blendRefusalText(
      warning.message,
      options.units
        ? {
            units: options.units,
            ...(options.displayUnits
              ? { displayUnits: options.displayUnits }
              : {})
          }
        : null,
      warning.featureName
    );

  return {
    active: session !== null,
    sessionId: session?.id ?? null,
    tool: session?.tool ?? null,
    spec: shownSpec,
    slots,
    axisCandidates,
    handles,
    values,
    raws: session?.raws ?? EMPTY_RAWS,
    options: chosen,
    optionSpecs,
    editing: editSeed,
    request,
    hint: spec
      ? [
          spec.hint(slots, chosen, ctx, request),
          stepNotes.length > 0
            ? `Note: ${stepNotes.map(previewNoteText).join(' · ')}`
            : null
        ]
          .filter(Boolean)
          .join(' · ')
      : '',
    previewDetail:
      meshNotes.length > 0 ? meshNotes.map(previewNoteText).join(' ') : null,
    refusal:
      targetMissingSentence ??
      entryRefusal?.message ??
      planeEdgeRefusal ??
      standingRefusal?.message ??
      refusal,
    refusalClassification:
      !entryRefusal &&
      !planeEdgeRefusal &&
      !standingRefusal &&
      refusal !== null &&
      typedRefusal?.message === refusal
        ? typedRefusal.record
        : null,
    refusalFeatureName:
      !entryRefusal &&
      !planeEdgeRefusal &&
      !standingRefusal &&
      refusal !== null &&
      refusalLead?.message === refusal
        ? refusalLead.featureName
        : null,
    refusalInput: entryRefusal
      ? null
      : planeEdgeRefusal
        ? 'Plane'
        : standingRefusal !== null ||
            refusal === null ||
            refusalInputs.length === 0
          ? null
          : refusalInputs.join(' and '),
    refusalPick:
      !entryRefusal &&
      !planeEdgeRefusal &&
      !standingRefusal &&
      refusal !== null &&
      refusalPickFor?.message === refusal
        ? refusalPickFor.pick
        : null,
    // An entry refused meanwhile (a 0 typed over the refused radius) leaves
    // the refused request and its kept frame as they were: the arrow stays.
    keptValues:
      refusal === null || refusalInputs.length === 0 ? null : keptValues,
    entryRefusals,
    standingRefusal,
    canFinish,
    inferredProfileOperation: previewIsCurrent
      ? inferredProfileOperation
      : undefined,
    edit,
    start,
    pickProfile,
    setProfiles,
    setPicks,
    pickAxis,
    pickAxisLine,
    pickDirection: takeDirection,
    pickCurve,
    pickFace,
    addFaces,
    pickBody,
    swapBodies,
    pickEdge,
    setEdges,
    holdSplitTool,
    removeSplitTool,
    pickPlane,
    pickPlaneEdge,
    placeFootprint,
    pickRef,
    placeImage,
    setOption,
    previewValue,
    setValue,
    dropRefusal,
    refuseValue,
    touched: session?.touched ?? EMPTY_TOUCHED,
    restoreValue,
    done,
    settleEdit,
    takeDropped,
    resume,
    cancel,
    isCommitting
  };
}

/** Edges as a command holds them: the first one's body only, once each. */
function sameBodyEdges(edges: readonly EdgePick[]): EdgePick[] {
  const body = edges[0]?.bodyId;
  const seen = new Set<number>();
  return edges.filter((edge) => {
    if (edge.bodyId !== body || seen.has(edge.hash)) return false;
    seen.add(edge.hash);
    return true;
  });
}

/**
 * The values that move with `valueId` becoming `value` (a spec's `carries`),
 * leaving any held as a typed expression alone.
 */
function carriedValues(
  session: Session,
  valueId: string,
  value: number,
  saved: FeatureData | undefined,
  units?: UnitSystem
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(
      IN_PLACE_TOOL_SPECS[session.tool].carries?.(
        valueId,
        value,
        session.values,
        {
          ...EMPTY_SLOTS,
          placement: session.slots.placement,
          faces: session.slots.faces
        },
        valueContext(session, saved, units)
      ) ?? {}
    ).filter(([id]) => session.raws[id] === undefined)
  );
}

/** How a session holds its values, for a tool's value checks. */
function valueContext(
  session: Session,
  saved: FeatureData | undefined,
  units?: UnitSystem
): InPlaceValueContext {
  return {
    touched: session.touched,
    raws: session.raws,
    options: session.options,
    ...(units ? { units } : {}),
    ...(saved ? { saved } : {})
  };
}

/**
 * `picked` with a sweep's faces added. One body: the body already picked,
 * else the body the sweep caught most faces of (the first, on a tie).
 */
export function mergeSweptFaces(
  picked: readonly FacePick[],
  swept: readonly FacePick[]
): FacePick[] {
  const counts = new Map<string, number>();
  for (const face of swept) {
    counts.set(face.bodyId, (counts.get(face.bodyId) ?? 0) + 1);
  }
  let body = picked[0]?.bodyId as string | undefined;
  if (body === undefined) {
    for (const [candidate, count] of counts) {
      if (body === undefined || count > counts.get(body)!) body = candidate;
    }
  }
  const next = [...picked];
  for (const face of swept) {
    if (face.bodyId !== body) continue;
    if (next.some((other) => other.hash === face.hash)) continue;
    next.push(face);
  }
  return next;
}

/** What ending `session` now would lose, or null when that is next to nothing. */
function heldCommand(
  session: Session | null,
  baseVersion: number | null | undefined
): HeldInPlaceCommand | null {
  if (!session || session.edit) return null;
  const { slots } = session;
  const picks =
    [
      slots.profiles,
      slots.path,
      slots.guide,
      slots.faces,
      slots.bodies,
      slots.edges,
      slots.refs,
      session.splitTools ?? []
    ].reduce((sum, picked) => sum + picked.length, 0) +
    [slots.axisId ?? slots.axisLine, slots.plane, slots.image].filter(Boolean)
      .length;
  if (picks < 2 && session.touched.length === 0) return null;
  return {
    title: IN_PLACE_TOOL_SPECS[session.tool].title,
    picks,
    session,
    baseVersion
  };
}

/** A session's slots as the specs read them (its axis left unresolved). */
function slotsOf(session: Session): InPlaceSlots {
  return {
    profiles: session.slots.profiles,
    axis: null,
    path: session.slots.path,
    guide: session.slots.guide,
    faces: session.slots.faces,
    bodies: session.slots.bodies,
    plane: session.slots.plane,
    refs: session.slots.refs,
    image: session.slots.image,
    edges: session.slots.edges,
    ...(session.planeEdges ? { planeEdges: session.planeEdges.picks } : {}),
    ...(session.splitTools?.length ? { splitTools: session.splitTools } : {})
  };
}

/** A session's values as numbers, its initial one where none is set. */
function numbersFor(session: Session): Record<string, number> {
  return valuesAsNumbers(IN_PLACE_TOOL_SPECS[session.tool], session.values);
}

function valuesAsNumbers(
  spec: InPlaceToolSpec,
  values: Readonly<Record<string, number>>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const valueSpec of spec.values) {
    out[valueSpec.id] = values[valueSpec.id] ?? valueSpec.initial;
  }
  return out;
}
