import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IDENTITY_PLACEMENT,
  coupledJointValues,
  evaluateTrack,
  motionStudyDrivers,
  motionStudyValues,
  solveAssembly,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyMotionStudy,
  type AssemblySet,
  type BodyId
} from '@openzcad/shared';
import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import type { AssemblyStudySetInput } from '@openzcad/document-core';
import { AssemblyPanel } from '../../components/assembly/AssemblyPanel';
import { AssemblyPlayer } from '../../components/assembly/AssemblyPlayer';
import { MotionStudyTimeline } from '../../components/assembly/MotionStudyTimeline';
import { coupledPairProject } from '../../components/assembly/motionTestFixture';
import { recordingExecute, withLiveBodies } from '../../test/assemblyFixture';
import { useAssembleWorkspace } from './assembleWorkspace';
import { playbackFrame } from './assemblyPlayback';
import { assemblyRuntime, getAssemblyRuntime } from './assemblyRuntime';
import { buildAssemblyView } from './assemblyView';
import { setAnimatePrefs } from './assemblyUi';
import {
  createDefaultStudy,
  jointSweepStudy,
  keyPoseAt,
  shownJointValues,
  UndrivenPoseError,
  untrackedMotions
} from './motionStudy';

/**
 * AS02 gear coupling: which coupled motion leads, end to end. The motion
 * the user is moving drives its mates through a drag, its commit and
 * playback, whatever an earlier scrub left on screen, and View and Animate
 * sweep the same range the coupled pair can really travel.
 */
let frames: FrameRequestCallback[] = [];

function frame(nowMs: number) {
  const pending = frames;
  frames = [];
  act(() => {
    for (const callback of pending) callback(nowMs);
  });
}

beforeEach(() => {
  frames = [];
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = [];
  });
  assemblyRuntime.setActive(false);
  assemblyRuntime.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  assemblyRuntime.setActive(false);
  assemblyRuntime.reset();
});

/** The angles on screen: [A, B]. */
function shown(set: AssemblySet): [number, number] {
  const runtime = getAssemblyRuntime();
  const values = solveAssembly(set, runtime.overrides, runtime.drivers).values;
  return [values.get('turn_a')?.[0] ?? NaN, values.get('turn_b')?.[0] ?? NaN];
}

const spin: AssemblyMotionStudy = {
  id: 'study_spin',
  name: 'Spin',
  durationS: 2,
  playback: 'once',
  tracks: [
    {
      jointId: 'turn_a',
      dof: 0,
      keys: [
        { t: 0, value: 0, easing: 'linear' },
        { t: 2, value: 80, easing: 'linear' }
      ]
    }
  ]
};

describe('the motion being moved drives its coupled mates', () => {
  it('drags the driven gear after a scrub, and saves that pose', () => {
    const manager = coupledPairProject({ limited: false });
    const document = manager.document;
    const set = document.assembly!;
    const { commands, execute } = recordingExecute(manager);
    renderHook(() =>
      useAssembleWorkspace(true, { document, execute, onStatus: vi.fn() })
    );
    // A scrub leaves A at 40° (B follows to −20°), with every joint's
    // value on screen as a study does.
    act(() =>
      assemblyRuntime.setOverrides(
        motionStudyValues(set, spin, 1),
        motionStudyDrivers(spin)
      )
    );
    expect(shown(set)).toEqual([40, -20]);
    // Then B is dragged to −30°: it leads now, A's retained 40° does not.
    act(() => {
      assemblyRuntime.setOverride('turn_b', [-30], 0);
    });
    expect(getAssemblyRuntime().drivers[0]).toEqual({
      jointId: 'turn_b',
      dof: 0
    });
    expect(shown(set)).toEqual([60, -30]);
    // The view (what the viewport draws) agrees.
    const view = buildAssemblyView(document, getAssemblyRuntime())!;
    expect(
      Object.fromEntries(view.glyphs.map((g) => [g.jointId, g.values[0]]))
    ).toEqual({ turn_a: 60, turn_b: -30 });
    // Releasing saves it with the dragged motion named first.
    act(() => assemblyRuntime.commitOverrides());
    const pose = commands.at(-1)!;
    expect(pose.kind).toBe('assembly.pose.set');
    expect(
      (pose.payload as { drivers?: { jointId: string }[] }).drivers?.[0]
    ).toEqual({ jointId: 'turn_b', dof: 0 });
    expect(manager.document.assembly!.joints.map((j) => j.values[0])).toEqual([
      60, -30
    ]);
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    expect(getAssemblyRuntime().drivers).toEqual([]);
  });

  it('keeps drivers in step with the values on screen', () => {
    act(() => {
      assemblyRuntime.setOverride('turn_a', [10], 0);
    });
    act(() => {
      assemblyRuntime.setOverride('turn_b', [5], 0);
    });
    act(() => {
      assemblyRuntime.setOverride('turn_a', [12], 0);
    });
    expect(getAssemblyRuntime().drivers.map((d) => d.jointId)).toEqual([
      'turn_a',
      'turn_b'
    ]);
    // A value shown without a moved motion (a preview) names no driver.
    act(() => {
      assemblyRuntime.setOverride('preview', [1]);
    });
    expect(getAssemblyRuntime().drivers).toHaveLength(2);
    act(() => {
      assemblyRuntime.setOverride('turn_a', null);
    });
    expect(getAssemblyRuntime().drivers.map((d) => d.jointId)).toEqual([
      'turn_b'
    ]);
    act(() => assemblyRuntime.clearOverrides());
    expect(getAssemblyRuntime().drivers).toEqual([]);
    expect(getAssemblyRuntime().moved).toEqual([]);

    // What a scrub or playback drives is not something the user moved:
    // only a drag, a slider or a typed value is, and that is what a pose
    // commit reports as moved.
    act(() =>
      assemblyRuntime.setOverrides(new Map([['turn_a', [40]]]), [
        { jointId: 'turn_a', dof: 0 }
      ])
    );
    expect(getAssemblyRuntime().drivers.map((d) => d.jointId)).toEqual([
      'turn_a'
    ]);
    expect(getAssemblyRuntime().moved).toEqual([]);
    act(() => {
      assemblyRuntime.setOverride('turn_b', [-30], 0);
    });
    expect(getAssemblyRuntime().drivers.map((d) => d.jointId)).toEqual([
      'turn_b',
      'turn_a'
    ]);
    expect(getAssemblyRuntime().moved).toEqual([{ jointId: 'turn_b', dof: 0 }]);
    // A new scrub replaces the values, and with them what was moved.
    act(() =>
      assemblyRuntime.setOverrides(new Map([['turn_a', [10]]]), [
        { jointId: 'turn_a', dof: 0 }
      ])
    );
    expect(getAssemblyRuntime().moved).toEqual([]);
  });

  it('keys the gear the study plays when its mate is dragged', () => {
    const set = coupledPairProject({ limited: false }).document.assembly!;
    // The study plays A; B dragged to −30° at t = 1 means A at 60° there.
    const { study, changed } = keyPoseAt(
      set,
      spin,
      1,
      { turn_a: [40], turn_b: [-30] },
      [{ jointId: 'turn_b', dof: 0 }]
    );
    expect(changed).toBe(true);
    expect(study?.tracks.map((t) => t.jointId)).toEqual(['turn_a']);
    expect(study?.tracks[0]?.keys.map((k) => [k.t, k.value])).toEqual([
      [0, 0],
      [1, 60],
      [2, 80]
    ]);
    // The same pose again changes nothing.
    expect(
      keyPoseAt(set, study!, 1, { turn_a: [60], turn_b: [-30] }, [
        { jointId: 'turn_b', dof: 0 }
      ]).changed
    ).toBe(false);
    // With no track in the group yet, the dragged gear takes the key.
    const empty = { ...spin, tracks: [] };
    expect(
      keyPoseAt(set, empty, 1, { turn_b: [-30] }, [
        { jointId: 'turn_b', dof: 0 }
      ]).study?.tracks.map((t) => [t.jointId, t.keys.at(-1)?.value])
    ).toEqual([['turn_b', -30]]);
  });

  it('leaves a limited track’s keys alone when another joint is moved', () => {
    // B = −A / 2 and B stops at ±20°, so the pair shows A = 40° at the end
    // of a study keyed to 80°. Scrubbed there, the unrelated joint C is
    // moved and the pose committed: every shown value arrives, A's raw 80°
    // among them. A did not move, so its key must not become 40°.
    const set = coupledPairProject({ third: true }).document.assembly!;
    const end = Object.fromEntries(motionStudyValues(set, spin, 2));
    expect(end.turn_a).toEqual([80]);
    expect(
      solveAssembly(
        set,
        motionStudyValues(set, spin, 2),
        motionStudyDrivers(spin)
      ).values.get('turn_a')
    ).toEqual([40]);
    const moved = keyPoseAt(set, spin, 2, { ...end, turn_c: [15] }, [
      { jointId: 'turn_c', dof: 0 },
      ...motionStudyDrivers(spin)
    ]);
    expect(moved.changed).toBe(true);
    expect(moved.study?.tracks[0]).toEqual(spin.tracks[0]);
    expect(
      moved.study?.tracks.slice(1).map((t) => [t.jointId, t.keys.at(-1)?.value])
    ).toEqual([['turn_c', 15]]);
    // The same commit with nothing moved changes nothing at all.
    expect(keyPoseAt(set, spin, 2, end, motionStudyDrivers(spin)).changed).toBe(
      false
    );
    // Moving the pair itself there does re-key it, to what it then shows.
    const dragged = keyPoseAt(set, spin, 2, { ...end, turn_b: [-10] }, [
      { jointId: 'turn_b', dof: 0 },
      ...motionStudyDrivers(spin)
    ]);
    expect(dragged.study?.tracks.map((t) => t.jointId)).toEqual(['turn_a']);
    expect(dragged.study?.tracks[0]?.keys.at(-1)).toMatchObject({
      t: 2,
      value: 20
    });
  });

  it('keys a move that is tiny on the tracked shaft of a geared-down train', () => {
    // Five shafts, four stages at −0.05 each; the study tracks the last.
    // Moving the first by 0.1° turns the last by 0.1 × 0.05⁴ = 6.25e-7°,
    // under the 1e-6° "same pose" tolerance. The group did move, so the key
    // must be written: dropped, playback would put the first shaft back.
    const joints: AssemblyJoint[] = [1, 2, 3, 4, 5].map((n) => {
      const frame: AssemblyFrame = {
        origin: { x: 50 * n, y: 0, z: 0 },
        zAxis: { x: 0, y: 0, z: 1 },
        xAxis: { x: 1, y: 0, z: 0 }
      };
      return {
        id: `shaft_${n}`,
        name: `Shaft ${n}`,
        kind: 'revolute',
        parent: { componentId: 'plate', frame },
        child: { componentId: `part_${n}`, frame },
        values: [0],
        limits: [null]
      };
    });
    const train: AssemblySet = {
      components: [
        'plate',
        'part_1',
        'part_2',
        'part_3',
        'part_4',
        'part_5'
      ].map((id) => ({
        id,
        name: id,
        bodyId: `body_${id}` as BodyId,
        grounded: id === 'plate',
        placement: IDENTITY_PLACEMENT
      })),
      joints,
      positions: [],
      studies: [],
      couplings: [1, 2, 3, 4].map((n) => ({
        id: `stage_${n}`,
        name: `Stage ${n}`,
        driver: { jointId: `shaft_${n}`, dof: 0 },
        driven: { jointId: `shaft_${n + 1}`, dof: 0 },
        ratio: -0.05,
        offset: 0
      }))
    };
    const study: AssemblyMotionStudy = {
      id: 'study_out',
      name: 'Output',
      durationS: 2,
      playback: 'once',
      tracks: [
        {
          jointId: 'shaft_5',
          dof: 0,
          keys: [{ t: 0, value: 0, easing: 'linear' }]
        }
      ]
    };
    const first = { jointId: 'shaft_1', dof: 0 };
    const pose = Object.fromEntries(motionStudyValues(train, study, 1));
    const { study: keyed, changed } = keyPoseAt(
      train,
      study,
      1,
      { ...pose, shaft_1: [0.1] },
      [first, ...motionStudyDrivers(study)]
    );
    expect(changed).toBe(true);
    expect(keyed?.tracks.map((t) => t.jointId)).toEqual(['shaft_5']);
    const key = keyed?.tracks[0]?.keys.at(-1);
    expect(key?.t).toBe(1);
    expect(key?.value).toBeCloseTo(6.25e-7, 15);
    // Played back, the first shaft stands where it was put.
    const played = solveAssembly(
      train,
      motionStudyValues(train, keyed!, 1),
      motionStudyDrivers(keyed!)
    ).values;
    expect(played.get('shaft_1')?.[0]).toBeCloseTo(0.1, 9);
    // A pose that moves nothing is still no edit, at any scale.
    expect(
      keyPoseAt(train, study, 1, pose, [first, ...motionStudyDrivers(study)])
        .changed
    ).toBe(false);

    // The same move as a complete, consistent pose (every shaft where the
    // train puts it). Named, it is keyed just the same.
    const complete = Object.fromEntries(
      coupledJointValues(
        train,
        new Map(Object.entries({ ...pose, shaft_1: [0.1] })),
        [first]
      )
    );
    expect(complete.shaft_5?.[0]).toBeCloseTo(6.25e-7, 15);
    const named = keyPoseAt(train, study, 1, complete, [first]);
    expect(named.changed).toBe(true);
    expect(named.study?.tracks[0]?.keys.at(-1)?.value).toBeCloseTo(6.25e-7, 15);
    // Without the motion that was moved it must not be judged from the
    // study's track, where 6.25e-7° reads as nothing and the move would be
    // dropped in silence: it is refused, loudly.
    expect(() => keyPoseAt(train, study, 1, complete, [])).toThrow(
      UndrivenPoseError
    );
    // (Shaft 5's 6.25e-7° is within the pose tolerance of what it shows,
    // so it is not counted among the written ones.)
    expect(() => keyPoseAt(train, study, 1, complete, [])).toThrow(
      /Shaft 1, Shaft 2, Shaft 3, Shaft 4 without naming the motion that was moved/
    );
    // So is the single moved value on its own.
    expect(() =>
      keyPoseAt(train, study, 1, { ...pose, shaft_1: [0.1] }, [])
    ).toThrow(UndrivenPoseError);
    // A pose that writes nothing needs no driver: a scrub's own values.
    expect(keyPoseAt(train, study, 1, pose, [])).toEqual({
      study,
      changed: false
    });
    // An uncoupled joint needs none either: its own value is its key.
    const loose: AssemblySet = { ...train, couplings: [] };
    expect(
      keyPoseAt(loose, study, 1, { shaft_1: [0.1] }, []).study?.tracks.map(
        (t) => [t.jointId, t.keys.at(-1)?.value]
      )
    ).toEqual([
      ['shaft_5', 0],
      ['shaft_1', 0.1]
    ]);
  });

  it('does not key rounding: a part put back where the study shows it', () => {
    // Ten shafts, nine stages at −0.05 with offsets (the shafts rest at
    // 10°, 9°, … 1°), and an eased track on the last. Scrubbed to 1 s, the
    // slider of shaft 8 is moved away and back to the value it showed.
    // Settling the pose from shaft 8 and the study from shaft 9 reaches
    // shaft 0 by two routes through 0.05⁸, and their rounding differs by
    // more than the pose tolerance there. Nothing moved: no key, and the
    // eased curve between the two keys must stay as it was.
    const frame: AssemblyFrame = {
      origin: { x: 0, y: 0, z: 0 },
      zAxis: { x: 0, y: 0, z: 1 },
      xAxis: { x: 1, y: 0, z: 0 }
    };
    const indices = Array.from({ length: 10 }, (_, index) => index);
    const train: AssemblySet = {
      components: ['plate', ...indices.map((i) => `part_${i}`)].map((id) => ({
        id,
        name: id,
        bodyId: `body_${id}` as BodyId,
        grounded: id === 'plate',
        placement: IDENTITY_PLACEMENT
      })),
      joints: indices.map((i): AssemblyJoint => ({
        id: `shaft_${i}`,
        name: `Shaft ${i}`,
        kind: 'revolute',
        parent: { componentId: 'plate', frame },
        child: { componentId: `part_${i}`, frame },
        values: [10 - i],
        limits: [null]
      })),
      positions: [],
      studies: [],
      couplings: indices.slice(0, 9).map((i) => ({
        id: `stage_${i}`,
        name: `Stage ${i}`,
        driver: { jointId: `shaft_${i}`, dof: 0 },
        driven: { jointId: `shaft_${i + 1}`, dof: 0 },
        ratio: -0.05,
        // Holds the resting pose: (10 − i − 1) + 0.05 × (10 − i).
        offset: 9 - i + 0.05 * (10 - i)
      }))
    };
    const study: AssemblyMotionStudy = {
      id: 'study_eased',
      name: 'Eased',
      durationS: 2,
      playback: 'once',
      tracks: [
        {
          jointId: 'shaft_9',
          dof: 0,
          keys: [
            { t: 0, value: 0, easing: 'linear' },
            { t: 2, value: 2, easing: 'ease' }
          ]
        }
      ]
    };
    const tracks = motionStudyDrivers(study);
    const raw = motionStudyValues(train, study, 1);
    const shown = coupledJointValues(train, raw, tracks);
    const at = (values: Map<string, number[]>, id: string) =>
      values.get(id)?.[0] as number;
    const moved = { jointId: 'shaft_8', dof: 0 };
    const drivers = [moved, ...tracks];
    const back = {
      ...Object.fromEntries(raw),
      shaft_8: [at(shown, 'shaft_8')]
    };
    // The trap is real: settled from shaft 8, shaft 0 reads differently.
    const posed = coupledJointValues(
      train,
      new Map(Object.entries(back)),
      drivers
    );
    expect(at(posed, 'shaft_8')).toBe(at(shown, 'shaft_8'));
    expect(at(posed, 'shaft_9')).toBe(at(shown, 'shaft_9'));
    expect(
      Math.abs(at(posed, 'shaft_0') - at(shown, 'shaft_0'))
    ).toBeGreaterThan(1e-6);

    const returned = keyPoseAt(train, study, 1, back, drivers);
    expect(returned.changed).toBe(false);
    expect(returned.study).toBe(study);
    // Nor when the slider lands a hair off the shown value.
    const hair = keyPoseAt(
      train,
      study,
      1,
      { ...back, shaft_8: [at(shown, 'shaft_8') + 1e-9] },
      drivers
    );
    expect(hair.changed).toBe(false);
    expect(evaluateTrack(hair.study!.tracks[0]!, 0.5)).toBe(
      evaluateTrack(study.tracks[0]!, 0.5)
    );
    expect(evaluateTrack(study.tracks[0]!, 0.5)).toBeCloseTo(0.3125, 12);

    // A real move of the same shaft is keyed, and plays back.
    const turned = keyPoseAt(
      train,
      study,
      1,
      { ...back, shaft_8: [at(shown, 'shaft_8') + 0.5] },
      drivers
    );
    expect(turned.changed).toBe(true);
    expect(turned.study?.tracks[0]?.keys.map((k) => k.t)).toEqual([0, 1, 2]);
    const played = coupledJointValues(
      train,
      motionStudyValues(train, turned.study!, 1),
      motionStudyDrivers(turned.study!)
    );
    expect(at(played, 'shaft_8')).toBeCloseTo(at(shown, 'shaft_8') + 0.5, 9);
    // So is a move of the first shaft, nine stages up from the tracked one.
    expect(
      keyPoseAt(
        train,
        study,
        1,
        { ...back, shaft_0: [at(shown, 'shaft_0') + 5] },
        [{ jointId: 'shaft_0', dof: 0 }, ...tracks]
      ).changed
    ).toBe(true);
  });

  it('gives a coupled pair one track, and reads the values on screen', () => {
    const set = coupledPairProject({ limited: false }).document.assembly!;
    const values = shownJointValues(set, new Map([['turn_b', [-30]]]), [
      { jointId: 'turn_b', dof: 0 }
    ]);
    expect(values.get('turn_a')).toEqual([60]);
    const created = createDefaultStudy(set, 'study_new', values);
    expect(created.tracks.map((t) => [t.jointId, t.keys[0]?.value])).toEqual([
      ['turn_a', 60]
    ]);
    // A's track already moves B: B is not offered a track of its own.
    expect(untrackedMotions(set, created)).toEqual([]);
    expect(
      untrackedMotions(set, { ...created, tracks: [] }).map((m) => m.joint.id)
    ).toEqual(['turn_a', 'turn_b']);
  });
});

describe('View and Animate sweep what a coupled pair can travel', () => {
  it('plays the same bounded range in both', () => {
    setAnimatePrefs({ mode: 'ping-pong', sweepS: 1.5 });
    const manager = coupledPairProject();
    const set = manager.document.assembly!;
    const jointA = set.joints[0]!;
    // A has no limit of its own; B's ±20° allows it ±40°, not a full turn.
    expect(jointSweepStudy(jointA, 1.5)?.tracks[0]?.keys.at(-1)?.value).toBe(
      360
    );
    expect(
      jointSweepStudy(jointA, 1.5, set)?.tracks[0]?.keys.map((k) => k.value)
    ).toEqual([-40, 40]);

    // Animate (Assemble): low end, middle, high end.
    const animate = [1000, 1750, 2500].map(
      (now) =>
        playbackFrame(
          set,
          {
            kind: 'joint',
            jointId: 'turn_a',
            dof: 0,
            mode: 'ping-pong',
            sweepS: 1.5,
            startedAtMs: 1000
          },
          now
        )?.overrides.get('turn_a')?.[0]
    );
    expect(animate[0]).toBeCloseTo(-40, 9);
    expect(animate[1]).toBeCloseTo(0, 9);
    expect(animate[2]).toBeCloseTo(40, 9);

    // View: the player's sweep of the same joint visits the same angles,
    // negatives included, and B never leaves its limit.
    render(<AssemblyPlayer assembly={set} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const seen: [number, number][] = [];
    for (const now of [1000, 1750, 2500]) {
      frame(now);
      seen.push(shown(set));
    }
    expect(seen[0]![0]).toBeCloseTo(-40, 9);
    expect(seen[1]![0]).toBeCloseTo(0, 9);
    expect(seen[2]![0]).toBeCloseTo(40, 9);
    for (const [a, b] of seen) {
      expect(b).toBeCloseTo(-a / 2, 9);
      expect(Math.abs(b)).toBeLessThanOrEqual(20);
    }
  });
});

describe('a coupled joint’s own free motion, edited in an open study', () => {
  function lane(element: HTMLElement, width = 200) {
    element.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: 36,
      width,
      height: 36,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });
    return element;
  }

  /**
   * The sidebar and the timeline on one project: gear A turns on a study
   * (0° to 80° over 2 s), and B is a cylindrical joint whose turn is
   * coupled to A at −0.5 while its slide is free. Scrubbed to 1 s, A shows
   * 40° and B's turn shows −20° (its own saved turn is 0°).
   */
  function mounted() {
    const manager = coupledPairProject({ limited: false, cylindrical: true });
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_1',
          name: 'Motion 1',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'turn_a',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 80, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const [plate, a, b] = manager.document.bodyOrder as [
      BodyId,
      BodyId,
      BodyId
    ];
    const live = () =>
      withLiveBodies(manager.document, {
        [plate]: 'Plate',
        [a]: 'Gear A',
        [b]: 'Gear B'
      });
    const recorder = recordingExecute(manager);
    const execute = (command: AnyCommand) => {
      const done = recorder.execute(command);
      view.rerender(element());
      return done;
    };
    const element = () => (
      <>
        <AssemblyPanel
          document={live()}
          execute={execute}
          onStatus={() => undefined}
        />
        <MotionStudyTimeline
          assembly={manager.document.assembly}
          execute={execute}
        />
      </>
    );
    act(() => {
      assemblyRuntime.setActive(true);
      assemblyRuntime.selectStudy('study_1');
    });
    const view = render(element());
    const ruler = lane(screen.getByTestId('motion-ruler'));
    fireEvent.pointerDown(ruler, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(ruler, { pointerId: 1 });
    act(() => assemblyRuntime.selectJoint('turn_b'));
    const details = () => screen.getByLabelText('Turn B details');
    const study = () => {
      const command = recorder.commands.at(-1);
      expect(command?.kind).toBe('assembly.study.set');
      return (command?.payload as AssemblyStudySetInput).study;
    };
    return { manager, recorder, details, study };
  }

  const trackA = [
    { t: 0, value: 0, easing: 'linear' },
    { t: 2, value: 80, easing: 'linear' }
  ];

  it('keys the Distance slider of a cylindrical follower, leaving its coupled turn', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { recorder, details, study } = mounted();
    // The follower's turn is shown where the coupling puts it.
    expect(
      within(details()).getByRole('textbox', { name: 'Angle' })
    ).toHaveValue('-20');
    const before = recorder.commands.length;
    // Only the slide is moved. The control writes the turn back as the
    // study holds it at the playhead (its saved 0, which the coupling
    // shows at −20°): that turn was not moved and names nothing.
    const slider = within(details()).getByRole('slider', {
      name: 'Distance slider'
    });
    fireEvent.change(slider, { target: { value: '5' } });
    expect(getAssemblyRuntime().overrides.get('turn_b')).toEqual([0, 5]);
    expect(getAssemblyRuntime().moved).toEqual([{ jointId: 'turn_b', dof: 1 }]);
    fireEvent.pointerUp(slider);
    expect(recorder.commands).toHaveLength(before + 1);
    expect(study().tracks).toEqual([
      { jointId: 'turn_a', dof: 0, keys: trackA },
      {
        jointId: 'turn_b',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 5, easing: 'linear' }
        ]
      }
    ]);
    expect(logged).not.toHaveBeenCalled();
    expect(screen.queryByText(/That move was not keyed/)).toBeNull();
    // The pair still shows the study's pose.
    expect(
      within(details()).getByRole('textbox', { name: 'Angle' })
    ).toHaveValue('-20');
  });

  it('keys a Distance typed on the follower while its mate sweeps, leaving the pose the sweep paused on (#2957)', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { manager, details, study } = mounted();
    act(() => assemblyRuntime.startJointSweep('turn_a', 0, 'ping-pong', 2));
    act(() => assemblyRuntime.selectJoint('turn_b'));
    const frame = (elapsedS: number) => {
      const playback = getAssemblyRuntime().playback;
      if (!playback) return;
      const next = playbackFrame(
        manager.document.assembly!,
        playback,
        playback.startedAtMs + elapsedS * 1000
      );
      if (next)
        act(() =>
          assemblyRuntime.setOverrides(next.overrides, next.drivers, [], null)
        );
    };
    frame(0.5);
    const distance = () =>
      within(details()).getByRole('textbox', { name: 'Distance' });
    act(() => distance().focus());
    fireEvent.change(distance(), { target: { value: '7' } });
    frame(0.9);
    expect(distance()).toHaveValue('7');
    fireEvent.keyDown(distance(), { key: 'Enter' });

    // Only the typed slide is keyed: Gear A's swept turn is no edit.
    expect(study().tracks).toEqual([
      { jointId: 'turn_a', dof: 0, keys: trackA },
      {
        jointId: 'turn_b',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 7, easing: 'linear' }
        ]
      }
    ]);
    expect(logged).not.toHaveBeenCalled();
    expect(screen.queryByText(/That move was not keyed/)).toBeNull();
  });

  it('keys the follower’s Distance after a draft that paused its mate’s sweep was dropped and its details reopened (#2957 re-check)', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { manager, details, study } = mounted();
    act(() => assemblyRuntime.startJointSweep('turn_a', 0, 'ping-pong', 2));
    act(() => assemblyRuntime.selectJoint('turn_b'));
    const playback = getAssemblyRuntime().playback;
    if (!playback) throw new Error('no sweep');
    const next = playbackFrame(
      manager.document.assembly!,
      playback,
      playback.startedAtMs + 500
    );
    if (!next) throw new Error('no frame');
    act(() => assemblyRuntime.setOverrides(next.overrides, next.drivers));
    const distance = () =>
      within(details()).getByRole('textbox', { name: 'Distance' });
    // A draft that is no number pauses the sweep and commits nothing.
    act(() => distance().focus());
    fireEvent.change(distance(), { target: { value: '-' } });
    fireEvent.keyDown(distance(), { key: 'Enter' });
    expect(getAssemblyRuntime().playback).toBeNull();
    // The details close and open again: they keep nothing of the pause.
    act(() => assemblyRuntime.selectJoint(null));
    expect(screen.queryByLabelText('Turn B details')).toBeNull();
    act(() => assemblyRuntime.selectJoint('turn_b'));
    act(() => distance().focus());
    fireEvent.change(distance(), { target: { value: '7' } });
    fireEvent.keyDown(distance(), { key: 'Enter' });

    expect(study().tracks).toEqual([
      { jointId: 'turn_a', dof: 0, keys: trackA },
      {
        jointId: 'turn_b',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 7, easing: 'linear' }
        ]
      }
    ]);
    expect(logged).not.toHaveBeenCalled();
    expect(screen.queryByText(/That move was not keyed/)).toBeNull();
  });

  it('keys the Distance number field the same way, and the coupled turn still keys its gear', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { details, study } = mounted();
    const distance = within(details()).getByRole('textbox', {
      name: 'Distance'
    });
    fireEvent.change(distance, { target: { value: '7' } });
    fireEvent.keyDown(distance, { key: 'Enter' });
    expect(study().tracks).toEqual([
      { jointId: 'turn_a', dof: 0, keys: trackA },
      {
        jointId: 'turn_b',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 7, easing: 'linear' }
        ]
      }
    ]);
    expect(logged).not.toHaveBeenCalled();
    expect(screen.queryByText(/That move was not keyed/)).toBeNull();

    // The same joint's coupled turn, typed: it names its motion, so the
    // study's own gear is re-keyed (−30° on B is 60° on A) and B's slide
    // keeps its key.
    const angle = within(details()).getByRole('textbox', {
      name: 'Angle'
    });
    fireEvent.change(angle, { target: { value: '-30' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    expect(study().tracks.map((t) => [t.jointId, t.dof])).toEqual([
      ['turn_a', 0],
      ['turn_b', 1]
    ]);
    expect(study().tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' },
      { t: 1, value: 60, easing: 'linear' },
      { t: 2, value: 80, easing: 'linear' }
    ]);
    expect(study().tracks[1]?.keys.at(-1)).toEqual({
      t: 1,
      value: 7,
      easing: 'linear'
    });
    expect(logged).not.toHaveBeenCalled();
  });
});
