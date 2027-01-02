import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  commandFactories,
  type AnyCommand,
  type CommandManager
} from '@openzcad/command-system';
import type { AssemblyStudySetInput } from '@openzcad/document-core';
import { solveAssembly } from '@openzcad/shared';
import { playbackFrame } from '../../lib/assembly/assemblyPlayback';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers
} from '../../lib/assembly/assemblyRuntime';
import {
  registerLoopStudyContext,
  showAssemblyDocument
} from '../../lib/assembly/loopDrive';
import { shownJointValues } from '../../lib/assembly/motionStudy';
import { MotionStudyTimeline } from './MotionStudyTimeline';
import { coupledPairProject, pivotProject } from './motionTestFixture';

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

function mount(manager: CommandManager = pivotProject()) {
  const executed: AnyCommand[] = [];
  const onClose = vi.fn();
  const view = render(
    <MotionStudyTimeline
      assembly={manager.document.assembly}
      execute={(command) => {
        executed.push(command);
        manager.execute(command);
        rerender();
        return true;
      }}
      onClose={onClose}
    />
  );
  function rerender() {
    view.rerender(
      <MotionStudyTimeline
        assembly={manager.document.assembly}
        execute={(command) => {
          executed.push(command);
          manager.execute(command);
          rerender();
          return true;
        }}
        onClose={onClose}
      />
    );
  }
  return { ...view, manager, executed, onClose, refresh: rerender };
}

/** The timeline as the compact sheet draws it (U12 slice 8). */
function mountTouch(manager: CommandManager = pivotProject()) {
  const executed: AnyCommand[] = [];
  const element = () => (
    <MotionStudyTimeline
      assembly={manager.document.assembly}
      execute={(command) => {
        executed.push(command);
        manager.execute(command);
        view.rerender(element());
        return true;
      }}
      touch
    />
  );
  const view = render(element());
  return { executed, manager };
}

function lastStudy(executed: AnyCommand[]) {
  const command = executed.at(-1);
  expect(command?.kind).toBe('assembly.study.set');
  return (command?.payload as AssemblyStudySetInput).study;
}

beforeEach(() => {
  assemblyRuntime.stop();
  assemblyRuntime.reset();
  assemblyRuntime.setActive(true);
  assemblyRuntime.selectStudy('study_1');
});

afterEach(() => {
  vi.restoreAllMocks();
  assemblyRuntime.setActive(false);
  assemblyRuntime.reset();
});

describe('MotionStudyTimeline', () => {
  it('shows the selected study with its transport, ruler and tracks', () => {
    mount();
    const timeline = screen.getByRole('region', {
      name: 'Animation Motion 1'
    });
    expect(timeline).toBeTruthy();
    expect(screen.getByLabelText('Playhead').textContent).toBe('0.00');
    expect(
      screen.getByLabelText<HTMLInputElement>('Duration in seconds').value
    ).toBe('2');
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Playback' })
        .value
    ).toBe('loop');
    expect(screen.getByRole('group', { name: 'Track Pivot' })).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: /^Key at [0-9]/ })
    ).toHaveLength(2);
    // No placeholder controls for features that do not exist yet.
    expect(screen.queryByRole('button', { name: 'Export video' })).toBeNull();
    // Paused, the parts show the study at the playhead.
    expect(getAssemblyRuntime().overrides.get('j_pivot')).toEqual([0]);
  });

  it('scrubs: a press on a row moves the playhead and the parts', () => {
    mount();
    const row = lane(screen.getByTestId('motion-lane-0'));
    fireEvent.pointerDown(row, { clientX: 100, pointerId: 1, button: 0 });
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(getAssemblyRuntime().overrides.get('j_pivot')).toEqual([45]);
    fireEvent.pointerMove(row, { clientX: 150, pointerId: 1 });
    expect(getAssemblyRuntime().studyTimeS).toBe(1.5);
    fireEvent.pointerUp(row, { pointerId: 1 });
    fireEvent.pointerMove(row, { clientX: 20, pointerId: 1 });
    expect(getAssemblyRuntime().studyTimeS).toBe(1.5);
    expect(screen.getByLabelText('Playhead').textContent).toBe('1.50');
    expect(screen.getByText('67.5°')).toBeTruthy();
  });

  it('reads the solved value and the limit when a limit tightened after keying holds the joint (#2155)', () => {
    const manager = pivotProject();
    // Keyed 0° → 90°, then the pivot's maximum tightened to 30°.
    manager.execute(
      commandFactories.updateAssemblyJoint(
        { jointId: 'j_pivot', limits: [{ min: 0, max: 30 }] },
        'Set joint limits'
      )
    );
    mount(manager);
    const track = screen.getByRole('group', { name: 'Track Pivot' });
    const readout = () =>
      track.querySelector('.motion-track-value') as HTMLElement;
    const row = lane(screen.getByTestId('motion-lane-0'));
    fireEvent.pointerDown(row, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(row, { pointerId: 1 });
    // At 1.00 s the keys ask for 45°; the joint and the parts stop at 30°.
    const runtime = getAssemblyRuntime();
    expect(
      shownJointValues(
        manager.document.assembly,
        runtime.overrides,
        runtime.drivers
      ).get('j_pivot')
    ).toEqual([30]);
    expect(readout().textContent).toBe('30° at max, requested 45°');
    expect(within(readout()).getByText('at max').className).toBe(
      'motion-track-limit'
    );
    expect(within(readout()).getByText(', requested 45°').className).toBe(
      'visually-hidden'
    );
    expect(readout().title).toBe(
      'Held at its maximum, 30°: the keys ask for 45° here and are kept.'
    );
    // The authored key is kept and still editable.
    fireEvent.click(
      within(track).getByRole('button', { name: 'Key at 2.00 s, 90°' })
    );
    expect(screen.getByLabelText<HTMLInputElement>('Key value').value).toBe(
      '90'
    );
    // Inside the limit the row reads one value again.
    fireEvent.pointerDown(row, { clientX: 50, pointerId: 2, button: 0 });
    fireEvent.pointerUp(row, { pointerId: 2 });
    expect(readout().textContent).toBe('22.5°');
    expect(readout().title).toBe('');
    // A key dragged to 1.00 s and not yet dropped is not shown: the row
    // claims no limit the parts are not held at, and reads the draft's
    // keys alone, as before.
    const last = within(track).getByRole('button', {
      name: 'Key at 2.00 s, 90°'
    });
    fireEvent.pointerDown(last, { clientX: 200, pointerId: 3, button: 0 });
    fireEvent.pointerMove(last, { clientX: 100, pointerId: 3 });
    expect(readout().textContent).toBe('45°');
    expect(track.querySelector('.motion-track-limit')).toBeNull();
    // Dropped, the parts show it and the row reads the hold again.
    fireEvent.pointerUp(last, { pointerId: 3 });
    expect(readout().textContent).toBe('30° at max, requested 45°');
  });

  it("keeps another track's hold while a key on one track is dragged (#2155)", () => {
    const manager = coupledPairProject({ limited: false, third: true });
    manager.execute(
      commandFactories.updateAssemblyJoint(
        { jointId: 'turn_c', limits: [{ min: 0, max: 30 }] },
        'Set joint limits'
      )
    );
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
            },
            {
              jointId: 'turn_c',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    mount(manager);
    const value = (name: string) =>
      screen
        .getByRole('group', { name: `Track ${name}` })
        .querySelector('.motion-track-value')?.textContent;
    const row = lane(screen.getByTestId('motion-lane-0'));
    fireEvent.pointerDown(row, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(row, { pointerId: 1 });
    expect(value('Turn A')).toBe('40°');
    expect(value('Turn C')).toBe('30° at max, requested 45°');
    // Turn A's last key dragged to 1.00 s and held there: its row reads
    // the draft's keys; Turn C's keys and pose are unchanged, so is its row.
    const last = within(
      screen.getByRole('group', { name: 'Track Turn A' })
    ).getByRole('button', { name: 'Key at 2.00 s, 80°' });
    fireEvent.pointerDown(last, { clientX: 200, pointerId: 2, button: 0 });
    fireEvent.pointerMove(last, { clientX: 100, pointerId: 2 });
    expect(value('Turn A')).toBe('80°');
    expect(value('Turn C')).toBe('30° at max, requested 45°');
    fireEvent.pointerUp(last, { pointerId: 2 });
  });

  it("never gives a row another motion's readout when a track goes mid-drag (#2155)", () => {
    const manager = coupledPairProject({ limited: false, third: true });
    manager.execute(
      commandFactories.updateAssemblyJoint(
        { jointId: 'turn_c', limits: [{ min: 0, max: 30 }] },
        'Set joint limits'
      )
    );
    // Turn A (free) and Turn C (held at 30°) keyed alike.
    const keys = [
      { t: 0, value: 0, easing: 'linear' as const },
      { t: 2, value: 90, easing: 'linear' as const }
    ];
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_1',
          name: 'Motion 1',
          durationS: 2,
          playback: 'loop',
          tracks: [
            { jointId: 'turn_a', dof: 0, keys },
            { jointId: 'turn_c', dof: 0, keys }
          ]
        }
      })
    );
    mount(manager);
    const value = (name: string) =>
      screen
        .getByRole('group', { name: `Track ${name}` })
        .querySelector('.motion-track-value')?.textContent;
    const row = lane(screen.getByTestId('motion-lane-0'));
    fireEvent.pointerDown(row, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(row, { pointerId: 1 });
    expect(value('Turn A')).toBe('45°');
    // A key on Turn C held mid-drag while Turn A's track is removed: the
    // draft still draws Turn A first, where the saved study now has Turn
    // C. Turn A must not read Turn C's hold.
    const last = within(
      screen.getByRole('group', { name: 'Track Turn C' })
    ).getByRole('button', { name: 'Key at 2.00 s, 90°' });
    fireEvent.pointerDown(last, { clientX: 200, pointerId: 2, button: 0 });
    fireEvent.pointerMove(last, { clientX: 150, pointerId: 2 });
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove track Turn A' })
    );
    expect(manager.document.assembly?.studies[0]?.tracks).toHaveLength(1);
    expect(value('Turn A')).toBe('45°');
  });

  it('keys every track at the playhead as one study command', () => {
    const { executed, manager } = mount();
    const ruler = lane(screen.getByTestId('motion-ruler'));
    fireEvent.pointerDown(ruler, { clientX: 50, pointerId: 1, button: 0 });
    fireEvent.pointerUp(ruler, { pointerId: 1 });
    // A pose dragged in the viewport is what gets keyed.
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [30]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Key at playhead' }));
    expect(executed).toHaveLength(1);
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' },
      { t: 0.5, value: 30, easing: 'linear' },
      { t: 2, value: 90, easing: 'linear' }
    ]);
    expect(manager.document.assembly?.studies[0]?.tracks[0]?.keys).toHaveLength(
      3
    );
    // K again at the same time replaces that key instead of adding one.
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [35]);
    });
    fireEvent.keyDown(screen.getByRole('region'), { key: 'k' });
    expect(executed).toHaveLength(2);
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.value)).toEqual([
      0, 35, 90
    ]);
  });

  it('plays with startStudy and pauses keeping the playhead', () => {
    const start = vi.spyOn(assemblyRuntime, 'startStudy');
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(start).toHaveBeenCalledWith('study_1', 1, 0);
    expect(getAssemblyRuntime().playback?.kind).toBe('study');
    // The driver advances the playhead; pause keeps it and the pose.
    act(() => {
      assemblyRuntime.setStudyTime(0.84);
    });
    expect(screen.getByLabelText('Playhead').textContent).toBe('0.84');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().studyTimeS).toBe(0.84);
    expect(getAssemblyRuntime().overrides.get('j_pivot')?.[0]).toBeCloseTo(
      37.8
    );
    // Space toggles while the timeline has focus; 2× restarts at that speed.
    fireEvent.click(screen.getByRole('button', { name: 'Speed 1×' }));
    expect(screen.getByRole('button', { name: 'Speed 2×' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('region'), { key: ' ' });
    expect(start).toHaveBeenLastCalledWith('study_1', 2, 0.84);
  });

  it('keeps Back and forth on its leg when the speed changes (#2296)', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const manager = pivotProject();
    const saved = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: { ...saved, playback: 'ping-pong' }
      })
    );
    mount(manager);
    // The playback driver's frame at `ms`, shown as it would show it.
    function frameAt(ms: number) {
      now.mockReturnValue(ms);
      const frame = playbackFrame(
        manager.document.assembly!,
        getAssemblyRuntime().playback!,
        ms
      )!;
      act(() => assemblyRuntime.setStudyTime(frame.studyTimeS!));
      return frame.studyTimeS!;
    }
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    // On the way out at 1×, 2× keeps going out, faster.
    expect(frameAt(2500)).toBeCloseTo(1.5);
    fireEvent.click(screen.getByRole('button', { name: 'Speed 1×' }));
    expect(frameAt(2600)).toBeCloseTo(1.7);
    // On the way back (1.7 + 2 × 0.3 s = 2.3, so 1.7 s and falling), 0.5×
    // keeps coming back, slower: it used to turn round towards the end.
    expect(frameAt(2900)).toBeCloseTo(1.7);
    fireEvent.click(screen.getByRole('button', { name: 'Speed 2×' }));
    expect(screen.getByRole('button', { name: 'Speed 0.5×' })).toBeTruthy();
    expect(frameAt(3100)).toBeCloseTo(1.6);
    expect(frameAt(3300)).toBeCloseTo(1.5);
    expect(getAssemblyRuntime().playback).toMatchObject({ speed: 0.5 });
  });

  it('retimes a dragged key between its neighbours and deletes a key', () => {
    const { executed } = mount();
    const row = lane(screen.getByTestId('motion-lane-0'));
    const last = screen.getByRole('button', { name: 'Key at 2.00 s, 90°' });
    fireEvent.pointerDown(last, { clientX: 200, pointerId: 2, button: 0 });
    fireEvent.pointerMove(last, { clientX: 150, pointerId: 2 });
    fireEvent.pointerMove(last, { clientX: -40, pointerId: 2 });
    fireEvent.pointerUp(last, { pointerId: 2 });
    expect(row).toBeTruthy();
    // Clamped 1 ms after the first key.
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.001
    ]);
    // The moved key stays selected: Delete removes it; the last key stays.
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Delete' });
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' }
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Key at 0.00 s, 0°' }));
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Delete' });
    expect(executed).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toMatch(/at least one key/);
  });

  it('edits the selected key and steps the playhead between keys', () => {
    const { executed } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Key at 2.00 s, 90°' }));
    const editor = screen.getByRole('group', { name: 'Selected key' });
    expect(editor).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ease' }));
    expect(lastStudy(executed).tracks[0]?.keys[1]?.easing).toBe('ease');
    expect(
      screen.getByRole('button', { name: 'Ease' }).getAttribute('aria-pressed')
    ).toBe('true');
    const value = screen.getByLabelText('Key value');
    fireEvent.change(value, { target: { value: '-120.25' } });
    // Its field is as wide as what is typed, before it is kept.
    expect(
      value.parentElement?.style.getPropertyValue('--motion-number-chars')
    ).toBe('7');
    fireEvent.keyDown(value, { key: 'Enter' });
    expect(lastStudy(executed).tracks[0]?.keys[1]?.value).toBe(-120.25);
    fireEvent.keyDown(screen.getByRole('region'), { key: ']' });
    expect(getAssemblyRuntime().studyTimeS).toBe(2);
    fireEvent.keyDown(screen.getByRole('region'), { key: '[' });
    expect(getAssemblyRuntime().studyTimeS).toBe(0);
  });

  it('keeps a field’s width from a press beside it until that press is a click', () => {
    vi.useFakeTimers();
    try {
      const { executed } = mount();
      fireEvent.click(
        screen.getByRole('button', { name: 'Key at 2.00 s, 90°' })
      );
      const chars = () =>
        screen
          .getByLabelText('Key value')
          .parentElement?.style.getPropertyValue('--motion-number-chars');
      const ease = () => screen.getByRole('button', { name: 'Ease' });
      const value = screen.getByLabelText('Key value');
      act(() => value.focus());
      fireEvent.change(value, { target: { value: '00000000001' } });
      expect(chars()).toBe('11');
      fireEvent.pointerDown(ease());
      act(() => value.blur());
      // Kept as 1, in a field that has not moved Ease from under the pointer.
      expect(lastStudy(executed).tracks[0]?.keys[1]?.value).toBe(1);
      expect(screen.getByLabelText('Key value')).toHaveValue('1');
      expect(chars()).toBe('11');
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(chars()).toBe('11');
      fireEvent.pointerUp(ease());
      fireEvent.click(ease());
      expect(lastStudy(executed).tracks[0]?.keys[1]?.easing).toBe('ease');
      expect(chars()).toBe('11');
      // A second press soon after is not moved from under, either.
      act(() => {
        vi.advanceTimersByTime(300);
      });
      fireEvent.pointerDown(ease());
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(chars()).toBe('11');
      fireEvent.pointerCancel(ease());
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(chars()).toBe('1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a held width through a second press from another field', () => {
    vi.useFakeTimers();
    try {
      mount();
      fireEvent.click(
        screen.getByRole('button', { name: 'Key at 2.00 s, 90°' })
      );
      const chars = () =>
        screen
          .getByLabelText('Key value')
          .parentElement?.style.getPropertyValue('--motion-number-chars');
      const value = screen.getByLabelText('Key value');
      const time = screen.getByLabelText('Key time in seconds');
      act(() => value.focus());
      fireEvent.change(value, { target: { value: '00000000001' } });
      fireEvent.pointerDown(time);
      act(() => time.focus());
      expect(screen.getByLabelText('Key value')).toHaveValue('1');
      fireEvent.pointerUp(time);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      // Ease still stands after eleven characters, and stays there.
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Ease' }));
      expect(chars()).toBe('11');
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(chars()).toBe('11');
      fireEvent.pointerUp(screen.getByRole('button', { name: 'Ease' }));
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(chars()).toBe('1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('has a picked key’s fields after Close in the sheet, where they are seen', () => {
    const after = (first: HTMLElement, second: HTMLElement) =>
      Boolean(
        first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    const order = () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Key at 2.00 s, 90°' })
      );
      return after(
        screen.getByRole('button', { name: 'Close animation' }),
        screen.getByRole('group', { name: 'Selected key' })
      );
    };
    const { unmount } = mount();
    expect(order()).toBe(false);
    unmount();
    mountTouch();
    expect(order()).toBe(true);
  });

  it('steps between keys and deletes one by buttons alone with touch (U12)', () => {
    const manager = pivotProject();
    const executed: AnyCommand[] = [];
    const element = () => (
      <MotionStudyTimeline
        assembly={manager.document.assembly}
        execute={(command) => {
          executed.push(command);
          manager.execute(command);
          view.rerender(element());
          return true;
        }}
        touch
      />
    );
    const view = render(element());
    const previous = screen.getByRole('button', { name: 'Previous key' });
    const next = screen.getByRole('button', { name: 'Next key' });
    // At the start there is nothing before the playhead.
    expect(previous).toBeDisabled();
    fireEvent.click(next);
    expect(getAssemblyRuntime().studyTimeS).toBe(2);
    expect(screen.getByRole('button', { name: 'Next key' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous key' }));
    expect(getAssemblyRuntime().studyTimeS).toBe(0);
    // A tapped key is selected, and Delete key takes it out.
    fireEvent.click(screen.getByRole('button', { name: 'Key at 2.00 s, 90°' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete key' }));
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' }
    ]);
  });

  it('with touch, a key goes to the key nearest the finger, not the target on top', () => {
    const manager = pivotProject();
    // Two keys at the same value 16 px apart on a 200 px lane: the later
    // key's 44 px target covers the earlier key's diamond.
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_1',
          name: 'Motion 1',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'j_pivot',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 1, value: 90, easing: 'linear' },
                { t: 1.16, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const { executed } = mountTouch(manager);
    const row = lane(screen.getByTestId('motion-lane-0'));
    // Diamonds at x 100 and 116, y 3.6 (10% down the 36 px lane).
    const later = () =>
      screen.getByRole('button', { name: 'Key at 1.16 s, 90°' });
    const earlier = () =>
      screen.getByRole('button', { name: 'Key at 1.00 s, 90°' });
    expect(row.contains(later())).toBe(true);
    const tap = (x: number) => {
      fireEvent.pointerDown(later(), {
        clientX: x,
        clientY: 4,
        pointerId: 1,
        pointerType: 'touch',
        button: 0
      });
      fireEvent.pointerUp(later(), { pointerId: 1, pointerType: 'touch' });
      fireEvent.click(later(), { detail: 1 });
    };
    // On the earlier diamond, under the later key's target: the earlier key.
    tap(101);
    expect(earlier()).toHaveAttribute('aria-pressed', 'true');
    expect(later()).toHaveAttribute('aria-pressed', 'false');
    // On the later diamond: the later key.
    tap(115);
    expect(later()).toHaveAttribute('aria-pressed', 'true');
    expect(earlier()).toHaveAttribute('aria-pressed', 'false');
    // Enter on a key's own button selects that key.
    fireEvent.click(earlier(), { detail: 0 });
    expect(earlier()).toHaveAttribute('aria-pressed', 'true');

    // A drag from the earlier diamond moves the earlier key only.
    fireEvent.pointerDown(later(), {
      clientX: 101,
      clientY: 4,
      pointerId: 2,
      pointerType: 'touch',
      button: 0
    });
    fireEvent.pointerMove(later(), { clientX: 60, pointerId: 2 });
    fireEvent.pointerUp(later(), { pointerId: 2 });
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.6, 1.16
    ]);

    // And from the later diamond, the later key only.
    fireEvent.pointerDown(
      screen.getByRole('button', { name: /^Key at 1\.16/ }),
      {
        clientX: 117,
        clientY: 4,
        pointerId: 3,
        pointerType: 'touch',
        button: 0
      }
    );
    fireEvent.pointerMove(
      screen.getByRole('button', { name: /^Key at 1\.16/ }),
      { clientX: 160, pointerId: 3 }
    );
    fireEvent.pointerUp(screen.getByRole('button', { name: /^Key at 1\.6/ }), {
      pointerId: 3
    });
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.6, 1.6
    ]);
  });

  it('with touch, the click of a tap on a key is the key’s, wherever it falls', () => {
    const { executed } = mountTouch(pivotProject());
    const row = lane(screen.getByTestId('motion-lane-0'));
    const key = screen.getByRole('button', { name: 'Key at 2.00 s, 90°' });
    expect(row.contains(key)).toBe(true);
    const finger = { pointerId: 1, pointerType: 'touch', button: 0 };
    const remove = screen.getByRole('button', { name: /^Remove track/ });
    const count = executed.length;
    fireEvent.pointerDown(key, { ...finger, clientX: 200, clientY: 4 });
    expect(key).toHaveAttribute('aria-pressed', 'true');
    // The key's fields came up, and Remove came under the finger.
    fireEvent.pointerUp(key, finger);
    fireEvent.click(remove, { detail: 1 });
    expect(executed).toHaveLength(count);
    expect(key).toHaveAttribute('aria-pressed', 'true');
    // Its own tap, or a key pressed on the keyboard, still removes it.
    fireEvent.pointerDown(remove, finger);
    fireEvent.pointerUp(remove, finger);
    fireEvent.click(remove, { detail: 1 });
    expect(lastStudy(executed).tracks).toHaveLength(0);
  });

  it('a finger beside a key’s diamond picks the key, or drags the playhead', () => {
    // The floating timeline: on a touch screen a key's target is wider than
    // its diamond, and one stands where the playhead starts.
    const manager = pivotProject();
    const { executed } = mount(manager);
    const row = lane(screen.getByTestId('motion-lane-0'));
    const [first] = within(row).getAllByRole('button', { name: /^Key at 0/ });
    const finger = { pointerId: 1, pointerType: 'touch', button: 0 };
    const time = () => getAssemblyRuntime().studyTimeS;
    // 16 px along from the key at the start, and level with it: its value is
    // the least, 90% down the lane.
    const beside = { clientX: 16, clientY: 32 };

    fireEvent.pointerDown(first!, { ...finger, ...beside });
    expect(first).toHaveAttribute('aria-pressed', 'false');
    fireEvent.pointerUp(row, { ...finger, ...beside });
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(time()).toBe(0);

    fireEvent.pointerDown(first!, { ...finger, ...beside });
    fireEvent.pointerMove(row, { ...finger, ...beside, clientX: 100 });
    fireEvent.pointerUp(row, { ...finger, ...beside, clientX: 100 });
    expect(time()).toBeCloseTo(1, 6);
    expect(executed).toHaveLength(0);

    // What a finger meant is not what a mouse means next.
    const [, last] = within(row).getAllByRole('button', { name: /^Key at / });
    const onLast = { clientX: 200, clientY: 4, pointerType: 'mouse' };
    fireEvent.pointerDown(last!, { ...finger, ...onLast });
    fireEvent.pointerUp(last!, { ...finger, ...onLast });
    fireEvent.click(last!, { detail: 1 });
    expect(last).toHaveAttribute('aria-pressed', 'true');

    // On the diamond itself it is the key that is dragged, on from where the
    // one before left it.
    for (const [pointerType, from] of [
      ['touch', 4],
      ['pen', 34],
      ['mouse', 64]
    ] as const) {
      const count = executed.length;
      const press = { ...finger, ...beside, pointerType, clientX: from };
      const key = within(row).getAllByRole('button', { name: /^Key at / })[0]!;
      fireEvent.pointerDown(key, press);
      fireEvent.pointerMove(key, { ...press, clientX: from + 30 });
      fireEvent.pointerUp(key, { ...press, clientX: from + 30 });
      expect(executed).toHaveLength(count + 1);
    }
  });

  it.each(['pen', 'mouse'])(
    'a tablet’s %s beside a key’s diamond does as a finger does',
    (pointerType) => {
      // Its targets are a finger's: dragged from beside the diamond, the key
      // would jump to the pointer.
      thumbTargets();
      const { executed } = mount(pivotProject());
      const row = lane(screen.getByTestId('motion-lane-0'));
      const [first] = within(row).getAllByRole('button', { name: /^Key at 0/ });
      const press = {
        pointerId: 1,
        pointerType,
        button: 0,
        clientX: 16,
        clientY: 32
      };
      fireEvent.pointerDown(first!, press);
      fireEvent.pointerMove(row, { ...press, clientX: 100 });
      fireEvent.pointerUp(row, { ...press, clientX: 100 });
      expect(getAssemblyRuntime().studyTimeS).toBeCloseTo(1, 6);
      expect(executed).toHaveLength(0);

      fireEvent.pointerDown(first!, press);
      fireEvent.pointerUp(row, press);
      expect(first).toHaveAttribute('aria-pressed', 'true');
    }
  );

  /** Every key's target a thumb wide, as on a touch screen. */
  const thumbTargets = () =>
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(44);

  /** One track with these keys (time, value), 100px to the second. */
  function closeKeys(...keys: [number, number][]) {
    const manager = pivotProject();
    const [study] = manager.document.assembly!.studies;
    const [track] = study!.tracks;
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          ...study!,
          tracks: [
            {
              ...track!,
              keys: keys.map(([t, value]) => ({
                t,
                value,
                easing: 'linear' as const
              }))
            }
          ]
        }
      })
    );
    const { executed, unmount } = mount(manager);
    const row = lane(screen.getByTestId('motion-lane-0'));
    const [, top] = within(row).getAllByRole('button', { name: /^Key at / });
    return { executed, top: top!, unmount };
  }
  const mouse = { pointerId: 1, pointerType: 'mouse', button: 0, clientY: 18 };

  it.each(['mouse', 'pen'])(
    'with a %s, of two diamonds that overlap it is the one on top',
    (pointerType) => {
      const { executed, top } = closeKeys([0, 0], [0.06, 0]);
      // Nearer the first key, and on the second one's diamond as well, which
      // the browser says took the press.
      const press = { ...mouse, pointerType, clientX: 1 };
      fireEvent.pointerDown(top, press);
      fireEvent.pointerUp(top, press);
      expect(top).toHaveAttribute('aria-pressed', 'true');
      expect(executed).toHaveLength(0);
    }
  );

  it.each(['mouse', 'pen'])(
    'a tablet’s %s takes the nearest diamond, not the key whose target lies over it',
    (pointerType) => {
      thumbTargets();
      // Each press is the browser's second key's, by its target.
      for (const [second, x, y] of [
        // 18px on, 8.5px on, and 11px on and 6px up, past its slanted side.
        [[0.18, 0], 0, 18],
        [[0.085, 0], 0, 18],
        [[0.11, 18.75], 6, 32.4]
      ] as [[number, number], number, number][]) {
        const level = second[1] === 0;
        const { executed, top, unmount } = closeKeys(
          [0, 0],
          second,
          ...(level ? [] : [[2, 90] as [number, number]])
        );
        const press = { ...mouse, pointerType, clientX: x, clientY: y };
        fireEvent.pointerDown(top, press);
        fireEvent.pointerMove(top, { ...press, clientX: x + 100 });
        fireEvent.pointerUp(top, { ...press, clientX: x + 100 });
        // The first went as far as the second, which is where it was.
        const [first, next] = lastStudy(executed).tracks[0]!.keys;
        expect(first!.t).toBeCloseTo(second[0] - 0.001, 6);
        expect(next!.t).toBe(second[0]);
        unmount();
      }
    }
  );

  it('brings a picked key’s fields to the start of a swiped row', () => {
    mount();
    const row = lane(screen.getByTestId('motion-lane-0'));
    const strip = document.querySelector<HTMLElement>(
      '.motion-transport-strip'
    )!;
    strip.scrollLeft = 120;
    fireEvent.click(
      within(row).getAllByRole('button', { name: /^Key at/ })[0]!
    );
    expect(
      within(strip).getByRole('textbox', { name: 'Key value' })
    ).toBeInTheDocument();
    expect(strip.scrollLeft).toBe(0);
  });

  it('with touch, a lane moves the playhead only for a tap or a sideways scrub', () => {
    mountTouch();
    const row = lane(screen.getByTestId('motion-lane-0'));
    act(() => assemblyRuntime.startStudy('study_1', 1, 0.5));
    const down = (x: number, y = 18, pointerId = 1) =>
      fireEvent.pointerDown(row, {
        clientX: x,
        clientY: y,
        pointerId,
        pointerType: 'touch',
        button: 0
      });
    // A swipe that the page takes as a scroll: nothing changes.
    down(150);
    fireEvent.pointerMove(row, {
      clientX: 151,
      clientY: 40,
      pointerId: 1,
      pointerType: 'touch'
    });
    fireEvent.pointerCancel(row, { pointerId: 1, pointerType: 'touch' });
    expect(getAssemblyRuntime().playback).toMatchObject({
      kind: 'study',
      fromS: 0.5
    });
    expect(getAssemblyRuntime().studyTimeS).toBe(0);

    // A tap moves the playhead where it landed.
    down(100, 18, 2);
    expect(getAssemblyRuntime().playback).not.toBeNull();
    fireEvent.pointerUp(row, {
      clientX: 102,
      clientY: 20,
      pointerId: 2,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().studyTimeS).toBe(1);

    // A sideways drag scrubs once it is clearly sideways.
    down(20, 18, 3);
    fireEvent.pointerMove(row, {
      clientX: 23,
      clientY: 18,
      pointerId: 3,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    fireEvent.pointerMove(row, {
      clientX: 60,
      clientY: 20,
      pointerId: 3,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().studyTimeS).toBeCloseTo(0.6);
    fireEvent.pointerUp(row, { pointerId: 3, pointerType: 'touch' });
    expect(getAssemblyRuntime().studyTimeS).toBeCloseTo(0.6);
  });

  it('with touch, a short vertical swipe the browser releases never seeks', () => {
    mountTouch();
    const row = lane(screen.getByTestId('motion-lane-0'));
    act(() => assemblyRuntime.startStudy('study_1', 1, 0.5));
    const playing = getAssemblyRuntime().playback;
    // Up the sheet past the slop, and released with pointerup rather than
    // claimed as a scroll (pointercancel).
    fireEvent.pointerDown(row, {
      clientX: 150,
      clientY: 18,
      pointerId: 1,
      pointerType: 'touch',
      button: 0
    });
    fireEvent.pointerMove(row, {
      clientX: 151,
      clientY: 30,
      pointerId: 1,
      pointerType: 'touch'
    });
    fireEvent.pointerUp(row, {
      clientX: 151,
      clientY: 30,
      pointerId: 1,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().playback).toBe(playing);
    expect(getAssemblyRuntime().studyTimeS).toBe(0);

    // Nor does one released past the slop with no move reported first.
    fireEvent.pointerDown(row, {
      clientX: 100,
      clientY: 18,
      pointerId: 2,
      pointerType: 'touch',
      button: 0
    });
    fireEvent.pointerUp(row, {
      clientX: 101,
      clientY: 32,
      pointerId: 2,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().playback).toBe(playing);
    expect(getAssemblyRuntime().studyTimeS).toBe(0);

    // A vertical swipe then a sideways one in the same touch stays a
    // scroll: the pending seek is gone once it went vertical.
    fireEvent.pointerDown(row, {
      clientX: 100,
      clientY: 18,
      pointerId: 3,
      pointerType: 'touch',
      button: 0
    });
    fireEvent.pointerMove(row, {
      clientX: 100,
      clientY: 30,
      pointerId: 3,
      pointerType: 'touch'
    });
    fireEvent.pointerMove(row, {
      clientX: 180,
      clientY: 30,
      pointerId: 3,
      pointerType: 'touch'
    });
    fireEvent.pointerUp(row, {
      clientX: 180,
      clientY: 30,
      pointerId: 3,
      pointerType: 'touch'
    });
    expect(getAssemblyRuntime().playback).toBe(playing);
    expect(getAssemblyRuntime().studyTimeS).toBe(0);
  });

  it('offers no key-step buttons without touch: [ and ] step there', () => {
    mount();
    expect(screen.queryByRole('button', { name: 'Previous key' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next key' })).toBeNull();
  });

  it('changes duration and playback mode as single commands', () => {
    const { executed } = mount();
    const duration = screen.getByLabelText('Duration in seconds');
    fireEvent.change(duration, { target: { value: '1' } });
    fireEvent.blur(duration);
    expect(lastStudy(executed).durationS).toBe(1);
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.t)).toEqual([0, 1]);
    // The same Playback select a joint and Make it move use (I57).
    const playback = screen.getByRole('combobox', { name: 'Playback' });
    fireEvent.change(playback, { target: { value: 'ping-pong' } });
    expect(lastStudy(executed).playback).toBe('ping-pong');
    fireEvent.change(playback, { target: { value: 'once' } });
    expect(lastStudy(executed).playback).toBe('once');
    expect(executed).toHaveLength(3);
  });

  it('puts the applied duration back when one is refused, and keeps it there past a playback change (#2294)', () => {
    const manager = pivotProject();
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_1',
          name: 'Motion 1',
          durationS: 2,
          playback: 'once',
          tracks: [
            {
              jointId: 'j_pivot',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 0.5, value: 20, easing: 'linear' },
                { t: 1.2, value: 60, easing: 'linear' },
                { t: 2, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const { executed } = mount(manager);
    const field = () =>
      screen.getByLabelText<HTMLInputElement>('Duration in seconds');
    const note = () => document.querySelector('.motion-timeline-note');
    // Four keys cannot sit 1 ms apart inside 2 ms: the edit is refused.
    fireEvent.change(field(), { target: { value: '0.002' } });
    fireEvent.blur(field());
    expect(executed).toHaveLength(0);
    expect(note()?.textContent).toMatch(/leaves room for every key/);
    expect(field().value).toBe('2');
    // An unrelated edit that succeeds clears the note; the field still
    // reads what the timeline and the saved study use.
    fireEvent.change(screen.getByRole('combobox', { name: 'Playback' }), {
      target: { value: 'loop' }
    });
    expect(lastStudy(executed)).toMatchObject({
      durationS: 2,
      playback: 'loop'
    });
    expect(note()).toBeNull();
    expect(field().value).toBe('2');
    expect(field().getAttribute('aria-invalid')).toBeNull();
    // Blurring the restored field commits nothing more.
    fireEvent.blur(field());
    expect(executed).toHaveLength(1);
  });

  it('names keys packed 1 ms apart by their own times (#2295)', () => {
    const manager = pivotProject();
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_1',
          name: 'Motion 1',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'j_pivot',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 1.25, value: 20, easing: 'linear' },
                { t: 1.65, value: 60, easing: 'linear' },
                { t: 2, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const { executed } = mount(manager);
    expect(
      screen.getByRole('button', { name: 'Key at 1.25 s, 20°' })
    ).toBeTruthy();
    const duration = screen.getByLabelText('Duration in seconds');
    fireEvent.change(duration, { target: { value: '1' } });
    fireEvent.blur(duration);
    expect(lastStudy(executed).tracks[0]?.keys.map((k) => k.t)).toEqual([
      0, 0.998, 0.999, 1
    ]);
    const lane = screen.getByTestId('motion-lane-0');
    expect(
      [...lane.querySelectorAll('.motion-key')].map((key) =>
        key.getAttribute('aria-label')
      )
    ).toEqual([
      'Key at 0.00 s, 0°',
      'Key at 0.998 s, 20°',
      'Key at 0.999 s, 60°',
      'Key at 1.00 s, 90°'
    ]);
  });

  it('keys and adds tracks from the edit pose, never the player’s preview (AS06)', () => {
    const { executed } = mount();
    const ruler = lane(screen.getByTestId('motion-ruler'));
    fireEvent.pointerDown(ruler, { clientX: 50, pointerId: 1, button: 0 });
    fireEvent.pointerUp(ruler, { pointerId: 1 });
    expect(getAssemblyRuntime().overrides.get('j_pivot')).toEqual([22.5]);
    // The player previews another pose over the scrubbed one.
    act(() => {
      const id = assemblyRuntime.startPreview();
      assemblyRuntime.showPreview(id, new Map([['j_pivot', [45]]]));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Key at playhead' }));
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' },
      { t: 0.5, value: 22.5, easing: 'linear' },
      { t: 2, value: 90, easing: 'linear' }
    ]);
  });

  it('adds a track from the saved pose while the player previews (AS06)', () => {
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({ study: { ...study, tracks: [] } })
    );
    const { executed } = mount(manager);
    act(() => {
      const id = assemblyRuntime.startPreview();
      assemblyRuntime.showPreview(id, new Map([['j_pivot', [45]]]));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Pivot/ }));
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' }
    ]);
  });

  it('adds a track for an untracked joint motion from the menu', () => {
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({ study: { ...study, tracks: [] } })
    );
    const { executed } = mount(manager);
    expect(screen.getByText('Add a joint to animate')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Key at playhead' })
        .hasAttribute('disabled')
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Pivot/ }));
    expect(lastStudy(executed).tracks).toEqual([
      {
        jointId: 'j_pivot',
        dof: 0,
        keys: [{ t: 0, value: 0, easing: 'linear' }]
      }
    ]);
    // Every motion now has a track: nothing left to add.
    expect(screen.queryByRole('button', { name: 'Add track' })).toBeNull();
  });

  it('opens the floating timeline’s Add track menu outside its scrolling grid (#2156)', () => {
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({ study: { ...study, tracks: [] } })
    );
    render(
      <MotionStudyTimeline
        assembly={manager.document.assembly}
        execute={(command) => {
          manager.execute(command);
          return true;
        }}
        floating
      />
    );
    const add = screen.getByRole('button', { name: 'Add track' });
    fireEvent.click(add);
    const menu = screen.getByRole('menu', { name: 'Joint motions' });
    // The grid scrolls and clipped it there; the window holds it instead.
    expect(add.closest('.motion-timeline-grid')!.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
    // A press on the menu keeps it; a press elsewhere dismisses it.
    fireEvent.pointerDown(menu);
    expect(screen.queryByRole('menu', { name: 'Joint motions' })).toBe(menu);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu', { name: 'Joint motions' })).toBeNull();
    expect(add.getAttribute('aria-expanded')).toBe('false');
  });

  function mountFloating() {
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({ study: { ...study, tracks: [] } })
    );
    render(
      <MotionStudyTimeline
        assembly={manager.document.assembly}
        execute={(command) => {
          manager.execute(command);
          return true;
        }}
        floating
      />
    );
    return screen.getByRole('button', { name: 'Add track' });
  }

  it('returns focus to Add track on Escape when a click left it unfocused (#2156 review)', () => {
    const add = mountFloating();
    // A click focuses nothing here, as in Safari.
    expect(document.activeElement).not.toBe(add);
    fireEvent.click(add);
    const menu = screen.getByRole('menu', { name: 'Joint motions' });
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Joint motions' })).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it('keeps keys on the open Add track menu from Play and the workspace (#2156 review)', () => {
    const workspace = vi.fn();
    window.addEventListener('keydown', workspace);
    try {
      const add = mountFloating();
      fireEvent.click(add);
      const menu = screen.getByRole('menu', { name: 'Joint motions' });
      for (const key of [' ', 'Delete', 'k']) fireEvent.keyDown(menu, { key });
      expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
      // Space started the selected joint's sweep, Delete removed the
      // workspace's selection: nothing behind the menu hears them.
      expect(workspace).not.toHaveBeenCalled();
      expect(screen.getByRole('menu', { name: 'Joint motions' })).toBe(menu);
    } finally {
      window.removeEventListener('keydown', workspace);
    }
  });

  it('scrolls the option the arrows reach into the menu’s view (#2156 review)', () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const add = mountFloating();
    fireEvent.click(add);
    const menu = screen.getByRole('menu', { name: 'Joint motions' });
    fireEvent.keyDown(menu, { key: 'End' });
    const last = within(menu).getAllByRole('menuitem').at(-1)!;
    expect(document.activeElement).toBe(last);
    expect(scrolled.mock.contexts).toContain(last);
  });

  it('never lays the menu over Add track in a window too short for it (#2156 review)', () => {
    const height = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 200
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(238);
    try {
      const add = mountFloating();
      // 80 px above the button, 78 below: the menu's 238 fits neither.
      add.getBoundingClientRect = () =>
        ({
          left: 20,
          right: 42,
          top: 90,
          bottom: 112,
          width: 22,
          height: 22
        }) as DOMRect;
      fireEvent.click(add);
      const menu = screen.getByRole('menu', { name: 'Joint motions' });
      const top = parseFloat(menu.style.top);
      const maxHeight = parseFloat(menu.style.maxHeight);
      expect(maxHeight).toBe(80);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top + maxHeight).toBeLessThanOrEqual(90);
    } finally {
      if (height) Object.defineProperty(window, 'innerHeight', height);
    }
  });

  it('keeps the compact timeline’s Add track menu in its flow (#2156)', () => {
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({ study: { ...study, tracks: [] } })
    );
    mount(manager);
    const add = screen.getByRole('button', { name: 'Add track' });
    fireEvent.click(add);
    expect(
      add
        .closest('.motion-track-add')!
        .contains(screen.getByRole('menu', { name: 'Joint motions' }))
    ).toBe(true);
  });

  it('marks a track a coupled track overrides and keeps its keys for when the coupling goes (#2297)', () => {
    const manager = coupledPairProject({ limited: false });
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
            },
            {
              jointId: 'turn_b',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: -60, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const { executed, refresh } = mount(manager);
    /** What the parts show: the runtime's pose with the couplings solved. */
    const effective = () => {
      const runtime = getAssemblyRuntime();
      return shownJointValues(
        manager.document.assembly,
        runtime.overrides,
        runtime.drivers
      );
    };
    fireEvent.pointerDown(lane(screen.getByTestId('motion-lane-0')), {
      clientX: 100,
      pointerId: 1,
      button: 0
    });
    fireEvent.pointerUp(screen.getByTestId('motion-lane-0'), { pointerId: 1 });
    const trackA = screen.getByRole('group', { name: 'Track Turn A' });
    const trackB = screen.getByRole('group', { name: 'Track Turn B' });
    // Turn A's track leads the coupled pair, as the solve plays it: Turn B
    // follows it at −20° whatever its own keys say (−30° here).
    expect(effective().get('turn_a')).toEqual([40]);
    expect(effective().get('turn_b')).toEqual([-20]);
    expect(within(trackA).queryByText(/^Overridden by/)).toBeNull();
    expect(within(trackB).getByText('Overridden by Turn A')).toBeTruthy();
    expect(within(trackB).getByText('-30°')).toBeTruthy();
    expect(screen.getByTestId('motion-lane-1').className).toContain(
      'motion-lane-overridden'
    );
    // Its key can still be edited, and says that only the keys change.
    fireEvent.click(
      within(trackB).getByRole('button', { name: /^Key at 2\.00 s/ })
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Overridden by Turn A while coupled: edits change only these keys.'
    );
    const value = screen.getByLabelText<HTMLInputElement>('Key value');
    fireEvent.change(value, { target: { value: '-100' } });
    fireEvent.keyDown(value, { key: 'Enter' });
    expect(lastStudy(executed).tracks[1]?.keys.at(-1)?.value).toBe(-100);
    expect(within(trackB).getByText('-50°')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      'Overridden by Turn A while coupled: edits change only these keys.'
    );
    // The pose did not move: Turn A still drives Turn B.
    expect(effective().get('turn_b')).toEqual([-20]);
    // Without the coupling the kept keys drive Turn B, and nothing is
    // marked any more.
    act(() => {
      manager.execute(
        commandFactories.deleteAssemblyCoupling({ couplingId: 'mesh' })
      );
      refresh();
    });
    expect(
      within(screen.getByRole('group', { name: 'Track Turn B' })).queryByText(
        /^Overridden by/
      )
    ).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(effective().get('turn_a')).toEqual([40]);
    expect(effective().get('turn_b')).toEqual([-50]);
    // Undo brings the coupling, and Turn A's lead, back.
    act(() => {
      manager.undo();
      refresh();
    });
    expect(
      within(screen.getByRole('group', { name: 'Track Turn B' })).getByText(
        'Overridden by Turn A'
      )
    ).toBeTruthy();
    expect(effective().get('turn_b')).toEqual([-20]);
  });

  it('marks nothing overridden through a coupling to a part that is not built (#2297)', () => {
    const manager = coupledPairProject({ limited: false });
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
            },
            {
              jointId: 'turn_b',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: -60, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    // Gear A's part is stale: the viewport's solve drops the coupling, so
    // Turn B's own keys move it and its edits are not "keys only".
    let stale = new Set(['a']);
    registerLoopStudyContext(() => ({
      millimetresPerUnit: 1,
      staleComponents: stale
    }));
    try {
      mount(manager);
      fireEvent.pointerDown(lane(screen.getByTestId('motion-lane-0')), {
        clientX: 100,
        pointerId: 1,
        button: 0
      });
      fireEvent.pointerUp(screen.getByTestId('motion-lane-0'), {
        pointerId: 1
      });
      const runtime = getAssemblyRuntime();
      const solved = solveAssembly(
        manager.document.assembly!,
        runtime.overrides,
        runtime.drivers,
        stale
      );
      expect(solved.values.get('turn_b')).toEqual([-30]);
      const trackB = screen.getByRole('group', { name: 'Track Turn B' });
      expect(within(trackB).queryByText(/^Overridden by/)).toBeNull();
      expect(screen.getByTestId('motion-lane-1').className).not.toContain(
        'motion-lane-overridden'
      );
      fireEvent.click(
        within(trackB).getByRole('button', { name: /^Key at 2\.00 s/ })
      );
      expect(screen.queryByText(/while coupled/)).toBeNull();
      // The viewport builds Gear A (a pinned row, a rebuild) and publishes
      // its document after rendering; the timeline's props do not change,
      // yet the coupling now holds and Turn B is overridden again.
      act(() => {
        stale = new Set();
        showAssemblyDocument(manager.document);
      });
      expect(
        within(screen.getByRole('group', { name: 'Track Turn B' })).getByText(
          'Overridden by Turn A'
        )
      ).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe(
        'Overridden by Turn A while coupled: edits change only these keys.'
      );
    } finally {
      registerLoopStudyContext(null);
      showAssemblyDocument(null);
    }
  });

  it('keys a coupled move from the part that was moved, and refuses one that names none', () => {
    const commitPose = vi.fn();
    registerAssemblyCommitHandlers({ commitPose, createJoint: vi.fn() });
    const manager = coupledPairProject({ limited: false });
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
    const { executed } = mount(manager);
    // A coupled value written without saying which part was moved (no
    // real path does this) is not guessed at: no key, a note, and the
    // parts go back to what the study shows.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      assemblyRuntime.setOverride('turn_b', [-30]);
      assemblyRuntime.commitOverrides();
    });
    expect(executed).toHaveLength(0);
    expect(commitPose).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(
        'That move was not keyed: it did not say which part was moved.'
      )
    ).toBeTruthy();
    expect(getAssemblyRuntime().overrides.get('turn_b')).toEqual([0]);
    // The same move as the slider and the drag make it, naming the motion:
    // the study's own gear is keyed with the value that pose gives it.
    act(() => {
      assemblyRuntime.setOverride('turn_b', [-30], 0);
      assemblyRuntime.commitOverrides();
    });
    expect(executed).toHaveLength(1);
    expect(lastStudy(executed).tracks.map((t) => t.jointId)).toEqual([
      'turn_a'
    ]);
    expect(lastStudy(executed).tracks[0]?.keys[0]).toEqual({
      t: 0,
      value: 60,
      easing: 'linear'
    });
    registerAssemblyCommitHandlers(null);
  });

  it('keys a moved part at the playhead instead of saving the rest pose', () => {
    const commitPose = vi.fn();
    registerAssemblyCommitHandlers({ commitPose, createJoint: vi.fn() });
    const { executed } = mount();
    const ruler = lane(screen.getByTestId('motion-ruler'));
    fireEvent.pointerDown(ruler, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerUp(ruler, { pointerId: 1 });
    // A drag (or the joint's value) ends with commitOverrides.
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [10]);
      assemblyRuntime.commitOverrides();
    });
    expect(commitPose).not.toHaveBeenCalled();
    expect(executed).toHaveLength(1);
    expect(lastStudy(executed).tracks[0]?.keys).toEqual([
      { t: 0, value: 0, easing: 'linear' },
      { t: 1, value: 10, easing: 'linear' },
      { t: 2, value: 90, easing: 'linear' }
    ]);
    expect(getAssemblyRuntime().overrides.get('j_pivot')).toEqual([10]);
    // A pose the study already shows adds nothing and saves nothing.
    act(() => assemblyRuntime.commitOverrides());
    expect(executed).toHaveLength(1);
    expect(commitPose).not.toHaveBeenCalled();
    registerAssemblyCommitHandlers(null);
  });

  it('leaves pose commits alone read-only or once closed', () => {
    const commitPose = vi.fn();
    registerAssemblyCommitHandlers({ commitPose, createJoint: vi.fn() });
    const manager = pivotProject();
    const view = render(
      <MotionStudyTimeline
        assembly={manager.document.assembly}
        execute={() => true}
        readOnly
      />
    );
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [10]);
      assemblyRuntime.commitOverrides();
    });
    expect(commitPose).toHaveBeenCalledTimes(1);
    view.unmount();
    const { executed } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Close animation' }));
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [20]);
      assemblyRuntime.commitOverrides();
    });
    expect(executed).toHaveLength(0);
    expect(commitPose).toHaveBeenCalledTimes(2);
    registerAssemblyCommitHandlers(null);
  });

  it('says it is recording keys, hints until the study moves, and plays from the start at the end', () => {
    const start = vi.spyOn(assemblyRuntime, 'startStudy');
    const manager = pivotProject();
    const study = manager.document.assembly!.studies[0]!;
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          ...study,
          tracks: [{ ...study.tracks[0]!, keys: [study.tracks[0]!.keys[0]!] }]
        }
      })
    );
    act(() => assemblyRuntime.setStudyTime(2));
    mount(manager);
    // Recording is never silent (review I59): before the first move it also
    // says what to do; after it, it still says where keys land.
    const recording = () =>
      document.querySelector('.motion-timeline-recording')?.textContent;
    expect(recording()).toBe(
      'Move a part to set where it ends · recording at 2.00 s'
    );
    // With one key there is nothing to play yet: the clock ran over a model
    // that stood still (J52).
    const play = screen.getByRole('button', { name: 'Play' });
    expect(play).toHaveAttribute('aria-disabled', 'true');
    expect(play).toHaveAttribute('title', 'Move a part to set where it ends');
    fireEvent.click(play);
    fireEvent.keyDown(screen.getByTestId('motion-ruler'), { key: ' ' });
    expect(start).not.toHaveBeenCalled();
    act(() => {
      assemblyRuntime.setOverride('j_pivot', [40]);
      assemblyRuntime.commitOverrides();
    });
    expect(recording()).toBe('Recording keys at 2.00 s');
    expect(play).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(start).toHaveBeenCalledWith('study_1', 1, 0);
  });

  it('closes: stops playback, deselects the study and reports it', () => {
    const { onClose } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close animation' }));
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().selectedStudyId).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });
});
