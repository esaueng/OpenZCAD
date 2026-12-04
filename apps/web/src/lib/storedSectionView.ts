import type { SectionViewSettings } from '@openzcad/viewport/types';

/**
 * Whether a section setting read back from this device's storage (a saved
 * view, the remembered workspace view) is one this client can cut with.
 * Views written before cuts could sit on a face, datum or sketch carry only
 * `plane`, `offset` and `flipped`, and still pass. A cut whose source or
 * basis is malformed fails, so the caller drops the section rather than cut
 * on garbage.
 */
export function isStoredSectionView(
  value: unknown
): value is SectionViewSettings {
  if (!isRecord(value)) return false;
  return (
    SECTION_PLANES.includes(value.plane) &&
    isFiniteNumber(value.offset) &&
    (value.flipped === undefined || typeof value.flipped === 'boolean') &&
    isSourceAndBasis(value.plane, value.source, value.basis)
  );
}

const SECTION_PLANES: readonly unknown[] = ['XY', 'XZ', 'YZ'];

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** `[x, y, z]`, every component finite. */
const isTuple = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);

/** `{ x, y, z }`, every component finite: a document vector. */
const isPoint = (value: unknown): boolean =>
  isRecord(value) &&
  isFiniteNumber(value.x) &&
  isFiniteNumber(value.y) &&
  isFiniteNumber(value.z);

const isFrame = (value: unknown): boolean =>
  isRecord(value) &&
  isPoint(value.origin) &&
  isPoint(value.xAxis) &&
  isPoint(value.yAxis) &&
  isPoint(value.zAxis);

/**
 * A sketch plane ref's shape, as far as this side can tell: the document
 * resolves it later and fails closed on one that no longer matches.
 */
function isPlaneRef(value: unknown): boolean {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'datum':
      return isId(value.datumFeatureId);
    case 'canonical':
      return (
        SECTION_PLANES.includes(value.plane) &&
        (isFiniteNumber(value.offset) || typeof value.offset === 'string') &&
        (value.basisRevision === undefined || value.basisRevision === 2)
      );
    case 'frame':
      return isFrame(value.frame);
    case 'face':
      return (
        isId(value.bodyId) &&
        isFiniteNumber(value.faceHash) &&
        isFiniteNumber(value.sourceArea) &&
        isPoint(value.sourceCenter) &&
        isPoint(value.sourceNormal) &&
        (value.sourceCentroid === undefined || isPoint(value.sourceCentroid)) &&
        (value.faceReference === undefined ||
          (isRecord(value.faceReference) &&
            value.faceReference.kind === 'face')) &&
        isFrame(value.frame)
      );
    default:
      return false;
  }
}

/**
 * Absent, an axis source naming the setting's own `plane`, or a face, datum
 * or sketch source with a label and the basis it was last cut on. A basis is
 * only stored beside such a source, and its normal must be a direction.
 */
function isSourceAndBasis(
  plane: unknown,
  source: unknown,
  basis: unknown
): boolean {
  if (source === undefined) return basis === undefined;
  if (!isRecord(source)) return false;
  switch (source.kind) {
    case 'axis':
      return source.plane === plane && basis === undefined;
    case 'reference':
      return isLabel(source.label) && isPlaneRef(source.ref) && isBasis(basis);
    case 'sketch':
      return isLabel(source.label) && isId(source.sketchId) && isBasis(basis);
    default:
      return false;
  }
}

function isBasis(value: unknown): boolean {
  if (!isRecord(value) || !isTuple(value.origin) || !isTuple(value.normal)) {
    return false;
  }
  const length = Math.hypot(...value.normal);
  // The refusal `sectionPlaneThrough` gives a degenerate normal.
  return length > 1e-12 && Number.isFinite(length);
}
