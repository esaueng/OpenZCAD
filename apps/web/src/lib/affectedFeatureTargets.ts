import {
  affectedFeatureTargets,
  listFeaturesInOrder,
  reorderFeatureTargets,
  type AffectedFeatureTarget
} from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  ownEntry,
  type BodyId,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  FeatureBuildError,
  featureFailedBefore,
  validatedFeatureRejection
} from './featureValidation';

// The walk itself is document logic, in @openzcad/document-core (F06,
// #2464), so the kernel adapter decides a pinned row's dependents by it
// too. The edit and reorder validation built on it stays here.
export {
  affectedFeatureTargets,
  reorderFeatureTargets,
  type AffectedFeatureTarget
} from '@openzcad/document-core';

/** How a History reorder proceeds; see {@link planReorder}. */
export type ReorderPlan =
  /** Nothing to rebuild, or refused by the order gate: commit as a command. */
  | { kind: 'direct' }
  /** The edit guard refused it; nothing rebuilds and nothing runs. */
  | { kind: 'blocked' }
  /** The current version's exact rebuild has not landed yet. */
  | { kind: 'pending' }
  | { kind: 'validate'; targets: AffectedFeatureTarget[] };

/**
 * Routes a History reorder before anything is rebuilt. A reorder that needs
 * the exact preflight must pass the edit guard first — otherwise a read-only
 * session waits out a rebuild only to be refused at commit — and must wait
 * for the current version's own projection, because the comparison in
 * {@link reorderRefusal} against a stale one blames the move for failures it
 * did not cause.
 */
export function planReorder(
  document: ProjectDocument | null,
  featureId: FeatureId,
  toIndex: number,
  gates: {
    /** The command's own order gate; throws for an illegal order. */
    orderGate(document: ProjectDocument): void;
    canEdit(): boolean;
    geometryReady(document: ProjectDocument): boolean;
  }
): ReorderPlan {
  const targets = document
    ? reorderFeatureTargets(document, featureId, toIndex)
    : [];
  if (!document || targets.length === 0) return { kind: 'direct' };
  try {
    gates.orderGate(document);
  } catch {
    return { kind: 'direct' }; // Reported by the command, as before.
  }
  if (!gates.canEdit()) return { kind: 'blocked' };
  if (!gates.geometryReady(document)) return { kind: 'pending' };
  return { kind: 'validate', targets };
}

/**
 * The first feature from the moved span onward that the reordered rebuild
 * refuses and the current model does not, as a refusal naming it.
 *
 * Every feature is compared with the current model, so a failure the design
 * already has does not block an otherwise valid reorder. Features with no
 * result body — a face-attached sketch nothing builds on yet — are checked
 * by their own warnings; the rest also need every result body to exist.
 */
export function reorderRefusal(
  document: ProjectDocument,
  derived: ProjectDocument['derived'],
  featureId: FeatureId,
  toIndex: number,
  /**
   * Attribution for `document.derived`, which the saved document does not
   * carry. Without it only the candidate's exact failure warning, on a feature
   * no other shares its name with, counts as a prior failure.
   */
  beforeWarnings?: readonly FeatureWarning[]
): FeatureBuildError | null {
  const features = listFeaturesInOrder(document);
  const from = features.findIndex((feature) => feature.featureId === featureId);
  if (from < 0) return null;
  const reordered = [...features];
  reordered.splice(toIndex, 0, ...reordered.splice(from, 1));
  const bodies = new Map<FeatureId, BodyId[]>();
  for (const target of reorderFeatureTargets(document, featureId, toIndex)) {
    bodies.set(target.featureId, [
      ...(bodies.get(target.featureId) ?? []),
      target.resultBodyId
    ]);
  }
  const before = document.derived;
  const named = new Map<string, number>();
  for (const feature of features)
    named.set(feature.name, (named.get(feature.name) ?? 0) + 1);
  // Without typed attribution only the exact failure the candidate reports,
  // on a uniquely named feature, counts as one the model already had
  // (`featureFailedBefore`).
  const failedBefore = (feature: (typeof features)[number]): boolean =>
    featureFailedBefore({
      featureName: feature.name,
      featureId: feature.featureId,
      uniqueName: named.get(feature.name) === 1,
      before: {
        warnings: before?.warnings ?? [],
        ...(beforeWarnings ? { featureWarnings: beforeWarnings } : {})
      },
      candidate: derived
    });
  for (const feature of reordered.slice(Math.min(from, toIndex))) {
    if (isFeatureSuppressed(feature)) continue;
    const rejection = validatedFeatureRejection({
      featureName: feature.name,
      featureId: feature.featureId,
      warnings: derived.warnings,
      ...(derived.featureWarnings
        ? { featureWarnings: derived.featureWarnings }
        : {}),
      bodyPresent: (bodies.get(feature.featureId) ?? []).every((bodyId) =>
        Boolean(ownEntry(derived.bodyRepresentations, bodyId))
      ),
      documentMoved: false,
      unit: document
    });
    if (rejection && !failedBefore(feature)) {
      return new FeatureBuildError(
        rejection.message,
        feature.featureId,
        feature.name
      );
    }
  }
  return null;
}

/**
 * The targets an edit of `featureId` must validate: those of the feature as
 * stored in `base`, then any more that the feature as `proposed` adds. An
 * edit that points a Boolean or Split at a different input (or stops keeping
 * one, M11) puts that input's later features at stake, and only the proposed
 * document names the new input. The stored source stays first.
 */
export function editAffectedFeatureTargets(
  base: ProjectDocument,
  proposed: ProjectDocument | null,
  featureId: FeatureId
): AffectedFeatureTarget[] {
  const targets = affectedFeatureTargets(base, featureId, {
    inputBranches: true
  });
  if (!proposed) return targets;
  const key = (target: AffectedFeatureTarget) =>
    `${target.featureId}:${target.resultBodyId}`;
  const seen = new Set(targets.map(key));
  for (const target of affectedFeatureTargets(proposed, featureId, {
    inputBranches: true
  })) {
    if (!seen.has(key(target))) {
      seen.add(key(target));
      targets.push(target);
    }
  }
  return targets;
}
