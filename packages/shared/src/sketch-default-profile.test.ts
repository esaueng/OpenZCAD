import { describe, expect, it } from 'vitest';
import { toEntityId, type FeatureNode, type SketchNode } from './index';
import {
  featureReadsDefaultProfile,
  sketchDefaultProfile
} from './sketch-default-profile';
import type { SketchPromotion } from './sketch-promotions';

const sketch = (objectIds: string[], promotions?: SketchPromotion[]) =>
  ({
    sketchId: 'sketch_a',
    objectIds: objectIds.map(toEntityId),
    ...(promotions ? { promotions } : {})
  }) as unknown as SketchNode;

const feature = (data: object) => ({ data }) as unknown as FeatureNode;

describe('a sketch’s default profile (#2445)', () => {
  it('is read by an Extrude or Revolve of the sketch saved with no profile', () => {
    const extrude = { featureKind: 'extrude', sketchId: 'sketch_a' };
    expect(featureReadsDefaultProfile(feature(extrude), 'sketch_a')).toBe(true);
    expect(
      featureReadsDefaultProfile(
        feature({ ...extrude, profiles: [] }),
        'sketch_a'
      )
    ).toBe(true);
    expect(featureReadsDefaultProfile(feature(extrude), 'sketch_b')).toBe(
      false
    );
    for (const stored of [
      { profile: { all: true, sourceEntityIds: [] } },
      { profiles: [{ all: true, sourceEntityIds: [] }] }
    ])
      expect(
        featureReadsDefaultProfile(
          feature({ ...extrude, ...stored }),
          'sketch_a'
        )
      ).toBe(false);
    const revolve = { featureKind: 'revolve', sketchId: 'sketch_a' };
    expect(featureReadsDefaultProfile(feature(revolve), 'sketch_a')).toBe(true);
    expect(
      featureReadsDefaultProfile(
        feature({ ...revolve, profile: { all: true, sourceEntityIds: [] } }),
        'sketch_a'
      )
    ).toBe(false);
    expect(
      featureReadsDefaultProfile(
        feature({ featureKind: 'loft', sketchId: 'sketch_a' }),
        'sketch_a'
      )
    ).toBe(false);
  });

  it('is the first object, or the converted shape it starts', () => {
    expect(sketchDefaultProfile(sketch([]))).toBeNull();
    expect(sketchDefaultProfile(sketch(['ent_a', 'ent_b']))).toEqual({
      objectId: 'ent_a',
      entityIds: ['ent_a']
    });
    const promotion = {
      edgeIds: ['ent_e0', 'ent_e1', 'ent_e2', 'ent_e3'].map(toEntityId),
      sourceObjectId: toEntityId('ent_source')
    } as SketchPromotion;
    // A converted shape whose first edge is not first reads nothing more.
    expect(
      sketchDefaultProfile(sketch(['ent_a', 'ent_e0'], [promotion]))?.entityIds
    ).toEqual(['ent_a']);
    expect(
      sketchDefaultProfile(
        sketch(['ent_e0', 'ent_e1', 'ent_e2', 'ent_e3', 'ent_b'], [promotion])
      )
    ).toEqual({
      objectId: 'ent_e0',
      promotion,
      entityIds: ['ent_e0', 'ent_e1', 'ent_e2', 'ent_e3', 'ent_source']
    });
  });
  it('reads an empty first object id as no object, as the builder always did', () => {
    expect(sketchDefaultProfile(sketch(['']))).toBeNull();
  });
});
