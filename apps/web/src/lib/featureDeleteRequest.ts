import { featureDeleteRefusal } from '@openzcad/document-core';
import type { FeatureId, ProjectDocument } from '@openzcad/shared';
import { featureHistory } from './featureHistory';

/** What a request to delete one feature does before anything changes. */
export type FeatureDeleteRequest =
  /** The delete cannot run; the reason names what still reads the feature. */
  | { kind: 'refused'; reason: string }
  /** Later steps rest on it: confirm first, naming them. */
  | { kind: 'confirm'; dependents: string[] }
  /** Delete now; `dependentCount` later steps will rebuild. */
  | { kind: 'delete'; dependentCount: number };

/**
 * Decides a single-feature delete before any dialog opens. A datum that
 * something still reads is refused up front, in the command's own words,
 * instead of being confirmed and then refused (#2338).
 */
export function featureDeleteRequest(
  document: ProjectDocument,
  featureId: FeatureId,
  confirmDestructiveActions: boolean
): FeatureDeleteRequest {
  const reason = featureDeleteRefusal(document, featureId);
  if (reason !== null) return { kind: 'refused', reason };
  const dependents = featureHistory(document).downstream(featureId);
  return dependents.length > 0 && confirmDestructiveActions
    ? {
        kind: 'confirm',
        dependents: dependents.map((dependent) => dependent.name)
      }
    : { kind: 'delete', dependentCount: dependents.length };
}
