import { describe, expect, it } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import { scissorsManager, withLiveBodies } from '../../test/assemblyFixture';
import { assemblyStaleSource, staleSourceFlag } from './staleSource';

function bladeA(document: ProjectDocument): FeatureNode {
  const feature = Object.values(document.nodes).find(
    (node): node is FeatureNode =>
      node.kind === 'feature' && node.name === 'Blade A'
  );
  if (!feature) throw new Error('Missing Blade A');
  return feature;
}

describe('assemblyStaleSource (#2185)', () => {
  it('says a source whose feature was deleted is deleted', () => {
    const fixture = scissorsManager({ joint: true });
    fixture.manager.execute(
      commandFactories.deleteFeature({
        featureId: bladeA(fixture.manager.document).featureId
      })
    );
    const stale = assemblyStaleSource(fixture.live(), fixture.a);
    expect(stale).toEqual({ kind: 'deleted' });
    expect(staleSourceFlag(stale).label).toBe('Body deleted');
  });

  it('names the feature when the source is still authored but failed to rebuild', () => {
    const fixture = scissorsManager({ joint: true });
    // The rebuild built Blade B and not Blade A: its feature, body and
    // component ids are all still in the document.
    const document = withLiveBodies(fixture.manager.document, {
      [fixture.b]: 'Blade B'
    });
    const feature = bladeA(document);
    const stale = assemblyStaleSource(document, fixture.a);
    expect(stale).toEqual({
      kind: 'failed',
      featureId: feature.featureId,
      featureName: 'Blade A'
    });
    expect(staleSourceFlag(stale)).toEqual({
      label: 'Needs repair',
      title:
        'Blade A failed to rebuild. Repair it in Build to bring this part back.'
    });
  });

  it('does not call a suppressed source a failure or a deletion', () => {
    const fixture = scissorsManager({ joint: true });
    const document = withLiveBodies(fixture.manager.document, {
      [fixture.b]: 'Blade B'
    });
    const feature = bladeA(document);
    const suppressed: ProjectDocument = {
      ...document,
      nodes: {
        ...document.nodes,
        [feature.id]: {
          ...feature,
          metadata: {
            ...feature.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    };
    expect(assemblyStaleSource(suppressed, fixture.a)).toEqual({
      kind: 'unresolved'
    });
  });
});
