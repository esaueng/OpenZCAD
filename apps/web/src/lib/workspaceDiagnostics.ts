import type {
  FeatureWarning,
  GeometryBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import {
  documentSuppressionRecords,
  presentedDiagnostics,
  type DiagnosticRow
} from './diagnosticsRows';
import { blockedFailures } from './featureRepair';
import {
  documentResizeRecords,
  documentWarningLeads,
  featureWarningsWithSources
} from './refusalSource';
import { loftFacetingAdvisories } from './loftFaceting';
import { sweepFacetingAdvisories } from './sweepFaceting';

/**
 * The workspace's Diagnostics rows (and so its warning count) for the model
 * on screen: `shown`, drawn from `shownBodies`, with its rebuild's
 * `warnings` and, when this session holds it, that rebuild's typed record.
 *
 * One saved state must read the same however it reached the screen (#2248).
 * Reopening a project whose geometry is still ready reuses it without a
 * rebuild, so its stored `warnings` arrive with no typed record; the
 * document itself then says which features are paused on purpose, and
 * their notes stay a state rather than a warning. Every other warning is
 * listed as it is without a record.
 */
export function workspaceDiagnostics(
  shown: ProjectDocument | null | undefined,
  shownBodies: Readonly<Record<string, GeometryBodyRepresentation>> | undefined,
  warnings: readonly string[],
  featureWarnings: readonly FeatureWarning[] | undefined
): DiagnosticRow[] {
  const faceting = shown
    ? [
        ...sweepFacetingAdvisories(shown, shownBodies),
        ...loftFacetingAdvisories(shown, shownBodies)
      ]
    : [];
  // A refused face edit is worded for where its face came from
  // (`refusalSource.ts`), as the edit's own refusal was. Without a record,
  // a saved resize refusal the document attributes to one edit gets its
  // record back, so it reads as it did before the project was closed. A
  // lead nothing attributes is read against the document's feature names
  // (`documentWarningLeads`), never by where a quote falls.
  const leads = shown ? documentWarningLeads(shown, warnings) : undefined;
  const typed =
    (featureWarnings && shown
      ? featureWarningsWithSources(shown, featureWarnings)
      : featureWarnings) ??
    (shown
      ? [
          ...documentSuppressionRecords(shown, warnings),
          ...documentResizeRecords(shown, warnings, leads)
        ]
      : undefined);
  return presentedDiagnostics(
    [...warnings, ...faceting.map((advisory) => advisory.message)],
    faceting.length ? [...(typed ?? []), ...faceting] : typed,
    shown ?? null,
    shown && featureWarnings
      ? blockedFailures(shown, featureWarnings)
      : undefined,
    leads
  );
}
