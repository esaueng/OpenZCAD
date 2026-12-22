import { isTransformCopy, transformStampBodyIds } from '@openzcad/shared';
import type {
  BodyId,
  GeometryBodyRepresentation,
  FaceTopology,
  FeatureId,
  FeatureNode,
  ProjectDocument,
  TopologySelection
} from '@openzcad/shared';
import { resolveFace } from './topologyResolution';
import { faceLabel, faceNameRank, ownedTopologyName } from './topologyLabels';

/**
 * Face names that say which feature made the face: "Box 2 · Top face",
 * "Base plate · Front face", "Hole · Through hole Ø6" — the owner and the
 * viewport's own face name, spelled by `ownedTopologyName` as every other
 * surface spells a face.
 *
 * "Top face (1)" and "Top face (2)" on a union of two boxes told the user
 * nothing about which box each top belonged to. The face's ADR-011 lineage
 * already records it — the feature that published the reference, and in the
 * lineage name the operand slot a boolean took it from — so the name is
 * derived here, at display time, and nothing is stored. A face without a
 * current reference keeps the direction name the viewport gives it.
 */

/** A boolean feature's face taken from its n-th operand body. */
const OPERAND = /^boolean\.face\.operand\.(\d+)\.(.+)$/;
/** An add/cut extrude's face kept from the body it joined or cut. */
const TARGET = /^boolean\.face\.target\.(.+)$/;
/** An add/cut extrude's face from its own tool solid. */
const TOOL = /^boolean\.face\.tool\.(.+)$/;
/** A fillet's or chamfer's copy of its source box or cylinder's face. */
const CARRIED = /^modifier\.(box|cylinder)\.face\.(?!blend)(.+)$/;

/** Features that start a body of their own rather than reshape one. */
function startsBody(feature: FeatureNode): boolean {
  switch (feature.data.featureKind) {
    case 'primitive':
    case 'revolve':
    case 'loft':
    case 'sweep':
    case 'helical-sweep':
    case 'imported-step':
    case 'imported-mesh':
    case 'sheet-metal':
    case 'standard-part':
      return true;
    case 'extrude':
      return (
        feature.data.targetBodyId === undefined ||
        feature.data.operation === 'new-body'
      );
    case 'gear':
      return feature.data.targetBodyId === undefined;
    default:
      return false;
  }
}

function edgeModifierTarget(feature: FeatureNode): BodyId | undefined {
  return feature.data.featureKind === 'fillet' ||
    feature.data.featureKind === 'chamfer'
    ? feature.data.targetBodyId
    : undefined;
}

export interface FeatureIndex {
  byFeatureId: Map<FeatureId, FeatureNode>;
  byBodyId: Map<BodyId, FeatureNode>;
  /** The stored name of the body each feature made, keyed by its BodyId. */
  bodyNames: Map<BodyId, { featureId: FeatureId; name: string }>;
  /** Each feature's position in history. */
  order: Map<FeatureId, number>;
}

export function indexFeatures(
  document: ProjectDocument,
  includeStamps = false
): FeatureIndex {
  const byFeatureId = new Map<FeatureId, FeatureNode>();
  const byBodyId = new Map<BodyId, FeatureNode>();
  const bodyNames = new Map<BodyId, { featureId: FeatureId; name: string }>();
  for (const node of Object.values(document.nodes)) {
    if (node.kind === 'feature') {
      byFeatureId.set(node.featureId, node);
      if (node.bodyId) byBodyId.set(node.bodyId, node);
      if (includeStamps) {
        for (const id of transformStampBodyIds(node.data))
          byBodyId.set(id, node);
      }
    } else if (node.kind === 'body') {
      bodyNames.set(node.bodyId, {
        featureId: node.featureId,
        name: node.name
      });
    }
  }
  const order = new Map(
    document.featureOrder.map((featureId, position) => [featureId, position])
  );
  return { byFeatureId, byBodyId, bodyNames, order };
}

/**
 * The feature that made a face, following its lineage back through the
 * features that only carried it: a boolean's operand slot, an add/cut
 * extrude's target, a fillet's or chamfer's copy of a box or cylinder face.
 * Null when the reference names a feature the document does not have.
 */
export function faceProducingFeature(
  document: ProjectDocument,
  face: Pick<FaceTopology, 'hash' | 'reference'>,
  index: FeatureIndex = indexFeatures(document)
): FeatureNode | null {
  return resolveFaceProducer(face, index, false);
}

/** Copies retain the original STEP witness name, even when a later Boolean
 * identifies the operand by the copy's body. Keep naming the copy itself
 * in the UI; only source-sensitive validation follows it back. */
export function hasImportedStepFaceSource(
  document: ProjectDocument,
  face: Pick<FaceTopology, 'hash' | 'reference'>
): boolean {
  return (
    resolveFaceProducer(face, indexFeatures(document, true), true)?.data
      .featureKind === 'imported-step'
  );
}

/** A later edge round can leave an imported blend on its result. Require
 * the actual picked patch to still belong to the STEP import. A new native
 * band has the modifier as its producer, even if both neighbours are STEP. */
export function isCarriedStepBlend(
  document: ProjectDocument,
  body: GeometryBodyRepresentation,
  selection: TopologySelection
): boolean {
  if (
    (body.source !== 'fillet' && body.source !== 'chamfer') ||
    selection.kind !== 'face' ||
    selection.bodyId !== body.bodyId ||
    selection.hash === undefined
  )
    return false;
  const face = resolveFace(body, { hash: selection.hash });
  if (
    !face.ok ||
    (selection.topologyId !== undefined &&
      selection.topologyId !== face.entry.topologyId) ||
    face.entry.geometry?.featureType !== 'blend' ||
    face.entry.geometry.surfaceType !== 'bspline'
  )
    return false;

  // A resized patch belongs to the edit that regenerated it. Follow only
  // radius edits, each to a strictly earlier producer, back to the import.
  const index = indexFeatures(document, true);
  let producer = resolveFaceProducer(face.entry, index, true);
  while (producer?.data.featureKind === 'direct-edit') {
    const op = producer.data.operation;
    if (
      op.kind !== 'edit-feature' ||
      op.expect.featureKind !== 'fillet' ||
      op.edit.kind !== 'set-parameter' ||
      op.edit.parameter !== 'radius' ||
      !op.faceReference
    )
      return false;
    const previous = resolveFaceProducer(
      { hash: op.faceHash, reference: op.faceReference },
      index,
      true
    );
    if (
      !previous ||
      (index.order.get(previous.featureId) ?? Infinity) >=
        (index.order.get(producer.featureId) ?? -1)
    )
      return false;
    producer = previous;
  }
  return producer?.data.featureKind === 'imported-step';
}

function resolveFaceProducer(
  face: Pick<FaceTopology, 'hash' | 'reference'>,
  index: FeatureIndex,
  followCopies: boolean
): FeatureNode | null {
  const reference = face.reference;
  if (!reference || reference.currentHash !== face.hash) return null;
  let feature = index.byFeatureId.get(reference.producingFeatureId);
  let name = reference.lineageName;
  let copied = false;
  // Bounded: a lineage name only gets shorter, but a malformed document
  // should not be able to spin here.
  for (let step = 0; feature && step < 64; step += 1) {
    const data = feature.data;
    if (followCopies && isTransformCopy(data)) {
      const source = index.byBodyId.get(data.targetBodyId);
      if (
        !feature.bodyId ||
        !source ||
        (index.order.get(source.featureId) ?? Infinity) >=
          (index.order.get(feature.featureId) ?? -1)
      )
        return null;
      copied = true;
      feature = source;
      continue;
    }
    const operand = OPERAND.exec(name);
    if (operand && data.featureKind === 'boolean') {
      const bodyId = data.targetBodyIds[Number(operand[1])];
      feature = bodyId ? index.byBodyId.get(bodyId) : undefined;
      name = operand[2]!;
      continue;
    }
    const target = TARGET.exec(name);
    if (target && data.featureKind === 'extrude' && data.targetBodyId) {
      feature = index.byBodyId.get(data.targetBodyId);
      name = target[1]!;
      continue;
    }
    const tool = TOOL.exec(name);
    if (tool) {
      name = tool[1]!;
      continue;
    }
    const modifierTarget = edgeModifierTarget(feature);
    const carried = CARRIED.exec(name);
    if (modifierTarget && (carried || name.startsWith('primitive.'))) {
      feature = index.byBodyId.get(modifierTarget);
      if (carried) name = `primitive.${carried[1]}.face.${carried[2]}`;
      continue;
    }
    // A copied body can also carry native additions. After consuming the
    // operand paths, require the STEP face's own exact witness name.
    if (copied && !/^import\.step\.face\.[0-9a-f]{8}$/.test(name)) return null;
    return feature;
  }
  return null;
}

/**
 * What a feature is called in a face name. A feature that started a body is
 * named by that body ("Box 2"), because two features are both called "Box"
 * in history; one that reshapes a body (a hole, a fillet, a boss) by its own
 * name. A body still carrying the old "<feature> Body" name reads as its
 * feature, so an existing document says "Box · Top face", not
 * "Box Body · Top face".
 */
export function featureFaceOwnerName(
  document: ProjectDocument,
  feature: FeatureNode,
  index: FeatureIndex = indexFeatures(document)
): string {
  if (!startsBody(feature) || !feature.bodyId) return feature.name;
  const body = index.bodyNames.get(feature.bodyId);
  if (
    !body ||
    body.featureId !== feature.featureId ||
    body.name === `${feature.name} Body`
  ) {
    return feature.name;
  }
  return body.name;
}

export interface ProducedFaceName {
  /** "Box 2 · Top face". */
  name: string;
  /** "Box 2". */
  owner: string;
  /** The viewport's name for the face: "Top face", "Through hole Ø6". */
  role: string;
  /** Position of the producing feature in history, for a stable list order. */
  featureIndex: number;
  /** Where the role sorts in a face list: the six box directions first. */
  roleRank: number;
}

/** Names a body's faces, as {@link producedFaceNames} does for a document. */
export type FaceNamer = (
  body: GeometryBodyRepresentation,
  faces: readonly FaceTopology[]
) => (ProducedFaceName | null)[];

/**
 * The namer a face list uses for one document. The app renders the list on
 * every frame of a drag, so the document is indexed once and each body's
 * names are kept until its topology changes.
 */
export function faceNamerFor(document: ProjectDocument): FaceNamer {
  let index: FeatureIndex | null = null;
  const named = new WeakMap<
    readonly FaceTopology[],
    (ProducedFaceName | null)[]
  >();
  return (body, faces) => {
    const cached = named.get(faces);
    if (cached) return cached;
    index ??= indexFeatures(document);
    const names = nameFaces(document, body, faces, index);
    named.set(faces, names);
    return names;
  };
}

/**
 * Names faces of one body after the features that made them. One index of
 * the document serves the whole list; a face without a usable reference maps
 * to null, and the caller keeps its own name for it.
 */
export function producedFaceNames(
  document: ProjectDocument,
  body: GeometryBodyRepresentation,
  faces: readonly FaceTopology[]
): (ProducedFaceName | null)[] {
  return nameFaces(document, body, faces, indexFeatures(document));
}

function nameFaces(
  document: ProjectDocument,
  body: GeometryBodyRepresentation,
  faces: readonly FaceTopology[],
  index: FeatureIndex
): (ProducedFaceName | null)[] {
  return faces.map((face) => {
    const feature = faceProducingFeature(document, face, index);
    if (!feature) return null;
    const owner = featureFaceOwnerName(document, feature, index);
    const role = faceLabel(body, face.hash, face.topologyId);
    return {
      name: ownedTopologyName(owner, role),
      owner,
      role,
      featureIndex: index.order.get(feature.featureId) ?? index.order.size,
      roleRank: faceNameRank(role)
    };
  });
}

/** One face's feature name, or null when its lineage cannot say. */
export function producedFaceName(
  document: ProjectDocument,
  body: GeometryBodyRepresentation,
  face: FaceTopology
): string | null {
  return producedFaceNames(document, body, [face])[0]?.name ?? null;
}
