import { listFeaturesInOrder } from '@openzcad/document-core';
import { isFeatureSuppressed } from '@openzcad/shared';
import type {
  BodyId,
  FeatureId,
  FeatureNode,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import { featureHistory, featureResultBodyIds } from './featureHistory';

/**
 * Features the rebuild could not build, or refused, by the typed warning
 * record. Advisory and suppressed warnings are not failures.
 */
export function failedFeatureIds(
  warnings: readonly FeatureWarning[] | undefined
): Set<FeatureId> {
  return new Set(
    (warnings ?? [])
      .filter(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'refusal'
      )
      .map((warning) => warning.featureId)
  );
}

/**
 * The history row's "needs repair": a feature that should build a body and
 * did not, or one the rebuild reported as failed. The second case covers
 * features that own no body — a transform edits its target in place, so the
 * target still exists when the transform fails. Suppressed features build
 * nothing on purpose, and a sketch never owns a body, so neither counts.
 */
export function featureNeedsRepair(
  feature: Pick<FeatureNode, 'metadata' | 'bodyId' | 'featureKind'> & {
    featureId?: FeatureId;
  },
  representations: Readonly<Record<string, unknown>>,
  failed?: ReadonlySet<FeatureId>
): boolean {
  if (isFeatureSuppressed(feature) || feature.featureKind === 'sketch') {
    return false;
  }
  if (
    feature.featureId !== undefined &&
    failed?.has(feature.featureId) === true
  ) {
    return true;
  }
  return (
    feature.bodyId !== undefined &&
    representations[feature.bodyId] === undefined
  );
}

/**
 * Every feature the rebuild left needing repair, by id. Pass the rebuild's
 * typed warnings where they are known: a failed feature that replaces its
 * input passes that input through under its own id (ADR-017, November 2026),
 * so a missing body no longer finds it.
 */
export function featuresNeedingRepair(
  features: readonly FeatureNode[],
  representations: Readonly<Record<string, unknown>>,
  warnings?: readonly FeatureWarning[]
): Set<FeatureId> {
  const failed = failedFeatureIds(warnings);
  return new Set(
    features
      .filter((feature) => featureNeedsRepair(feature, representations, failed))
      .map((feature) => feature.featureId)
  );
}

/**
 * Every feature with a failed step upstream of it, each mapped to the
 * earliest such step: the failure to fix first.
 *
 * A failed step hands its input on unchanged (ADR-017, November 2026), and a
 * failed in-place edit leaves its target as it was, so what follows it builds
 * on a model the document does not describe. Read from the stored dependency
 * graph — a branch on another body is not affected — and the typed failure
 * record, so it adds no warning. A suppressed step is no failure of its own,
 * but one built on a failure passes that failure on.
 *
 * A failed step with an entry failed after an earlier failure; a failed step
 * without one is a first failure (`historyFailureTier`).
 */
export function failureLineage(
  document: ProjectDocument,
  failed: ReadonlySet<FeatureId>
): Map<FeatureId, FeatureNode> {
  return walkFailureLineage(document, failed).lineage;
}

function walkFailureLineage(
  document: ProjectDocument,
  failed: ReadonlySet<FeatureId>
): { features: FeatureNode[]; lineage: Map<FeatureId, FeatureNode> } {
  const lineage = new Map<FeatureId, FeatureNode>();
  if (failed.size === 0) return { features: [], lineage };
  const { features, parents } = featureHistory(document);
  const position = new Map(
    features.map((feature, index) => [feature.featureId, index])
  );
  // The earliest failed step each feature's inputs descend from, or the
  // feature itself when it is a first failure.
  const origin = new Map<FeatureId, FeatureNode>();
  for (const feature of features) {
    const own = failed.has(feature.featureId) && !isFeatureSuppressed(feature);
    let earliest: FeatureNode | undefined;
    for (const parent of parents.get(feature.featureId) ?? []) {
      const source = origin.get(parent);
      if (
        source &&
        (!earliest ||
          position.get(source.featureId)! < position.get(earliest.featureId)!)
      ) {
        earliest = source;
      }
    }
    if (earliest) {
      origin.set(feature.featureId, earliest);
      lineage.set(feature.featureId, earliest);
    } else if (own) {
      origin.set(feature.featureId, feature);
    }
  }
  return { features, lineage };
}

/**
 * Features that built, but on a history with a failed step upstream of them,
 * each mapped to the earliest such failed step (`failureLineage` without the
 * failed and suppressed steps). Those steps are not failures; this says which
 * ones stand on one.
 */
export function builtOnFailedFeatures(
  document: ProjectDocument,
  failed: ReadonlySet<FeatureId>
): Map<FeatureId, FeatureNode> {
  const { features, lineage } = walkFailureLineage(document, failed);
  const dependents = new Map<FeatureId, FeatureNode>();
  for (const feature of features) {
    const root = lineage.get(feature.featureId);
    if (
      root &&
      !failed.has(feature.featureId) &&
      !isFeatureSuppressed(feature)
    ) {
      dependents.set(feature.featureId, root);
    }
  }
  return dependents;
}

/**
 * How a History row reads a failure: `root`, the first failure in its chain
 * and the one to fix; `downstream`, a step that failed after an earlier
 * failure; `built-on-failed`, a step that built, on a failed step's input.
 */
export type HistoryFailureTier = 'root' | 'downstream' | 'built-on-failed';

export function historyFailureTier(
  featureId: FeatureId,
  needsRepair: boolean,
  lineage: ReadonlyMap<FeatureId, FeatureNode>
): HistoryFailureTier | null {
  const root = lineage.has(featureId);
  if (needsRepair) return root ? 'downstream' : 'root';
  return root ? 'built-on-failed' : null;
}

/**
 * The steps that need repair in the order to visit them: the first failures,
 * then the steps that failed after them, each in history order. Steps an
 * earlier failure blocks (`blockedFailures`) come last: fixing their root
 * usually fixes them, so a failure of its own is worth reaching first.
 */
export function failedStepsInRepairOrder<
  T extends Pick<FeatureNode, 'featureId'>
>(
  features: readonly T[],
  needsRepair: ReadonlySet<FeatureId>,
  lineage: ReadonlyMap<FeatureId, FeatureNode>,
  blocked: ReadonlyMap<FeatureId, unknown> = new Map()
): T[] {
  const failed = features.filter((feature) =>
    needsRepair.has(feature.featureId)
  );
  const later = failed.filter((feature) => lineage.has(feature.featureId));
  return [
    ...failed.filter((feature) => !lineage.has(feature.featureId)),
    ...later.filter((feature) => !blocked.has(feature.featureId)),
    ...later.filter((feature) => blocked.has(feature.featureId))
  ];
}

/**
 * A failed face or edge pick that an earlier failure on the same body
 * explains: the step to fix first, and where it stands in the history.
 */
export interface BlockedFailure {
  /** The first failed step whose result is the body this step picks on. */
  root: FeatureNode;
  /** The root's 1-based position in history order, as History numbers it. */
  position: number;
}

/** "Offset face (#28)": a root named so that a repeated name is still one step. */
export function blockedByLabel(blocked: BlockedFailure): string {
  return `${blocked.root.name} (#${blocked.position})`;
}

/**
 * Warnings that say a stored face or edge pick no longer resolves on its
 * body — a missing or stale reference, typed or in the adapter's words. An
 * ambiguous pick or one saved by an older version is not one of these: an
 * earlier failure does not explain it.
 */
const STALE_PICK_WARNINGS: readonly RegExp[] = [
  /\bA selected (?:face|edge) no longer exists\b/,
  /\b(?:face|edge) is stale:/
];

/**
 * A stale pick that resolves to several candidates, or whose lineage split
 * or merged, is ambiguous rather than missing: "…is stale: The selected face
 * lineage resolves to multiple compatible candidates". An earlier failure
 * does not explain it, so it keeps its own row (review of #2803).
 */
const AMBIGUOUS_PICK = /\b(?:ambiguous|multiple|split|merged)\b/i;

/**
 * Feature kinds whose every stored face or edge pick lies on their own
 * `targetBodyId`, so a missing pick is a missing face of that body. Kinds
 * that may pick on another body (an extrude's start plane on a second
 * body, a pattern's or mirror's references) are left out: blaming the
 * target body's earlier failure would send the user to the wrong step
 * (review of #2803).
 */
const TARGET_BODY_PICK_KINDS: ReadonlySet<string> = new Set([
  'direct-edit',
  'fillet',
  'chamfer',
  'shell',
  'draft',
  'hole',
  'thicken'
]);

export function isStalePickWarning(warning: FeatureWarning): boolean {
  if (warning.kind !== 'build-failed' && warning.kind !== 'refusal') {
    return false;
  }
  if (
    warning.kernelRefusal?.family === 'reference' &&
    warning.kernelRefusal.code === 'reference_missing'
  ) {
    return true;
  }
  // The reason only: a step named "Resize split boss" must not read as an
  // ambiguous pick (re-check of #2803).
  const lead = `Feature "${warning.featureName}": `;
  const reason = warning.message.startsWith(lead)
    ? warning.message.slice(lead.length)
    : warning.message;
  return (
    STALE_PICK_WARNINGS.some((pattern) => pattern.test(reason)) &&
    !AMBIGUOUS_PICK.test(reason)
  );
}

/**
 * Failed steps whose face or edge pick went missing on a body an earlier
 * step had already failed on, each mapped to the first such failure.
 *
 * A failed step hands its body on unchanged (ADR-017, November 2026), so a
 * pick made later on the model that step used to build names a face that is
 * not there. Each such step reports "re-select the face" on its own, but the
 * repair is the earlier step: re-picking every one hides the cause. Deliberately
 * narrow — only a missing or stale pick (`isStalePickWarning`), only on the
 * very body (`targetBodyId`) an earlier failed step produced or edited in
 * place. Any other failure stays a failure of its own. A blocked step that
 * builds a new body (a fillet whose edge was lost) passes its own root on,
 * so the chain always names the step that failed first. Read from the
 * session's typed warnings, so nothing here is saved with the document.
 */
export function blockedFailures(
  document: ProjectDocument,
  warnings: readonly FeatureWarning[] | undefined
): Map<FeatureId, BlockedFailure> {
  const blocked = new Map<FeatureId, BlockedFailure>();
  const failed = failedFeatureIds(warnings);
  if (failed.size < 2) return blocked;
  const stalePicks = new Set(
    (warnings ?? [])
      .filter(isStalePickWarning)
      .map((warning) => warning.featureId)
  );
  const features = listFeaturesInOrder(document);
  const firstFailure = new Map<BodyId, BlockedFailure>();
  features.forEach((feature, index) => {
    if (isFeatureSuppressed(feature) || !failed.has(feature.featureId)) return;
    const data = feature.data as { targetBodyId?: unknown };
    const target =
      typeof data.targetBodyId === 'string' &&
      TARGET_BODY_PICK_KINDS.has(feature.featureKind)
        ? (data.targetBodyId as BodyId)
        : undefined;
    const root = target === undefined ? undefined : firstFailure.get(target);
    if (root && stalePicks.has(feature.featureId)) {
      blocked.set(feature.featureId, root);
    }
    // A blocked step that makes a body of its own passes its root on: what
    // is picked on that body is blocked by the same first failure.
    const origin = blocked.get(feature.featureId) ?? {
      root: feature,
      position: index + 1
    };
    for (const bodyId of featureResultBodyIds(feature)) {
      if (!firstFailure.has(bodyId)) firstFailure.set(bodyId, origin);
    }
  });
  return blocked;
}
