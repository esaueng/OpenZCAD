import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assemblyRuntime } from '../../lib/assembly/assemblyRuntime';
import {
  ASSEMBLY_SHEET_MEDIA,
  AssemblyFloat,
  AssemblyPanelShown,
  AssemblySheetClose,
  useSheetFollowsChoice
} from './AssemblyFloat';

/** A phone, held upright or on its side. */
let upright = true;
const turned = new Set<() => void>();
const turn = (next: boolean) =>
  act(() => {
    upright = next;
    turned.forEach((heard) => heard());
  });

beforeEach(() => {
  upright = true;
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        get matches() {
          return query === ASSEMBLY_SHEET_MEDIA && upright;
        },
        addEventListener: (_: string, heard: () => void) => turned.add(heard),
        removeEventListener: (_: string, heard: () => void) =>
          turned.delete(heard)
      }) as unknown as MediaQueryList
  );
  act(() => assemblyRuntime.reset());
});
afterEach(() => {
  vi.restoreAllMocks();
  turned.clear();
});

const place = () =>
  document.querySelector<HTMLElement>('.assembly-panel-float')!;
const close = () =>
  screen.queryByRole('button', { name: 'Close Assembly panel' });

describe('Assemble’s panel over the stage', () => {
  it('is a sheet on a phone held upright, and the sidebar elsewhere', () => {
    render(
      <AssemblyFloat>
        <AssemblySheetClose />
      </AssemblyFloat>
    );
    expect(place()).toHaveClass('is-sheet');
    expect(close()).toBeInTheDocument();
    turn(false);
    expect(place().className).toBe('assembly-panel-float');
    expect(close()).not.toBeInTheDocument();
  });

  it('goes and comes back with its panel kept, focus on what undoes it', () => {
    render(
      <AssemblyFloat>
        <AssemblySheetClose />
        <input aria-label="kept" defaultValue="a" />
      </AssemblyFloat>
    );
    const kept = screen.getByLabelText('kept');
    fireEvent.click(close()!);
    expect(place()).toHaveClass('is-closed');
    const open = screen.getByRole('button', { name: 'Assembly' });
    expect(open).toHaveFocus();
    expect(open).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(open);
    expect(place()).not.toHaveClass('is-closed');
    expect(close()).toHaveFocus();
    expect(screen.getByLabelText('kept')).toBe(kept);
  });

  it('comes up for what is set up in it, and goes back down after', () => {
    render(
      <AssemblyFloat>
        <AssemblySheetClose />
      </AssemblyFloat>
    );
    fireEvent.click(close()!);
    act(() => assemblyRuntime.openJointTool());
    expect(place()).not.toHaveClass('is-closed');
    act(() => assemblyRuntime.closeJointTool());
    expect(place()).toHaveClass('is-closed');
    // On its side the phone has the sidebar, whatever became of the sheet.
    turn(false);
    expect(place()).not.toHaveClass('is-closed');
    expect(screen.queryByRole('button', { name: 'Assembly' })).toBeNull();
  });

  const draft = { baseId: null, movingId: null };
  const setUps: [string, () => void, () => void][] = [
    [
      'a joint',
      () => assemblyRuntime.openJointTool(),
      () => assemblyRuntime.closeJointTool()
    ],
    [
      'a motion',
      () =>
        assemblyRuntime.openMotionSetup({
          ...draft,
          move: 'slide',
          axis: 'x',
          reverse: false,
          range: { min: 0, max: 10 },
          mode: 'ping-pong',
          sweepS: 1
        }),
      () => assemblyRuntime.closeMotionSetup()
    ],
    [
      'a pair of gears',
      () => assemblyRuntime.openGearMesh(draft),
      () => assemblyRuntime.closeGearMesh()
    ]
  ];
  it.each(setUps)(
    'going down after %s, hands on the focus its card had, and no other',
    (_, setUp, done) => {
      render(
        <>
          <AssemblyFloat>
            <AssemblySheetClose />
          </AssemblyFloat>
          <button>Elsewhere</button>
        </>
      );
      const open = () => screen.getByRole('button', { name: 'Assembly' });
      fireEvent.click(close()!);
      // The card has gone with what had the focus: it is nowhere.
      act(setUp);
      expect(document.body).toHaveFocus();
      act(done);
      expect(open()).toHaveFocus();

      act(setUp);
      const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
      elsewhere.focus();
      act(done);
      expect(open()).toBeInTheDocument();
      expect(elsewhere).toHaveFocus();
    }
  );

  it('asks for the stage once each time it comes up, not as it changes', () => {
    const withdraw = vi.fn();
    const onShown = vi.fn(() => withdraw);
    const panel = (content: string) => (
      <AssemblyFloat>
        <AssemblySheetClose />
        {content}
        <AssemblyPanelShown onShown={onShown} />
      </AssemblyFloat>
    );
    const { rerender } = render(panel('Parts'));
    expect(onShown).toHaveBeenCalledTimes(1);
    rerender(panel('Joints'));
    act(() => assemblyRuntime.selectJoint('joint'));
    expect(onShown).toHaveBeenCalledTimes(1);
    // Put away before it was answered, it asks for nothing any more.
    fireEvent.click(close()!);
    expect(withdraw).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Assembly' }));
    expect(onShown).toHaveBeenCalledTimes(2);
    // The view turned on its side is the user's; upright again it is a sheet.
    turn(false);
    expect(onShown).toHaveBeenCalledTimes(2);
    turn(true);
    expect(onShown).toHaveBeenCalledTimes(3);
  });
});

describe('the sheet’s list', () => {
  const box = (top: number, bottom: number) =>
    ({ top, bottom, height: bottom - top }) as DOMRect;

  function Lists({ row }: { row: DOMRect }) {
    const ref = useRef<HTMLElement>(null);
    useSheetFollowsChoice(ref);
    return (
      <aside ref={ref}>
        <div
          className="assembly-panel-body"
          ref={(body) => {
            if (!body) return;
            body.getBoundingClientRect = () => box(400, 600);
            body.scrollTo = scrollTo;
          }}
        >
          <div
            className="assembly-row"
            ref={(line) => {
              if (line) line.getBoundingClientRect = () => row;
            }}
          >
            <button className="assembly-row-main" aria-expanded="true" />
          </div>
        </div>
      </aside>
    );
  }
  const scrollTo = vi.fn();
  const lists = (row: DOMRect) =>
    render(
      <AssemblyFloat>
        <Lists row={row} />
      </AssemblyFloat>
    );
  beforeEach(() => scrollTo.mockReset());

  it('scrolls a chosen row to its controls, as far as it needs', () => {
    lists(box(500, 640));
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => assemblyRuntime.selectJoint('joint'));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 56, behavior: 'smooth' });
  });

  it('puts the head of a row taller than the sheet at its top', () => {
    lists(box(500, 900));
    act(() => assemblyRuntime.selectComponent('part'));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 92, behavior: 'smooth' });
  });

  it('leaves alone a row in view, and the sidebar’s list', () => {
    lists(box(420, 560));
    act(() => assemblyRuntime.selectJoint('joint'));
    expect(scrollTo).not.toHaveBeenCalled();
    turn(false);
    act(() => assemblyRuntime.selectJoint('other'));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
