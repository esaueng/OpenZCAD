import {
  featureConsumedBodyIds,
  listFeaturesInOrder,
  type FeatureUpdateInput
} from '@openzcad/document-core';
import {
  splitOtherBodyIds,
  transformStampBodyIds,
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  isDatumPlaneRef,
  isFeatureSuppressed,
  isInPlaceTransform,
  type EdgeTopologyReferenceV5,
  type BodyId,
  type FaceTopologyReferenceV5,
  type ProjectDocument,
  type FeatureData,
  type FeatureId,
  type FeatureNode,
  type FeatureWarning,
  type ModelingPlaneReference,
  type ParamValue,
  type ParametricVector3,
  type SketchId,
  type SketchProfileReference,
  type SketchSectionReference,
  type UnitSystem,
  type Vector3
} from '@openzcad/shared';
import { featureHistory, featureResultBodyIds } from '../featureHistory';
import {
  holeAnchorPoint,
  holePositionAxes,
  savedHoleAnchor
} from '../holePositionAxes';
import type { RevolveAxisCandidate } from './revolve';
import type { RefPick } from './datums';
import { threadEditOptions } from './thread';
import { standardPartEditSeed } from './standardPart';
import { sheetMetalCleared, sheetMetalEditOptions } from './sheetMetal';
import { editOperandMissingNotice } from '../refusalLanguage';
import {
  FILLET_VERTEX_SLOTS,
  IN_PLACE_TOOL_SPECS,
  filletSelectionVertices,
  filletVertexValueId,
  runsDown,
  type BodyPick,
  type CurvePick,
  type EdgePick,
  type FacePick,
  type ResolvedInPlaceRequest,
  type InPlaceToolId,
  type PlanePick,
  type SplitToolHold,
  splitToolLabel,
  type ProfilePick
} from './tools';

/**
 * Editing a feature in place (U09 phase 7).
 *
 * A History row re-arms the command that made the feature, seeded from what
 * it stores: its picks fill the slots, its numbers the handles (a typed
 * expression stays typed), its choices the Options. Whatever the command
 * cannot show — a hole's stored position, a draft's typed pull — stays as
 * stored until the user changes it, so Done on an untouched edit writes the
 * feature back as it was. Done commits through `updateFeature`, as the cards
 * did, so replay and collaboration see the same patch.
 */

/** What the command needs to resolve a stored feature against the model. */
export interface InPlaceEditContext {
  /** The document's length unit, which ISO sizes convert from. */
  units?: UnitSystem;
  evaluate(value: ParamValue): number | null;
  /** A stored region reference, found in its sketch, or null. */
  profile(
    sketchId: SketchId,
    reference: SketchProfileReference
  ): ProfilePick | null;
  /** A sketch's first region, for a revolve that stores no profile. */
  firstRegion(sketchId: SketchId): number | null;
  /**
   * A stored face, by its lineage reference first (an upstream edit can
   * change the hash and keep the face) and then its hash.
   */
  face(
    bodyId: BodyId,
    hash: number,
    reference?: FaceTopologyReferenceV5
  ): FacePick | null;
  /** Any planar face of a body, for a command any face names. */
  anyFace(bodyId: BodyId): FacePick | null;
  /**
   * M02: a face of `bodyId` the feature made, standing for that feature in
   * a feature pattern's picks; null when the body shows none of its faces.
   */
  featureFace?(bodyId: BodyId, featureId: FeatureId): FacePick | null;
  /**
   * A body's edge by its stored identity (its lineage name when it has one,
   * else its hash), with where its handles stand.
   */
  edge(
    bodyId: BodyId,
    hash: number,
    reference?: EdgeTopologyReferenceV5
  ): EdgePick | null;
  /** Whether a sketch still has this curve, as a path can take it. */
  curve(sketchId: SketchId, entityId: string): boolean;
  body(bodyId: BodyId): BodyPick | null;
  /**
   * Later in-place steps on the edited feature's body, in history order:
   * the model shows the body after them too.
   */
  laterTransforms?: readonly FeatureData[];
  /**
   * Whether a later direct edit reshapes the edited feature's body: the
   * model's body then cannot be taken back to the one before the feature.
   */
  laterReshapes?: boolean;
  /**
   * Whether a datum plane is one the feature may stand on: it still exists
   * (unsuppressed) and comes before the feature in history.
   */
  datumPlaneUsable?(featureId: FeatureId): boolean;
  /** A body's display mesh vertices (x, y, z, …), for its exact box. */
  bodyVertices?(bodyId: BodyId): ArrayLike<number> | null;
  /** A body's name, for a notice that names a body to restore or replace. */
  bodyName?(bodyId: BodyId): string | null;
  /**
   * The typed record of the edited feature's own refused rebuild in the
   * model on screen, if it has one: a missing target body
   * (`target_body_unavailable`, or a Mirror's `mirror_source_unavailable`)
   * leaves nothing to pick.
   */
  ownRefusal?: FeatureWarning['kernelRefusal'] | null;
  /** A datum axis's line, for a turn the model shows already made. */
  datumAxis?(
    featureId: FeatureId
  ): { origin: Vector3; direction: Vector3 } | null;
  /**
   * Where a datum point resolved in the model on screen, for a point offset
   * from it (#2346); null while it has not.
   */
  datumPoint?(featureId: FeatureId): Vector3 | null;
}

/** Keep the authored face identity together while placing handles on its live geometry. */
export function inPlaceEditFacePick(
  pick: FacePick | null,
  reference: FaceTopologyReferenceV5 | undefined,
  /** False when refreshing a click: only the edited feature's pair is saved. */
  saved = true
): FacePick | null {
  // A later feature may publish a different reference on the live face.
  // Preserve the original target's reference AND its hash until a re-pick.
  return pick && reference
    ? {
        ...pick,
        hash: reference.currentHash,
        reference,
        ...(saved
          ? { savedReference: { reference, topologyId: pick.topologyId } }
          : {})
      }
    : pick;
}

export interface InPlaceEditSeed {
  featureId: FeatureId;
  nodeId: string;
  name: string;
  data: FeatureData;
  /** The body a valid preview must still build. */
  resultBodyId: BodyId | undefined;
  /** Bodies the feature itself makes, which it can never take as input. */
  ownBodyIds: BodyId[];
  slots: {
    profiles: ProfilePick[];
    axisId: string | null;
    path: CurvePick[];
    guide: CurvePick[];
    faces: FacePick[];
    bodies: BodyPick[];
    plane: PlanePick | null;
    edges: EdgePick[];
    /**
     * M11 (schema v170): a Split by several tools' tools before its last,
     * held; the last is `plane`, edited like a one-plane Split's.
     */
    splitTools?: SplitToolHold[];
    /**
     * A datum's sources, as the command's picks hold them: a point offset
     * from an earlier datum point holds that point (#2346).
     */
    refs?: RefPick[];
  };
  values: Record<string, number>;
  raws: Record<string, string>;
  /** Values the feature stores, which no suggested default may replace. */
  touched: string[];
  options: Record<string, string>;
  /** Axis lines only the stored feature has (a helix's typed axis). */
  axes: RevolveAxisCandidate[];
  /** Choices only the stored feature has ("As saved"), by option id. */
  choices: Record<string, { value: string; label: string }[]>;
  /** Options an edit may not change (a copy's ownership of its body). */
  lockedOptions: string[];
  /** What could not be restored and must be picked again, if anything. */
  notice: string | null;
  /**
   * A scale whose body a later direct edit reshapes: its box is only
   * approximate, so its factor is typed on a chip rather than dragged.
   */
  reshapedLater?: true;
  /**
   * The feature's own typed refusal when its target body is not built where
   * it stands (`target_body_unavailable`, or a Mirror's
   * `mirror_source_unavailable`) and that body is what the feature works
   * on: the edit takes no picks and builds nothing, and the bar says why and
   * how to recover (`editTargetMissingSentence`).
   */
  targetMissing?: NonNullable<FeatureWarning['kernelRefusal']>;
  /**
   * A boolean's operands that are not built where it stands, when its
   * notice names them (`editOperandMissingNotice`): the edit shows that
   * notice again once a live reseed first finds them missing (an edit
   * opened before the model settled read none).
   */
  missingOperands?: BodyId[];
}

/**
 * Commands that work on the feature's one target body: every pick lies on
 * it (a fillet's edges, a hole's face, a thicken's face, a gear's or a
 * wrap's cylinder) or is it (the body a Mirror, a Split, a Scale, a turn or
 * a pattern repeats). With that body not built there is nothing in the
 * viewport to pick, and picking another body would make the feature about
 * a different body rather than restore it. A boolean names several bodies
 * in a list the user may pick again, so it keeps the re-pick, naming the
 * operand that is not built (`editOperandMissingNotice`).
 */
const TARGET_BODY_PICK_TOOLS: ReadonlySet<InPlaceToolId> = new Set([
  'fillet',
  'chamfer',
  'hole',
  'thread',
  'shell',
  'draft',
  'mirror',
  'split',
  'thicken',
  'solid-offset',
  'scale',
  'axis-rotate',
  'linear-pattern',
  'circular-pattern',
  'grid-pattern',
  'point-pattern',
  'path-pattern',
  'mirror-pattern',
  'gear-teeth',
  'wrap'
]);

/** The typed codes that say a feature's target body is not built. */
const TARGET_BODY_MISSING_CODES: ReadonlySet<string> = new Set([
  'target_body_unavailable',
  'mirror_source_unavailable'
]);

/**
 * The in-place tool that edits a stored feature, or null for one that still
 * edits in its card (a Move, whose gizmo is its editor).
 */
export function inPlaceToolForFeature(data: FeatureData): InPlaceToolId | null {
  switch (data.featureKind) {
    case 'revolve':
    case 'loft':
    case 'sweep':
    case 'helical-sweep':
    case 'rib':
    case 'wrap':
    case 'hole':
    case 'thread':
    case 'shell':
    case 'thicken':
    case 'solid-offset':
    case 'draft':
    case 'mirror':
    case 'split':
    case 'fillet':
    case 'chamfer':
      return data.featureKind;
    case 'gear':
      return data.targetBodyId === undefined ? 'gear' : 'gear-teeth';
    // M16: Bend edits the whole feature, its rule and its bend table.
    case 'sheet-metal':
      return 'bend';
    case 'standard-part':
      return 'standard-part';
    case 'boolean':
      return data.operation;
    case 'pattern':
      return data.patternKind === 'points'
        ? 'point-pattern'
        : `${data.patternKind}-pattern`;
    case 'transform': {
      const { translation, rotationDeg, scale } = data.transform;
      // Only a pure scale or a pure turn about a datum axis is that tool's
      // feature; anything that also moves the body is a Move.
      if (!zeroVector(translation) || !zeroVector(rotationDeg)) return null;
      // M10 (schema v168): an Align by references reopens as a Move.
      if (data.referenceAlign) return null;
      if (data.axisRotation && scale === undefined) return 'axis-rotate';
      if (scale !== undefined && !data.axisRotation) return 'scale';
      return null;
    }
    // R01 (schema v99): a point typed from the world origin, and a system
    // placed at a typed origin, reopen their tool with the drag handles. A
    // point offset from an earlier datum point reopens with that point as
    // its pick (#2346).
    case 'datum-point':
      return data.definition.kind === 'offset' &&
        (data.definition.from.type === 'datum-point' ||
          (data.definition.from.type === 'point' &&
            zeroVector(data.definition.from.point)))
        ? 'datum-point'
        : null;
    case 'datum-csys':
      return data.definition.kind === 'placement' &&
        data.definition.origin.type === 'point'
        ? 'datum-csys'
        : null;
    default:
      return null;
  }
}

/**
 * Whether selecting the feature re-arms an in-place command on it (an
 * extrude re-arms the in-place Extrude) rather than opening a card.
 */
export function featureEditsInPlace(feature: FeatureNode): boolean {
  return (
    inPlaceToolForFeature(feature.data) !== null ||
    feature.data.featureKind === 'extrude'
  );
}

function zeroVector(vector: ParametricVector3): boolean {
  return [vector.x, vector.y, vector.z].every(
    (value) => value === 0 || value === '0'
  );
}

/**
 * The edited feature's own typed refusal in `derived`, read from the typed
 * records this session recorded for a rebuild (`attribution`, kept beside
 * the document because a committed rebuild stores only warning strings).
 * The rebuild is recognised by its warning list as well as its container:
 * a revision that keeps the geometry (an Objects folder, a display-unit
 * change rebinding sketch geometry) copies `derived` but carries the list,
 * and its records, over.
 */
export function inPlaceEditOwnRefusal(
  featureId: FeatureId,
  derived: ProjectDocument['derived'],
  attribution: {
    derived: ProjectDocument['derived'];
    featureWarnings: readonly FeatureWarning[];
  } | null
): FeatureWarning['kernelRefusal'] | null {
  if (
    !attribution ||
    (attribution.derived !== derived &&
      attribution.derived.warnings !== derived.warnings)
  )
    return null;
  return (
    attribution.featureWarnings.find(
      (warning) =>
        warning.featureId === featureId &&
        (warning.kind === 'build-failed' || warning.kind === 'refusal') &&
        warning.kernelRefusal !== undefined
    )?.kernelRefusal ?? null
  );
}

/**
 * The edited feature's missing-target record read from the model itself,
 * for a feature with no typed record of its own to read: one that is not
 * built (suppressed with the feature that makes its body, say, or past the
 * rollback marker) never reached the rebuild step that types the absence.
 * `built` says whether a body has a shape in the settled model; a feature
 * that works on one body it does not make, or a boolean with an operand,
 * whose body has none is refused as the adapter would refuse it, under the
 * same typed code (a Mirror's own `mirror_source_unavailable`), so the edit
 * reads it exactly as it reads the adapter's. Null when every body it works
 * on is built, or for a feature that works on no such body.
 */
export function inPlaceEditUnbuiltTarget(
  data: FeatureData,
  built: (bodyId: BodyId) => boolean
): FeatureWarning['kernelRefusal'] | null {
  const record = (code: string) => ({
    family: 'reference' as const,
    category: 'invalid_input',
    code
  });
  if (data.featureKind === 'boolean') {
    return data.targetBodyIds.some((bodyId) => !built(bodyId))
      ? record('target_body_unavailable')
      : null;
  }
  const tool = inPlaceToolForFeature(data);
  if (!tool || !TARGET_BODY_PICK_TOOLS.has(tool)) return null;
  const target = 'targetBodyId' in data ? data.targetBodyId : undefined;
  if (target === undefined || built(target)) return null;
  return record(
    data.featureKind === 'mirror'
      ? 'mirror_source_unavailable'
      : 'target_body_unavailable'
  );
}

/** The command and its seed for a stored feature; null when none edits it. */
export function inPlaceEditSeed(
  feature: FeatureNode,
  ctx: InPlaceEditContext
): { tool: InPlaceToolId; seed: InPlaceEditSeed } | null {
  const data = feature.data;
  const tool = inPlaceToolForFeature(data);
  if (!tool) return null;
  const spec = IN_PLACE_TOOL_SPECS[tool];
  const seed: InPlaceEditSeed = {
    featureId: feature.featureId,
    nodeId: feature.id,
    name: feature.name,
    data,
    resultBodyId:
      feature.bodyId ??
      ('targetBodyId' in data ? data.targetBodyId : undefined),
    ownBodyIds: [
      ...(feature.bodyId ? [feature.bodyId] : []),
      ...splitOtherBodyIds(data),
      ...transformStampBodyIds(data)
    ],
    slots: {
      profiles: [],
      axisId: null,
      path: [],
      guide: [],
      faces: [],
      bodies: [],
      plane: null,
      edges: []
    },
    values: Object.fromEntries(spec.values.map((v) => [v.id, v.initial])),
    raws: {},
    touched: [],
    options: Object.fromEntries(
      (spec.options ?? []).map((option) => [option.id, option.initial])
    ),
    axes: [],
    choices: {},
    lockedOptions: [],
    notice: null
  };
  const missing: string[] = [];
  const value = (id: string, stored: ParamValue | undefined) => {
    if (stored === undefined) return;
    seed.touched.push(id);
    if (typeof stored === 'number') {
      seed.values[id] = stored;
      return;
    }
    seed.raws[id] = stored;
    const number = ctx.evaluate(stored);
    if (number !== null) seed.values[id] = number;
  };
  const repick: string[] = [];
  /** A boolean's operands with no shape to pick, in stored order. */
  const unbuilt: BodyId[] = [];
  /** An ordered list's resolved entries, as {@link keptInOrder} keeps them. */
  const inOrder = <T>(entries: readonly (T | null)[], what: string): T[] => {
    const { kept, cleared } = keptInOrder(entries);
    if (cleared) repick.push(what);
    return kept;
  };
  const profile = (section: SketchSectionReference) => {
    const pick = ctx.profile(section.sketchId, section.profile);
    if (pick) seed.slots.profiles.push(pick);
    else missing.push('profile');
  };
  const faces = (
    bodyId: BodyId,
    hashes: readonly number[],
    references?: readonly FaceTopologyReferenceV5[]
  ) => {
    // As replay binds them: by the reference saved at each hash (the last,
    // if two are), and a hash with none by itself. A set may name some faces
    // and not others (#3245).
    const byHash = new Map(
      references?.map((reference) => [reference.currentHash, reference])
    );
    for (const hash of hashes) {
      const face = ctx.face(bodyId, hash, byHash.get(hash));
      if (face) seed.slots.faces.push(face);
      else missing.push('face');
    }
  };
  const body = (bodyId: BodyId) => {
    const picked = ctx.body(bodyId);
    if (picked) {
      seed.slots.bodies.push(picked);
      return;
    }
    // A body with no shape to measure: one a single-body command takes is
    // still named (any pick replaces it).
    seed.slots.bodies.push({
      bodyId,
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 }
    });
  };

  // A Mirror's, a Split's or a mirror pattern's plane (M02, schema v119).
  const seedPlane = (plane: ModelingPlaneReference) => {
    if (isDatumPlaneRef(plane)) {
      // A datum plane gone, or now after the feature, is not restored:
      // the slot asks for another, as a clicked one would be refused.
      if (ctx.datumPlaneUsable?.(plane.datumFeatureId) === false) {
        missing.push('plane');
      } else {
        seed.slots.plane = { kind: 'datum', featureId: plane.datumFeatureId };
      }
    } else {
      // A plane stored by its numbers opens typed, each on its own chip,
      // expressions and all: the way it was given is the way it is edited.
      seed.options.planeMode = 'typed';
      for (const axis of ['x', 'y', 'z'] as const) {
        value(`planeO${axis.toUpperCase()}`, plane.origin[axis]);
        value(`planeN${axis.toUpperCase()}`, plane.normal[axis]);
      }
    }
    value('offset', 0);
  };
  if (
    (data.featureKind === 'revolve' ||
      data.featureKind === 'loft' ||
      data.featureKind === 'sweep') &&
    data.operation
  ) {
    seed.options.profileOperation = data.operation;
    seed.options.profileTarget = data.targetBodyId ?? '';
  }
  switch (data.featureKind) {
    case 'revolve': {
      if (data.profile) {
        profile({ sketchId: data.sketchId, profile: data.profile });
      } else {
        // Stored before profiles were: the sketch's first object, kept so.
        seed.slots.profiles.push({
          sketchId: data.sketchId,
          reference: { all: true, sourceEntityIds: [] },
          regionFingerprint: ctx.firstRegion(data.sketchId) ?? 0,
          implicit: true
        });
      }
      seed.slots.axisId = data.axisRef
        ? `datum:${data.axisRef.datumFeatureId}`
        : `sketch-${data.axis}`;
      value('angle', data.angleDeg ?? 360);
      break;
    }
    case 'loft': {
      seed.slots.profiles.push(
        ...inOrder(
          data.sections.map((section) => {
            const pick = ctx.profile(section.sketchId, section.profile);
            if (!pick) missing.push('profile');
            return pick;
          }),
          'sections'
        )
      );
      seed.options.shape = data.mode;
      // M04 (v133): its guide line, as the path slot.
      const guide = data.guides?.[0];
      if (guide) {
        seed.slots.path = guide.entityIds.flatMap((entityId) =>
          ctx.curve(guide.sketchId, entityId)
            ? [{ sketchId: guide.sketchId, entityId }]
            : (missing.push('path'), [])
        );
      }
      if (data.endPoint) {
        // Its apex as stored, each coordinate on its own chip.
        seed.options.end = 'point';
        value('apexX', data.endPoint.x);
        value('apexY', data.endPoint.y);
        value('apexZ', data.endPoint.z);
      }
      break;
    }
    case 'sweep': {
      profile(data.profile);
      // Only curves the sketch still has: a deleted one would hold the slot
      // with a reference nothing can build, and the edit says to pick again.
      const curves = (
        sketchId: SketchId,
        entityIds: readonly string[],
        what: 'path' | 'guide'
      ) =>
        inOrder(
          entityIds.map((entityId) => {
            if (ctx.curve(sketchId, entityId)) return { sketchId, entityId };
            missing.push(what);
            return null;
          }),
          what
        );
      seed.slots.path = curves(data.path.sketchId, data.path.entityIds, 'path');
      seed.slots.guide = data.guide
        ? curves(data.guide.sketchId, data.guide.entityIds, 'guide')
        : [];
      seed.options.mode = data.mode;
      const build = data.construction === 'in-place' ? 'exact' : 'sampled';
      seed.options.saved = build;
      seed.options.build = build;
      // M04 (v132): the twist and end scale as stored, expressions and all.
      value('twist', data.twistDeg);
      value('endScale', data.endScale);
      seed.options.orientation = data.orientation ?? 'normal';
      seed.options.corner = data.cornerRadius === undefined ? 'mitre' : 'round';
      value('cornerRadius', data.cornerRadius);
      seed.options.position = data.profilePosition ?? 'end';
      break;
    }
    case 'rib': {
      seed.slots.path = inOrder(
        data.profile.entityIds.map((entityId) => {
          if (ctx.curve(data.profile.sketchId, entityId))
            return { sketchId: data.profile.sketchId, entityId };
          missing.push('path');
          return null;
        }),
        'path'
      );
      body(data.targetBodyId);
      value('thickness', data.thickness);
      seed.options.direction = data.direction;
      seed.options.side = data.thicknessSide;
      seed.options.flip = data.flip ? 'flipped' : 'as-drawn';
      break;
    }
    case 'wrap': {
      for (const reference of data.profiles)
        profile({ sketchId: data.sketchId, profile: reference });
      const face = ctx.face(
        data.targetBodyId,
        data.faceReference.currentHash,
        data.faceReference
      );
      if (face) seed.slots.faces.push(face);
      else missing.push('face');
      value('depth', data.depth);
      value('rotation', data.rotationDeg);
      value('offset', data.axialOffset);
      seed.options.mode = data.mode;
      break;
    }
    case 'helical-sweep': {
      profile(data.profile);
      const origin = evaluated(data.axisOrigin, ctx);
      const direction = evaluated(data.axisDirection, ctx);
      if (origin && direction) {
        seed.axes.push({
          id: 'saved',
          label: 'Its saved axis',
          origin,
          direction,
          choice: { saved: true }
        });
        seed.slots.axisId = 'saved';
        // Grows reads the way the stored axis runs, and remembers it: the
        // axis goes back as stored unless the choice changes (#2119).
        const grow = runsDown(direction) ? 'down' : 'up';
        seed.options.grow = grow;
        seed.options.savedGrow = grow;
      } else {
        missing.push('axis');
      }
      // The stored axis on the typed chips too, for changing one part of it.
      for (const axis of ['x', 'y', 'z'] as const) {
        value(`axisO${axis.toUpperCase()}`, data.axisOrigin[axis]);
        value(`axisD${axis.toUpperCase()}`, data.axisDirection[axis]);
      }
      // Its radius stays as stored while it keeps its own axis; the
      // command has no value for it (the profile's distance is the radius).
      value('pitch', data.pitch);
      value('turns', data.turns);
      // Sized by height when its pitch is a plain climb up its axis; a typed
      // or reversed pitch keeps its own row, so it is written back as it is.
      const pitch = ctx.evaluate(data.pitch);
      const turns = ctx.evaluate(data.turns);
      if (
        typeof data.pitch === 'number' &&
        pitch !== null &&
        pitch > 0 &&
        turns !== null &&
        turns > 0
      ) {
        seed.options.size = 'height';
        seed.values.height = pitch * turns;
        seed.touched.push('height');
      } else {
        seed.options.size = 'pitch';
      }
      const build = data.construction === 'in-place' ? 'exact' : 'sampled';
      seed.options.saved = build;
      seed.options.build = build;
      break;
    }
    case 'datum-point':
      if (data.definition.kind === 'offset') {
        const from = data.definition.from;
        if (from.type === 'datum-point') {
          // The earlier point stays the pick, as the command's own pick of
          // it would be: Done writes it back unless another is picked. One
          // that does not resolve now is still held, so the stored source
          // survives, and the handles stand at the world origin until it
          // resolves again.
          const at = ctx.datumPoint?.(from.datumFeatureId) ?? null;
          if (!at) missing.push('point');
          seed.slots.refs = [
            {
              kind: 'point',
              key: `datum-point:${from.datumFeatureId}`,
              source: { ...from },
              at: at ? { ...at } : { x: 0, y: 0, z: 0 }
            }
          ];
        }
        value('x', data.definition.offset.x);
        value('y', data.definition.offset.y);
        value('z', data.definition.offset.z);
      }
      break;
    case 'datum-csys':
      if (
        data.definition.kind === 'placement' &&
        data.definition.origin.type === 'point'
      ) {
        value('ox', data.definition.origin.point.x);
        value('oy', data.definition.origin.point.y);
        value('oz', data.definition.origin.point.z);
        value('rx', data.definition.rotationDeg.x);
        value('ry', data.definition.rotationDeg.y);
        value('rz', data.definition.rotationDeg.z);
      }
      break;
    case 'hole': {
      const face = ctx.face(
        data.targetBodyId,
        data.faceHash,
        data.faceReference
      );
      if (face) {
        // Its stored position is kept even when it does not resolve now;
        // the handles then stand on the face's anchor.
        const point =
          holeWorldPosition(face, data, ctx) ?? face.centroid ?? face.center;
        seed.slots.faces.push({
          ...face,
          ...(point ? { point } : {}),
          savedPosition: true
        });
      } else {
        missing.push('face');
      }
      value('diameter', data.diameter);
      value('depth', data.depth);
      value('counterboreDiameter', data.counterboreDiameter);
      value('counterboreDepth', data.counterboreDepth);
      value('countersinkDiameter', data.countersinkDiameter);
      value('countersinkAngleDeg', data.countersinkAngleDeg);
      // The stored position on the typed chips too, for setting it exactly.
      value('positionU', data.position.u);
      value('positionV', data.position.v);
      seed.options.depthMode = data.depthMode;
      seed.options.style = data.style;
      // M01 (schema v65): sized by a standard, which reopens as chosen.
      if (data.standard) {
        const { system, size, kind, fit } = data.standard;
        seed.options.standard = system;
        seed.options[system === 'iso' ? 'isoSize' : 'ansiSize'] = size;
        seed.options.holeFor = kind;
        if (kind === 'clearance') {
          seed.options[system === 'iso' ? 'fit' : 'ansiFit'] = fit ?? 'normal';
        }
      }
      // M01 (schema v66): tapped, its length on the arrow where it has one.
      if (data.tapped) {
        seed.options.tap = 'tapped';
        const clearance = data.tapped.clearance;
        seed.options.tapFit =
          clearance === undefined
            ? 'document'
            : clearance === 0
              ? 'exact'
              : 'stored';
        // U01: a clearance of its own reopens on a chip that says so, not
        // with no Thread fit chosen; picking another replaces it.
        if (seed.options.tapFit === 'stored') {
          seed.choices.tapFit = [{ value: 'stored', label: 'As saved' }];
        }
        value('tapLength', data.tapped.length);
        seed.options.tapForm = data.tapped.cosmetic ? 'cosmetic' : 'modeled';
      }
      // M01 (schema v64): drilled at sketch points, which reopen as picks.
      if (data.points) {
        seed.options.place = 'points';
        for (const pointId of data.points.pointIds) {
          seed.slots.path.push({
            sketchId: data.points.sketchId,
            entityId: pointId
          });
        }
      }
      break;
    }
    case 'gear': {
      const pitchValue =
        data.sizing === 'diametral-pitch'
          ? 'diametralPitch'
          : data.sizing === 'circular-pitch'
            ? 'circularPitch'
            : 'module';
      seed.options.sizing = data.sizing;
      value(pitchValue, data.pitch);
      value('teeth', data.teeth);
      value('pressureAngleDeg', data.pressureAngleDeg);
      value('profileShift', data.profileShift);
      value('backlash', data.backlash);
      value('phaseDeg', data.phaseDeg);
      value('helixAngleDeg', data.helixAngleDeg);
      if (data.hand) seed.options.hand = data.hand;
      if (data.herringbone) seed.options.helix = 'herringbone';
      if (data.targetBodyId !== undefined) {
        const face =
          typeof data.faceHash === 'number'
            ? ctx.face(data.targetBodyId, data.faceHash, data.faceReference)
            : null;
        if (face) seed.slots.faces.push(face);
        else missing.push('face');
        seed.options.side = data.gearType === 'internal' ? 'inside' : 'outside';
        seed.options.fit = data.fit ?? 'keep-diameter';
        // Teeth over part of the face (schema v55): their stored length and
        // offset; the end they start at is read back from `anchor`.
        value('faceWidth', data.faceWidth);
        value('offset', data.offset);
        break;
      }
      seed.options.gearType = data.gearType;
      if (data.gearType === 'worm') {
        value('starts', data.teeth);
      } else if (data.gearType === 'enveloping-worm') {
        value('starts', data.teeth);
        value('teeth', data.mateTeeth);
      } else if (
        data.gearType === 'worm-wheel' ||
        data.gearType === 'enveloping-wheel'
      ) {
        value('starts', data.mateTeeth);
      } else {
        value('mateTeeth', data.mateTeeth);
      }
      value('shaftAngleDeg', data.shaftAngleDeg);
      value('diameterFactor', data.diameterFactor);
      if (data.throated) seed.options.throat = 'throated';
      value('outsideDiameter', data.outsideDiameter);
      value('wormLength', data.wormLength);
      value('faceWidth', data.faceWidth);
      value('boreDiameter', data.boreDiameter);
      value('rimDiameter', data.rimDiameter);
      // The stored placement as a saved plane: kept as stored, expressions
      // and all, until another plane is picked.
      const resolved = (vector: ParametricVector3 | undefined) => {
        if (!vector) return null;
        const x = ctx.evaluate(vector.x);
        const y = ctx.evaluate(vector.y);
        const z = ctx.evaluate(vector.z);
        return x === null || y === null || z === null ? null : { x, y, z };
      };
      const origin = resolved(data.origin);
      const normal = resolved(data.axis);
      if (origin && normal && data.origin && data.axis) {
        const text = (vector: ParametricVector3) => ({
          x: String(vector.x),
          y: String(vector.y),
          z: String(vector.z)
        });
        seed.slots.plane = {
          kind: 'saved',
          origin,
          normal,
          fields: { origin: text(data.origin), normal: text(data.axis) }
        };
      } else {
        missing.push('plane');
      }
      break;
    }
    case 'standard-part': {
      // M17: the row as options, the length as a value, and the stored
      // placement as a saved plane, kept as stored until another is picked.
      const seeded = standardPartEditSeed(data, ctx.evaluate);
      Object.assign(seed.options, seeded.options);
      value('length', data.length);
      if (seeded.plane) seed.slots.plane = seeded.plane;
      else missing.push('plane');
      break;
    }
    case 'thread': {
      const face = ctx.face(
        data.targetBodyId,
        data.faceHash,
        data.faceReference
      );
      if (face) seed.slots.faces.push(face);
      else missing.push('face');
      Object.assign(
        seed.options,
        threadEditOptions(data, ctx.evaluate, ctx.units ?? 'mm')
      );
      value('majorDiameter', data.majorDiameter);
      value('pitch', data.pitch);
      value('depth', data.depth);
      value('crestWidth', data.crestWidth);
      value('upperFlankAngleDeg', data.upperFlankAngleDeg);
      value('lowerFlankAngleDeg', data.lowerFlankAngleDeg);
      value('clearance', data.clearance);
      value('starts', data.starts);
      value('length', data.length);
      value('offset', data.offset);
      value('phaseDeg', data.phaseDeg);
      value('chamferAngleDeg', data.chamferAngleDeg);
      break;
    }
    case 'sheet-metal': {
      Object.assign(seed.options, sheetMetalEditOptions(data));
      value('thickness', data.thickness);
      value('bendRadius', data.bendRadius);
      value('kFactor', data.kFactor);
      value('reliefWidth', data.relief?.width);
      value('reliefExtension', data.relief?.extension);
      // Every bend's line, in table order. One whose line is gone stays a
      // row (its rebuild says so) so it is removed on purpose, not lost.
      for (const bend of data.bends) {
        seed.slots.path.push({
          sketchId: bend.line.sketchId,
          entityId: bend.line.objectId
        });
        if (!ctx.curve(bend.line.sketchId, bend.line.objectId)) {
          missing.push('bend line');
        }
      }
      break;
    }
    case 'shell':
      faces(
        data.targetBodyId,
        data.openingFaceHashes,
        data.openingFaceReferences
      );
      value('thickness', data.thickness);
      break;
    case 'thicken':
      faces(
        data.targetBodyId,
        [data.faceHash],
        data.faceReference ? [data.faceReference] : undefined
      );
      value('thickness', data.thickness);
      break;
    case 'solid-offset': {
      // Any face names the body; its first planar one carries the handle.
      const face = ctx.anyFace(data.targetBodyId);
      if (face) seed.slots.faces.push(face);
      else missing.push('face');
      value('distance', data.distance);
      break;
    }
    case 'draft': {
      faces(data.targetBodyId, data.faceHashes, data.faceReferences);
      value('angle', data.angleDeg);
      // A preset pull is its preset; any other is typed, part by part, as
      // stored. The hinge was worked out from a choice the feature does not
      // store, so it opens typed too.
      seed.options.pull = presetPull(data.pullDirection) ?? 'custom';
      seed.options.neutral = 'custom';
      for (const axis of ['x', 'y', 'z'] as const) {
        value(`pull${axis.toUpperCase()}`, data.pullDirection[axis]);
        value(`neutral${axis.toUpperCase()}`, data.neutralPoint[axis]);
      }
      break;
    }
    case 'mirror':
    case 'split': {
      body(data.targetBodyId);
      if (data.featureKind === 'split' && data.tools?.length) {
        // M11 (v170): every tool but the last is held, in order; the last
        // is the plane, slid and re-picked as a one-plane Split's is.
        const planes = [data.plane, ...data.tools];
        seed.slots.splitTools = planes.slice(0, -1).map((plane) => {
          const fields = isDatumPlaneRef(plane)
            ? {
                origin: { x: '0', y: '0', z: '0' },
                normal: { x: '0', y: '0', z: '1' },
                datumFeatureId: plane.datumFeatureId
              }
            : {
                origin: {
                  x: String(plane.origin.x),
                  y: String(plane.origin.y),
                  z: String(plane.origin.z)
                },
                normal: {
                  x: String(plane.normal.x),
                  y: String(plane.normal.y),
                  z: String(plane.normal.z)
                }
              };
          return { fields, label: splitToolLabel(fields) };
        });
        seedPlane(planes.at(-1)!);
      } else {
        seedPlane(data.plane);
      }
      if (data.featureKind === 'split') {
        seed.options.keepOriginal = data.keepOriginal ? 'yes' : 'no';
      }
      break;
    }
    case 'boolean': {
      // A body with no shape to measure is left for a new pick: in a list
      // nothing could click it back out.
      seed.slots.bodies.push(
        ...inOrder(
          data.targetBodyIds.map((bodyId) => {
            const picked = ctx.body(bodyId);
            if (!picked) {
              missing.push('body');
              unbuilt.push(bodyId);
            }
            return picked;
          }),
          'bodies'
        )
      );
      seed.options.operation = data.operation;
      seed.options.keepOriginals = data.keepOriginals ?? 'none';
      break;
    }
    case 'transform': {
      const picked = ctx.body(data.targetBodyId);
      if (tool === 'scale') {
        value('factor', data.transform.scale);
        // The pivot as stored: typed, part by part, or (absent) the origin.
        const pivot = data.transform.pivot;
        seed.options.pivot = pivot ? 'typed' : 'origin';
        if (pivot) {
          value('pivotX', pivot.x);
          value('pivotY', pivot.y);
          value('pivotZ', pivot.z);
        }
        // The box shown is the body's after the scale: the handle works on
        // the body before it, about the pivot the feature stores.
        const factor = seed.values.factor ?? 1;
        // A copy leaves its source as it was, but a later in-place step may
        // still have moved it: the box is taken back through those alone.
        seed.slots.bodies.push(
          picked && factor > 0
            ? inPlaceEditBodyBox(
                picked,
                data,
                ctx,
                ctx.laterTransforms ?? [],
                !isFeatureSuppressed(feature)
              )
            : (picked ?? {
                bodyId: data.targetBodyId,
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 }
              })
        );
      } else if (data.axisRotation) {
        seed.slots.axisId = `datum:${data.axisRotation.axis.datumFeatureId}`;
        value('angle', data.axisRotation.angleDeg);
        // The model shows the body turned: the angle's rig works from the
        // body before the turn (a copy's source was never turned by it, but
        // may have been by a later step).
        seed.slots.bodies.push(
          picked
            ? inPlaceEditBodyBox(
                picked,
                data,
                ctx,
                ctx.laterTransforms ?? [],
                !isFeatureSuppressed(feature)
              )
            : (picked ?? {
                bodyId: data.targetBodyId,
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 }
              })
        );
      } else {
        body(data.targetBodyId);
      }
      // A copy owns its own body: an edit cannot turn it into a Move, or
      // back, so the choice is shown as it is and not offered.
      seed.options.copy = data.copy ? 'yes' : 'no';
      seed.lockedOptions.push('copy');
      break;
    }
    case 'fillet':
    case 'chamfer': {
      // The stored edge set, in its order, each with the lineage name it was
      // stored with (or none): an untouched edit writes the same set back.
      const named = data.edgeReferences?.length === data.edgeHashes.length;
      data.edgeHashes.forEach((hash, index) => {
        // By hash, as the build and validation pair them, then by place
        // (review): a list stored in another order keeps each edge's name.
        const stored =
          data.edgeReferences?.find(
            (reference) => reference.currentHash === hash
          ) ?? (named ? data.edgeReferences![index]! : undefined);
        const edge = ctx.edge(data.targetBodyId, hash, stored);
        // An edge that no longer resolves is left out, as a face or a path
        // curve is: a click then picks its replacement rather than adding
        // to a set nothing can build.
        if (!edge) {
          missing.push('edge');
          return;
        }
        const { reference: _current, ...placed } = edge;
        // Placed where the edge is now (found by name if its hash moved),
        // but stored back as it was stored. Its live curve stays, so a
        // hash-only variable fillet on a rim still meets the straight-edge
        // gate (#3171).
        seed.slots.edges.push({
          ...placed,
          hash,
          ...(stored ? { reference: stored } : {})
        });
      });
      if (data.featureKind === 'fillet') {
        value('radius', data.radius);
        if (data.endRadius !== undefined) {
          value('endRadius', data.endRadius);
          seed.options.law = data.radiusLaw ?? 'linear';
          // M03 (v151): each corner's stored radius into its value, the
          // corners counted as the tool counts them from the same picks.
          // Only when every stored edge is still there in its place: the
          // entries index the stored edge list.
          const vertices =
            data.vertexRadii &&
            seed.slots.edges.length === data.edgeHashes.length
              ? filletSelectionVertices(seed.slots.edges)
              : null;
          // M03 (v152): a fillet holds one interior station, the one the
          // editor holds.
          if (data.radiusStations?.[0]) {
            seed.options.radiusAt = 'along';
            value('midRadius', data.radiusStations[0].radius);
            value('midAt', data.radiusStations[0].at * 100);
          }
          // Each edge keeps its stored run (review), over the way it is
          // drawn now, until it is picked again: an edge an upstream edit
          // turned then writes the same fillet back, which the build refuses
          // by name, rather than a run read off the turned edge that would
          // swap its radii end for end. Kept on the pick, not by moving its
          // drawn ends, so the pick refresh after a rebuild keeps it too, and
          // the handles stand on the edge as it is (#2286). Each edge by its
          // own stored hash: an edge that no longer resolves leaves the
          // list, and the rest keep their own runs (review).
          if (data.vertexRadii || data.radiusStations) {
            seed.slots.edges.forEach((pick) => {
              const run = data.edgeRuns?.[data.edgeHashes.indexOf(pick.hash)];
              if (run !== undefined) pick.run = run;
            });
          }
          if (data.vertexRadii && vertices) {
            seed.options.radiusAt = 'vertices';
            vertices.forEach((vertex, index) => {
              if (index >= FILLET_VERTEX_SLOTS) return;
              const stored = data.vertexRadii!.find((entry) =>
                vertex.ends.some(
                  (end) => end.edge === entry.edge && end.end === entry.end
                )
              );
              if (stored) {
                value(filletVertexValueId(index), stored.radius);
                return;
              }
              // A corner with no entry kept what the start and end radii
              // gave it, which depends on the way its edge ran (review):
              // seed that, so an untouched Done writes the same fillet back.
              const [first] = vertex.ends;
              const run = first ? data.edgeRuns?.[first.edge] : undefined;
              if (first && run !== undefined) {
                const atStart = run ? first.end === 0 : first.end === 1;
                value(
                  filletVertexValueId(index),
                  atStart ? data.radius : data.endRadius!
                );
              }
            });
          }
        } else {
          seed.options.law = 'constant';
        }
      } else {
        value('distance', data.distance);
        if (data.angleDeg !== undefined) {
          value('angle', data.angleDeg);
          seed.options.shape = 'angle';
        } else if (data.distance2 !== undefined) {
          value('distance2', data.distance2);
          seed.options.shape = 'two';
        } else {
          seed.options.shape = 'equal';
        }
      }
      break;
    }
    case 'pattern': {
      if (data.sourceFeatureIds) {
        // M02: each repeated feature stands as one of its faces, as a click
        // picked it; one the body no longer shows is left to pick again.
        seed.options.repeat = 'features';
        const unseen: string[] = [];
        for (const featureId of data.sourceFeatureIds) {
          const face = ctx.featureFace?.(data.targetBodyId, featureId);
          if (face) seed.slots.faces.push(face);
          else unseen.push(featureId);
        }
        // One whose faces the model no longer shows (a boss a later cut
        // removed) cannot be clicked back in or out: it is kept as stored,
        // never dropped by an edit that only changed the spacing.
        if (unseen.length > 0) seed.options.keepSources = unseen.join(',');
      } else {
        body(data.targetBodyId);
      }
      if (data.skippedInstances?.length) {
        seed.options.skip = data.skippedInstances.join(',');
      }
      if (data.patternKind === 'points') {
        // M02 (schema v63): the picked points, the original's left out: it
        // stays the reference the edit keeps.
        for (const pointId of data.points?.pointIds ?? []) {
          if (pointId === data.points?.referencePointId) continue;
          seed.slots.path.push({
            sketchId: data.points!.sketchId,
            entityId: pointId
          });
        }
        break;
      }
      if (data.patternKind === 'mirror') {
        if (data.mirrorPlane) seedPlane(data.mirrorPlane);
        break;
      }
      value('count', data.count);
      if (data.patternKind === 'path') {
        // M02 (schema v112): the path's curves as picks; its stored start
        // is the one the tool keeps while they stay the same curves.
        value('spacing', data.spacing);
        for (const entityId of data.path?.entityIds ?? []) {
          seed.slots.path.push({ sketchId: data.path!.sketchId, entityId });
        }
        if (data.path?.orientation === 'tangent')
          seed.options.orient = 'tangent';
        // Start names an end of the path as it stands, read once the picks
        // do (the tool's editOptions); until then the stored start holds.
        delete seed.options.start;
        break;
      }
      if (data.patternKind === 'linear') {
        // M02 (schema v120): a total length reopens as Total.
        if (data.spacingMode === 'total') {
          seed.options.extent = 'total';
          value('total', data.spacing);
        } else {
          value('spacing', data.spacing);
        }
        if (data.direction) {
          // Its repeat vector as stored, each part on its own chip.
          seed.options.axis = 'custom';
          value('dirX', data.direction.x);
          value('dirY', data.direction.y);
          value('dirZ', data.direction.z);
        } else {
          seed.options.axis = data.axis;
        }
      } else if (data.patternKind === 'circular') {
        value('angle', data.angleDeg);
        // Stored as a total: a switch to Fixed step starts from the step the
        // copies stand at now.
        const total = seed.values.angle;
        const count =
          typeof data.count === 'number'
            ? data.count
            : ctx.evaluate(data.count);
        if (total !== undefined && count !== null && count >= 2) {
          seed.values.step =
            Math.abs(Math.abs(total) - 360) <= 1e-9
              ? total / count
              : total / (count - 1);
        }
        seed.slots.axisId = data.axisRef
          ? `datum:${data.axisRef.datumFeatureId}`
          : `world-${data.axis}`;
        // M02 (schema v163).
        if (data.orientation === 'uniform')
          seed.options.orientation = 'uniform';
      } else {
        value('spacing', data.spacing);
        // Absent, the second spacing and count follow the first's (the
        // tool's defaults), not a copy of them that an edit would leave
        // behind.
        value('spacing2', data.spacing2);
        value('count2', data.count2);
        seed.options.axis = data.axis;
        seed.options.axis2 = data.axis2 ?? 'y';
        // M02 (schema v163): the third direction, its depth as stored.
        if (data.axis3) {
          seed.options.axis3 = data.axis3;
          value('count3', data.count3);
          if (data.spacingMode3 === 'total') {
            seed.options.extent3 = 'total';
            value('total3', data.spacing3);
          } else {
            value('spacing3', data.spacing3);
          }
        }
      }
      break;
    }
    default:
      return null;
  }
  const ownCode = ctx.ownRefusal?.code;
  if (
    ctx.ownRefusal &&
    TARGET_BODY_PICK_TOOLS.has(tool) &&
    ownCode !== undefined &&
    TARGET_BODY_MISSING_CODES.has(ownCode)
  ) {
    // Nothing resolved and nothing can be picked: no slot is held, and no
    // "pick it again" notice asks for a pick on a body that is not there.
    seed.targetMissing = ctx.ownRefusal;
    seed.slots = { ...seed.slots, faces: [], edges: [], bodies: [] };
    return { tool, seed };
  }
  if (ctx.ownRefusal && unbuilt.length > 0) {
    // A boolean whose operand is not built: its list still takes another
    // body, so the re-pick stays, but it names the body that is missing and
    // the way to restore it.
    const named = editOperandMissingNotice(
      ctx.ownRefusal,
      feature.name,
      unbuilt.map((bodyId) => ctx.bodyName?.(bodyId) ?? null),
      repick.length > 0
    );
    if (named) {
      seed.notice = named;
      seed.missingOperands = [...unbuilt];
      return { tool, seed };
    }
  }
  if (tool === 'scale' && ctx.laterReshapes) {
    seed.reshapedLater = true;
    seed.notice = `${feature.name}: a later edit reshapes this body · type the factor on its chip.`;
  }
  if (missing.length > 0) {
    const what = [...new Set(missing)].join(' and ');
    seed.notice =
      repick.length > 0
        ? `${feature.name}: its saved ${what} no longer resolves · pick its ${repick.join(' and ')} again, in order.`
        : `${feature.name}: its saved ${what} no longer resolves · pick it again.`;
  }
  return { tool, seed };
}

function evaluated(
  vector: ParametricVector3,
  ctx: InPlaceEditContext
): Vector3 | null {
  const x = ctx.evaluate(vector.x);
  const y = ctx.evaluate(vector.y);
  const z = ctx.evaluate(vector.z);
  return x === null || y === null || z === null ? null : { x, y, z };
}

const PRESET_PULLS: Record<string, [number, number, number]> = {
  '+Z': [0, 0, 1],
  '-Z': [0, 0, -1],
  '+X': [1, 0, 0],
  '-X': [-1, 0, 0],
  '+Y': [0, 1, 0],
  '-Y': [0, -1, 0]
};

/** The Options preset a stored pull is, written as plain numbers; else null. */
function presetPull(pull: ParametricVector3): string | null {
  const stored = [pull.x, pull.y, pull.z];
  if (!stored.every((part) => typeof part === 'number')) return null;
  for (const [name, preset] of Object.entries(PRESET_PULLS)) {
    if (preset.every((part, index) => part === stored[index])) return name;
  }
  return null;
}

/** Where a stored hole stands on its face, in world space. */
/** Where a stored hole stands on `face`: its saved position, in the world. */
export function holeWorldPosition(
  face: FacePick,
  data: Extract<FeatureData, { featureKind: 'hole' }>,
  ctx: Pick<InPlaceEditContext, 'evaluate'>
): Vector3 | null {
  const anchor = holeAnchorPoint(face, savedHoleAnchor(data.positionAnchor));
  const axes = face.normal ? holePositionAxes(face.normal) : null;
  const u = ctx.evaluate(data.position.u);
  const v = ctx.evaluate(data.position.v);
  if (!anchor || !axes || u === null || v === null) return null;
  return {
    x: anchor.x + axes.u.x * u + axes.v.x * v,
    y: anchor.y + axes.u.y * u + axes.v.y * v,
    z: anchor.z + axes.u.z * u + axes.v.z * v
  };
}

/** `point` turned `angleDeg` about `line` (Rodrigues). */
function turnPoint(
  point: Vector3,
  line: { origin: Vector3; direction: Vector3 },
  angleDeg: number
): Vector3 {
  const length = Math.hypot(
    line.direction.x,
    line.direction.y,
    line.direction.z
  );
  if (!(length > 0)) return point;
  const k = {
    x: line.direction.x / length,
    y: line.direction.y / length,
    z: line.direction.z / length
  };
  const angle = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const v = {
    x: point.x - line.origin.x,
    y: point.y - line.origin.y,
    z: point.z - line.origin.z
  };
  const dot = k.x * v.x + k.y * v.y + k.z * v.z;
  const cross = {
    x: k.y * v.z - k.z * v.y,
    y: k.z * v.x - k.x * v.z,
    z: k.x * v.y - k.y * v.x
  };
  return {
    x: line.origin.x + v.x * cos + cross.x * sin + k.x * dot * (1 - cos),
    y: line.origin.y + v.y * cos + cross.y * sin + k.y * dot * (1 - cos),
    z: line.origin.z + v.z * cos + cross.z * sin + k.z * dot * (1 - cos)
  };
}

function boxCorners(body: BodyPick): Vector3[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => ({
    x: bits & 1 ? body.max.x : body.min.x,
    y: bits & 2 ? body.max.y : body.min.y,
    z: bits & 4 ? body.max.z : body.min.z
  }));
}

/** The box around `points`, rounded off float noise (never a −0). */
function boxOf(bodyId: BodyId, points: readonly Vector3[]): BodyPick {
  const round = (value: number) => Math.round(value * 1e9) / 1e9 + 0;
  const extreme = (
    axis: 'x' | 'y' | 'z',
    pick: (...values: number[]) => number
  ) => round(pick(...points.map((point) => point[axis])));
  return {
    bodyId,
    min: {
      x: extreme('x', Math.min),
      y: extreme('y', Math.min),
      z: extreme('z', Math.min)
    },
    max: {
      x: extreme('x', Math.max),
      y: extreme('y', Math.max),
      z: extreme('z', Math.max)
    }
  };
}

const AXIS_DIRECTIONS = {
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 }
} as const;

/**
 * The `updateFeature` patch an edit's request writes, for every request but
 * a face operation's and a fillet's or chamfer's (App runs those through the
 * cards' own builders, `modelingFeatureUpdate` and `edgeModifierCommand`). Keys the command does not show are left out, so
 * the patch keeps them as stored. A picked axis is the datum App adds for it
 * first (`resolveNewAxis`).
 */
export function inPlaceFeatureUpdate(
  seed: Pick<InPlaceEditSeed, 'featureId' | 'name' | 'data'>,
  request: Exclude<
    ResolvedInPlaceRequest,
    { tool: 'modeling' | 'edge-modifier' }
  >
): FeatureUpdateInput | null {
  const { featureId, name, data: saved } = seed;
  switch (request.tool) {
    case 'revolve': {
      if (saved.featureKind !== 'revolve') return null;
      const datum =
        'datumFeatureId' in request.axis ? request.axis.datumFeatureId : null;
      // A stored angle cannot be cleared, so a full turn is written as 360
      // once one is stored; a revolve that never had one keeps it absent.
      const angle =
        request.angleDeg ?? (saved.angleDeg === undefined ? undefined : 360);
      const clear = [
        ...(datum ? [] : ['axisRef']),
        ...(request.profile === undefined && saved.profile !== undefined
          ? ['profile']
          : [])
      ];
      return {
        featureId,
        name,
        data: {
          featureKind: 'revolve',
          ...request.profileOperation,
          sketchId: request.sketchId,
          // A datum axis leaves the sketch axis it replaces as stored.
          ...('axis' in request.axis ? { axis: request.axis.axis } : {}),
          ...(datum
            ? { axisRef: { type: 'datum-axis', datumFeatureId: datum } }
            : {}),
          ...(angle === undefined ? {} : { angleDeg: angle }),
          ...(request.profile ? { profile: request.profile } : {})
        },
        ...(clear.length > 0 ? { clearData: clear } : {})
      };
    }
    case 'loft':
      return {
        featureId,
        name,
        data: {
          featureKind: 'loft',
          ...request.profileOperation,
          sections: request.sections,
          mode: request.mode,
          ...(request.endPoint ? { endPoint: request.endPoint } : {}),
          ...(request.guides ? { guides: request.guides as never } : {})
        },
        // M04 (v133): the card shows no connections; stored ones are kept
        // only while the sections are the same, in the same order, and no
        // guide replaces them. A connection names a vertex of the section at
        // its index, so a reorder or a swapped section would move it.
        ...((): { clearData?: string[] } => {
          const stored = saved.featureKind === 'loft' ? saved : null;
          const sameSections =
            stored !== null &&
            stored.sections.length === request.sections.length &&
            stored.sections.every(
              (section, index) =>
                JSON.stringify(section) ===
                JSON.stringify(request.sections[index])
            );
          const clear = [
            ...(request.endPoint ? [] : ['endPoint']),
            ...(request.guides || stored?.guides === undefined
              ? []
              : ['guides']),
            ...(stored?.connections !== undefined &&
            (request.guides !== undefined ||
              request.endPoint !== undefined ||
              !sameSections)
              ? ['connections']
              : [])
          ];
          return clear.length > 0 ? { clearData: clear } : {};
        })()
      };
    case 'sweep':
      return {
        featureId,
        name,
        data: {
          featureKind: 'sweep',
          ...request.profileOperation,
          profile: request.profile,
          path: {
            sketchId: request.path.sketchId,
            entityIds: request.path.entityIds
          } as Extract<FeatureData, { featureKind: 'sweep' }>['path'],
          mode: request.mode,
          ...(request.guide
            ? {
                guide: {
                  sketchId: request.guide.sketchId,
                  entityIds: request.guide.entityIds
                } as Extract<FeatureData, { featureKind: 'sweep' }>['path']
              }
            : {}),
          ...(request.construction
            ? { construction: request.construction }
            : {}),
          ...(request.twistDeg === undefined
            ? {}
            : { twistDeg: request.twistDeg }),
          ...(request.endScale === undefined
            ? {}
            : { endScale: request.endScale }),
          ...(request.orientation === undefined
            ? {}
            : { orientation: request.orientation }),
          ...(request.cornerRadius === undefined
            ? {}
            : { cornerRadius: request.cornerRadius }),
          ...(request.profilePosition === undefined
            ? {}
            : { profilePosition: request.profilePosition }),
          ...(request.pathOrder === undefined
            ? {}
            : { pathOrder: request.pathOrder })
        },
        // An absent construction keeps a sampled sweep sampled. Exact
        // construction is written explicitly and cannot be cleared; an
        // absent rail, twist or scale clears what was stored (M04, v132).
        ...((): { clearData?: string[] } => {
          const stored = saved.featureKind === 'sweep' ? saved : null;
          const clear = [
            ...(request.guide ? [] : ['guide']),
            ...(request.twistDeg === undefined && stored?.twistDeg !== undefined
              ? ['twistDeg']
              : []),
            ...(request.endScale === undefined && stored?.endScale !== undefined
              ? ['endScale']
              : []),
            ...(request.orientation === undefined &&
            stored?.orientation !== undefined
              ? ['orientation']
              : []),
            ...(request.cornerRadius === undefined &&
            stored?.cornerRadius !== undefined
              ? ['cornerRadius']
              : []),
            ...(request.profilePosition === undefined &&
            stored?.profilePosition !== undefined
              ? ['profilePosition']
              : []),
            // #2841: an exact sweep takes no path order.
            ...(request.pathOrder === undefined &&
            stored?.pathOrder !== undefined
              ? ['pathOrder']
              : [])
          ];
          return clear.length ? { clearData: clear } : {};
        })()
      };
    case 'datum-point':
    case 'datum-csys':
      if (saved.featureKind !== request.tool) return null;
      return {
        featureId,
        name,
        data: { featureKind: request.tool, definition: request.definition }
      } as FeatureUpdateInput;
    case 'rib':
      if (saved.featureKind !== 'rib') return null;
      return {
        featureId,
        name,
        data: {
          featureKind: 'rib',
          targetBodyId: request.targetBodyId,
          profile: {
            sketchId: request.profile.sketchId,
            entityIds: request.profile.entityIds
          } as Extract<FeatureData, { featureKind: 'rib' }>['profile'],
          thickness: request.thickness,
          thicknessSide: request.thicknessSide,
          direction: request.direction,
          ...(request.flip ? { flip: true } : {})
        },
        // #2336: only a stored flip needs clearing; an unflipped rib sends
        // no clear, so an untouched edit writes it back as stored.
        ...(!request.flip && saved.flip !== undefined
          ? { clearData: ['flip'] }
          : {})
      };
    case 'wrap':
      if (saved.featureKind !== 'wrap') return null;
      return {
        featureId,
        name,
        data: {
          featureKind: 'wrap',
          targetBodyId: request.targetBodyId,
          faceReference: request.faceReference,
          sketchId: request.sketchId,
          profiles: request.profiles,
          depth: request.depth,
          mode: request.mode,
          ...(request.rotationDeg === undefined
            ? {}
            : { rotationDeg: request.rotationDeg }),
          ...(request.axialOffset === undefined
            ? {}
            : { axialOffset: request.axialOffset })
        },
        clearData: [
          ...(request.rotationDeg === undefined ? ['rotationDeg'] : []),
          ...(request.axialOffset === undefined ? ['axialOffset'] : [])
        ]
      };
    case 'gear': {
      if (saved.featureKind !== 'gear') return null;
      // Optional fields the edit no longer sets go back to their defaults.
      const optional = [
        'pitch',
        'pressureAngleDeg',
        'profileShift',
        'backlash',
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
        'fit',
        'faceWidth',
        'offset',
        'anchor'
      ] as const;
      const clear = optional.filter(
        (key) => saved[key] !== undefined && request.gear[key] === undefined
      );
      return {
        featureId,
        name,
        data: { featureKind: 'gear', ...request.gear },
        ...(clear.length > 0 ? { clearData: [...clear] } : {})
      };
    }
    case 'standard-part': {
      if (saved.featureKind !== 'standard-part') return null;
      // A screw's head, a length, a hole or a thread go when the edit no
      // longer sets them.
      const clear = (
        ['head', 'length', 'xDirection', 'hole', 'thread'] as const
      ).filter(
        (key) => saved[key] !== undefined && request.part[key] === undefined
      );
      return {
        featureId,
        name,
        data: { featureKind: 'standard-part', ...request.part },
        ...(clear.length > 0 ? { clearData: [...clear] } : {})
      };
    }
    case 'sheet-metal': {
      if (saved.featureKind !== 'sheet-metal') return null;
      // Optional fields the edit no longer sets go back to their defaults.
      const clear = sheetMetalCleared(saved, request.sheet);
      return {
        featureId,
        name,
        data: { featureKind: 'sheet-metal', ...request.sheet },
        ...(clear.length > 0 ? { clearData: [...clear] } : {})
      };
    }
    case 'thread': {
      if (saved.featureKind !== 'thread') return null;
      // Optional fields the edit no longer sets go back to the face or their
      // defaults; a face picked again without a reference drops the old one.
      const optional = [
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
      ] as const;
      const clear = optional.filter(
        (key) => saved[key] !== undefined && request.thread[key] === undefined
      );
      return {
        featureId,
        name,
        data: { featureKind: 'thread', ...request.thread },
        ...(clear.length > 0 ? { clearData: [...clear] } : {})
      };
    }
    case 'helical-sweep':
      return {
        featureId,
        name,
        data: {
          featureKind: 'helical-sweep',
          profile: request.profile,
          axisOrigin: request.axisOrigin,
          axisDirection: request.axisDirection,
          radius: request.radius,
          pitch: request.pitch,
          turns: request.turns,
          ...(request.construction === undefined
            ? {}
            : { construction: request.construction })
        }
      };
    case 'boolean':
      return {
        featureId,
        name,
        data: {
          featureKind: 'boolean',
          operation: request.operation,
          targetBodyIds: request.targetBodyIds,
          ...(request.keepOriginals
            ? { keepOriginals: request.keepOriginals }
            : {})
        },
        // M11: consuming every input is the absent field.
        ...(request.keepOriginals ? {} : { clearData: ['keepOriginals'] })
      };
    case 'transform': {
      if (saved.featureKind !== 'transform') return null;
      // The stored transform stands; the edit changes a scale's factor and
      // pivot (the origin is the absent one) or a turn.
      const { pivot: _pivot, ...unpivoted } = saved.transform;
      return {
        featureId,
        name,
        data: {
          featureKind: 'transform',
          targetBodyId: request.targetBodyId,
          transform:
            request.scale !== undefined
              ? {
                  ...unpivoted,
                  scale: request.scale,
                  ...(request.pivot ? { pivot: request.pivot } : {})
                }
              : saved.transform,
          ...(request.axisRotation
            ? { axisRotation: request.axisRotation }
            : {})
        }
      };
    }
    case 'pattern': {
      if (saved.featureKind !== 'pattern') return null;
      // A stored repeat vector cannot be cleared: choosing a world axis
      // instead writes that axis as the vector.
      const direction =
        request.direction ??
        (saved.direction && request.patternKind === 'linear'
          ? { ...AXIS_DIRECTIONS[request.axis] }
          : undefined);
      const orientation =
        request.orientation ??
        (saved.orientation === 'rotated' && request.patternKind === 'circular'
          ? ('rotated' as const)
          : undefined);
      return {
        featureId,
        name,
        data: {
          featureKind: 'pattern',
          targetBodyId: request.targetBodyId,
          patternKind: request.patternKind,
          count: request.count,
          // A datum axis leaves the world axis it replaces as stored.
          ...(request.patternKind === 'circular' && request.axisRef
            ? {}
            : { axis: request.axis }),
          ...(request.spacing !== undefined
            ? { spacing: request.spacing }
            : {}),
          ...(request.angleDeg !== undefined
            ? { angleDeg: request.angleDeg }
            : {}),
          ...(direction ? { direction } : {}),
          // A grid's second direction left absent reads as Y, its spacing
          // and count as the first's: while the edit still says so, it stays
          // absent, so an untouched Done writes the pattern back as stored.
          ...(request.axis2 !== undefined &&
          !(saved.axis2 === undefined && request.axis2 === 'y')
            ? { axis2: request.axis2 }
            : {}),
          // A second spacing or count still following the first is not in
          // the request (see the grid tool), so it stays absent.
          ...(request.spacing2 !== undefined
            ? { spacing2: request.spacing2 }
            : {}),
          ...(request.count2 !== undefined ? { count2: request.count2 } : {}),
          ...(request.axisRef ? { axisRef: request.axisRef } : {}),
          ...(request.sourceFeatureIds
            ? { sourceFeatureIds: request.sourceFeatureIds }
            : {}),
          ...(request.skippedInstances
            ? { skippedInstances: request.skippedInstances }
            : {}),
          ...(request.points ? { points: request.points } : {}),
          ...(request.path ? { path: request.path } : {}),
          ...(request.mirrorPlane ? { mirrorPlane: request.mirrorPlane } : {}),
          ...(request.spacingMode ? { spacingMode: request.spacingMode } : {}),
          // M02 (schema v163): an orientation stored as 'rotated' stays so
          // while the edit keeps the copies turned.
          ...(orientation ? { orientation } : {}),
          ...(request.axis3
            ? {
                axis3: request.axis3,
                ...(request.count3 !== undefined
                  ? { count3: request.count3 }
                  : {}),
                ...(request.spacing3 !== undefined
                  ? { spacing3: request.spacing3 }
                  : {}),
                ...(request.spacingMode3
                  ? { spacingMode3: request.spacingMode3 }
                  : {})
              }
            : {})
        },
        // R01: the world axis is the absent datum axis. M02: a pattern turned
        // back to its body, or with every copy back, stores neither list.
        ...(() => {
          const cleared = [
            ...(request.axisRef || request.patternKind !== 'circular'
              ? []
              : ['axisRef']),
            ...(saved.sourceFeatureIds && !request.sourceFeatureIds
              ? ['sourceFeatureIds']
              : []),
            ...(saved.skippedInstances && !request.skippedInstances
              ? ['skippedInstances']
              : []),
            // M02 (schema v120): back to the spacing between copies.
            ...(saved.spacingMode && !request.spacingMode
              ? ['spacingMode']
              : []),
            // M02 (schema v163): turned again, and back to one layer or to
            // the spacing between layers.
            ...(saved.orientation && !orientation ? ['orientation'] : []),
            ...(['axis3', 'count3', 'spacing3'] as const).filter(
              (key) => saved[key] !== undefined && !request.axis3
            ),
            ...(saved.spacingMode3 && !request.spacingMode3
              ? ['spacingMode3']
              : [])
          ];
          return cleared.length > 0 ? { clearData: cleared } : {};
        })()
      };
    }
    default:
      // A datum or a picture edits in its own card, not in place.
      return null;
  }
}

/**
 * #3024: the bodies the viewport leaves out while `feature` is being edited.
 * The edit draws the bodies it rebuilds even when they are hidden, so what
 * Done would commit is on screen before it is pressed: an untouched Done can
 * change a solid (a sampled sweep saved before #2841 is chained on its next
 * edit), and a hidden preview would let that land unseen. Only the drawing
 * changes; the hidden set itself, and what lists the body as hidden, stand,
 * so the body is hidden again once the edit ends. `hidden` comes back as is
 * when the edit reveals nothing.
 */
export function inPlaceEditDrawnHiddenBodyIds(
  hidden: ReadonlySet<string>,
  feature: FeatureNode | null | undefined
): ReadonlySet<string> {
  const shown: string[] = feature ? featureResultBodyIds(feature) : [];
  return shown.some((id) => hidden.has(id))
    ? new Set([...hidden].filter((id) => !shown.includes(id)))
    : hidden;
}

/**
 * The sketches a feature was built from, as it stores them: an edit shows
 * them even when a saved pick no longer resolves, since that is when the
 * replacement has to be clicked.
 */
export function inPlaceEditSourceSketchIds(data: FeatureData): SketchId[] {
  switch (data.featureKind) {
    case 'revolve':
      return [data.sketchId];
    case 'loft':
      return data.sections.map((section) => section.sketchId);
    case 'sweep':
      return [
        data.profile.sketchId,
        data.path.sketchId,
        ...(data.guide ? [data.guide.sketchId] : [])
      ];
    case 'helical-sweep':
      return [data.profile.sketchId];
    case 'rib':
      return [data.profile.sketchId];
    case 'wrap':
      return [data.sketchId];
    // M16: the blank's sketch, and each bend line's.
    case 'sheet-metal':
      return [
        ...new Set([
          data.sketchId,
          ...data.bends.map((bend) => bend.line.sketchId)
        ])
      ];
    // The in-place Extrude edits an extrude (U09): its profile's sketch.
    case 'extrude':
      return [data.sketchId];
    // M02: a pattern on sketch points shows the sketch its points are on,
    // and so does an M01 hole drilled at them.
    case 'pattern':
      // M02: a pattern along a path shows the sketch its curves are on.
      if (data.path) return [data.path.sketchId];
      return data.points ? [data.points.sketchId] : [];
    case 'hole':
      return data.points ? [data.points.sketchId] : [];
    default:
      return [];
  }
}

/** Features that reshape the one body they take, adding no other's material. */
const SINGLE_LINEAGE_KINDS = new Set<FeatureData['featureKind']>([
  'fillet',
  'chamfer',
  'hole',
  'shell',
  'draft',
  'thicken',
  'solid-offset',
  'rib',
  'wrap',
  'split',
  'transform',
  'mirror',
  'pattern',
  'direct-edit'
]);

function bodyInputs(data: FeatureData): BodyId[] {
  if ('targetBodyIds' in data) return [...data.targetBodyIds];
  return 'targetBodyId' in data && data.targetBodyId ? [data.targetBodyId] : [];
}

/**
 * The bodies an edited feature's result became: its own, and every body a
 * later feature built from them. `mixed` are those another body's material
 * joined on the way (a union, an extrude added into it), whose faces may
 * have come from that other body; `pure` are the rest.
 */
export function inPlaceEditLineage(
  document: ProjectDocument,
  featureId: FeatureId,
  ownBodyIds: readonly BodyId[]
): { pure: Set<BodyId>; mixed: Set<BodyId> } {
  const history = featureHistory(document);
  const pure = new Set<BodyId>(ownBodyIds);
  const mixed = new Set<BodyId>();
  const feature = history.features.find(
    (candidate) => candidate.featureId === featureId
  );
  if (!feature) return { pure, mixed };
  for (const bodyId of featureResultBodyIds(feature)) pure.add(bodyId);
  for (const later of history.downstream(featureId)) {
    const inputs = bodyInputs(later.data);
    const fromLineage = inputs.filter(
      (bodyId) => pure.has(bodyId) || mixed.has(bodyId)
    );
    // Built from the result only through a sketch or a datum: not its body.
    if (fromLineage.length === 0) continue;
    const joined =
      !SINGLE_LINEAGE_KINDS.has(later.data.featureKind) ||
      fromLineage.length < inputs.length ||
      fromLineage.some((bodyId) => mixed.has(bodyId));
    for (const bodyId of featureResultBodyIds(later)) {
      (joined ? mixed : pure).add(bodyId);
    }
  }
  return { pure, mixed };
}

/**
 * A transform written to change nothing (a Scale of 1, a Move of zero, a
 * turn of 0°): its body stands where it was. A stored expression may say
 * otherwise, so only plain zeros and ones count.
 */
function isIdentityTransform(data: FeatureData): boolean {
  if (data.featureKind !== 'transform') return false;
  const zero = (part: ParamValue) => part === 0 || part === '0';
  const still = (vector: ParametricVector3) =>
    zero(vector.x) && zero(vector.y) && zero(vector.z);
  const { translation, rotationDeg, scale } = data.transform;
  return (
    still(translation) &&
    still(rotationDeg) &&
    (scale === undefined || scale === 1 || scale === '1') &&
    (!data.axisRotation || zero(data.axisRotation.angleDeg)) &&
    // M10 (schema v168): an Align by references moves the body by datums,
    // and so does an Align to a coordinate system with zero offsets.
    !data.referenceAlign &&
    !data.csysAlign
  );
}

/**
 * The bodies a later feature moved from where `featureId` made them: a
 * transform (in place or a copy), a mirror, a pattern, and anything built
 * on one of those. A click on one of them does not land where the edited
 * feature's own face stands, so a hole edit cannot take its point.
 */
export function inPlaceEditMovedBodies(
  document: ProjectDocument,
  featureId: FeatureId
): Set<BodyId> {
  const history = featureHistory(document);
  const moving = new Set<FeatureId>();
  const moved = new Set<BodyId>();
  for (const later of history.downstream(featureId)) {
    // A suppressed step moved nothing: its body is shown where it was.
    if (isFeatureSuppressed(later)) continue;
    const kind = later.data.featureKind;
    if (
      (kind === 'transform' && !isIdentityTransform(later.data)) ||
      kind === 'mirror' ||
      kind === 'pattern' ||
      [...(history.parents.get(later.featureId) ?? [])].some((parent) =>
        moving.has(parent)
      )
    ) {
      moving.add(later.featureId);
      for (const bodyId of featureResultBodyIds(later)) moved.add(bodyId);
    }
  }
  return moved;
}

/**
 * An ordered list (a loft's sections, a path, a boolean's inputs) with its
 * unresolved entries as null. A new pick is appended, so the list is kept
 * only while every gap is at its end; a gap before a kept entry would put
 * its replacement out of place, so the whole list is cleared to be picked
 * again in order.
 */
export function keptInOrder<T>(entries: readonly (T | null)[]): {
  kept: T[];
  cleared: boolean;
} {
  const gap = entries.indexOf(null);
  if (gap === -1) return { kept: entries as T[], cleared: false };
  if (entries.slice(gap).some((entry) => entry !== null)) {
    return { kept: [], cleared: true };
  }
  return { kept: entries.slice(0, gap) as T[], cleared: false };
}

/**
 * An edit's path picks re-checked against the model. A path or guide is
 * ordered, so one lost before a kept one clears the list ({@link
 * keptInOrder}). A bend table is not a path (M16): each row stands alone, so
 * every row is kept and one whose line is gone stays for the user to remove
 * (its rebuild refuses until then); `missing` names those.
 */
export function recheckedCurvePicks(
  picks: readonly CurvePick[],
  exists: (pick: CurvePick) => boolean,
  rowsStandAlone: boolean
): { kept: CurvePick[]; cleared: boolean; missing: CurvePick[] } {
  const missing = picks.filter((pick) => !exists(pick));
  if (rowsStandAlone) return { kept: [...picks], cleared: false, missing };
  const { kept, cleared } = keptInOrder(
    picks.map((pick) => (exists(pick) ? pick : null))
  );
  return { kept, cleared, missing };
}

/**
 * The features after a transform that may act on its body: downstream of
 * it, or for a copy (which never republishes its source) after it in
 * history.
 */
function laterOnTransformBody(
  current: ProjectDocument,
  feature: FeatureNode
): FeatureNode[] {
  // A copy does not republish its source, so the source's later steps are
  // not downstream of it: they are those after it in history.
  if (feature.data.featureKind === 'transform' && feature.data.copy) {
    const order = listFeaturesInOrder(current);
    return order.slice(
      order.findIndex(
        (candidate) => candidate.featureId === feature.featureId
      ) + 1
    );
  }
  return featureHistory(current).downstream(feature.featureId);
}

/**
 * The in-place moves and scales after `feature` on the body it edits, in
 * history order: the model shows that body after them.
 */
export function laterInPlaceSteps(
  current: ProjectDocument,
  feature: FeatureNode
): FeatureData[] {
  const data = feature.data;
  if (data.featureKind !== 'transform') return [];
  return laterOnTransformBody(current, feature).flatMap((later) =>
    isInPlaceTransform(later.data) &&
    later.data.targetBodyId === data.targetBodyId &&
    !isFeatureSuppressed(later)
      ? [later.data]
      : []
  );
}

/**
 * Whether a later direct edit republishes a transform's body reshaped, so
 * the model's body cannot be taken back to the one before the transform.
 */
export function laterDirectEdit(
  current: ProjectDocument,
  feature: FeatureNode
): boolean {
  const data = feature.data;
  if (data.featureKind !== 'transform') return false;
  return laterOnTransformBody(current, feature).some(
    (later) =>
      later.data.featureKind === 'direct-edit' &&
      later.data.targetBodyId === data.targetBodyId &&
      !isFeatureSuppressed(later)
  );
}

/**
 * The in-place moves and scales of `bodyId` after `feature` in history: a
 * body an edit is retargeted to is shown after them, and the edited
 * feature acts on it before them.
 */
export function laterStepsOnBody(
  document: ProjectDocument,
  feature: FeatureNode,
  bodyId: BodyId
): FeatureData[] {
  const order = listFeaturesInOrder(document);
  return order
    .slice(
      order.findIndex(
        (candidate) => candidate.featureId === feature.featureId
      ) + 1
    )
    .flatMap((later) =>
      isInPlaceTransform(later.data) &&
      later.data.targetBodyId === bodyId &&
      !isFeatureSuppressed(later)
        ? [later.data]
        : []
    );
}

/**
 * Whether an unsuppressed direct edit of `bodyId` comes after `feature` in
 * history: a body an edit is retargeted to then cannot be taken back to the
 * one the feature acts on.
 */
export function laterDirectEditOnBody(
  document: ProjectDocument,
  feature: FeatureNode,
  bodyId: BodyId
): boolean {
  const order = listFeaturesInOrder(document);
  return order
    .slice(
      order.findIndex(
        (candidate) => candidate.featureId === feature.featureId
      ) + 1
    )
    .some(
      (later) =>
        later.data.featureKind === 'direct-edit' &&
        later.data.targetBodyId === bodyId &&
        !isFeatureSuppressed(later)
    );
}

/** A hole's step sizes, which an absent value derives from its bore. */
const HOLE_STEP_KEYS: readonly string[] = [
  'counterboreDiameter',
  'counterboreDepth',
  'countersinkDiameter',
  'countersinkAngleDeg'
];

/**
 * A hole edit's update with the step sizes it never stored left out, unless
 * the user has set them since: an absent size follows the bore, and storing
 * the size it derives today would pin it there.
 */
export function keepAbsentHoleSteps(
  update: FeatureUpdateInput,
  saved: FeatureData,
  touched: readonly string[]
): FeatureUpdateInput {
  if (saved.featureKind !== 'hole') return update;
  const stored = saved as unknown as Record<string, unknown>;
  // M01: a hole moved off its sketch points, or off a standard size, drops
  // them, which a patch without the key would keep.
  const patch = update.data as Record<string, unknown> | undefined;
  const cleared = (['points', 'standard', 'tapped'] as const).filter(
    (key) => saved[key] !== undefined && patch?.[key] === undefined
  );
  return {
    ...update,
    ...(cleared.length > 0
      ? { clearData: [...(update.clearData ?? []), ...cleared] }
      : {}),
    data: Object.fromEntries(
      Object.entries(update.data as Record<string, unknown>).filter(
        ([key]) =>
          !HOLE_STEP_KEYS.includes(key) ||
          stored[key] !== undefined ||
          touched.includes(key)
      )
    )
  };
}

/**
 * The box an edit's body slot holds for `box`, the body as the model shows
 * it: as it is, except under an in-place transform (a scale, a turn about an
 * axis), whose handle works on the body before it (a copy's source is shown
 * as it was). Later in-place transforms of the same body (`later`, in
 * history order) are taken back first, since the model shows the body after
 * them too. With the body's vertices (`ctx.bodyVertices`) the box is exact;
 * from its box alone, a turn gives a box that still holds the body.
 */
export function inPlaceEditBodyBox(
  box: BodyPick,
  data: FeatureData,
  ctx: Pick<InPlaceEditContext, 'evaluate' | 'datumAxis' | 'bodyVertices'>,
  later: readonly FeatureData[] = [],
  /** The feature's own transform is in the body shown (not suppressed). */
  shownWithOwn = true
): BodyPick {
  if (data.featureKind !== 'transform') return box;
  // A copy never transformed its source: only the later steps are undone.
  const own = shownWithOwn && !data.copy;
  // The body's own vertices where it publishes them: taken back through a
  // turn they give its true box, where a turned box's corners only give a
  // box around it.
  const vertices = ctx.bodyVertices?.(box.bodyId);
  let points: Vector3[] = [];
  if (vertices && vertices.length >= 3) {
    for (let index = 0; index + 2 < vertices.length; index += 3) {
      points.push({
        x: vertices[index]!,
        y: vertices[index + 1]!,
        z: vertices[index + 2]!
      });
    }
  } else {
    points = boxCorners(box);
  }
  // Newest first: the later steps, then the feature's own.
  if (later.length === 0 && !own) return box;
  const steps = [...[...later].reverse(), ...(own ? [data] : [])];
  for (const step of steps) {
    points = undoTransformPoints(points, step, ctx) ?? points;
  }
  return boxOf(box.bodyId, points);
}

/**
 * Points before an in-place transform: each taken back through the
 * authored move (x ↦ s·R(x − p) + p + t, R the ZYX turn), then through a
 * turn about a datum axis, which the transform makes first. Null when a
 * part cannot be read (an unresolved expression, an axis not built).
 */
function undoTransformPoints(
  points: readonly Vector3[],
  step: FeatureData,
  ctx: Pick<InPlaceEditContext, 'evaluate' | 'datumAxis'>
): Vector3[] | null {
  if (step.featureKind !== 'transform' || step.copy) return null;
  // M10 (schema v168): where an Align by references puts the body is the
  // build's to say, from its datums.
  if (step.referenceAlign) return null;
  const turn = evaluated(step.transform.rotationDeg, ctx as InPlaceEditContext);
  const move = evaluated(step.transform.translation, ctx as InPlaceEditContext);
  const factor =
    step.transform.scale === undefined ? 1 : ctx.evaluate(step.transform.scale);
  if (!turn || !move || factor === null || !(factor > 0)) return null;
  const pivot = (step.transform.pivot &&
    evaluated(step.transform.pivot, ctx as InPlaceEditContext)) ?? {
    x: 0,
    y: 0,
    z: 0
  };
  let axisTurn: {
    line: { origin: Vector3; direction: Vector3 };
    angle: number;
  } | null = null;
  if (step.axisRotation) {
    const line = ctx.datumAxis?.(step.axisRotation.axis.datumFeatureId);
    const angle = ctx.evaluate(step.axisRotation.angleDeg);
    if (!line || angle === null) return null;
    axisTurn = { line, angle };
  }
  const [rx, ry, rz] = [turn.x, turn.y, turn.z].map(
    (degrees) => (degrees * Math.PI) / 180
  ) as [number, number, number];
  const [ca, sa, cb, sb, cc, sc] = [
    Math.cos(rx),
    Math.sin(rx),
    Math.cos(ry),
    Math.sin(ry),
    Math.cos(rz),
    Math.sin(rz)
  ];
  // R = Rz·Ry·Rx, row by row, as the kernel's transform builds it.
  const rotation = [
    [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa],
    [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa],
    [-sb, cb * sa, cb * ca]
  ];
  const back = (point: Vector3): Vector3 => {
    const v = [
      (point.x - pivot.x - move.x) / factor,
      (point.y - pivot.y - move.y) / factor,
      (point.z - pivot.z - move.z) / factor
    ];
    // Rᵀ·v: a rotation's inverse is its transpose.
    const column = (index: number) =>
      rotation[0]![index]! * v[0]! +
      rotation[1]![index]! * v[1]! +
      rotation[2]![index]! * v[2]!;
    const unmoved = {
      x: column(0) + pivot.x,
      y: column(1) + pivot.y,
      z: column(2) + pivot.z
    };
    return axisTurn
      ? turnPoint(unmoved, axisTurn.line, -axisTurn.angle)
      : unmoved;
  };
  return points.map(back);
}

/**
 * `document` with `featureId` built even if suppressed: an edit of a
 * suppressed feature previews what it would build, so the same exact
 * rebuild that refuses a bad value when it is turned back on refuses it
 * now. Only the preview: the edit itself leaves the feature suppressed.
 */
export function withFeatureBuilt(
  document: ProjectDocument,
  featureId: FeatureId
): ProjectDocument {
  const node = Object.values(document.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.featureId === featureId
  );
  if (!node || node.kind !== 'feature' || !isFeatureSuppressed(node)) {
    return document;
  }
  const {
    [FEATURE_SUPPRESSED_METADATA_KEY]: _suppressed,
    [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: _rolledBack,
    ...metadata
  } = node.metadata ?? {};
  return {
    ...document,
    nodes: { ...document.nodes, [node.id]: { ...node, metadata } }
  };
}

/**
 * U11: the model as it stood before `featureId`: that feature and every
 * later one paused, as a rollback pauses them, so the inputs it consumed are
 * live again where they stood. Null when the feature is not in History.
 */
export function documentBeforeFeature(
  document: ProjectDocument,
  featureId: FeatureId
): ProjectDocument | null {
  const features = listFeaturesInOrder(document);
  const index = features.findIndex(
    (feature) => feature.featureId === featureId
  );
  if (index < 0) return null;
  const nodes = { ...document.nodes };
  for (const feature of features.slice(index)) {
    nodes[feature.id] = {
      ...feature,
      metadata: {
        ...feature.metadata,
        [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true
      }
    };
  }
  return { ...document, nodes };
}

/**
 * U11: what an edit shows while its picks build nothing. A Boolean's
 * operands are inside its result, so with one taken out the edit shows the
 * model before it, where the operand can be clicked back in (as Tool, or as
 * Base once the list is empty), exactly as a new Boolean shows the bodies it
 * picks from. Every other edit shows the model as it is: null.
 */
export function inPlaceEditRestDocument(
  document: ProjectDocument,
  edit: Pick<InPlaceEditSeed, 'featureId' | 'data'>
): ProjectDocument | null {
  return edit.data.featureKind === 'boolean'
    ? documentBeforeFeature(document, edit.featureId)
    : null;
}

/**
 * U11: why a Boolean's edit may not take `bodyId` back as an operand, or
 * null when it may. The committed model decides, not the operands features
 * name: a body is refused when the model has it consumed and the edited
 * feature is not what consumed it, so a later feature that failed and left
 * its tools live does not hold them. `consumer` is the other feature that
 * names the body as consumed, when one does. Taking a body another feature
 * used up would combine the same material twice. `consumed` reads the
 * committed model (undefined: no representation, so the stored history
 * decides). Null for any other edit.
 */
export function inPlaceEditOperandRefusal(
  document: ProjectDocument,
  edit: Pick<InPlaceEditSeed, 'featureId' | 'data'>,
  bodyId: BodyId,
  consumed: (bodyId: BodyId) => boolean | undefined
): { consumer: FeatureNode | null } | null {
  if (edit.data.featureKind !== 'boolean') return null;
  const features = listFeaturesInOrder(document);
  const own = features.find((feature) => feature.featureId === edit.featureId);
  if (own && featureConsumedBodyIds(own).includes(bodyId)) return null;
  const consumer =
    features.find(
      (feature) =>
        feature.featureId !== edit.featureId &&
        featureConsumedBodyIds(feature).includes(bodyId)
    ) ?? null;
  const inModel = consumed(bodyId);
  if (inModel === false) return null;
  if (inModel === undefined && !consumer) return null;
  return { consumer };
}

/**
 * U11: the bodies Objects lists while a Boolean is edited, as for a new
 * Boolean: the inputs the feature itself consumed are rows to pick again,
 * and the result the edit is rebuilding is not listed. `pickOnly` names the
 * rows that offer nothing but the pick: the restored inputs (consumed in
 * the committed model, so hiding, isolating, renaming or recolouring one
 * would act on a body the model no longer has) and any row not live in the
 * frame on screen (`shown`, the edit's preview; a later result its rest
 * frame pauses). Null for any other edit.
 */
export function inPlaceEditObjects<
  T extends { bodyId: string; consumed?: boolean }
>(
  representations: Record<string, T>,
  document: ProjectDocument,
  edit: Pick<InPlaceEditSeed, 'featureId' | 'data' | 'ownBodyIds'>,
  shown?: Readonly<Record<string, { consumed?: boolean }>> | null
): {
  representations: Record<string, T>;
  pickOnly: ReadonlySet<string>;
} | null {
  if (edit.data.featureKind !== 'boolean') return null;
  const feature = listFeaturesInOrder(document).find(
    (candidate) => candidate.featureId === edit.featureId
  );
  const inputs = feature ? featureConsumedBodyIds(feature) : [];
  const listed: Record<string, T> = {};
  const pickOnly = new Set<string>();
  for (const [bodyId, body] of Object.entries(representations)) {
    if (edit.ownBodyIds.includes(bodyId as BodyId)) continue;
    if (body.consumed && inputs.includes(bodyId as BodyId)) {
      listed[bodyId] = { ...body, consumed: false };
      pickOnly.add(bodyId);
      continue;
    }
    listed[bodyId] = body;
    if (!body.consumed && shown) {
      const drawn = Object.prototype.hasOwnProperty.call(shown, bodyId)
        ? shown[bodyId]
        : undefined;
      if (!drawn || drawn.consumed) pickOnly.add(bodyId);
    }
  }
  return { representations: listed, pickOnly };
}
