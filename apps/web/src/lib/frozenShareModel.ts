/**
 * L08: the current model, frozen for a share link without history. Each
 * body the model shows is written on its own in the kernel's exact exchange
 * form (STEP, as File › Export writes it) and becomes one imported solid of
 * a new document (`frozenShareDocument`): the visitor's kernel reads the
 * same exact faces and edges, and nothing of how they were built is there
 * to send.
 */
import {
  BODY_OPACITY_METADATA_KEY,
  type ProjectDocument
} from '@openzcad/shared';
import {
  frozenShareDocument,
  listNodesByKind,
  passThroughChosenBodyColor,
  writtenBodyMaterial,
  type FrozenShareBody
} from '@openzcad/document-core';

import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';

export type FrozenShareGeometry = Pick<
  GeometryWorkerApi,
  'exportBodies' | 'exportModel'
>;

export async function freezeModelForSharing(
  source: ProjectDocument,
  geometry: FrozenShareGeometry,
  /**
   * The bodies the owner has hidden on this device. They are still shared,
   * but start hidden for the visitor, as the owner sees the model.
   */
  hiddenBodyIds: ReadonlySet<string> = new Set()
): Promise<ProjectDocument> {
  // A mesh reference has no exact solid to write; it stays with the owner.
  const shown = (await geometry.exportBodies(source)).filter(
    (body) => !body.meshReference
  );
  if (shown.length === 0)
    throw new Error(
      'This model has no solid body to share. Add a body, or include history.'
    );
  const nodes = new Map(
    listNodesByKind(source, 'body').map((node) => [node.bodyId, node])
  );
  const features = new Map(
    listNodesByKind(source, 'feature').map((node) => [node.featureId, node])
  );
  const bodies: FrozenShareBody[] = [];
  for (const { bodyId, name } of shown) {
    // Millimetres, the unit the import reads back without asking.
    const written = await geometry.exportModel('step', source, [bodyId], {
      units: 'mm',
      fileName: `${name}.step`
    });
    if (!('text' in written))
      throw new Error(`${name} could not be written for sharing.`);
    const node = nodes.get(bodyId);
    const opacity = node?.metadata?.[BODY_OPACITY_METADATA_KEY];
    const material = writtenBodyMaterial(source, bodyId, written.bodyRows?.[0]);
    bodies.push({
      name,
      stepText: written.text,
      // As its file colours it: a part pinned to a row in that row.
      color: written.bodyColors
        ? (written.bodyColors[0] ?? null)
        : node
          ? passThroughChosenBodyColor(
              node,
              (featureId) => features.get(featureId),
              (bodyId) => nodes.get(bodyId)
            )
          : null,
      opacity: typeof opacity === 'number' ? opacity : null,
      ...(material ? { material } : {}),
      ...(hiddenBodyIds.has(bodyId) ? { hidden: true } : {})
    });
  }
  return frozenShareDocument(source, bodies);
}
