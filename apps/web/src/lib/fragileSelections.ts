import { listFeaturesInOrder } from '@openzcad/document-core';
import type {
  DerivedState,
  FeatureData,
  FeatureId,
  ProjectDocument
} from '@openzcad/shared';
import { topologyReferenceRepairCommand } from './topologyReferenceRepairs';

/**
 * Stored face and edge picks that carry only an ADR-011 hash.
 *
 * A hash embeds the picked entity's dimensions, so any upstream edit that
 * resizes it orphans the pick; only a schema-v5 lineage reference survives
 * that (ADR-013). A pick is stored hash-only when the entity had no lineage
 * name at the time. These helpers say which steps hold such picks so the
 * app can tell the user, never to change them: the rebuild upgrades a pick
 * itself once its entity is named (`topologyReferenceRepairCommand`).
 */

/** The stored hashes of `data` that no v5 reference anchors, deduplicated. */
export function hashOnlySelections(data: FeatureData): number[] {
  const uncovered = (
    hashes: readonly number[],
    references: readonly { currentHash: number }[] | undefined
  ) => {
    const named = new Set(references?.map((r) => r.currentHash) ?? []);
    return [...new Set(hashes)].filter((hash) => !named.has(hash));
  };
  switch (data.featureKind) {
    case 'fillet':
    case 'chamfer':
      return uncovered(data.edgeHashes, data.edgeReferences);
    case 'shell':
      return uncovered(data.openingFaceHashes, data.openingFaceReferences);
    case 'draft':
      return uncovered(data.faceHashes, data.faceReferences);
    case 'hole':
    case 'thicken':
    case 'thread':
      return data.faceReference ? [] : [data.faceHash];
    case 'gear':
      return data.targetBodyId &&
        typeof data.faceHash === 'number' &&
        !data.faceReference
        ? [data.faceHash]
        : [];
    case 'direct-edit': {
      const operation = data.operation;
      return [
        ...(operation.faceReference ? [] : [operation.faceHash]),
        ...(operation.kind === 'set-face-distance' &&
        !operation.oppositeFaceReference
          ? [operation.oppositeFaceHash]
          : [])
      ];
    }
    default:
      return [];
  }
}

export interface FragileSelectionStep {
  featureId: FeatureId;
  featureName: string;
  /** How many of the step's stored picks are hash-only. */
  count: number;
}

/** Every step in history order that stores at least one hash-only pick. */
export function fragileSelectionSteps(
  document: ProjectDocument
): FragileSelectionStep[] {
  return listFeaturesInOrder(document).flatMap((feature) => {
    const count = hashOnlySelections(feature.data).length;
    return count > 0
      ? [{ featureId: feature.featureId, featureName: feature.name, count }]
      : [];
  });
}

/** The Diagnostics line for {@link fragileSelectionSteps}, or null. */
export function fragileSelectionSummary(
  steps: readonly FragileSelectionStep[]
): string | null {
  if (steps.length === 0) return null;
  return steps.length === 1
    ? '1 step uses a fragile selection.'
    : `${steps.length} steps use fragile selections.`;
}

/**
 * The advisory a commit earns when it stores a new hash-only pick, or null.
 *
 * Read from what the commit stores, not from what was hovered, so it is said
 * once per commit. A step counts when it is new or its hash-only picks
 * changed; an edit that leaves a step's picks alone (its radius, say) says
 * nothing about picks the user did not just make. `carried` names steps the
 * commit rewrote on the user's behalf (`withCarriedSelections`), which are not
 * picks either. When the commit's own rebuild proves a name for the pick, the
 * after-build repair stores it, so `derived` is applied first and such a pick
 * is not reported.
 */
export function fragileSelectionAdvisory(
  before: ProjectDocument,
  after: ProjectDocument,
  options: {
    derived?: DerivedState;
    carried?: ReadonlySet<FeatureId>;
  } = {}
): string | null {
  return fragileSelectionNotice(before, after, options)?.message ?? null;
}

/**
 * {@link fragileSelectionAdvisory} with the picks it is about: one key per
 * reported step, its name and the body it edits (`targetBodyId`, else the
 * step itself). Repeating one edit on one body (another "Offset face" on
 * `Union 1`) yields the same key; the same kind of edit on another body, or
 * another step, yields a new one (`fragileAdvisoryDelivery`).
 */
export function fragileSelectionNotice(
  before: ProjectDocument,
  after: ProjectDocument,
  options: {
    derived?: DerivedState;
    carried?: ReadonlySet<FeatureId>;
  } = {}
): { message: string; keys: string[] } | null {
  let stored = after;
  const repair = options.derived
    ? topologyReferenceRepairCommand(after, options.derived)
    : null;
  if (repair) {
    try {
      stored = repair.apply(after);
    } catch {
      // The repair is refused on its own path too; report what is stored.
    }
  }
  const key = (data: FeatureData) =>
    hashOnlySelections(data)
      .sort((a, b) => a - b)
      .join(',');
  const previous = new Map(
    listFeaturesInOrder(before).map((feature) => [
      feature.featureId,
      key(feature.data)
    ])
  );
  const steps = listFeaturesInOrder(stored).filter((feature) => {
    const now = key(feature.data);
    return (
      now !== '' &&
      !options.carried?.has(feature.featureId) &&
      previous.get(feature.featureId) !== now
    );
  });
  if (steps.length === 0) return null;
  const names = steps.map((feature) => feature.name);
  const message =
    names.length === 1
      ? `“${names[0]}”: this selection has no stable name, so it may need re-picking if earlier steps change.`
      : `${names.length} steps store selections with no stable name, so they may need re-picking if earlier steps change.`;
  const keys = steps.map((feature) => {
    const target = (feature.data as { targetBodyId?: unknown }).targetBodyId;
    return `${feature.name}\u0000${typeof target === 'string' ? target : feature.featureId}`;
  });
  return { message, keys };
}

/**
 * Whether a commit's {@link fragileSelectionNotice} is raised as a toast or
 * only logged, and records its picks as told.
 *
 * Every direct edit on a face with no lineage name stores a hash-only pick,
 * so repeating one edit (an "Offset face" on the same body again and again)
 * raised the same sentence after each commit, standing over the next drag
 * (beta recording, 2026-12). A commit toasts when any pick it reports is new
 * to this project this session; when every one repeats a step and body
 * already told, it goes to the activity log alone, and Diagnostics lists the
 * steps. The same kind of edit on another body, or another step, is news
 * about another pick and still toasts (review of #2780).
 */
export function fragileAdvisoryDelivery(
  told: Set<string>,
  projectId: string,
  keys: readonly string[]
): 'toast' | 'log' {
  const scoped = keys.map((key) => `${projectId}\n${key}`);
  const fresh = scoped.length === 0 || scoped.some((key) => !told.has(key));
  for (const key of scoped) told.add(key);
  return fresh ? 'toast' : 'log';
}
