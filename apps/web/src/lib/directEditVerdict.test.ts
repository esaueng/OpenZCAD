import { describe, expect, it } from 'vitest';
import type { FeatureId, FeatureWarning } from '@openzcad/shared';
import { introducesBuildFailure } from './directEditVerdict';

const warning = (
  featureId: string,
  kind: FeatureWarning['kind'],
  message = `Feature "${featureId}": ${kind}.`
): FeatureWarning => ({
  featureId: featureId as FeatureId,
  featureName: featureId,
  message,
  kind
});

const derived = (featureWarnings: FeatureWarning[]) => ({
  warnings: featureWarnings.map((entry) => entry.message),
  featureWarnings
});

describe('introducesBuildFailure', () => {
  it('is a feature that built before and does not now', () => {
    const base = derived([warning('fillet', 'advisory')]);
    expect(
      introducesBuildFailure(
        base,
        derived([
          warning('fillet', 'advisory'),
          warning('datum', 'build-failed')
        ])
      )
    ).toBe(true);
    expect(
      introducesBuildFailure(base, derived([warning('datum', 'refusal')]))
    ).toBe(true);
  });

  it('is not a feature that was failing already, nor an approximation', () => {
    const base = derived([warning('hole', 'build-failed')]);
    expect(
      introducesBuildFailure(
        base,
        derived([
          // Reworded by the rebuild, still the same feature failing.
          warning('hole', 'build-failed', 'Feature "hole": failed otherwise.'),
          warning('fillet', 'advisory')
        ])
      )
    ).toBe(false);
    expect(introducesBuildFailure(base, derived([]))).toBe(false);
  });

  it('reads the plain warnings when either build did not attribute its own', () => {
    const base = { warnings: ['Feature "hole": failed.'] };
    expect(
      introducesBuildFailure(base, {
        warnings: ['Feature "hole": failed.']
      })
    ).toBe(false);
    expect(
      introducesBuildFailure(base, {
        warnings: ['Feature "hole": failed.', 'Feature "datum": lost its face.']
      })
    ).toBe(true);
    expect(
      introducesBuildFailure(base, derived([warning('datum', 'build-failed')]))
    ).toBe(true);
  });
});
