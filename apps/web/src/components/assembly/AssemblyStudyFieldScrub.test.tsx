import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useReducer } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import { PIVOT, scissorsManager } from '../../test/assemblyFixture';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers
} from '../../lib/assembly/assemblyRuntime';
import { playbackFrame } from '../../lib/assembly/assemblyPlayback';
import { createDefaultStudy } from '../../lib/assembly/motionStudy';
import { loopStudyPose } from '../../lib/assembly/loopDrive';
import { AssemblyPanel } from './AssemblyPanel';
import { MotionStudyTimeline } from './MotionStudyTimeline';

/**
 * #2087: the joint's value field and the study timeline in one tree, as the
 * Assemble workspace shows them. Scrubbing the timeline must never write
 * through the value field, whatever its focus.
 */
function mount({
  touch = false,
  cylindrical = false,
  screw = false
}: { touch?: boolean; cylindrical?: boolean; screw?: boolean } = {}) {
  const fixture = scissorsManager({ joint: true, cylindrical, screw });
  fixture.manager.execute(
    commandFactories.setAssemblyStudy({
      study: createDefaultStudy(fixture.manager.document.assembly, 'study_1')
    })
  );
  const commands: AnyCommand[] = [];
  let bump = () => {};
  const execute = (command: AnyCommand) => {
    commands.push(command);
    fixture.manager.execute(command);
    bump();
    return true;
  };
  registerAssemblyCommitHandlers({
    commitPose: (values) =>
      execute(commandFactories.setAssemblyPose({ values })),
    createJoint: vi.fn()
  });
  function Workspace() {
    const [, rerender] = useReducer((n: number) => n + 1, 0);
    bump = rerender;
    const current = fixture.manager.document;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const document = useMemo(() => fixture.live(), [current]);
    return (
      <>
        <AssemblyPanel
          document={document}
          execute={execute}
          onStatus={() => {}}
        />
        <MotionStudyTimeline
          assembly={document.assembly}
          execute={execute}
          onClose={() => {}}
          touch={touch}
        />
      </>
    );
  }
  render(<Workspace />);
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Joints' })).getByRole('button', {
      name: /^Pivot/
    })
  );
  const ruler = screen.getByTestId('motion-ruler');
  ruler.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 200,
    bottom: 24,
    width: 200,
    height: 24,
    x: 0,
    y: 0,
    toJSON: () => ({})
  });
  const keys = () =>
    fixture.manager.document.assembly?.studies[0]?.tracks[0]?.keys.map(
      ({ t, value }) => ({ t, value })
    );
  const refresh = () => act(() => bump());
  return { fixture, commands, ruler, keys, refresh };
}

/**
 * A press on the ruler and the blur it causes, in the browser's order and
 * without `act`: the press's pointerdown seeks and React renders the new
 * pose in a microtask, then the mousedown moves focus off the field before
 * any later scheduler task has run (#2087).
 */
async function pressRulerFrom(
  field: HTMLInputElement,
  ruler: HTMLElement,
  clientX: number
) {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    ruler.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX
      })
    );
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    field.blur();
    ruler.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

/**
 * The playback driver's frames, as `assemblyPlayback` publishes them, at
 * `elapsedS` seconds of playback; nothing once playback has stopped.
 */
function playbackFrames(fixture: ReturnType<typeof mount>['fixture']) {
  // A whole-millisecond start, so a frame's time is exact.
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  return (elapsedS: number) => {
    const playback = getAssemblyRuntime().playback;
    const set = fixture.manager.document.assembly;
    if (!playback || !set) return;
    const from = playback.kind === 'study' ? playback.fromS : 0;
    const next = playbackFrame(
      set,
      playback,
      playback.startedAtMs + (elapsedS - from) * 1000
    );
    if (!next) return;
    act(() => {
      assemblyRuntime.setOverrides(
        next.overrides,
        next.drivers,
        [],
        next.notice ?? null
      );
      if (next.studyTimeS !== undefined)
        assemblyRuntime.setStudyTime(next.studyTimeS);
    });
  };
}

/** The Pivot screw's study track: 0° at 0 s to 60° at 2 s. */
const SCREW_TURN = [
  { t: 0, value: 0, easing: 'linear' as const },
  { t: 2, value: 60, easing: 'linear' as const }
];

/**
 * `mount` with a second part: the pivot screw on Blade B, its hinge keyed
 * to turn while the study plays (`SCREW_TURN`), and the Pivot's one key of
 * 12°.
 */
function mountWithScrew() {
  const mounted = mount({ screw: true });
  const { fixture, refresh } = mounted;
  act(() => {
    fixture.manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'comp_screw',
            name: 'Pivot screw',
            bodyId: fixture.screw as NonNullable<typeof fixture.screw>,
            grounded: false
          }
        ]
      })
    );
    fixture.manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'joint_screw',
          name: 'Screw turn',
          kind: 'revolute',
          parent: { componentId: 'comp_b', frame: PIVOT },
          child: { componentId: 'comp_screw', frame: PIVOT },
          values: [0],
          limits: [null]
        }
      })
    );
    fixture.manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          ...createDefaultStudy(fixture.manager.document.assembly, 'study_1'),
          tracks: [
            {
              jointId: 'joint_pin',
              dof: 0,
              keys: [{ t: 0, value: 12, easing: 'linear' }]
            },
            { jointId: 'joint_screw', dof: 0, keys: SCREW_TURN }
          ]
        }
      })
    );
  });
  refresh();
  return { ...mounted, frame: playbackFrames(fixture) };
}

beforeEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectStudy('study_1');
    assemblyRuntime.setStudyTime(2);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(false);
  });
  registerAssemblyCommitHandlers(null);
});

describe('a joint value field while a motion study records (#2087)', () => {
  it('keys a value committed with Enter once, and a scrub from the still-focused field adds no key', async () => {
    const { fixture, commands, ruler, keys } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
    expect(document.activeElement).toBe(angle);

    await pressRulerFrom(angle, ruler, 100);

    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    // The key list is unchanged and the midpoint interpolates between them.
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([46]);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('46');
    // One undo step: the Enter's key, and undoing it leaves the study's
    // first key alone.
    fixture.manager.undo();
    expect(keys()).toEqual([{ t: 0, value: 12 }]);
  });

  it('keys a value typed but not committed at the time it was typed when a scrub moves a two-key track (#2835)', async () => {
    const { commands, ruler, keys } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    fireEvent.change(angle, { target: { value: '60' } });

    await pressRulerFrom(angle, ruler, 100);

    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    // Keyed at 2.00 s, where it was typed, and the scrub shows the new
    // curve's midpoint.
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 60 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual([
      'assembly.study.set',
      'assembly.study.set'
    ]);
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([36]);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('36');
  });

  it('keys a value typed but not committed at the time it was typed when a scrub moves a one-key track (#2835)', async () => {
    const { commands, ruler, keys } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });

    await pressRulerFrom(angle, ruler, 100);

    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    // Never at 1.00 s, the time the playhead moved to.
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('46');
  });

  it('keys a typed value at its time before a scrub drag, Play or Back to start moves the playhead (#2835)', async () => {
    const { ruler, keys } = mount();
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    const timeline = () =>
      within(screen.getByRole('region', { name: /^Animation / }));
    const type = (value: string) => {
      act(() => angle().focus());
      fireEvent.change(angle(), { target: { value } });
    };

    // A drag that starts on the ruler: the press already settles it.
    type('80');
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 2, clientX: 150 });
    fireEvent.pointerMove(ruler, { pointerId: 2, clientX: 100 });
    fireEvent.pointerUp(ruler, { pointerId: 2, clientX: 100 });
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);

    // Back to start, from 1.00 s.
    type('30');
    fireEvent.click(timeline().getByRole('button', { name: 'Back to start' }));
    expect(getAssemblyRuntime().studyTimeS).toBe(0);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 1, value: 30 },
      { t: 2, value: 80 }
    ]);

    // Play, from 0.00 s: the key lands at 0, then playback starts.
    type('20');
    fireEvent.click(timeline().getByRole('button', { name: 'Play' }));
    expect(keys()).toEqual([
      { t: 0, value: 20 },
      { t: 1, value: 30 },
      { t: 2, value: 80 }
    ]);
    expect(getAssemblyRuntime().playback).not.toBeNull();
    act(() => assemblyRuntime.stop());
  });

  it('still keys a value committed by leaving the field, and a later scrub adds nothing', async () => {
    const { commands, ruler, keys } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    act(() => angle.blur());
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    act(() => angle.focus());

    await pressRulerFrom(angle, ruler, 100);

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
  });

  it('a scrub from the slider after a drag keys nothing more', async () => {
    const { commands, ruler, keys } = mount();
    const slider = screen.getByLabelText<HTMLInputElement>('Angle slider');
    act(() => slider.focus());
    fireEvent.change(slider, { target: { value: '80' } });
    fireEvent.pointerUp(slider);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);

    await pressRulerFrom(slider, ruler, 100);

    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
  });

  it('a scrub after undoing a second Enter, the field still focused, keys nothing', async () => {
    const { fixture, commands, ruler, keys, refresh } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    fireEvent.change(angle, { target: { value: '50' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 50 }
    ]);
    // Undo from the app's history, the field still focused: the field
    // shows the restored key's value.
    fixture.manager.undo();
    refresh();
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('80');
    expect(document.activeElement).toBe(angle);

    await pressRulerFrom(angle, ruler, 100);

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands).toHaveLength(2);
    expect(fixture.manager.canRedo).toBe(true);
  });

  it('with touch, a tap on the ruler keys a typed value at its time before the playhead moves (#2835)', () => {
    const { ruler, keys } = mount({ touch: true });
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    fireEvent.pointerDown(ruler, {
      button: 0,
      pointerId: 3,
      pointerType: 'touch',
      clientX: 100,
      clientY: 10
    });
    // Nothing moves until it is a tap: the field keeps its draft.
    expect(getAssemblyRuntime().studyTimeS).toBe(2);
    expect(keys()).toEqual([{ t: 0, value: 12 }]);
    fireEvent.pointerUp(ruler, {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 100,
      clientY: 10
    });
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
  });

  it('typing a value while the study plays pauses it where it shows, so the value is keyed at the time it was typed (#2835)', async () => {
    const { fixture, ruler, keys } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.startStudy('study_1', 1, 0.5));
    frame(0.5);
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    // The clock stops where the value was typed: no frame carries the
    // playhead on before the field commits.
    expect(getAssemblyRuntime().playback).toBeNull();
    frame(1.2);
    expect(getAssemblyRuntime().studyTimeS).toBe(0.5);
    expect(angle.value).toBe('80');

    await pressRulerFrom(angle, ruler, 150);

    expect(getAssemblyRuntime().studyTimeS).toBe(1.5);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 0.5, value: 80 }
    ]);
  });

  it('typing while the study plays a moving track keeps the draft and the pose it paused on (#2835)', () => {
    const { fixture, keys } = mount();
    const frame = playbackFrames(fixture);
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '80' } });
    fireEvent.keyDown(angle(), { key: 'Enter' });
    act(() => angle().blur());
    act(() => assemblyRuntime.startStudy('study_1', 1, 0));
    frame(1);
    expect(angle().value).toBe('46');

    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '60' } });
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([46]);
    expect(angle().value).toBe('60');
    fireEvent.keyDown(angle(), { key: 'Enter' });

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 1, value: 60 },
      { t: 2, value: 80 }
    ]);
  });

  it('a slider step taken while the study plays is keyed at the time it was taken (#2985)', () => {
    const { fixture, commands, keys } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.startStudy('study_1', 1, 0.5));
    frame(0.5);
    const slider = screen.getByLabelText<HTMLInputElement>('Angle slider');
    act(() => slider.focus());
    // One arrow-key step: the change, then the key-up that commits it.
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.change(slider, { target: { value: '12.5' } });
    // The clock stops where the step was taken, and the step stays shown.
    expect(getAssemblyRuntime().playback).toBeNull();
    frame(1.2);
    expect(getAssemblyRuntime().studyTimeS).toBe(0.5);
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([12.5]);
    expect(slider.value).toBe('12.5');
    fireEvent.keyUp(slider, { key: 'ArrowRight' });

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 0.5, value: 12.5 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
    // The study then shows its new key at the playhead.
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([12.5]);
  });

  it('a click on the slider while the study plays a moving track keys its value at the time it was taken (#2985)', () => {
    const { fixture, keys } = mount();
    const frame = playbackFrames(fixture);
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    const slider = () =>
      screen.getByLabelText<HTMLInputElement>('Angle slider');
    // A moving track: 12° at 0 s to 80° at 2 s.
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '80' } });
    fireEvent.keyDown(angle(), { key: 'Enter' });
    act(() => angle().blur());
    act(() => assemblyRuntime.startStudy('study_1', 1, 0));
    frame(1);
    expect(slider().value).toBe('46');

    // One change from a press on the track, then its release.
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: '55' } });
    frame(1.4);
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(slider().value).toBe('55');
    fireEvent.pointerUp(slider());

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 1, value: 55 },
      { t: 2, value: 80 }
    ]);
  });

  it('a slider step taken while the study plays keeps the other parts where the study shows them (#2985)', () => {
    const { fixture, keys, frame } = mountWithScrew();
    act(() => assemblyRuntime.startStudy('study_1', 1, 0));
    frame(1);
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);

    const slider = screen.getByLabelText<HTMLInputElement>('Angle slider');
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.change(slider, { target: { value: '12.5' } });
    // The screw stays where the study shows it at 1 s, not at rest.
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([12.5]);
    fireEvent.keyUp(slider, { key: 'ArrowRight' });

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 1, value: 12.5 }
    ]);
    // Only the Pivot was keyed: the screw's track is unchanged.
    expect(
      fixture.manager.document.assembly?.studies[0]?.tracks[1]?.keys
    ).toEqual(SCREW_TURN);
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);
  });

  it('a slider step keys none of the pose an Animate sweep left before the study’s first frame (#2985)', () => {
    const { fixture, keys, frame } = mountWithScrew();
    // Animate turns the screw to where the study does not show it.
    act(() => assemblyRuntime.startJointSweep('joint_screw', 0, 'loop', 2));
    frame(0.5);
    const swept = getAssemblyRuntime().overrides.get('joint_screw')?.[0];
    expect(swept).toBeDefined();
    expect(swept).not.toBe(30);
    // Play the study from 1 s; the step comes before its first frame.
    act(() => {
      assemblyRuntime.selectJoint('joint_pin');
      assemblyRuntime.setStudyTime(1);
      assemblyRuntime.startStudy('study_1', 1, 1);
    });
    const slider = screen.getByLabelText<HTMLInputElement>('Angle slider');
    act(() => slider.focus());
    fireEvent.change(slider, { target: { value: '12.5' } });
    expect(getAssemblyRuntime().playback).toBeNull();
    // The edit builds on the study's pose at 1 s, not the sweep's frame.
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);
    fireEvent.keyUp(slider, { key: 'ArrowRight' });

    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 1, value: 12.5 }
    ]);
    expect(
      fixture.manager.document.assembly?.studies[0]?.tracks[1]?.keys
    ).toEqual(SCREW_TURN);
  });

  it('a viewport drag that stops a playing study still shows the other parts where the study shows them (#2985, #3034)', () => {
    const { fixture, frame } = mountWithScrew();
    act(() => assemblyRuntime.startStudy('study_1', 1, 0));
    frame(1);
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);
    // A viewport drag begins on a pointer move and sets its first value in
    // the same event: it pauses the study on its pose at the playhead,
    // then edits over it (assemblyViewport's beginDrag and continueDrag,
    // #3034).
    act(() => {
      const set = fixture.manager.document.assembly!;
      const pose = loopStudyPose(
        set,
        set.studies[0]!,
        getAssemblyRuntime().studyTimeS
      );
      assemblyRuntime.pauseStudyForEdit(
        pose.overrides,
        pose.drivers,
        pose.notice
      );
      assemblyRuntime.setOverride('joint_pin', [20], 0);
    });

    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().overrides.get('joint_screw')).toEqual([30]);
  });

  it('a value typed during an Animate sweep survives the frames that play on, and Enter saves it (#2957)', () => {
    const { fixture } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    frame(0.5);
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    const before = getAssemblyRuntime().overrides.get('joint_pin');
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '80' } });
    frame(0.9);
    frame(1.3);
    // The sweep plays on and the draft stays over its frames.
    expect(getAssemblyRuntime().playback?.kind).toBe('joint');
    expect(getAssemblyRuntime().overrides.get('joint_pin')).not.toEqual(before);
    expect(angle().value).toBe('80');
    fireEvent.keyDown(angle(), { key: 'Enter' });

    expect(getAssemblyRuntime().playback).toBeNull();
    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([80]);
  });

  it('a Distance typed during the Angle sweep saves the Angle where it rests, not where the sweep showed it (#2957)', () => {
    const { fixture } = mount({ cylindrical: true });
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    frame(0.5);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).not.toBe(
      '12'
    );
    const distance = screen.getByLabelText<HTMLInputElement>('Distance');
    act(() => distance.focus());
    fireEvent.change(distance, { target: { value: '5' } });
    frame(0.9);
    fireEvent.keyDown(distance, { key: 'Enter' });

    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([12, 5]);
  });

  it('a Distance typed during a Once sweep and committed after it ends saves the Angle where it rests, not the sweep’s last frame (#2957)', () => {
    const { fixture } = mount({ cylindrical: true });
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'once', 2));
    frame(0.5);
    const distance = screen.getByLabelText<HTMLInputElement>('Distance');
    act(() => distance.focus());
    fireEvent.change(distance, { target: { value: '5' } });
    // The sweep ends: its last frame stays shown with the clock stopped,
    // as the playback driver leaves a Once sweep.
    frame(1.5);
    act(() => {
      const { editOverrides, editDrivers } = getAssemblyRuntime();
      assemblyRuntime.stop();
      assemblyRuntime.setOverrides(editOverrides, editDrivers);
    });
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).not.toBe(
      '12'
    );
    expect(distance.value).toBe('5');
    // More typed after the sweep ended is still the draft typed over it.
    fireEvent.change(distance, { target: { value: '5.5' } });
    fireEvent.keyDown(distance, { key: 'Enter' });

    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([12, 5.5]);
  });

  it('a value typed during a sweep is saved even when Enter comes as the sweep shows that value (#2957)', () => {
    const { fixture } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    // The value the sweep will show at 0.9 s.
    frame(0.9);
    const reached = angle().value;
    frame(0.5);
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: reached } });
    frame(0.9);
    expect(
      Number(getAssemblyRuntime().overrides.get('joint_pin')?.[0]?.toFixed(3))
    ).toBe(Number(reached));
    fireEvent.keyDown(angle(), { key: 'Enter' });

    expect(getAssemblyRuntime().playback).toBeNull();
    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([Number(reached)]);
  });

  it('a draft abandoned during an Animate sweep saves nothing, and the field shows the sweep again (#2957)', () => {
    const { fixture, commands } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    frame(0.5);
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '-' } });
    frame(0.9);
    expect(angle().value).toBe('-');
    act(() => angle().blur());
    expect(commands).toEqual([]);
    expect(getAssemblyRuntime().playback?.kind).toBe('joint');
    frame(1.3);
    expect(angle().value).not.toBe('-');
    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([12]);
  });

  it('typing during an Animate sweep, with no study open, still saves the typed value', () => {
    const { fixture } = mount();
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.selectStudy(null));
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    frame(0.5);
    const angle = () => screen.getByLabelText<HTMLInputElement>('Angle');
    expect(angle().value).not.toBe('12');
    act(() => angle().focus());
    fireEvent.change(angle(), { target: { value: '80' } });
    expect(angle().value).toBe('80');
    fireEvent.keyDown(angle(), { key: 'Enter' });

    expect(getAssemblyRuntime().playback).toBeNull();
    expect(
      fixture.manager.document.assembly?.joints.find(
        (joint) => joint.id === 'joint_pin'
      )?.values
    ).toEqual([80]);
  });

  it('committing one motion keys only that motion, leaving a key a limit holds short of (#2958)', () => {
    const { fixture, refresh } = mount({ cylindrical: true });
    const turn = [
      { t: 0, value: 12, easing: 'linear' as const },
      { t: 1, value: 80, easing: 'linear' as const }
    ];
    act(() => {
      fixture.manager.execute(
        commandFactories.setAssemblyStudy({
          study: {
            ...createDefaultStudy(fixture.manager.document.assembly, 'study_1'),
            tracks: [{ jointId: 'joint_pin', dof: 0, keys: turn }]
          }
        })
      );
      fixture.manager.execute(
        commandFactories.updateAssemblyJoint(
          { jointId: 'joint_pin', limits: [{ min: -90, max: 40 }, null] },
          'Set joint limits'
        )
      );
    });
    refresh();
    const frame = playbackFrames(fixture);
    // Paused at 1.00 s, where the Angle key of 80° shows at its 40° limit.
    act(() => assemblyRuntime.startStudy('study_1', 1, 0));
    frame(1);
    act(() => assemblyRuntime.pauseStudy());
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('40');
    const distance = screen.getByLabelText<HTMLInputElement>('Distance');
    act(() => distance.focus());
    fireEvent.change(distance, { target: { value: '5' } });
    fireEvent.keyDown(distance, { key: 'Enter' });

    expect(fixture.manager.document.assembly?.studies[0]?.tracks).toEqual([
      { jointId: 'joint_pin', dof: 0, keys: turn },
      {
        jointId: 'joint_pin',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 5, easing: 'linear' }
        ]
      }
    ]);
  });

  it('a value typed during an Animate sweep with a study open keys only that motion, not the pose the sweep showed (#2957, #2958)', () => {
    const { fixture } = mount({ cylindrical: true });
    const frame = playbackFrames(fixture);
    act(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'ping-pong', 2));
    frame(0.5);
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    expect(angle.value).not.toBe('12');
    const distance = screen.getByLabelText<HTMLInputElement>('Distance');
    act(() => distance.focus());
    fireEvent.change(distance, { target: { value: '5' } });
    frame(0.9);
    expect(distance.value).toBe('5');
    fireEvent.keyDown(distance, { key: 'Enter' });

    // The Angle the sweep showed is no edit: its track keeps its one key.
    expect(fixture.manager.document.assembly?.studies[0]?.tracks).toEqual([
      {
        jointId: 'joint_pin',
        dof: 0,
        keys: [{ t: 0, value: 12, easing: 'linear' }]
      },
      {
        jointId: 'joint_pin',
        dof: 1,
        keys: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 2, value: 5, easing: 'linear' }
        ]
      }
    ]);
  });
});
