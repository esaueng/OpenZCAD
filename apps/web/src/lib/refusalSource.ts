import type {
  DirectEditOperation,
  FeatureId,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import { faceProducingFeature } from './faceProducerName';
import type {
  RefusalClassification,
  RefusalFaceSource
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
