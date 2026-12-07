import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useReducer } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import { scissorsManager } from '../../test/assemblyFixture';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers
} from '../../lib/assembly/assemblyRuntime';
import { createDefaultStudy } from '../../lib/assembly/motionStudy';
import { AssemblyPanel } from './AssemblyPanel';
import { MotionStudyTimeline } from './MotionStudyTimeline';

/**
 * #2087: the joint's value field and the study timeline in one tree, as the
 * Assemble workspace shows them. Scrubbing the timeline must never write
 * through the value field, whatever its focus.
 */
function mount() {
  const fixture = scissorsManager({ joint: true });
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

beforeEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectStudy('study_1');
    assemblyRuntime.setStudyTime(2);
  });
});

afterEach(() => {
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

  it('drops a value typed but not committed when a scrub changes the shown value, rather than key it at the new time', async () => {
    const { commands, ruler, keys } = mount();
    const angle = screen.getByLabelText<HTMLInputElement>('Angle');
    act(() => angle.focus());
    fireEvent.change(angle, { target: { value: '80' } });
    fireEvent.keyDown(angle, { key: 'Enter' });
    fireEvent.change(angle, { target: { value: '60' } });

    await pressRulerFrom(angle, ruler, 100);

    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(keys()).toEqual([
      { t: 0, value: 12 },
      { t: 2, value: 80 }
    ]);
    expect(commands.map((c) => c.kind)).toEqual(['assembly.study.set']);
    expect(screen.getByLabelText<HTMLInputElement>('Angle').value).toBe('46');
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
});
