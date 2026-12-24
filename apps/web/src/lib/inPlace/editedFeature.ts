import {
  featureConsumedBodyIds,
  listFeaturesInOrder,
  type FeatureUpdateInput
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  isFeatureSuppressed,
  isInPlaceTransform,
  type BodyId,
  type FaceTopologyReferenceV5,
  type ProjectDocument,
  type FeatureData,
  type FeatureId,
  type FeatureNode,
  type FeatureWarning,
  type ParamValue,
  type ParametricVector3,
  type SketchId,
  type Vector3
} from '@openzcad/shared';
import { featureHistory, featureResultBodyIds } from '../featureHistory';
import {
  holeAnchorPoint,
  holePositionAxes,
  savedHoleAnchor
} from '../holePositionAxes';
import type { BodyPick, CurvePick, FacePick, InPlaceToolId } from './tools';
import type { InPlaceEditContext, InPlaceEditSeed } from './edit';

/**
 * A stored feature as an in-place command reads it: which command edits it,
 * and what History has done since to the bodies its edit works on. Asked on
 * every selection and render, so it loads with the app; the seed an edit
 * opens with and the update it writes are in `./edit`, which loads later.
 */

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
export const TARGET_BODY_PICK_TOOLS: ReadonlySet<InPlaceToolId> = new Set([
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

export function evaluated(
  vector: ParametricVector3,
  ctx: InPlaceEditContext
): Vector3 | null {
  const x = ctx.evaluate(vector.x);
  const y = ctx.evaluate(vector.y);
  const z = ctx.evaluate(vector.z);
  return x === null || y === null || z === null ? null : { x, y, z };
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
