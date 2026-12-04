import { describe, expect, it } from 'vitest';
import { isStoredSectionView } from './storedSectionView';

const point = (x: number, y: number, z: number) => ({ x, y, z });
const frame = {
  origin: point(0, 5, 5),
  xAxis: point(1, 0, 0),
  yAxis: point(0, 0.8, 0.6),
  zAxis: point(0, -0.6, 0.8)
};
const faceRef = {
  type: 'face',
  bodyId: 'body_1',
  faceHash: 1234,
  faceReference: { kind: 'face', witness: {} },
  sourceArea: 100,
  sourceCenter: point(0, 5, 5),
  sourceCentroid: point(0, 5, 5),
  sourceNormal: point(0, -0.6, 0.8),
  frame
};
const basis = { origin: [0, 5, 5], normal: [0, -0.6, 0.8] };
const faceCut = {
  plane: 'XY',
  offset: -0.5,
  flipped: true,
  source: { kind: 'reference', ref: faceRef, label: 'Face of Body 1' },
  basis
};

describe('stored section views', () => {
  it('accepts the older shape unchanged', () => {
    expect(isStoredSectionView({ plane: 'XY', offset: 4 })).toBe(true);
    expect(
      isStoredSectionView({ plane: 'YZ', offset: -2.5, flipped: true })
    ).toBe(true);
    expect(
      isStoredSectionView({
        plane: 'XZ',
        offset: 0,
        source: { kind: 'axis', plane: 'XZ' }
      })
    ).toBe(true);
  });

  it('accepts a cut on each kind of reference and on a sketch', () => {
    expect(isStoredSectionView(faceCut)).toBe(true);
    for (const ref of [
      { type: 'datum', datumFeatureId: 'feat_datum' },
      { type: 'canonical', plane: 'XZ', offset: 12, basisRevision: 2 },
      { type: 'canonical', plane: 'XY', offset: 'height / 2' },
      { type: 'frame', frame },
      // A face from before schema-v5 lineage, anchored on its vertex mean.
      { ...faceRef, faceReference: undefined, sourceCentroid: undefined }
    ]) {
      expect(
        isStoredSectionView({ ...faceCut, source: { ...faceCut.source, ref } })
      ).toBe(true);
    }
    expect(
      isStoredSectionView({
        ...faceCut,
        source: { kind: 'sketch', sketchId: 'sketch_1', label: 'Sketch 1' }
      })
    ).toBe(true);
  });

  it('rejects a malformed source', () => {
    const malformed: unknown[] = [
      { kind: 'face', ref: faceRef, label: 'Face' },
      { kind: 'reference', ref: faceRef },
      { kind: 'reference', ref: faceRef, label: '' },
      { kind: 'reference', ref: faceRef, label: '   ' },
      { kind: 'reference', ref: faceRef, label: 7 },
      { kind: 'reference', ref: null, label: 'Face' },
      { kind: 'reference', ref: { type: 'edge' }, label: 'Face' },
      { kind: 'reference', ref: { type: 'datum' }, label: 'Datum' },
      {
        kind: 'reference',
        ref: { type: 'canonical', plane: 'xy', offset: 0 },
        label: 'XY'
      },
      {
        kind: 'reference',
        ref: { type: 'canonical', plane: 'XY', offset: Infinity },
        label: 'XY'
      },
      {
        kind: 'reference',
        ref: { type: 'frame', frame: { ...frame, origin: point(NaN, 0, 0) } },
        label: 'Frame'
      },
      {
        kind: 'reference',
        ref: { ...faceRef, sourceNormal: [0, 0, 1] },
        label: 'Face'
      },
      {
        kind: 'reference',
        ref: { ...faceRef, faceReference: { kind: 'edge' } },
        label: 'Face'
      },
      { kind: 'sketch', sketchId: '', label: 'Sketch' },
      { kind: 'sketch', sketchId: 4, label: 'Sketch' },
      'reference',
      null
    ];
    for (const source of malformed) {
      expect(isStoredSectionView({ ...faceCut, source })).toBe(false);
    }
    // An axis source must name the setting's own plane and carry no basis.
    expect(
      isStoredSectionView({
        plane: 'XY',
        offset: 0,
        source: { kind: 'axis', plane: 'YZ' }
      })
    ).toBe(false);
    expect(
      isStoredSectionView({
        plane: 'XY',
        offset: 0,
        source: { kind: 'axis', plane: 'XY' },
        basis
      })
    ).toBe(false);
  });

  it('rejects a missing, malformed or degenerate basis', () => {
    const malformed: unknown[] = [
      undefined,
      null,
      { origin: [0, 5, 5] },
      { origin: [0, 5], normal: [0, 0, 1] },
      { origin: [0, NaN, 5], normal: [0, 0, 1] },
      { origin: [0, 5, 5], normal: [0, 0, Infinity] },
      { origin: [0, 5, 5], normal: [0, 0, 0] },
      { origin: [0, 5, 5], normal: [1e-13, 0, 0] },
      { origin: { x: 0, y: 5, z: 5 }, normal: [0, 0, 1] },
      { origin: ['0', 5, 5], normal: [0, 0, 1] }
    ];
    for (const value of malformed) {
      expect(isStoredSectionView({ ...faceCut, basis: value })).toBe(false);
    }
    // A basis means nothing without a source to have resolved it.
    expect(isStoredSectionView({ plane: 'XY', offset: 0, basis })).toBe(false);
  });

  it('still rejects what the older shape rejected', () => {
    for (const value of [
      null,
      [],
      { plane: 'xy', offset: 1 },
      { plane: 'XY', offset: null },
      { plane: 'XY', offset: NaN },
      { plane: 'YZ', offset: -2.5, flipped: 'yes' },
      { ...faceCut, offset: '1' }
    ]) {
      expect(isStoredSectionView(value)).toBe(false);
    }
  });
});
