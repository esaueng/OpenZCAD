import type {
  DirectEditOperation,
  FeatureId,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import { faceProducingFeature } from './faceProducerName';
import { warningForFeature } from './featureValidation';
import {
  untypedResizeCause,
  type RefusalClassification,
  type RefusalFaceSource
} from './refusalLanguage';

/**
 * Where a refused face edit's face came from, so its sentence can name a
 * way out that exists.
 *
 * A wall the kernel cannot resize in place can still change size where it
 * was made: a primitive's radius, a hole's diameter, a sketch's circle. A
 * wall an imported STEP (or mesh) file made has no such place. Its import
 * stores the file's shape, not the dimensions that drew it, so "change the
 * size on the original shape in History" pointed at something that is not
 * there (issue #3309: a tee's pipe walls).
 *
 * The face is read from the edit's own stored pick: the reference it took
 * when it was authored, followed back through the features that only
 * carried the face (`faceProducingFeature`). Undefined when the pick has no
 * reference the document can follow; the sentence then keeps its feature
 * wording, which is what every refusal said before this was known.
 */
export function refusalFaceSource(
  document: ProjectDocument,
  operation: DirectEditOperation | undefined
): RefusalFaceSource | undefined {
  if (!operation || !('faceHash' in operation)) return undefined;
  const reference =
    'faceReference' in operation ? operation.faceReference : undefined;
  if (!reference) return undefined;
  const producer = faceProducingFeature(document, {
    hash: operation.faceHash,
    reference
  });
  if (!producer) return undefined;
  const kind = producer.data.featureKind;
  return kind === 'imported-step' || kind === 'imported-mesh'
    ? 'imported'
    : 'feature';
}

/**
 * The face edit a command carries: a new direct edit's `operation`, or the
 * one a fold writes into the feature it amends. Undefined for any other
 * command.
 */
export function commandOperation(
  payload: unknown
): DirectEditOperation | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const own = (payload as { operation?: unknown }).operation;
  const folded = (payload as { data?: { operation?: unknown } }).data
    ?.operation;
  const operation = own ?? folded;
  return typeof operation === 'object' &&
    operation !== null &&
    typeof (operation as { kind?: unknown }).kind === 'string'
    ? (operation as DirectEditOperation)
    : undefined;
}

/** The direct edit a feature stores, if it is one. */
function storedOperation(
  document: ProjectDocument,
  featureId: FeatureId | undefined
): DirectEditOperation | undefined {
  if (!featureId) return undefined;
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'feature' || node.featureId !== featureId) continue;
    return node.data.featureKind === 'direct-edit'
      ? node.data.operation
      : undefined;
  }
  return undefined;
}

/**
 * Only a refused face move or resize has a sentence that depends on the
 * face's source; every other record is returned as it is.
 */
function readsSource(
  classification: RefusalClassification | undefined
): classification is RefusalClassification {
  return classification?.code === 'unsupported_move_face';
}

/**
 * The record with the face's source, for the refusal of `operation`.
 * `operation` is the edit as it was asked: a drag's own command, before
 * any feature holds it.
 */
export function withRefusalSource<
  T extends RefusalClassification | string | undefined
>(
  classification: T,
  document: ProjectDocument,
  operation: DirectEditOperation | undefined
): T {
  if (typeof classification !== 'object' || !readsSource(classification))
    return classification;
  const source = refusalFaceSource(document, operation);
  return source ? { ...classification, source } : classification;
}

/** {@link withRefusalSource} for the feature that refused, by its id. */
export function withFeatureRefusalSource<
  T extends RefusalClassification | string | undefined
>(classification: T, document: ProjectDocument, featureId?: FeatureId): T {
  if (typeof classification !== 'object' || !readsSource(classification))
    return classification;
  return withRefusalSource(
    classification,
    document,
    storedOperation(document, featureId)
  );
}

/**
 * A rebuild's typed records, each refused face edit's carrying its face's
 * source: for the surfaces that word a whole list (Diagnostics, History's
 * failing step) from `featureWarnings` and the document they belong to.
 * The same array when no record changes.
 */
export function featureWarningsWithSources(
  document: ProjectDocument,
  featureWarnings: readonly FeatureWarning[]
): readonly FeatureWarning[] {
  let changed = false;
  const sourced = featureWarnings.map((warning) => {
    const record = warning.kernelRefusal;
    if (!readsSource(record)) return warning;
    const next = withFeatureRefusalSource(
      record as RefusalClassification,
      document,
      warning.featureId
    );
    if (next === record) return warning;
    changed = true;
    // The record keeps every field it had; `source` rides along for the
    // copy (`plainRefusal`), which reads it as `RefusalClassification`.
    const kernelRefusal: NonNullable<FeatureWarning['kernelRefusal']> = {
      ...record,
      ...next
    };
    return { ...warning, kernelRefusal };
  });
  return changed ? sourced : featureWarnings;
}

type KernelRefusalRecord = NonNullable<FeatureWarning['kernelRefusal']>;

/**
 * The record a saved resize refusal stood for, rebuilt from its words and
 * the document: for a warning that arrived without one, as a reopened
 * project's saved warnings do when its geometry is reused without a rebuild
 * (#2248). Only the kernel sentences whose way out depends on the face's
 * source are read (`untypedResizeCause`), and only for a feature whose
 * stored edit says where its face came from. Anything else is undefined,
 * and the warning keeps its untyped wording: nothing is guessed.
 *
 * The category is the untyped one when the warning kept it, else
 * `unsupported`, which is what the kernel types every refused face move as.
 */
export function recoveredResizeRefusal(
  text: string,
  document: ProjectDocument,
  featureId: FeatureId | undefined,
  category?: string
): (KernelRefusalRecord & { source: RefusalFaceSource }) | undefined {
  const reason = untypedResizeCause(text);
  if (!reason) return undefined;
  const source = refusalFaceSource(
    document,
    storedOperation(document, featureId)
  );
  if (!source) return undefined;
  return {
    family: 'direct-edit',
    category: category ?? 'unsupported',
    code: 'unsupported_move_face',
    reason,
    source
  };
}

/**
 * {@link withFeatureRefusalSource} for a refusal that may have lost its
 * record: a typed one is read as there, and an untyped one gets its record
 * back where {@link recoveredResizeRefusal} can say it. `text` is the
 * refusal's own words.
 */
export function withStoredRefusalSource(
  classification: RefusalClassification | string | undefined,
  text: string,
  document: ProjectDocument,
  featureId?: FeatureId
): RefusalClassification | string | undefined {
  if (typeof classification === 'object')
    return withFeatureRefusalSource(classification, document, featureId);
  return (
    recoveredResizeRefusal(text, document, featureId, classification) ??
    classification
  );
}

/**
 * The records a reopened project's saved resize refusals stood for, for
 * Diagnostics, which lists the saved `warnings` with no typed record
 * (`documentSuppressionRecords`). A warning is attributed only as the
 * History panel attributes it: by a `Feature "<name>":` lead that one
 * direct edit's name claims and no other feature's name fits
 * (`warningForFeature`). A shared name, or a lead two names fit, is left
 * untyped rather than pinned to a guess.
 */
export function documentResizeRecords(
  document: ProjectDocument,
  warnings: readonly string[]
): FeatureWarning[] {
  const features = Object.values(document.nodes).flatMap((node) =>
    node.kind === 'feature' ? [node] : []
  );
  const edits = features.filter(
    (node) => node.data.featureKind === 'direct-edit'
  );
  if (edits.length === 0) return [];
  const roster = features.map((node) => node.name);
  return warnings.flatMap((message) => {
    const claims = edits.flatMap((node) => {
      const body = warningForFeature(node.name, [message], roster);
      return body === null ? [] : [{ node, body }];
    });
    const claim = claims.length === 1 ? claims[0] : undefined;
    const edit = claim?.node;
    // Only the attributed body is read, as History reads it
    // (`refusingWarningDetail`): the lead is the feature's name, which a
    // person may have written in the kernel's own words ("QA partial-wall
    // supports must be planar"), and the refusal after it may be another.
    const kernelRefusal = claim
      ? recoveredResizeRefusal(claim.body, document, claim.node.featureId)
      : undefined;
    return edit && kernelRefusal
      ? [
          {
            featureId: edit.featureId,
            featureName: edit.name,
            message,
            kind: 'build-failed' as const,
            kernelRefusal
          }
        ]
      : [];
  });
}
