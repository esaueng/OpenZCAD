import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ProjectDocument } from '@openzcad/shared';
import {
  assemblyRuntime,
  getAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import {
  assemblyViewParts,
  buildAssemblyView
} from '../../lib/assembly/assemblyView';
import type { AutoCameraVerdict } from '../../lib/autoCamera';
import { scissorsManager } from '../../test/assemblyFixture';
import { AssemblyFollow, followedMotion } from './assemblyFollow';

/** Blade B slides along Z off Blade A; 10 × 2 × 100 blades. */
function slide(limits: { min: number; max: number } | null = null) {
  const { live, a, b } = scissorsManager({ joint: true });
  const base = live();
  const assembly = base.assembly!;
  const document: ProjectDocument = {
    ...base,
    assembly: {
      ...assembly,
      joints: assembly.joints.map((joint) => ({
        ...joint,
        kind: 'slider',
        values: [0],
        limits: [limits]
      })),
      studies: [
        {
          id: 'study',
          name: 'Animation 1',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'joint_pin',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 60, easing: 'linear' }
              ]
            }
          ]
        }
      ]
    }
  };
  return { document, a, b };
}

const viewOf = (document: ProjectDocument) =>
  buildAssemblyView(
    document,
    getAssemblyRuntime(),
    undefined,
    assemblyViewParts(document, () => true)
  )!;

/** Where a way takes the joint, first and last. */
const ends = (
  way: readonly { overrides: ReadonlyMap<string, readonly number[]> }[],
  joint = 'joint_pin'
) => [way[0], way.at(-1)].map((step) => step?.overrides.get(joint)?.[0]);

beforeEach(() => {
  assemblyRuntime.reset();
  assemblyRuntime.setActive(true);
});
afterEach(() => {
  assemblyRuntime.setActive(false);
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('what Assemble’s sheet keeps in view', () => {
  const followed = (document: ProjectDocument) =>
    followedMotion(viewOf(document), getAssemblyRuntime());

  it('is what is selected, where it stands', () => {
    const { document } = slide();
    expect(followed(document)).toBeNull();
    assemblyRuntime.selectComponent('comp_a');
    expect(followed(document)?.parts).toEqual(['comp_a']);
    assemblyRuntime.selectJoint('joint_pin');
    expect(followed(document)).toMatchObject({
      parts: ['comp_b'],
      plays: false
    });
    expect(followed(document)?.way(1)).toEqual([]);
  });

  it('is a joint being moved, along the travel its slider has', () => {
    const { document } = slide({ min: -50, max: 150 });
    assemblyRuntime.setOverride('joint_pin', [50], 0);
    const motion = followed(document)!;
    expect(motion.parts).toEqual(['comp_b']);
    expect(ends(motion.way(1))).toEqual([-50, 150]);
    // Less of it, about where the part is.
    expect(ends(motion.way(0.5))).toEqual([0, 100]);
  });

  it('is all of what plays, from the start', () => {
    const { document } = slide({ min: -50, max: 150 });
    assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 1.5);
    const sweep = followed(document)!;
    expect(sweep.plays).toBe(true);
    expect(ends(sweep.way(1))).toEqual([-50, 150]);
    assemblyRuntime.stop();
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.startStudy('study');
    const study = followed(document)!;
    expect(study.parts).toEqual(['comp_b']);
    // A loop's last key too, where it starts over.
    expect(ends(study.way(1))).toEqual([0, 60]);
  });
});

describe('AssemblyFollow', () => {
  /**
   * A 390 × 844 phone with the sheet from 356 down, and a camera looking
   * along Y with a pixel to the millimetre: world Z 0 is at 300.
   */
  function stage(document: ProjectDocument, sheet = 'is-sheet') {
    const area = window.document.createElement('div');
    area.className = 'viewer-area';
    const rect = (element: HTMLElement, top: number, bottom: number) => {
      element.getBoundingClientRect = () =>
        new DOMRect(0, top, 390, bottom - top);
      return element;
    };
    const canvas = rect(window.document.createElement('canvas'), 0, 844);
    const float = rect(window.document.createElement('div'), 356, 844);
    float.className = `assembly-panel-float ${sheet}`;
    area.append(canvas, float);
    window.document.body.append(area);
    const camera = new THREE.OrthographicCamera(-195, 195, 422, -422, 1, 2000);
    camera.position.set(0, -1000, -122);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, -122);
    camera.updateMatrixWorld(true);

    const objectsByBodyId = new Map<string, THREE.Object3D>();
    for (const bodyId of document.bodyOrder) {
      const geometry = new THREE.BoxGeometry(10, 2, 100);
      geometry.translate(5, 1, 50);
      objectsByBodyId.set(bodyId, new THREE.Mesh(geometry));
    }
    const verdict = vi.fn<(since: number) => AutoCameraVerdict>(() => 'go');
    const frame = vi.fn<(reach: THREE.Box3) => void>();
    const stands = vi.fn(() => true);
    const follow = new AssemblyFollow({
      canvas,
      objectsByBodyId,
      camera: () => camera,
      mayMove: verdict,
      viewStands: stands,
      frame
    });
    /** Poses the parts as the viewport does, then lets the camera look. */
    const show = (next = document) => {
      const view = viewOf(next);
      for (const [bodyId, matrix] of view.matrices) {
        const object = objectsByBodyId.get(bodyId)!;
        object.matrixAutoUpdate = false;
        object.matrix.fromArray(matrix);
        object.updateMatrixWorld(true);
      }
      follow.setView(view);
      vi.advanceTimersByTime(1000);
    };
    return { follow, frame, show, stands, verdict };
  }
  const at = (document: ProjectDocument, value: number): ProjectDocument => ({
    ...document,
    assembly: {
      ...document.assembly!,
      joints: document.assembly!.joints.map((joint) => ({
        ...joint,
        values: [value]
      }))
    }
  });
  const heights = (reach: THREE.Box3) => [reach.min.z, reach.max.z];

  beforeEach(() => vi.useFakeTimers());

  it('frames a part its typed value puts under the sheet, once', () => {
    const { document } = slide();
    const { follow, frame, show } = stage(document);
    show();
    assemblyRuntime.selectJoint('joint_pin');
    vi.advanceTimersByTime(1000);
    expect(frame).not.toHaveBeenCalled();
    // Still in view over the sheet, whose top is 56 mm below zero.
    show(at(document, 20));
    expect(frame).not.toHaveBeenCalled();
    show(at(document, -120));
    expect(frame).toHaveBeenCalledTimes(1);
    expect(heights(frame.mock.calls[0]![0])).toEqual([-120, -20]);
    show(at(document, -120));
    expect(frame).toHaveBeenCalledTimes(1);
    follow.dispose();
  });

  it('frames the whole travel under a finger on the slider', () => {
    const { document } = slide({ min: -150, max: 150 });
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.setOverride('joint_pin', [-80], 0);
    show();
    expect(heights(frame.mock.calls[0]![0])).toEqual([-150, 250]);
  });

  it('frames the travel about the part where all of it would shrink the model', () => {
    const { document } = slide({ min: -4000, max: 4000 });
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.setOverride('joint_pin', [-80], 0);
    show();
    const [low, high] = heights(frame.mock.calls[0]![0]);
    expect(high! - low!).toBeLessThan(500);
    expect(low).toBeLessThanOrEqual(-80);
    expect(high).toBeGreaterThanOrEqual(20);
  });

  it('frames all of a motion as it starts to play, and no more', () => {
    const { document } = slide({ min: -150, max: 40 });
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 1.5);
    show();
    expect(frame).toHaveBeenCalledTimes(1);
    expect(heights(frame.mock.calls[0]![0])).toEqual([-150, 140]);
    for (const value of [-150, -40, 40]) {
      assemblyRuntime.setOverrides(new Map([['joint_pin', [value]]]), []);
      show();
    }
    expect(frame).toHaveBeenCalledTimes(1);
  });

  it('leaves a view the user placed while the part’s middle shows', () => {
    const { document } = slide();
    const { frame, show, stands } = stage(document);
    stands.mockReturnValue(false);
    assemblyRuntime.selectJoint('joint_pin');
    show(at(document, -80));
    expect(frame).not.toHaveBeenCalled();
    show(at(document, -140));
    expect(frame).toHaveBeenCalledTimes(1);
  });

  it('waits for a hand on the camera, and yields to where it left it', () => {
    const { document } = slide();
    const { frame, show, verdict } = stage(document);
    assemblyRuntime.selectJoint('joint_pin');
    verdict.mockReturnValue('wait');
    show(at(document, -120));
    expect(frame).not.toHaveBeenCalled();
    verdict.mockReturnValue('drop');
    vi.advanceTimersByTime(1000);
    expect(frame).not.toHaveBeenCalled();
    verdict.mockReturnValue('go');
    vi.advanceTimersByTime(1000);
    expect(frame).not.toHaveBeenCalled();
    // The next value is a new move.
    show(at(document, -130));
    expect(frame).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the sidebar', ''],
    ['a sheet put away', 'is-sheet is-closed']
  ])('moves nothing beside %s', (_, classes) => {
    const { document } = slide();
    const { frame, show } = stage(document, classes);
    assemblyRuntime.selectJoint('joint_pin');
    show(at(document, -200));
    expect(frame).not.toHaveBeenCalled();
  });
});
