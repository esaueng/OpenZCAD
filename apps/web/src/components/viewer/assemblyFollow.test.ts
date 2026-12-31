import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  solveAssembly,
  transformToMatrix4,
  type AssemblyDofLimit,
  type AssemblyFrame,
  type AssemblyKeyframe,
  type AssemblySet,
  type ProjectDocument
} from '@openzcad/shared';
import {
  assemblyRuntime,
  getAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import {
  assemblyViewParts,
  buildAssemblyView
} from '../../lib/assembly/assemblyView';
import { loopStudyPose } from '../../lib/assembly/loopDrive';
import type { AutoCameraVerdict } from '../../lib/autoCamera';
import { PIVOT, scissorsManager } from '../../test/assemblyFixture';
import { AssemblyFollow, followedMotion, studyTimes } from './assemblyFollow';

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

/** Blade B turns on Blade A about Y, across the camera's view. */
function turning(limits: ({ min: number; max: number } | null)[]) {
  const { document } = slide();
  const about: AssemblyFrame = {
    origin: { x: 0, y: 0, z: 0 },
    zAxis: { x: 0, y: 1, z: 0 },
    xAxis: { x: 1, y: 0, z: 0 }
  };
  return {
    ...document,
    assembly: {
      ...document.assembly!,
      joints: document.assembly!.joints.map((joint) => ({
        ...joint,
        kind: 'revolute' as const,
        parent: { ...joint.parent, frame: about },
        child: { ...joint.child, frame: about },
        limits
      }))
    }
  } satisfies ProjectDocument;
}

/** Blade B on a joint with two motions at a slant, a track to each. */
function twoTracks(
  kind: 'planar' | 'cylindrical',
  limits: readonly (AssemblyDofLimit | null)[],
  tracks: readonly (readonly AssemblyKeyframe[])[]
) {
  const { document } = slide();
  const r = Math.SQRT1_2;
  // Both of a planar joint's slides go down, one to each side.
  const about: AssemblyFrame =
    kind === 'planar'
      ? {
          origin: { x: 0, y: 0, z: 0 },
          zAxis: { x: 0, y: 1, z: 0 },
          xAxis: { x: r, y: 0, z: -r }
        }
      : {
          origin: { x: 0, y: 0, z: 0 },
          zAxis: { x: r, y: r, z: 0 },
          xAxis: { x: 0, y: 0, z: 1 }
        };
  const assembly = document.assembly!;
  return {
    ...document,
    assembly: {
      ...assembly,
      joints: assembly.joints.map((joint) => ({
        ...joint,
        kind,
        parent: { ...joint.parent, frame: about },
        child: { ...joint.child, frame: about },
        values: limits.map(() => 0),
        limits: [...limits]
      })),
      studies: assembly.studies.map((study) => ({
        ...study,
        tracks: tracks.map((keys, dof) => ({
          jointId: 'joint_pin',
          dof,
          keys: [...keys]
        }))
      }))
    }
  } satisfies ProjectDocument;
}

/** Two keys, 0 to `value` in the animation's two seconds. */
const run = (
  value: number,
  easing: AssemblyKeyframe['easing'] = 'linear'
): AssemblyKeyframe[] => [
  { t: 0, value: 0, easing },
  { t: 2, value, easing }
];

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

/** The document with its study's one track keyed at these times. */
const keyed = (
  document: ProjectDocument,
  keys: readonly (readonly [t: number, value: number])[]
): ProjectDocument => ({
  ...document,
  assembly: {
    ...document.assembly!,
    studies: document.assembly!.studies.map((study) => ({
      ...study,
      tracks: study.tracks.map((track) => ({
        ...track,
        keys: keys.map(([t, value]): AssemblyKeyframe => ({
          t,
          value,
          easing: 'linear'
        }))
      }))
    }))
  }
});

/** Make it move's draft of a slide 0 to `max`, its preview on or off. */
function setUpSlide(document: ProjectDocument, max: number, plays: boolean) {
  const joint = (document.assembly as AssemblySet).joints[0]!;
  assemblyRuntime.openMotionSetup(
    {
      baseId: 'comp_a',
      movingId: 'comp_b',
      move: 'slide',
      axis: 'z',
      reverse: false,
      range: { min: 0, max },
      mode: 'ping-pong',
      sweepS: 1
    },
    plays
  );
  assemblyRuntime.setMotionSetupPreview({
    ...joint,
    values: [0],
    limits: [{ min: 0, max }]
  });
}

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

  it('is every turn a study takes, however short, in a bounded look', () => {
    const values = (keys: Parameters<typeof keyed>[1]) => {
      const document = keyed(slide().document, keys);
      assemblyRuntime.selectStudy('study');
      assemblyRuntime.startStudy('study');
      return followed(document)!
        .way(1)
        .map((step) => step.overrides.get('joint_pin')![0]!);
    };
    // Out and back between two of nine even steps.
    const brief = values([
      [0, 0],
      [0.6, 150],
      [0.7, 0],
      [2, 0]
    ]);
    expect(Math.max(...brief)).toBe(150);
    // And on the way: a turn's far side is between its keys.
    expect(brief.filter((value) => value > 0 && value < 150).length).toBe(14);
    // As many keys as a track may have, one of them out on its own.
    const many = values(
      Array.from({ length: 500 }, (_, i) => [
        (2 * i) / 499,
        i === 333 ? 150 : i === 334 ? -90 : 0
      ])
    );
    expect(many.length).toBeLessThanOrEqual(64);
    expect(Math.max(...many)).toBe(150);
    expect(Math.min(...many)).toBe(-90);
  });

  it('looks at several tracks as often as it may, and one at nine steps', () => {
    const track = (dof: number) => ({ jointId: 'joint', dof, keys: run(60) });
    expect(studyTimes({ durationS: 2, tracks: [track(0)] })).toHaveLength(9);
    const both = studyTimes({ durationS: 2, tracks: [track(0), track(1)] });
    expect(both).toHaveLength(64);
    expect(both.at(-1)).toBe(2);
  });

  it('looks where each of many tracks turns back before anywhere between', () => {
    // 65 times keyed, a track to each of the first 32 out at that one alone.
    const at = (i: number) => (2 * i) / 64;
    const study = (count: number) => ({
      durationS: 2,
      tracks: Array.from({ length: count }, (_, track) => ({
        jointId: `joint_${track}`,
        dof: 0,
        keys: Array.from({ length: 65 }, (_, i) => ({
          t: at(i),
          value: i === track + 1 ? 100 : 0,
          easing: 'linear' as const
        }))
      }))
    });
    const times = studyTimes(study(32));
    expect(times.length).toBeLessThanOrEqual(64);
    for (let i = 0; i <= 32; i += 1) expect(times).toContain(at(i));
    // As many turning points as there are poses, and one more.
    for (const count of [63, 64]) {
      const most = studyTimes(study(count));
      expect(most.length).toBeLessThanOrEqual(64);
      expect(most.every(Number.isFinite)).toBe(true);
    }
  });

  it('looks at the first and the last moment, however many tracks turn back', () => {
    // 32 tracks, each lowest and highest at two times of its own: 1 to 64.
    // Two of them set off again after 64, seen by the last look alone.
    const key = (t: number, value: number) => ({
      t,
      value,
      easing: 'linear' as const
    });
    const times = studyTimes({
      durationS: 65,
      tracks: Array.from({ length: 32 }, (_, i) => ({
        jointId: `joint_${i}`,
        dof: 0,
        keys: [
          key(2 * i + 1, -10),
          key(2 * i + 2, i < 2 ? 100 : 1),
          key(2 * i + 2.5, 0),
          ...(i < 2 ? [key(64, 0), key(65, 90)] : [])
        ]
      }))
    });
    expect(times.length).toBeLessThanOrEqual(64);
    expect([times[0], times.at(-1)]).toEqual([0, 65]);
  });

  it('spends the poses left over on times not already looked at', () => {
    // 65 times keyed and 63 of them looked at: all but 33 and 34.
    const times = studyTimes({
      durationS: 64,
      tracks: Array.from({ length: 64 }, (_, i) => i)
        .filter((turn) => ![0, 33, 34].includes(turn))
        .map((turn) => ({
          jointId: `joint_${turn}`,
          dof: 0,
          keys: Array.from({ length: 65 }, (_, t) => ({
            t,
            value: t === turn ? 100 : 0,
            easing: 'linear' as const
          }))
        }))
    });
    expect(times).toHaveLength(64);
    expect(times).toContain(33);
  });

  it('is the part where it stands while its preview is off', () => {
    const { document } = slide();
    setUpSlide(document, 40, true);
    expect(followed(document)).toMatchObject({
      parts: ['comp_b'],
      plays: true
    });
    setUpSlide(document, 40, false);
    const still = followed(document)!;
    expect(still).toMatchObject({ parts: ['comp_b'], plays: false });
    expect(still.way(1)).toEqual([]);
    // Another range is not another motion: nothing moves.
    setUpSlide(document, 4000, false);
    expect(followed(document)!.key).toBe(still.key);
  });

  it('is the picked part where it stands with Add joint’s preview off', () => {
    const { document, a, b } = slide();
    assemblyRuntime.openJointTool('slider');
    for (const [componentId, bodyId] of [
      ['comp_b', b],
      ['comp_a', a]
    ] as const)
      assemblyRuntime.pickJointFrame({
        componentId,
        bodyId,
        frame: PIVOT,
        source: { kind: 'plane', label: 'Top face' }
      });
    expect(followed(document)).toMatchObject({
      parts: ['comp_b'],
      plays: true
    });
    expect(followed(document)!.way(1).length).toBeGreaterThan(2);
    assemblyRuntime.updateJointTool({ preview: false });
    const still = followed(document)!;
    expect(still).toMatchObject({ parts: ['comp_b'], plays: false });
    expect(still.way(1)).toEqual([]);
    // Nor does anything move on a rigid joint, its preview on.
    assemblyRuntime.updateJointTool({ preview: true, kind: 'rigid' });
    expect(followed(document)).toMatchObject({ plays: false });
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

  it('frames a study’s short way out, looked at once as it starts', () => {
    const document = keyed(slide().document, [
      [0, 0],
      [0.6, 0],
      [0.65, -140],
      [0.7, 0],
      [2, 0]
    ]);
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.startStudy('study');
    show();
    expect(frame).toHaveBeenCalledTimes(1);
    expect(heights(frame.mock.calls[0]![0])).toEqual([-140, 100]);
  });

  it.each([
    // Eight steps of a whole turn, and of a half: one pose, or two.
    [0, 2880],
    [0, 1440],
    [-1440, 1440],
    // Whole turns that the steps do tell apart.
    [0, 360],
    [-900, 700]
  ])(
    'frames all of a turn from %i° to %i° as it starts to play',
    (min, max) => {
      const document = turning([{ min, max }]);
      const { frame, show } = stage(document);
      show();
      expect(frame).not.toHaveBeenCalled();
      assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 1.5);
      show();
      expect(frame).toHaveBeenCalledTimes(1);
      // The blade's far end, all the way round its pivot.
      const [low, high] = heights(frame.mock.calls[0]![0]);
      expect(low).toBeCloseTo(-Math.hypot(10, 100), 6);
      expect(high).toBeCloseTo(Math.hypot(10, 100), 6);
    }
  );

  it('frames no more than the arc of a part of a turn', () => {
    const document = turning([{ min: 0, max: 130 }]);
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 1.5);
    show();
    const { min, max } = frame.mock.calls[0]![0];
    // Its corner is furthest out near 84°, between two steps, and lowest at
    // the end.
    expect(max.x).toBeCloseTo(Math.hypot(10, 100), 6);
    const end = (130 * Math.PI) / 180;
    expect(min.z).toBeCloseTo(100 * Math.cos(end) - 10 * Math.sin(end), 6);
  });

  it('frames all of an animation’s turns between one key and the next', () => {
    const document = keyed(turning([null]), [
      [0, 0],
      [2, 2880]
    ]);
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.startStudy('study');
    show();
    expect(heights(frame.mock.calls[0]![0])[0]).toBeCloseTo(
      -Math.hypot(10, 100),
      6
    );
  });

  const deg = (max: number): AssemblyDofLimit => ({ min: 0, max });
  const mm = deg;
  it.each([
    // The first stops at 1/16 of the time, the other at 1/8.
    [
      'two slides that stop at their limits one after the other',
      twoTracks('planar', [mm(50), mm(50), null], [run(800), run(400)]),
      6
    ],
    [
      'a turn that stops at its limit before a slide does',
      twoTracks('cylindrical', [deg(170), mm(60)], [run(2720), run(480)]),
      12
    ],
    [
      'a slide that eases beside one that does not',
      twoTracks('planar', [null, null, null], [run(400, 'ease'), run(400)]),
      6
    ],
    // More keys than looks, and both far out at once at one of those between.
    [
      'keys it has no look to spare for',
      twoTracks(
        'planar',
        [null, null, null],
        [0, 1].map((dof) =>
          Array.from({ length: 200 }, (_, i) => ({
            t: i / 99.5,
            // Each furthest on its own, and far apart: those are looked at.
            value: i === 101 ? 90 : i === [40, 160][dof] ? 100 : 0,
            easing: 'linear' as const
          }))
        )
      ),
      60
    ]
  ])('frames all of %s', (_, document, slack) => {
    const { frame, show } = stage(document);
    show();
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.startStudy('study');
    show();
    expect(frame).toHaveBeenCalledTimes(1);
    const reach = frame.mock.calls[0]![0];
    const set = document.assembly;
    const seen = new THREE.Box3();
    // Each of 200 keys too.
    for (let i = 0; i <= 3_980; i += 1) {
      const { overrides, drivers } = loopStudyPose(
        set,
        set.studies[0]!,
        i / 1_990
      );
      const pose = solveAssembly(set, overrides, drivers).poses.get('comp_b')!;
      seen.union(
        new THREE.Box3(
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(10, 2, 100)
        ).applyMatrix4(new THREE.Matrix4().fromArray(transformToMatrix4(pose)))
      );
    }
    for (const side of ['x', 'y', 'z'] as const) {
      expect(reach.min[side]).toBeLessThanOrEqual(seen.min[side] + 1e-6);
      expect(reach.max[side]).toBeGreaterThanOrEqual(seen.max[side] - 1e-6);
      expect(reach.min[side]).toBeGreaterThan(seen.min[side] - slack);
      expect(reach.max[side]).toBeLessThan(seen.max[side] + slack);
    }
  });

  it('stays put as a range is widened with the preview off', () => {
    const joined = slide().document;
    // Blade B is free to be given the motion.
    const document: ProjectDocument = {
      ...joined,
      assembly: { ...joined.assembly!, joints: [], studies: [] }
    };
    const { frame, show } = stage(document);
    show();
    for (const max of [20, 4000]) {
      setUpSlide(joined, max, false);
      show();
    }
    expect(frame).not.toHaveBeenCalled();
    // Switched on, it plays all of that.
    setUpSlide(joined, 4000, true);
    show();
    expect(frame).toHaveBeenCalledTimes(1);
    expect(heights(frame.mock.calls[0]![0])).toEqual([0, 4100]);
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
