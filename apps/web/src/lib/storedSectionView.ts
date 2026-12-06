import {
  isFiniteSectionPlane,
  sectionPlaneThrough
} from '@openzcad/viewport/section-plane';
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
    (value.datumFaceNormal === undefined || isTuple(value.datumFaceNormal)) &&
    isSourceAndBasis(value.plane, value.source, value.basis, value.offset)
  );
}

/**
 * The cut to write to this device's storage, so that what is written is what
 * {@link isStoredSectionView} reads back: the cut itself when it passes; a
 * plain cut on its `plane` axis (its source and basis dropped, its offset and
 * direction kept) when only the source or basis fails, which is the cut the
 * viewport already shows for it; undefined when the plane, offset or
 * direction itself is unusable.
 */
export function storableSectionView(
  value: SectionViewSettings | undefined
): SectionViewSettings | undefined {
  // Read as untyped: the value may come from anywhere at run time.
  const cut: unknown = value;
  if (cut === undefined || isStoredSectionView(cut)) return cut;
  if (!isRecord(cut)) return undefined;
  const axis = {
    plane: cut.plane,
    offset: cut.offset,
    ...(cut.flipped === undefined ? {} : { flipped: cut.flipped })
  };
  return isStoredSectionView(axis) ? axis : undefined;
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
  basis: unknown,
  offset: number
): boolean {
  if (source === undefined) return basis === undefined;
  if (!isRecord(source)) return false;
  switch (source.kind) {
    case 'axis':
      return source.plane === plane && basis === undefined;
    case 'reference':
      return (
        isLabel(source.label) &&
        isPlaneRef(source.ref) &&
        isBasis(basis, offset)
      );
    case 'sketch':
      return (
        isLabel(source.label) && isId(source.sketchId) && isBasis(basis, offset)
      );
    default:
      return false;
  }
}

/**
 * A basis the viewport cuts on at `offset`: finite tuples, a normal that is
 * a direction (the refusal `sectionPlaneThrough` gives a degenerate one),
 * and a cut point and clipping constant that stay finite. Finite numbers can
 * still overflow there, and a plane at infinity is no cut.
 */
function isBasis(value: unknown, offset: number): boolean {
  if (!isRecord(value) || !isTuple(value.origin) || !isTuple(value.normal)) {
    return false;
  }
  try {
    return isFiniteSectionPlane(
      sectionPlaneThrough(value.origin, value.normal),
      offset
    );
  } catch {
    return false;
  }
}
