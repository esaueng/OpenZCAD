import {
  featureConsumedBodyIds,
  featureReplacedInputBody,
  findBodyNode,
  listFeaturesInOrder,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { formatBytes } from './formatBytes';
import {
  documentNodesWithHistory,
  importedSourceReferenceOf,
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  persistedDocumentBytes,
  type ProjectDocument,
  type ProjectSummary,
  type UnitSystem
} from '@openzcad/shared';

export interface ProjectProperties {
  source: 'device' | 'account';
  olderDeviceCopy: boolean;
  updatedAt: string;
  startedAt?: string;
  oldestSaveAt?: string;
  units: UnitSystem;
  documentVersion: number;
  documentBytes: number;
  referencedSourceBytes: number;
  bodies: number;
  features: number;
  sketches: number;
  parameters: number;
  savePoints: number;
  branchedFrom?: ProjectDocument['branchedFrom'];
}

/**
 * The bodies the history leaves standing: what the viewport shows and an
 * export of all bodies writes. Read from the history, because a saved
 * document carries no built bodies; the ones a later step used up are part
 * of how the model is made, and counting them called one bracket 12 bodies.
 */
function resultBodyCount(document: ProjectDocument): number {
  const features = listFeaturesInOrder(document);
  const gone = new Set(features.flatMap(featureConsumedBodyIds));
  for (const feature of features) {
    // A step that does not build leaves no result of its own, unless it
    // hands its input body through under the result's id.
    if (
      isFeatureRollbackSuppressed(feature) ||
      (isFeatureManuallySuppressed(feature) &&
        featureReplacedInputBody(feature) === null)
    ) {
      for (const bodyId of document.bodyOrder) {
        if (findBodyNode(document, bodyId)?.featureId === feature.featureId)
          gone.add(bodyId);
      }
    }
  }
  return document.bodyOrder.filter((bodyId) => !gone.has(bodyId)).length;
}

/** Inspect saved data only: no geometry rebuild, source-blob reads or writes. */
export function describeProject(
  document: ProjectDocument,
  source: ProjectProperties['source'],
  olderDeviceCopy = false
): ProjectProperties {
  const saves = [...document.revisions, ...(document.checkpoints ?? [])]
    .filter((save) => Number.isFinite(Date.parse(save.createdAt)))
    .sort(
      (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)
    );
  const initial = saves.find((save) => save.reason === 'Initial document');
  // A source can occur in several features and undo entries but is stored once.
  const sources = new Map<string, number>();
  for (const node of documentNodesWithHistory(document)) {
    if (node.kind === 'feature') {
      const ref = importedSourceReferenceOf(node.data);
      if (ref) sources.set(ref.checksumSha256, ref.logicalBytes);
    }
  }
  return {
    source,
    olderDeviceCopy,
    updatedAt: document.derived.updatedAt,
    startedAt: document.branchedFrom?.branchedAt ?? initial?.createdAt,
    oldestSaveAt: saves[0]?.createdAt,
    units: document.units,
    documentVersion: document.version,
    documentBytes: persistedDocumentBytes(withoutDerivedProjection(document)),
    referencedSourceBytes: [...sources.values()].reduce(
      (sum, bytes) => sum + bytes,
      0
    ),
    bodies: resultBodyCount(document),
    features: document.featureOrder.length,
    sketches: document.sketchOrder.length,
    parameters: document.parameterOrder.length,
    savePoints: document.checkpoints?.length ?? document.revisions.length,
    branchedFrom: document.branchedFrom
  };
}

export async function loadProjectProperties(
  project: ProjectSummary,
  host: {
    loadLocal(projectId: string): Promise<ProjectDocument | null>;
    loadAccount?(projectId: string): Promise<ProjectDocument>;
  }
): Promise<ProjectProperties | null> {
  const local = await host.loadLocal(project.projectId).catch(() => null);
  const localCurrent =
    local !== null &&
    (project.documentVersion !== undefined
      ? local.version >= project.documentVersion
      : local.derived.updatedAt >= project.updatedAt);
  if (localCurrent) return describeProject(local, 'device');
  if (host.loadAccount) {
    try {
      return describeProject(
        await host.loadAccount(project.projectId),
        'account'
      );
    } catch {
      // An offline account must not hide the saved device copy.
    }
  }
  return local ? describeProject(local, 'device', !localCurrent) : null;
}

export function formatProjectBytes(bytes: number): string {
  return formatBytes(bytes, 'iec');
}
