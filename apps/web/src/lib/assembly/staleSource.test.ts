import { describe, expect, it } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  type BodyId,
  type FeatureNode,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { scissorsManager, withLiveBodies } from '../../test/assemblyFixture';
import { assemblyStaleSource, staleSourceFlag } from './staleSource';

function featureNamed(document: ProjectDocument, name: string): FeatureNode {
  const feature = Object.values(document.nodes).find(
    (node): node is FeatureNode => node.kind === 'feature' && node.name === name
  );
  if (!feature) throw new Error(`Missing ${name}`);
  return feature;
}

function failure(feature: FeatureNode): FeatureWarning {
  return {
    featureId: feature.featureId,
    featureName: feature.name,
    message: `Feature "${feature.name}": root land failed`,
    kind: 'build-failed'
  };
}

/** The rebuild built Blade B and not Blade A, whose ids all remain. */
function bladeAFailed() {
  const fixture = scissorsManager({ joint: true });
  const document = withLiveBodies(fixture.manager.document, {
    [fixture.b]: 'Blade B'
  });
  return { fixture, document, bladeA: featureNamed(document, 'Blade A') };
}

describe('assemblyStaleSource (#2185)', () => {
  it('says a source whose feature was deleted is deleted', () => {
    const fixture = scissorsManager({ joint: true });
    const bladeA = featureNamed(fixture.manager.document, 'Blade A');
    fixture.manager.execute(
      commandFactories.deleteFeature({ featureId: bladeA.featureId })
    );
    const stale = assemblyStaleSource(fixture.live(), fixture.a, [
      failure(bladeA)
    ]);
    expect(stale).toEqual({ kind: 'deleted' });
    expect(staleSourceFlag(stale).label).toBe('Body deleted');
  });

  it('names the feature when the build says the authored source failed', () => {
    const { fixture, document, bladeA } = bladeAFailed();
    const stale = assemblyStaleSource(document, fixture.a, [failure(bladeA)]);
    expect(stale).toEqual({
      kind: 'failed',
      featureId: bladeA.featureId,
      featureName: 'Blade A'
    });
    expect(staleSourceFlag(stale)).toEqual({
      label: 'Needs repair',
      title:
        'Blade A failed to rebuild. Repair it in Build to bring this part back.'
    });
  });

  // Review of #2185: a cold open has no bodies until its first rebuild
  // lands; that is not a failure of every part.
  it('claims no failure without the build’s own failure record', () => {
    const { fixture, document, bladeA } = bladeAFailed();
    expect(assemblyStaleSource(document, fixture.a)).toEqual({
      kind: 'unresolved'
    });
    expect(assemblyStaleSource(document, fixture.a, [])).toEqual({
      kind: 'unresolved'
    });
    const cold = withLiveBodies(fixture.manager.document, {});
    expect(assemblyStaleSource(cold, fixture.b, [failure(bladeA)])).toEqual({
      kind: 'unresolved'
    });
  });

  // Review of #2185: a body made from a failed one fails with it; the step
  // to repair is the first failure, not the dependent.
  it('names the first failure for a part made from a dependent body', () => {
    const fixture = scissorsManager({ joint: true });
    fixture.manager.execute(
      commandFactories.mirrorBody({
        name: 'Mirror',
        targetBodyId: fixture.a,
        plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      })
    );
    const mirrored = fixture.manager.document.bodyOrder.find(
      (id) => id !== fixture.a && id !== fixture.b
    ) as BodyId;
    const document = withLiveBodies(fixture.manager.document, {
      [fixture.b]: 'Blade B'
    });
    const bladeA = featureNamed(document, 'Blade A');
    const mirror = featureNamed(document, 'Mirror');
    expect(
      assemblyStaleSource(document, mirrored, [
        failure(bladeA),
        failure(mirror)
      ])
    ).toEqual({
      kind: 'failed',
      featureId: bladeA.featureId,
      featureName: 'Blade A'
    });
  });

  it('does not call a suppressed source a failure or a deletion', () => {
    const { fixture, document, bladeA } = bladeAFailed();
    const suppressed: ProjectDocument = {
      ...document,
      nodes: {
        ...document.nodes,
        [bladeA.id]: {
          ...bladeA,
          metadata: {
            ...bladeA.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    };
    expect(
      assemblyStaleSource(suppressed, fixture.a, [failure(bladeA)])
    ).toEqual({ kind: 'unresolved' });
  });
});
