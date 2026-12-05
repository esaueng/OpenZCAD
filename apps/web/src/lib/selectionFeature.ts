import { listFeaturesInOrder } from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  type BodyId,
  type DerivedBodyRepresentation,
  type FeatureNode,
  type ProjectDocument,
  type TopologySelection,
  isInPlaceTransform
} from '@openzcad/shared';
import { editableFilletFeature } from './interaction/filletFaceEdit';
import { extrudeCapAncestor } from './interaction/extrudeCapAncestry';
import type { FeatureSelectionSource } from './inspectorHeading';
import {
  primitiveBoxFaceAncestor,
  primitiveConeCapAncestor,
  primitiveCurvedFaceAncestor,
  primitiveCylinderCapAncestor,
  primitiveCylinderRadiusAncestor
} from './interaction/cylinderPrimitiveAncestry';

export function bodyFeature(
  document: ProjectDocument,
  bodyId: BodyId
): FeatureNode | null {
  return (
    listFeaturesInOrder(document)
      .reverse()
      .find(
        (feature) =>
          !isFeatureSuppressed(feature) &&
          (feature.bodyId === bodyId ||
            ((isInPlaceTransform(feature.data) ||
              feature.data.featureKind === 'direct-edit') &&
              feature.data.targetBodyId === bodyId))
      ) ?? null
  );
}

export function resolveSelectionTopology(
  body: DerivedBodyRepresentation | undefined,
  selection: TopologySelection
): TopologySelection | null {
  if (!body || body.bodyId !== selection.bodyId) return null;
  if (selection.kind === 'body') return selection;
  if (selection.reference && selection.reference.kind !== selection.kind)
    return null;
  const entries =
    selection.kind === 'face'
      ? (body.topology?.faces ?? [])
      : (body.topology?.edges ?? []);
  const reference = selection.reference;
  const matches = entries.filter((entry) =>
    reference
      ? entry.reference?.kind === reference.kind &&
        entry.reference.producingFeatureId === reference.producingFeatureId &&
        entry.reference.lineageName === reference.lineageName
      : selection.topologyId !== undefined
        ? entry.topologyId === selection.topologyId &&
          (selection.hash === undefined || entry.hash === selection.hash)
        : selection.hash !== undefined && entry.hash === selection.hash
  );
  if (matches.length !== 1) return null;
  const entry = matches[0]!;
  if (
    entry.reference &&
    entries.filter(
      (candidate) =>
        candidate.reference?.producingFeatureId ===
          entry.reference!.producingFeatureId &&
        candidate.reference.lineageName === entry.reference!.lineageName
    ).length !== 1
  )
    return null;
  return {
    bodyId: body.bodyId,
    kind: selection.kind,
    topologyId: entry.topologyId,
    hash: entry.hash,
    ...(entry.reference ? { reference: entry.reference } : {})
  };
}

/** Only construction roles, never a body's last publisher, prove a detail. */
function nativeDetailFeature(
  document: ProjectDocument,
  face: NonNullable<DerivedBodyRepresentation['topology']>['faces'][number],
  faces: NonNullable<DerivedBodyRepresentation['topology']>['faces']
): FeatureNode | null {
  if (face.geometry?.featureType === 'blend') {
    return editableFilletFeature(document, face, faces);
  }
  const reference = face.reference;
  if (
    !reference ||
    faces.filter(
      (candidate) =>
        candidate.reference?.producingFeatureId ===
          reference.producingFeatureId &&
        candidate.reference.lineageName === reference.lineageName
    ).length !== 1
  )
    return null;
  const feature = listFeaturesInOrder(document).find(
    (candidate) => candidate.featureId === reference.producingFeatureId
  );
  if (!feature || isFeatureSuppressed(feature)) return null;
  return (feature.data.featureKind === 'hole' &&
    // A hole on sketch points names each bore by its point (M01, v64).
    /^hole\.face\.(?:at\.[^.]+\.)?(bore|counterbore|shoulder|floor)$/.test(
      reference.lineageName
    )) ||
    (feature.data.featureKind === 'chamfer' &&
      reference.lineageName.startsWith('modifier.chamfer.face.band-between.') &&
      reference.lineageName.length >
        'modifier.chamfer.face.band-between.'.length)
    ? feature
    : null;
}

export function isRemovableDetail(feature: FeatureNode): boolean {
  return ['hole', 'fillet', 'chamfer'].includes(feature.data.featureKind);
}

/** Every surviving face of the operation, including a multi-edge modifier. */
export function selectedFeatureFaces(
  document: ProjectDocument,
  bodies: Record<string, DerivedBodyRepresentation>,
  feature: FeatureNode
): TopologySelection[] {
  if (!isRemovableDetail(feature)) return [];
  return Object.values(bodies).flatMap((body) =>
    body.consumed
      ? []
      : (body.topology?.faces ?? []).flatMap((face) => {
          if (face.reference?.producingFeatureId !== feature.featureId)
            return [];
          const pick: TopologySelection = {
            bodyId: body.bodyId,
            kind: 'face',
            topologyId: face.topologyId,
            hash: face.hash,
            ...(face.reference ? { reference: face.reference } : {})
          };
          return selectionFeature(document, body, pick)?.featureId ===
            feature.featureId
            ? [pick]
            : [];
        })
  );
}

/** A viewport identity may name its publisher without proving edit ownership. */
export function selectionFeature(
  document: ProjectDocument,
  body: DerivedBodyRepresentation | undefined,
  selection: TopologySelection
): FeatureNode | null {
  const resolved = resolveSelectionTopology(body, selection);
  if (!resolved || !body) return null;
  if (resolved.kind === 'body') return bodyFeature(document, body.bodyId);
  const entries =
    resolved.kind === 'face'
      ? (body.topology?.faces ?? [])
      : (body.topology?.edges ?? []);
  const entry = entries.find(
    (candidate) => candidate.topologyId === resolved.topologyId
  )!;
  const faces = body.topology?.faces ?? [];
  if (selection.kind === 'face') {
    const face = faces.find((candidate) => candidate === entry);
    if (!face) return null;
    const detail = nativeDetailFeature(document, face, faces);
    if (detail && !isFeatureSuppressed(detail)) return detail;
    if (face.geometry?.featureType === 'blend') {
      const feature = editableFilletFeature(document, face, faces);
      return feature && !isFeatureSuppressed(feature) ? feature : null;
    }
    const ancestor =
      primitiveBoxFaceAncestor(document, body.bodyId, face.reference, face.hash)
        ?.primitive ??
      primitiveCylinderCapAncestor(
        document,
        body.bodyId,
        face.reference,
        face.hash
      )?.primitive ??
      primitiveConeCapAncestor(document, body.bodyId, face.reference, face.hash)
        ?.primitive ??
      // A sphere patch, cone wall or torus shell, named for the primitive or
      // for the union or subtract operand it survived as.
      primitiveCurvedFaceAncestor(
        document,
        body.bodyId,
        face.reference,
        face.hash
      ) ??
      (face.reference?.lineageName.startsWith('boolean.face.operand.')
        ? extrudeCapAncestor(document, body.bodyId, face.reference, face.hash)
            ?.feature
        : undefined);
    if (ancestor) return ancestor;
    if (face.reference?.lineageName === 'modifier.cylinder.face.wall') {
      return primitiveCylinderRadiusAncestor(document, body.bodyId);
    }
    if (face.reference?.lineageName.startsWith('boolean.face.operand.')) {
      const wallOwner = primitiveCylinderRadiusAncestor(
        document,
        body.bodyId,
        face.reference,
        face.hash
      );
      if (wallOwner) return wallOwner;
    }
  } else {
    const edge = body.topology?.edges.find((candidate) => candidate === entry);
    if (!edge || edge.displayRole === 'seam') return null;
    const adjacent = (edge.adjacentFaceHashes ?? []).map((hash) =>
      faces.filter((face) => face.hash === hash)
    );
    if (adjacent.some((candidates) => candidates.length !== 1)) return null;
    const details = adjacent
      .flat()
      .filter(
        (face) =>
          face.geometry?.featureType === 'blend' ||
          face.reference?.lineageName.startsWith('hole.face.') ||
          face.reference?.lineageName.startsWith(
            'modifier.chamfer.face.band-between.'
          )
      )
      .map((face) => nativeDetailFeature(document, face, faces));
    if (details.length > 0) {
      const owners = details;
      const owner = owners[0];
      return owner &&
        !isFeatureSuppressed(owner) &&
        owners.every((candidate) => candidate?.featureId === owner.featureId)
        ? owner
        : null;
    }
  }
  const identity = entry.reference;
  if (
    !identity ||
    entries.filter(
      (candidate) =>
        candidate.reference?.producingFeatureId ===
          identity.producingFeatureId &&
        candidate.reference.lineageName === identity.lineageName
    ).length !== 1
  )
    return null;
  const feature = listFeaturesInOrder(document).find(
    (candidate) =>
      candidate.featureId === identity.producingFeatureId &&
      !isFeatureSuppressed(candidate)
  );
  if (!feature) return null;
  // Modifier and boolean role names can be republished under a later feature.
  // Only these construction roles directly prove the editable source feature.
  const kind = feature.data.featureKind;
  return (kind === 'primitive' &&
    identity.lineageName.startsWith('primitive.')) ||
    ((kind === 'extrude' || kind === 'revolve' || kind === 'sweep') &&
      identity.lineageName.startsWith('sweep.'))
    ? feature
    : null;
}

export function selectionSetFeature(
  document: ProjectDocument,
  bodies: Record<string, DerivedBodyRepresentation>,
  selections: readonly TopologySelection[]
): FeatureNode | null {
  if (
    selections.length === 0 ||
    selections.some((selection) => selection.bodyId !== selections[0]!.bodyId)
  )
    return null;
  const owners = selections.map((selection) =>
    selectionFeature(document, bodies[selection.bodyId], selection)
  );
  const first = owners[0];
  return first && owners.every((owner) => owner?.featureId === first.featureId)
    ? first
    : null;
}

/**
 * Whether Delete removes the feature a selection resolves to. A History row
 * names its feature outright. A viewport face or edge pick deletes the
 * feature that defines it — the one its readout names and Edit opens, so a
 * picked fillet band removes that Fillet. A body pick does not: its feature
 * is only the body's latest publisher, which is not what Delete on a body
 * would mean.
 */
export function deleteKeyRemovesFeature(selection: {
  source: FeatureSelectionSource | null;
  topology: TopologySelection | null;
  edgeCount: number;
}): boolean {
  if (selection.source === 'pinned') return true;
  return (
    selection.source === 'inferred' &&
    (selection.edgeCount > 0 ||
      (selection.topology !== null && selection.topology.kind !== 'body'))
  );
}
