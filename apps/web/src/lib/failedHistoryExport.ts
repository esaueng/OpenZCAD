import {
  booleanConsumedBodyIds,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { ownEntry, transformStampBodyIds } from '@openzcad/shared';
import type {
  BodyId,
  FeatureId,
  FeatureNode,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import { affectedFeatureTargets } from './affectedFeatureTargets';

/** Why one body is held out of an export. */
export interface WithheldExportBody {
  bodyId: BodyId;
  /** The first failed feature, in history order, on this body's branch. */
  featureId: FeatureId;
  featureName: string;
}

/**
 * Bodies the history replaced, so a failed replacement passes them through.
 * A failed shell, cut or blend leaves its target in place unchanged; that
 * body is the feature's unfinished input, not part of the design.
 */
function inputBodyIds(feature: FeatureNode): BodyId[] {
  const data = feature.data;
  switch (data.featureKind) {
    case 'extrude':
      return data.targetBodyId ? [data.targetBodyId] : [];
    case 'boolean':
      // M11: a kept input stands on its own, unchanged, and stays exportable.
      return booleanConsumedBodyIds(data);
    case 'transform':
      // A copy (M10) leaves its source in place, as a Mirror does.
      return data.copy ? [] : [data.targetBodyId];
    case 'split':
      return data.keepOriginal === true ? [] : [data.targetBodyId];
    case 'gear':
      return data.targetBodyId !== undefined ? [data.targetBodyId] : [];
    case 'hole':
    case 'thread':
    case 'shell':
    case 'solid-offset':
    case 'rib':
    case 'wrap':
    case 'draft':
    case 'thicken':
    case 'fillet':
    case 'chamfer':
    case 'pattern':
    case 'direct-edit':
    case 'custom-feature':
      return [data.targetBodyId];
    case 'mirror':
    case 'primitive':
    case 'sketch':
    case 'revolve':
    case 'loft':
    case 'sweep':
    case 'helical-sweep':
    case 'sheet-metal':
    case 'standard-part':
    case 'imported-step':
    case 'imported-mesh':
    case 'datum-plane':
    case 'datum-axis':
    case 'datum-point':
    case 'datum-csys':
      return [];
  }
}

/**
 * The features a build failed to rebuild (`build-failed`) or refused
 * (`refusal`), each once, in warning order: what holds a drawing of that
 * build back whether or not the feature left a body standing in for it. A
 * revolve swept through no angle fails with nothing on screen to withhold,
 * yet the build is still not the design (#2382).
 */
export function failedHistoryFeatures(
  featureWarnings: readonly FeatureWarning[] | undefined
): { featureId: FeatureId; featureName: string }[] {
  const out = new Map<
    FeatureId,
    { featureId: FeatureId; featureName: string }
  >();
  for (const warning of featureWarnings ?? []) {
    if (warning.kind !== 'build-failed' && warning.kind !== 'refusal') continue;
    if (!out.has(warning.featureId))
      out.set(warning.featureId, {
        featureId: warning.featureId,
        featureName: warning.featureName
      });
  }
  return [...out.values()];
}

/**
 * Bodies an export must not write, because a feature on their branch failed
 * to rebuild (`build-failed`) or was refused (`refusal`).
 *
 * When a feature fails, the replay keeps going with whatever it had: the
 * failed feature's input is still unconsumed, so it is drawn and offered for
 * export exactly as if it were the result. A loft whose shell lost an opening
 * face exported as the solid loft, and the STEP file carried no sign that the
 * hollow duct was missing. The failure is already reported in Diagnostics;
 * this keeps the file from contradicting it.
 *
 * Scoped to the failing branch: the feature's own results, the inputs it
 * passes through, and every result downstream of it, including the id a
 * later suppressed or failed step hands that unfinished body on under.
 * Advisory warnings, a suppressed feature's own state, and failures on
 * another body's branch withhold nothing, so an unrelated problem never
 * blocks a sound body's export.
 *
 * Attribution comes from the typed feature-warning record, never from warning
 * prose. The saved document does not carry that record (it is session advice
 * that `attachDerivedState` strips), so the app passes the record that came
 * with the derived state on screen; without one, nothing is withheld.
 */
export function failedHistoryExportBodies(
  document: ProjectDocument,
  featureWarnings: readonly FeatureWarning[] | undefined = document.derived
    .featureWarnings
): Map<BodyId, WithheldExportBody> {
  const withheld = new Map<BodyId, WithheldExportBody>();
  const failed = new Set(
    failedHistoryFeatures(featureWarnings).map((entry) => entry.featureId)
  );
  if (failed.size === 0) return withheld;
  for (const feature of listFeaturesInOrder(document)) {
    if (!failed.has(feature.featureId)) continue;
    const reason = {
      featureId: feature.featureId,
      featureName: feature.name
    };
    const bodies = [
      ...inputBodyIds(feature),
      ...(feature.bodyId ? [feature.bodyId] : []),
      ...(feature.data.featureKind === 'split'
        ? [feature.data.secondBodyId]
        : []),
      ...transformStampBodyIds(feature.data),
      // With the stand-ins: a suppressed step after the failure hands the
      // failed feature's unfinished input on under its own id (#2382).
      ...affectedFeatureTargets(document, feature.featureId, {
        standIns: true
      }).map((target) => target.resultBodyId)
    ];
    for (const bodyId of bodies) {
      // Only a body on screen can be offered for export and so be withheld.
      // A failed feature that replaces its input now hands that input
      // through under its own id (ADR-017, November 2026): the input is
      // consumed and the stand-in under the result id is what is withheld.
      const body = ownEntry(document.derived.bodyRepresentations, bodyId);
      if (!withheld.has(bodyId) && body && !body.consumed) {
        withheld.set(bodyId, { bodyId, ...reason });
      }
    }
  }
  return withheld;
}

/** One sentence naming what was held back and why, for a status or tooltip. */
export function withheldExportMessage(
  withheld: readonly WithheldExportBody[],
  bodyName: (bodyId: BodyId) => string
): string | null {
  const first = withheld[0];
  if (!first) return null;
  const features = [...new Set(withheld.map((entry) => entry.featureName))];
  const names = withheld.map((entry) => bodyName(entry.bodyId));
  const subject =
    names.length === 1
      ? names[0]!
      : `${names.length} bodies (${names.join(', ')})`;
  const cause =
    features.length === 1
      ? `“${features[0]}” failed to rebuild`
      : `${features.length} features failed to rebuild (${features.map((name) => `“${name}”`).join(', ')})`;
  return `${subject} not exported: ${cause}, so ${names.length === 1 ? 'it does' : 'they do'} not match the design. Fix or suppress the failed feature in History to export ${names.length === 1 ? 'it' : 'them'}.`;
}
