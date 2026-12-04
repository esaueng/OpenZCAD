import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  cameraPose,
  followOpeningGrowth,
  type OpeningFit
} from './ModelViewer';

/**
 * S4: a restored session shows its bodies one by one, so the opening fit of
 * a project with no remembered camera may frame only the first, small body.
 * Until the projection is complete, and only while nobody moved the camera,
 * a model that grows past what was framed is framed again; the automatic
 * fit is saved only once the projection is complete.
 */
describe('followOpeningGrowth', () => {
  const box = (max: number) =>
    new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(max, 1, 1));
  const pose = [5, 5, 5, 0, 0, 0, 0, 0, 1, 1, 50, 0];
  const fit = (): OpeningFit => ({ box: box(1), pose });
  const refitted = [50, 50, 50, 0, 0, 0, 0, 0, 1, 1, 50, 0];

  it('frames a model that grew past the opening fit, without saving it yet', () => {
    const refit = vi.fn(() => refitted);
    const next = followOpeningGrowth(
      fit(),
      { box: box(40), pose },
      true,
      refit
    );
    expect(refit).toHaveBeenCalledTimes(1);
    expect(next.fit?.pose).toEqual(refitted);
    expect(next.fit?.box.max.x).toBe(40);
    expect(next.settle).toBe(false);
  });

  it('leaves a model the fit still frames as it is', () => {
    const refit = vi.fn(() => refitted);
    const opening = fit();
    const drifted = [...pose];
    drifted[2] = 5 + 1e-9;
    expect(
      followOpeningGrowth(
        opening,
        { box: box(0.5), pose: drifted },
        true,
        refit
      )
    ).toEqual({ fit: opening, settle: false });
    expect(refit).not.toHaveBeenCalled();
  });

  it('never moves or saves a camera someone else moved, and then lets go', () => {
    const refit = vi.fn(() => refitted);
    const moved = [...pose];
    moved[0] = 6;
    expect(
      followOpeningGrowth(fit(), { box: box(40), pose: moved }, true, refit)
    ).toEqual({ fit: null, settle: false });
    expect(refit).not.toHaveBeenCalled();
  });

  it('counts a zoom alone as the camera moved', () => {
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
    camera.position.set(5, 5, 5);
    const target = new THREE.Vector3();
    const opening: OpeningFit = {
      box: box(1),
      pose: cameraPose(camera, target)
    };
    // A zoom about the target moves neither the camera nor the target.
    camera.zoom = 3;
    const refit = vi.fn(() => refitted);
    expect(
      followOpeningGrowth(
        opening,
        { box: box(40), pose: cameraPose(camera, target) },
        true,
        refit
      )
    ).toEqual({ fit: null, settle: false });
    expect(refit).not.toHaveBeenCalled();
  });

  it('saves the automatic fit once the projection is complete', () => {
    const refit = vi.fn(() => refitted);
    expect(
      followOpeningGrowth(fit(), { box: box(40), pose }, false, refit)
    ).toEqual({ fit: null, settle: true });
    expect(refit).toHaveBeenCalledTimes(1);
    expect(
      followOpeningGrowth(fit(), { box: box(1), pose }, false, refit)
    ).toEqual({ fit: null, settle: true });
    expect(refit).toHaveBeenCalledTimes(1);
  });
});
