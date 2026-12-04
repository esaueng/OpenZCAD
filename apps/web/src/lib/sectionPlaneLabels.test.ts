import { describe, expect, it } from 'vitest';
import type { FeatureId, SketchId } from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import {
  SECTION_PLANE_LABELS,
  sectionLabel,
  sectionName
} from './sectionPlaneLabels';

const basis = {
  origin: [0, 5, 5] as const,
  normal: [0, -0.6, 0.8] as const
};

describe('section labels', () => {
  it('names an axis cut exactly as before', () => {
    for (const plane of ['XY', 'XZ', 'YZ'] as const) {
      const cut: SectionViewSettings = { plane, offset: 3 };
      expect(sectionLabel(cut)).toBe(SECTION_PLANE_LABELS[plane]);
      expect(sectionLabel(cut)).toBe(`${plane} plane`);
      expect(sectionName(cut)).toBe(plane);
      const explicit: SectionViewSettings = {
        ...cut,
        source: { kind: 'axis', plane }
      };
      expect(sectionLabel(explicit)).toBe(`${plane} plane`);
      expect(sectionName(explicit)).toBe(plane);
    }
  });

  it('names a reference or sketch cut by its stored label', () => {
    const face: SectionViewSettings = {
      plane: 'XY',
      offset: 0,
      source: {
        kind: 'reference',
        ref: { type: 'datum', datumFeatureId: 'feat_datum' as FeatureId },
        label: 'Datum plane 1'
      },
      basis
    };
    expect(sectionLabel(face)).toBe('Datum plane 1');
    expect(sectionName(face)).toBe('Datum plane 1');
    const sketch: SectionViewSettings = {
      plane: 'XZ',
      offset: 0,
      source: {
        kind: 'sketch',
        sketchId: 'sketch_1' as SketchId,
        label: 'Sketch 2'
      },
      basis
    };
    expect(sectionLabel(sketch)).toBe('Sketch 2');
    expect(sectionName(sketch)).toBe('Sketch 2');
  });

  it('names the axis a cut fell back to when its basis is not a plane', () => {
    const lost: SectionViewSettings = {
      plane: 'XZ',
      offset: 0,
      source: {
        kind: 'sketch',
        sketchId: 'sketch_1' as SketchId,
        label: 'Sketch 2'
      },
      basis: { origin: [0, 0, 0], normal: [0, 0, 0] }
    };
    expect(sectionLabel(lost)).toBe('XZ plane');
    expect(sectionName(lost)).toBe('XZ');
    const { basis: _none, ...withoutBasis } = lost;
    expect(sectionLabel(withoutBasis)).toBe('XZ plane');
  });
});
