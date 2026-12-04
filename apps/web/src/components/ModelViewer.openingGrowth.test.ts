import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { followOpeningGrowth, type OpeningFit } from './ModelViewer';

/**
 * S4: a restored session shows its bodies one by one, so the opening fit of
 * a project with no remembered camera may frame only the first, small body.
 * Until the projection is complete, and only while nobody moved the camera,
 * a model that grows past what was framed is framed again.
 */
describe('followOpeningGrowth', () => {
  const box = (max: number) =>
    new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(max, 1, 1));
  const fit = (): OpeningFit => ({ box: box(1), pose: [5, 5, 5, 0, 0, 0] });

  it('frames a model that grew past the opening fit', () => {
    const refit = vi.fn(() => [50, 50, 50, 0, 0, 0]);
    const kept = followOpeningGrowth(
      fit(),
      { box: box(40), pose: [5, 5, 5, 0, 0, 0] },
      true,
      refit
    );
    expect(refit).toHaveBeenCalledTimes(1);
    expect(kept?.pose).toEqual([50, 50, 50, 0, 0, 0]);
    expect(kept?.box.max.x).toBe(40);
  });

  it('leaves a model the fit still frames as it is', () => {
    const refit = vi.fn(() => [0, 0, 0, 0, 0, 0]);
    const opening = fit();
    expect(
      followOpeningGrowth(
        opening,
        { box: box(0.5), pose: [5, 5, 5 + 1e-9, 0, 0, 0] },
        true,
        refit
      )
    ).toBe(opening);
    expect(refit).not.toHaveBeenCalled();
  });

  it('never moves a camera someone else moved, and then lets go', () => {
    const refit = vi.fn(() => [0, 0, 0, 0, 0, 0]);
    expect(
      followOpeningGrowth(
        fit(),
        { box: box(40), pose: [6, 5, 5, 0, 0, 0] },
        true,
        refit
      )
    ).toBeNull();
    expect(refit).not.toHaveBeenCalled();
  });

  it('frames the complete projection once more if it grew, then lets go', () => {
    const refit = vi.fn(() => [50, 50, 50, 0, 0, 0]);
    expect(
      followOpeningGrowth(
        fit(),
        { box: box(40), pose: [5, 5, 5, 0, 0, 0] },
        false,
        refit
      )
    ).toBeNull();
    expect(refit).toHaveBeenCalledTimes(1);
    expect(
      followOpeningGrowth(
        fit(),
        { box: box(1), pose: [5, 5, 5, 0, 0, 0] },
        false,
        refit
      )
    ).toBeNull();
    expect(refit).toHaveBeenCalledTimes(1);
  });
});
