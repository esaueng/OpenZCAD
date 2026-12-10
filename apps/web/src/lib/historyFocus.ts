import {
  ownEntry,
  splitOtherBodyIds,
  transformStampBodyIds
} from '@openzcad/shared';
import type {
  BodyId,
  DerivedBodyRepresentation,
  FaceTopologyReferenceV5,
  FeatureId,
  FeatureNode,
  ProjectDocument,
  TopologySelection
} from '@openzcad/shared';
import { findFeature, listFeaturesInOrder } from '@openzcad/document-core';
import { featureHistory, featureResultBodyIds } from './featureHistory';
import { resolveSelectionTopology } from './selectionFeature';

/**
 * What the viewport shows for a feature picked in History.
 *
 * A feature whose own body is still on screen selects that body — except a
 * fillet or chamfer, which lights the blend faces it made, so its edge set
 * reads on the part instead of the whole body tinting. A feature
 * a later one consumed (a Boss unioned into the bracket) used to select
 * every body downstream of it, so the whole part lit up and the callout
 * named the part rather than the feature. Now the faces that came from the
 * feature light up instead, traced back through the lineage every face
 * carries (see {@link faceLineageTrace}), and when none survived (a later
 * cut took them all) the consumed body is drawn as a ghost where it was.
 * Only when neither exists does the old downstream selection remain, so a
 * row never selects nothing.
 */
export type HistoryFeatureFocus =
  | { kind: 'bodies'; bodyIds: BodyId[] }
  | {
      kind: 'focus';
      faces: TopologySelection[];
      ghostBodyIds: BodyId[];
    };

export function historyFeatureFocus(
  document: ProjectDocument,
  feature: FeatureNode,
  isVisible: (bodyId: BodyId) => boolean
): HistoryFeatureFocus {
  const representations = document.derived.bodyRepresentations;
  const own = featureResultBodyIds(feature);
  const direct = own.filter(isVisible);
  if (direct.length > 0) {
    const blends = blendFacesOf(document, feature, direct);
    return blends.length > 0
      ? { kind: 'focus', faces: blends, ghostBodyIds: [] }
      : { kind: 'bodies', bodyIds: direct };
  }
  const descendants = [
    ...new Set(
      featureHistory(document)
        .downstream(feature.featureId)
        .flatMap(featureResultBodyIds)
        .filter(isVisible)
    )
  ];
  const trace = lineageTracer(document);
  const faces = descendants.flatMap((bodyId) =>
    (representations[bodyId]?.topology?.faces ?? [])
      .filter((face) => {
        const path = face.reference ? trace(face.reference) : null;
        return (
          path !== null &&
          (path.origin === feature.featureId ||
            own.some((ownBody) => path.bodies.includes(ownBody)))
        );
      })
      .map((face): TopologySelection => ({
        bodyId,
        kind: 'face',
        topologyId: face.topologyId,
        hash: face.hash,
        ...(face.reference ? { reference: face.reference } : {})
      }))
  );
  if (faces.length > 0) {
    return { kind: 'focus', faces, ghostBodyIds: [] };
  }
  const ghostBodyIds = own.filter((bodyId) => {
    const body = representations[bodyId];
    return Boolean(body?.consumed && body.mesh.indices.length > 0);
  });
  if (ghostBodyIds.length > 0) {
    return { kind: 'focus', faces: [], ghostBodyIds };
  }
  return { kind: 'bodies', bodyIds: descendants };
}

/**
 * The faces a fillet or chamfer made on its own result: where its edges were.
 * Lighting them, rather than tinting the whole body, is what shows which
 * edges the blend runs along — the edges themselves are gone from the solid
 * the viewport draws. A face counts when its lineage names this feature's
 * blend band, or — for a hash-only result — when it is a recognised blend;
 * either way only if the input body did not already have it. Any other
 * feature lights nothing here.
 */
function blendFacesOf(
  document: ProjectDocument,
  feature: FeatureNode,
  bodyIds: readonly BodyId[]
): TopologySelection[] {
  const data = feature.data;
  if (data.featureKind !== 'fillet' && data.featureKind !== 'chamfer') {
    return [];
  }
  const representations = document.derived.bodyRepresentations;
  const band = `modifier.${data.featureKind}.face.`;
  const inputHashes = new Set(
    (representations[data.targetBodyId]?.topology?.faces ?? []).map(
      (face) => face.hash
    )
  );
  return bodyIds.flatMap((bodyId) =>
    (representations[bodyId]?.topology?.faces ?? [])
      .filter(
        (face) =>
          // An earlier blend carried through unchanged keeps its hash.
          !inputHashes.has(face.hash) &&
          (face.reference
            ? face.reference.producingFeatureId === feature.featureId &&
              face.reference.lineageName.startsWith(band)
            : data.featureKind === 'fillet' &&
              face.geometry?.featureType === 'blend')
      )
      .map((face): TopologySelection => ({
        bodyId,
        kind: 'face',
        topologyId: face.topologyId,
        hash: face.hash,
        ...(face.reference ? { reference: face.reference } : {})
      }))
  );
}

/**
 * #2371: the bodies left selected once an in-place edit of `featureId`
 * lands. While a body command runs, its picks are the selection (a
 * pattern's seed, a Boolean's operands), and the edited feature consumes
 * them: kept after Done, the readout went on sizing the consumed seed. The
 * selection becomes what the feature's History row selects on the
 * committed model instead: its rebuilt result while that is on screen, or
 * nothing when a later feature consumed it (its row lights faces then).
 */
export function committedEditBodySelection(
  document: ProjectDocument,
  featureId: FeatureId,
  /** Whether a body is on screen as the edit lands. */
  isVisible: (bodyId: BodyId) => boolean
): BodyId[] {
  const feature = findFeature(document, featureId);
  if (!feature) return [];
  const focus = historyFeatureFocus(document, feature, isVisible);
  return focus.kind === 'bodies' ? focus.bodyIds : [];
}

/**
 * #2371: the selection once an edit lands. Only the command's own picks
 * (the very array it mirrored into the selection) give way to `next`. Any
 * other selection is one the user made while Done validated and stays,
 * even when it names the same bodies: a fresh pick of the seed is the
 * user's, so the arrays are compared by identity, not by contents.
 */
export function selectionAfterCommittedEdit(
  current: BodyId[],
  commandPicks: readonly BodyId[] | null,
  next: BodyId[]
): BodyId[] {
  return commandPicks !== null && current === commandPicks ? next : current;
}

/** The consumed bodies a focus draws as ghosts, resolved for the viewer. */
export function ghostBodiesFor(
  document: ProjectDocument,
  focus: HistoryFeatureFocus | null
): DerivedBodyRepresentation[] {
  if (!focus || focus.kind !== 'focus') {
    return [];
  }
  return focus.ghostBodyIds.flatMap((bodyId) => {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    return body ? [body] : [];
  });
}

/** Where a face came from, read back through its lineage name. */
export interface FaceLineageTrace {
  /** The feature that made the face's surface, when the name says. */
  origin: FeatureId | null;
  /** Every body the face passed through on its way to the final part. */
  bodies: BodyId[];
  /**
   * The subtract that cut the face, when it came from a tool operand: the
   * wall of a hole a cylinder cut, not a face of the part it was cut from.
   */
  cutBy?: FeatureId;
}

const BOOLEAN_SLOT =
  /^boolean\.face\.(?:operand\.(\d+)|(target)|(tool))\.(.+)$/;

/** Feature kinds whose own construction a lineage head names. */
const HEAD_KINDS: Partial<Record<string, readonly string[]>> = {
  primitive: ['primitive'],
  sweep: ['extrude', 'revolve', 'sweep', 'loft', 'helical-sweep']
};

function inputBodyOf(feature: FeatureNode): BodyId | undefined {
  return (feature.data as { targetBodyId?: BodyId }).targetBodyId;
}

/**
 * Whether a selected face was cut into its body by a subtract's tool: the
 * wall of a hole a cylinder cut. Deleting such a face heals the cut (see
 * `cutFaceDeletion`) rather than the tool feature it is inferred to.
 */
export function isCutFace(
  document: ProjectDocument,
  selection: TopologySelection
): boolean {
  const body = document.derived.bodyRepresentations[selection.bodyId];
  const resolved = resolveSelectionTopology(body, selection);
  if (!body || body.consumed || resolved?.kind !== 'face') return false;
  const reference = body.topology?.faces.find(
    (candidate) => candidate.topologyId === resolved.topologyId
  )?.reference;
  return Boolean(reference && faceLineageTrace(document, reference)?.cutBy);
}

/**
 * Reads a face's lineage back to the feature that made it.
 *
 * `producingFeatureId` names the LAST feature that republished the face — on
 * a finished part usually its final boolean — and the lineage name records
 * the path from there: `boolean.face.operand.1.primitive.cylinder.face.wall`
 * is "operand 1 of this boolean, which was a primitive cylinder's wall".
 * Each boolean slot names an input body (an operand in `targetBodyIds`
 * order; an add/cut extrude's `target` body, or its own swept `tool`), and
 * the creator of that body decodes the rest. A feature that carries faces
 * through unchanged (a fillet leaving a face alone) is passed through to its
 * input body. An unknown head stops at the feature reached.
 */
export function faceLineageTrace(
  document: ProjectDocument,
  reference: FaceTopologyReferenceV5
): FaceLineageTrace | null {
  return lineageTracer(document)(reference);
}

/**
 * `faceLineageTrace` for many faces of one document: the feature index is
 * built once rather than once per face.
 */
export function faceLineageTracer(
  document: ProjectDocument
): (reference: FaceTopologyReferenceV5) => FaceLineageTrace | null {
  return lineageTracer(document);
}

function lineageTracer(document: ProjectDocument) {
  const features = listFeaturesInOrder(document);
  const byId = new Map(
    features.map((feature) => [feature.featureId, feature] as const)
  );
  const creators = new Map<BodyId, FeatureNode>();
  for (const feature of features) {
    if (feature.bodyId) creators.set(feature.bodyId, feature);
    for (const bodyId of splitOtherBodyIds(feature.data)) {
      creators.set(bodyId, feature);
    }
    for (const bodyId of transformStampBodyIds(feature.data))
      creators.set(bodyId, feature);
  }
  return (reference: FaceTopologyReferenceV5): FaceLineageTrace | null => {
    let current = byId.get(reference.producingFeatureId);
    if (!current) return null;
    let rest = reference.lineageName;
    const bodies: BodyId[] = [];
    let cutBy: FeatureId | undefined;
    const traced = (origin: FeatureId | null): FaceLineageTrace => ({
      origin,
      bodies,
      ...(cutBy ? { cutBy } : {})
    });
    const enter = (bodyId: BodyId | undefined) => {
      if (!bodyId || bodies.includes(bodyId)) return undefined;
      bodies.push(bodyId);
      return creators.get(bodyId);
    };
    for (let depth = 0; depth < 64 && current; depth += 1) {
      const kind: string = current.data.featureKind;
      const slot = BOOLEAN_SLOT.exec(rest);
      if (slot) {
        const [, operand, target, tool, tail] = slot;
        const data = current.data as {
          targetBodyIds?: readonly BodyId[];
          targetBodyId?: BodyId;
        };
        if (tool && kind === 'extrude') {
          // An add/cut extrude's own sweep: its faces are the extrude's.
          return traced(current.featureId);
        }
        const next =
          operand !== undefined && kind === 'boolean'
            ? data.targetBodyIds?.[Number(operand)]
            : target && kind === 'extrude'
              ? data.targetBodyId
              : undefined;
        if (next === undefined) {
          // Not the boolean that named the slot: a feature that carried the
          // name through unchanged. Look behind it.
          current = enter(inputBodyOf(current));
          continue;
        }
        // Operand 0 of a subtract is what is cut; every later one cuts it.
        if (
          !cutBy &&
          current.data.featureKind === 'boolean' &&
          current.data.operation === 'subtract' &&
          Number(operand) > 0
        ) {
          cutBy = current.featureId;
        }
        rest = tail!;
        current = enter(next);
        continue;
      }
      const head = rest.split('.', 1)[0] ?? '';
      const owners = ownEntry(HEAD_KINDS, head);
      if (!owners || owners.includes(kind)) {
        return traced(current.featureId);
      }
      current = enter(inputBodyOf(current));
    }
    return traced(null);
  };
}
