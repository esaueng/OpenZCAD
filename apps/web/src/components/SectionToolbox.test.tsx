import {
  act,
  cleanup,
  fireEvent,
  render,
  screen
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SectionViewSettings } from '@openzcad/viewport';
import {
  SECTION_COMPUTING_LABEL_DELAY_MS,
  SectionToolbox,
  describeSectionOverlap,
  formatSectionOffset,
  sectionSliderStep,
  snapSectionOffset
} from './SectionToolbox';
import {
  sectionOutlineFromReport,
  type SectionOutlineState
} from '../lib/sectionOutline';

function setup() {
  const onOffset = vi.fn();
  const onCommit = vi.fn();
  const onFlip = vi.fn();
  render(
    <SectionToolbox
      section={{ plane: 'YZ', offset: -2.125 }}
      range={{ min: -10, max: 20 }}
      outline={{ kind: 'clipping' }}
      units="mm"
      onSwitch={vi.fn()}
      onPlane={vi.fn()}
      onOffset={onOffset}
      onCommit={onCommit}
      onFlip={onFlip}
      onExport={vi.fn()}
    />
  );
  return { onOffset, onCommit, onFlip };
}

describe('the section slider steps on round values', () => {
  it('picks a round step for the model', () => {
    // The Mounting Bracket's Z range stepped at 1%: 17.775 mm (I54).
    expect(sectionSliderStep({ min: 0, max: 39.5 })).toBe(0.2);
    expect(sectionSliderStep({ min: -10, max: 20 })).toBe(0.2);
    expect(sectionSliderStep({ min: 0, max: 100 })).toBe(0.5);
    expect(sectionSliderStep({ min: 0, max: 2 })).toBe(0.01);
    expect(sectionSliderStep({ min: 0, max: 500 })).toBe(2.5);
  });

  it('snaps without a float tail and stays inside the model', () => {
    const range = { min: 0, max: 39.5 };
    expect(snapSectionOffset(17.775, range)).toBe(17.8);
    expect(snapSectionOffset(0.2 * 89, range)).toBe(17.8);
    expect(snapSectionOffset(39.6, range)).toBe(39.5);
    expect(snapSectionOffset(-0.1, range)).toBe(0);
  });

  it('moves a key press onto the grid and keeps a typed cut exact', () => {
    // At -2.125 (typed), one step up lands on the grid, not at -1.925.
    const { onOffset, onCommit } = setup();
    const slider = screen.getByRole('slider');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onOffset).toHaveBeenLastCalledWith(-2);
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(-2);
    fireEvent.keyDown(slider, { key: 'PageDown' });
    expect(onOffset).toHaveBeenLastCalledWith(-4.2);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(onOffset).toHaveBeenLastCalledWith(20);
  });

  it('keeps a pointer drag going through an unrelated key release', () => {
    // Releasing Shift with the slider focused committed the cut mid-drag,
    // ending the drag's hold on the settle passes while the pointer was down.
    const { onCommit } = setup();
    const slider = screen.getByRole('slider');
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '5' } });
    fireEvent.keyUp(slider, { key: 'Shift' });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(5);
    // A key that is not the slider's commits nothing on its own either.
    fireEvent.keyUp(slider, { key: 'Shift' });
    expect(onCommit).toHaveBeenCalledOnce();
  });
});

describe('compact section controls', () => {
  it('labels the slider ends with the model bounds', () => {
    setup();
    const ends = document.querySelector('.rail-section-ends');
    expect(ends?.textContent).toBe('-1020');
  });

  it.each(['pointerUp', 'keyUp', 'pointerCancel'] as const)(
    'commits a changed slider once on %s and skips a redundant blur',
    (release) => {
      const { onCommit } = setup();
      const slider = screen.getByRole('slider');
      // Off the 0.2 mm grid a 30 mm model steps on: placed on it (I54).
      fireEvent.change(slider, { target: { value: '3.125' } });
      // A key's release commits only for the slider's own keys.
      fireEvent[release](slider, release === 'keyUp' ? { key: 'End' } : {});
      expect(onCommit).toHaveBeenCalledExactlyOnceWith(3.2);
      fireEvent.blur(slider);
      expect(onCommit).toHaveBeenCalledExactlyOnceWith(3.2);
    }
  );

  it('moves the cut at most once a frame while the thumb follows every move', async () => {
    // Every pointer move re-cut every body on screen; on a large model the
    // cut fell seconds behind the thumb.
    const { onOffset, onCommit } = setup();
    const slider = screen.getByRole('slider');
    for (const value of ['3', '3.4', '5.2', '7.6'])
      fireEvent.change(slider, { target: { value } });
    expect(slider).toHaveValue('7.6');
    expect(onOffset).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(onOffset).toHaveBeenCalledExactlyOnceWith(7.6);
    fireEvent.change(slider, { target: { value: '9' } });
    fireEvent.pointerUp(slider);
    expect(onOffset).toHaveBeenLastCalledWith(9);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(9);
    // Nothing is left queued to land after the commit.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(onOffset).toHaveBeenCalledTimes(2);
  });

  it('commits on blur only if the changed slider has not been released', () => {
    const { onCommit } = setup();
    const slider = screen.getByRole('slider');
    fireEvent.blur(slider);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(slider, { target: { value: '7.6' } });
    fireEvent.blur(slider);
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(7.6);
  });

  it('commits a precise signed position without requesting exact geometry on every keystroke', () => {
    const { onOffset, onCommit } = setup();
    const input = screen.getByLabelText('Cut position');
    fireEvent.change(input, { target: { value: '-3.123456' } });
    expect(onOffset).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onOffset).toHaveBeenCalledWith(-3.123456);
    expect(onCommit).toHaveBeenCalledWith(-3.123456);
  });

  it('clamps a typed position to the model bounds', () => {
    const { onOffset, onCommit } = setup();
    const input = screen.getByLabelText('Cut position');
    fireEvent.change(input, { target: { value: '100' } });
    fireEvent.blur(input);
    expect(onOffset).toHaveBeenCalledWith(20);
    expect(onCommit).toHaveBeenCalledWith(20);
  });

  it('rejects an empty value and leaves an unchanged precise offset alone', () => {
    const { onOffset, onCommit } = setup();
    const input = screen.getByLabelText('Cut position');
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('-2.125');
    expect(onOffset).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('cuts at a typed 2,5, and keeps an entry it cannot read with the reason', () => {
    const { onOffset, onCommit } = setup();
    const input = screen.getByLabelText('Cut position');
    fireEvent.change(input, { target: { value: '2,5' } });
    fireEvent.blur(input);
    expect(onOffset).toHaveBeenCalledWith(2.5);
    expect(onCommit).toHaveBeenCalledWith(2.5);
    fireEvent.change(input, { target: { value: '1,234' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('1,234');
    expect(input).toHaveAccessibleDescription(/1\.234 or 1234/);
  });

  it('cancels a numeric edit on Escape and commits one on Enter', () => {
    const { onOffset, onCommit } = setup();
    const input = screen.getByLabelText('Cut position');
    input.focus();
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('-2.125');
    expect(onOffset).not.toHaveBeenCalled();
    input.focus();
    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOffset).toHaveBeenCalledWith(9);
    expect(onCommit).toHaveBeenCalledWith(9);
  });

  it('centers between the actual bounds and flips independently', () => {
    const { onOffset, onCommit, onFlip } = setup();
    fireEvent.click(screen.getByLabelText('Center cut'));
    expect(onOffset).toHaveBeenCalledWith(5);
    expect(onCommit).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByLabelText('Flip cut direction'));
    expect(onFlip).toHaveBeenCalledOnce();
  });

  it('always explains the preview and never exports one', () => {
    setup();
    expect(screen.getByText(/Rough cut from the screen mesh/)).toBeVisible();
    expect(screen.getByLabelText('Export the section as DXF')).toBeDisabled();
  });
});

describe('the DXF button says what the file holds (#2833)', () => {
  it('never promises exact curves R12 cannot hold, even for an exact cut', () => {
    // An exact cut can be an ellipse, which R12 holds only as a polyline:
    // the hint names what stays exact and what becomes straight segments.
    const exact = sectionOutlineFromReport({
      plane: { origin: [0, 0, 5], normal: [0, 0, 1] },
      regions: [
        {
          bodyId: 'body_a',
          area: 26.589,
          boundary: 'exact',
          loops: [{ kind: 'outer', points: [[0, 0, 5]] }],
          positions: new Float32Array([0, 0, 5]),
          indices: new Uint32Array([0])
        }
      ],
      refusals: []
    } as unknown as Parameters<typeof sectionOutlineFromReport>[0]);
    expect(exact.kind === 'exact' && exact.boundary).toBe('exact');
    render(
      <SectionToolbox
        section={{ plane: 'XY', offset: 5 }}
        range={{ min: 0, max: 10 }}
        outline={exact}
        active
        units="mm"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={vi.fn()}
        onFlip={vi.fn()}
        onExport={vi.fn()}
      />
    );
    const button = screen.getByLabelText('Export the section as DXF');
    expect(button).toBeEnabled();
    fireEvent.focus(button);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent(
      'Writes the section as DXF: lines, arcs and circles exact, other curves as straight segments'
    );
    expect(tooltip).not.toHaveTextContent(/exact section curves/);
    cleanup();
  });
});

describe('overlap inside the cut (M09 display-only slice)', () => {
  function overlapping(active = true) {
    render(
      <SectionToolbox
        section={{ plane: 'XY', offset: 5 }}
        range={{ min: 0, max: 10 }}
        outline={{ kind: 'clipping' }}
        overlap={[{ a: 'Plate', b: 'Pin', area: 12.5 }]}
        active={active}
        units="mm"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={vi.fn()}
        onExport={vi.fn()}
      />
    );
  }

  it('names the bodies and labels the highlight as display evidence', () => {
    overlapping();
    const note = screen.getByRole('note');
    // The whole sentence names the note; the panel shows one line and keeps
    // the pairs and the caveat under Details, closed.
    expect(note).toHaveAccessibleName(
      'Overlap in this cut: Plate and Pin (about 12.5 mm²). From the screen mesh, not an exact clash check.'
    );
    expect(note.querySelector('.rail-section-overlap-line')).toHaveTextContent(
      'Overlap in this cut · 1 pair · mesh estimate'
    );
    const details = note.querySelector('details');
    expect(details?.open).toBe(false);
    expect(details).toHaveTextContent('Plate and Pin · about 12.5 mm²');
    expect(details).toHaveTextContent(
      'From the screen mesh, not an exact clash check.'
    );
  });

  it('says nothing while the cut is off', () => {
    overlapping(false);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('lists at most three pairs', () => {
    expect(
      describeSectionOverlap(
        [1, 2, 3, 4, 5].map((n) => ({ a: `A${n}`, b: `B${n}`, area: n })),
        'in'
      )
    ).toBe(
      'Overlap in this cut: A1 and B1 (about 1 in²); A2 and B2 (about 2 in²); A3 and B3 (about 3 in²), and 2 more. From the screen mesh, not an exact clash check.'
    );
    expect(describeSectionOverlap([], 'mm')).toBeNull();
  });
});

describe('I03: a rescaled cut position', () => {
  it('shows twelve significant digits and keeps the stored offset on blur', () => {
    // 12.7 mm converted to inches.
    const offset = 12.7 * (1 / 25.4);
    expect(offset).not.toBe(0.5);
    expect(formatSectionOffset(offset)).toBe('0.5');
    expect(formatSectionOffset(12.7)).toBe('12.7');
    expect(formatSectionOffset(-2.125)).toBe('-2.125');
    const onOffset = vi.fn();
    const onCommit = vi.fn();
    render(
      <SectionToolbox
        section={{ plane: 'XZ', offset }}
        range={{ min: 0, max: 40 / 25.4 }}
        outline={{ kind: 'clipping' }}
        units="inch"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={onOffset}
        onCommit={onCommit}
        onExport={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Cut position');
    expect(field).toHaveValue('0.5');
    expect(
      screen
        .getByLabelText('Section plane offset')
        .getAttribute('aria-valuetext')
    ).toBe('0.5 inch');
    // Focused and left as shown: the cut stays exactly where it was.
    fireEvent.focus(field);
    fireEvent.blur(field);
    expect(onOffset).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    // A typed 0.5 is a change, and lands exactly.
    fireEvent.change(field, { target: { value: '0.25' } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledWith(0.25);
  });
});

describe('I03: an edit typed back to the shown value', () => {
  it('is committed, exactly', () => {
    const onCommit = vi.fn();
    render(
      <SectionToolbox
        section={{ plane: 'XZ', offset: 12.7 * (1 / 25.4) }}
        range={{ min: 0, max: 2 }}
        outline={{ kind: 'clipping' }}
        units="inch"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={onCommit}
        onExport={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Cut position');
    fireEvent.change(field, { target: { value: '0.6' } });
    fireEvent.change(field, { target: { value: '0.5' } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledWith(0.5);
  });
});

describe('#2351: the same position typed again after the bodies changed', () => {
  const exactCut = {
    kind: 'exact',
    regions: [],
    area: 12,
    boundary: 'exact',
    missed: 0,
    unsectioned: 0
  } as SectionOutlineState;

  // Stands in for the workspace: a commit asks for the exact section of
  // what is on screen, which lands as an exact cut.
  function Workspace({
    initial,
    onCommit
  }: {
    initial: SectionOutlineState;
    onCommit: (offset?: number) => void;
  }) {
    const [outline, setOutline] = useState(initial);
    return (
      <>
        <button type="button" onClick={() => setOutline({ kind: 'clipping' })}>
          Isolate a body
        </button>
        <SectionToolbox
          section={{ plane: 'XZ', offset: -6.75 }}
          range={{ min: -20, max: 20 }}
          outline={outline}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={vi.fn()}
          onCommit={(offset) => {
            onCommit(offset);
            setOutline({ kind: 'computing' });
            setOutline(exactCut);
          }}
          onExport={vi.fn()}
        />
      </>
    );
  }

  function typeAndEnter(value: string) {
    const field = screen.getByLabelText('Cut position');
    field.focus();
    // Replacing the text passes through what is typed on the way: the
    // field's value changes before it reads the same number again.
    fireEvent.change(field, { target: { value: '-6' } });
    fireEvent.change(field, { target: { value } });
    fireEvent.keyDown(field, { key: 'Enter' });
  }

  it('cuts exactly again on Enter and turns DXF back on', () => {
    const onCommit = vi.fn();
    render(<Workspace initial={exactCut} onCommit={onCommit} />);
    const dxf = () => screen.getByLabelText('Export the section as DXF');
    expect(dxf()).toBeEnabled();
    // Isolating a body in Objects drops the exact cut to the preview.
    fireEvent.click(screen.getByText('Isolate a body'));
    expect(dxf()).toBeDisabled();
    typeAndEnter('-6.75');
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(-6.75);
    expect(dxf()).toBeEnabled();
    cleanup();
  });

  it('cuts again on Enter when what is typed never changes the field', () => {
    // A "5" typed over a selected "5", or a paste of the shown text, leaves
    // the value as it was: React reports no change, so no edit is seen.
    const onCommit = vi.fn();
    render(<Workspace initial={exactCut} onCommit={onCommit} />);
    fireEvent.click(screen.getByText('Isolate a body'));
    const field = screen.getByLabelText('Cut position');
    // Focused and left without Enter: nothing was confirmed.
    field.focus();
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
    field.focus();
    fireEvent.change(field, { target: { value: '-6.75' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    // The cut where it is, exactly as stored: no offset read off the text.
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(screen.getByLabelText('Export the section as DXF')).toBeEnabled();
    // With the exact cut back, Enter asks for nothing more.
    field.focus();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledOnce();
    cleanup();
  });

  it('asks again after a refusal, but not over a cut standing or on its way', () => {
    const onCommit = vi.fn();
    const toolbox = (outline: SectionOutlineState) => (
      <SectionToolbox
        section={{ plane: 'XZ', offset: -6.75 }}
        range={{ min: -20, max: 20 }}
        outline={outline}
        units="mm"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={onCommit}
        onExport={vi.fn()}
      />
    );
    const view = render(toolbox(exactCut));
    typeAndEnter('-6.75');
    view.rerender(toolbox({ kind: 'computing' }));
    typeAndEnter('-6.75');
    expect(onCommit).not.toHaveBeenCalled();
    view.rerender(toolbox({ kind: 'refused', detail: 'The kernel refused.' }));
    typeAndEnter('-6.75');
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(-6.75);
    // An emptied field is no position: nothing is asked for.
    view.rerender(toolbox({ kind: 'clipping' }));
    typeAndEnter('');
    expect(onCommit).toHaveBeenCalledOnce();
    cleanup();
  });
});

describe('inline in the compact sheet (U12 slice 7)', () => {
  function panel(inline: boolean) {
    const { container, unmount } = render(
      <div className="viewer-area">
        <SectionToolbox
          inline={inline}
          section={{ plane: 'XZ', offset: 5 }}
          range={{ min: 0, max: 10 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={vi.fn()}
          onCommit={vi.fn()}
          onExport={vi.fn()}
        />
      </div>
    );
    const element = container.querySelector<HTMLElement>(
      '.rail-section-panel'
    )!;
    return { element, unmount };
  }

  it('stays in its container’s flow, not placed as a rail flyout', () => {
    const inline = panel(true);
    expect(inline.element).toHaveClass('is-inline');
    expect(inline.element).not.toHaveAttribute('data-rail-flyout');
    expect(inline.element.style.translate).toBe('');
    inline.unmount();
    // Beside its rail button it is a flyout, as before.
    const floating = panel(false);
    expect(floating.element).toHaveAttribute('data-rail-flyout', '');
    expect(floating.element).not.toHaveClass('is-inline');
  });
});

describe('placement beside the rail', () => {
  it('places itself again from the layout it has when only its content resizes', async () => {
    const observers: { callback: ResizeObserverCallback }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(readonly callback: ResizeObserverCallback) {
          observers.push(this);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const { container, unmount } = render(
      <div className="viewer-area">
        <SectionToolbox
          section={{ plane: 'XZ', offset: 5 }}
          range={{ min: 0, max: 10 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={vi.fn()}
          onCommit={vi.fn()}
          onExport={vi.fn()}
        />
      </div>
    );
    const stage = container.querySelector<HTMLElement>('.viewer-area')!;
    const panel = container.querySelector<HTMLElement>('.rail-section-panel')!;
    // Layout puts the controls at (500, 600), height `natural`; the painted
    // box moves with their own translate, as a browser's does.
    let natural = 200;
    const shift = () =>
      (panel.style.translate || '0px 0px')
        .split(' ')
        .map((part) => Number.parseFloat(part));
    panel.getBoundingClientRect = () => {
      const [x = 0, y = 0] = shift();
      return new DOMRect(500 + x, 600 + y, 300, natural);
    };
    const resize = (target: Element) =>
      act(() =>
        observers[0]!.callback(
          [{ target } as ResizeObserverEntry],
          observers[0] as unknown as ResizeObserver
        )
      );
    try {
      // Mounted before the box was stubbed: place again against it.
      resize(stage);
      await act(() => new Promise((done) => requestAnimationFrame(done)));
      const bottom = window.innerHeight;
      // Clear of the footer: the bottom edge 48 px above the window's.
      expect(shift()).toEqual([0, bottom - 48 - 200 - 600]);
      const probes = vi.spyOn(stage, 'appendChild');
      const writes: MutationRecord[] = [];
      const watch = new MutationObserver((records) => writes.push(...records));
      watch.observe(panel, { attributes: true, attributeFilter: ['style'] });
      // A note under the slider comes and goes mid-drag: the controls'
      // own size changes, nothing they are placed against does. No probe
      // in the stage, and no style written back and forth to measure.
      resize(panel);
      await Promise.resolve();
      expect(probes).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(shift()).toEqual([0, bottom - 48 - 200 - 600]);
      natural = 260;
      resize(panel);
      await Promise.resolve();
      expect(probes).not.toHaveBeenCalled();
      expect(writes).toHaveLength(1);
      expect(shift()).toEqual([0, bottom - 48 - 260 - 600]);
      // The stage itself moving reads its clearance again.
      resize(stage);
      expect(probes).toHaveBeenCalled();
      watch.disconnect();
    } finally {
      unmount();
      vi.unstubAllGlobals();
    }
  });
});

describe('the state label during a quick exact section', () => {
  function toolbox(outline: SectionOutlineState) {
    return (
      <SectionToolbox
        section={{ plane: 'XZ', offset: 6.5 }}
        range={{ min: -12, max: 25 }}
        outline={outline}
        units="m"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={vi.fn()}
        onExport={vi.fn()}
      />
    );
  }

  it('keeps the previous label and sentence unless computing outlasts the delay', () => {
    vi.useFakeTimers();
    try {
      const view = render(toolbox({ kind: 'clipping' }));
      const label = () =>
        document.querySelector('.rail-section-state-kind')?.textContent;
      const detail = () =>
        document.querySelector('.rail-section-state-detail')?.textContent;
      expect(label()).toBe('Preview');
      const before = detail();

      // A section that comes back within a frame never flashes "Computing…".
      view.rerender(toolbox({ kind: 'computing' }));
      expect(label()).toBe('Preview');
      expect(detail()).toBe(before);
      act(() => {
        vi.advanceTimersByTime(SECTION_COMPUTING_LABEL_DELAY_MS - 50);
      });
      expect(label()).toBe('Preview');
      view.rerender(toolbox({ kind: 'refused', detail: 'No exact cut.' }));
      expect(label()).toBe('Preview');
      expect(detail()).toBe('No exact cut.');

      // A slow one says so once the delay has passed.
      view.rerender(toolbox({ kind: 'computing' }));
      act(() => {
        vi.advanceTimersByTime(SECTION_COMPUTING_LABEL_DELAY_MS);
      });
      expect(label()).toBe('Computing…');
      expect(detail()).toBe('Sectioning the exact geometry…');
      view.unmount();

      // Opened again while a section is already under way: the same wait.
      render(toolbox({ kind: 'computing' }));
      expect(label()).toBe('Preview');
      expect(detail()).toMatch(/Rough cut from the screen mesh/);
      act(() => {
        vi.advanceTimersByTime(SECTION_COMPUTING_LABEL_DELAY_MS);
      });
      expect(label()).toBe('Computing…');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads "Checking…" over a drawn cut whose curves are not checked yet, never "Exact"', () => {
    vi.useFakeTimers();
    try {
      const cut = (boundary: 'exact' | 'approximate' | 'checking') =>
        ({
          kind: 'exact',
          regions: [],
          area: 12,
          boundary,
          missed: 0,
          unsectioned: 0
        }) as SectionOutlineState;
      const label = () =>
        document.querySelector('.rail-section-state-kind')?.textContent;
      // The previous cut was exact; the new one is drawn and still checking.
      const view = render(toolbox(cut('exact')));
      expect(label()).toBe('Exact');
      view.rerender(toolbox({ kind: 'computing' }));
      view.rerender(toolbox(cut('checking')));
      // At once, not after the computing delay: "Exact" here would be the
      // old cut's verdict over the new one.
      expect(label()).toBe('Checking…');
      act(() => {
        vi.advanceTimersByTime(SECTION_COMPUTING_LABEL_DELAY_MS * 2);
      });
      expect(label()).toBe('Checking…');
      view.rerender(toolbox(cut('exact')));
      expect(label()).toBe('Exact');
      view.rerender(toolbox(cut('checking')));
      view.rerender(toolbox(cut('approximate')));
      expect(label()).toBe('Approximate');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a cut on a picked face', () => {
  const onFace: SectionViewSettings = {
    plane: 'XY',
    source: {
      kind: 'reference',
      ref: {
        type: 'frame',
        frame: {
          origin: { x: 10, y: 10, z: 10 },
          xAxis: { x: 1, y: 0, z: 0 },
          yAxis: { x: 0, y: 1, z: 0 },
          zAxis: { x: 0, y: 0, z: 1 }
        }
      },
      label: 'Face 12 · Body 1'
    },
    basis: { origin: [10, 10, 10], normal: [0, 0, 1] },
    offset: -0.05
  };

  function panel(
    section: SectionViewSettings,
    extra: Partial<ComponentProps<typeof SectionToolbox>> = {}
  ) {
    const onPlane = vi.fn();
    const onPick = vi.fn();
    const onSwitch = vi.fn();
    const view = render(
      <SectionToolbox
        section={section}
        range={{ min: -10, max: 0 }}
        outline={{ kind: 'clipping' }}
        units="mm"
        onSwitch={onSwitch}
        onPlane={onPlane}
        onOffset={vi.fn()}
        onCommit={vi.fn()}
        onExport={vi.fn()}
        onPick={onPick}
        {...extra}
      />
    );
    return { onPlane, onPick, onSwitch, ...view };
  }

  it('offers Pick after the planes, pressed while armed', () => {
    const { onPick, rerender } = panel({ plane: 'XZ', offset: 0 });
    const planes = screen.getByRole('group', { name: 'Section plane' });
    const pick = screen.getByRole('button', {
      name: 'Pick a face or plane to cut on'
    });
    expect(pick.textContent).toBe('Pick');
    // After Right, outside the plane choice.
    expect(planes.contains(pick)).toBe(false);
    expect(
      planes.compareDocumentPosition(pick) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(pick.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pick);
    expect(onPick).toHaveBeenCalledOnce();

    rerender(
      <SectionToolbox
        section={{ plane: 'XZ', offset: 0 }}
        range={{ min: -10, max: 0 }}
        outline={{ kind: 'clipping' }}
        units="mm"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={vi.fn()}
        onExport={vi.fn()}
        onPick={onPick}
        picking
      />
    );
    expect(
      screen
        .getByRole('button', { name: 'Pick a face or plane to cut on' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      screen.getByText('Click a face or a plane · Esc cancels')
    ).toBeTruthy();
  });

  it('offers no Pick without a handler', () => {
    setup();
    expect(
      screen.queryByRole('button', { name: 'Pick a face or plane to cut on' })
    ).toBeNull();
  });

  it('names the face it cuts on and presses no axis', () => {
    panel(onFace);
    expect(screen.getByText('Face 12 · Body 1')).toBeTruthy();
    for (const name of [
      'Top (XY plane)',
      'Front (XZ plane)',
      'Right (YZ plane)'
    ]) {
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-pressed')
      ).toBe('false');
    }
  });

  it('shows an axis cut pressed, with no face row', () => {
    panel({ plane: 'XY', offset: 3 });
    expect(
      screen
        .getByRole('button', { name: 'Top (XY plane)' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    expect(screen.queryByText('Cut on')).toBeNull();
  });

  it('replaces the face with any axis, the nearest one too', () => {
    const { onPlane, onSwitch } = panel(onFace);
    // XY is the axis stored beside the face: before, it was shown pressed
    // and clicking it did nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Top (XY plane)' }));
    expect(onPlane).toHaveBeenLastCalledWith('XY');
    fireEvent.click(screen.getByRole('button', { name: 'Right (YZ plane)' }));
    expect(onPlane).toHaveBeenLastCalledWith('YZ');
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('says a lost face keeps its cut, and Re-pick arms Pick', () => {
    const note = 'Face 12 · Body 1 is gone · the cut stays where it was.';
    const { onPick, rerender } = panel(onFace, { sourceLost: note });
    // In the state line's place, which the state's status describes.
    const line = screen.getByText(note);
    expect(line.id).toBe(
      screen.getByRole('status').getAttribute('aria-describedby')
    );
    expect(screen.getByText('Face 12 · Body 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Re-pick' }));
    expect(onPick).toHaveBeenCalledOnce();

    // Armed, Pick itself is pressed and Re-pick steps aside.
    const props = {
      section: onFace,
      range: { min: -10, max: 0 },
      outline: { kind: 'clipping' } as const,
      units: 'mm',
      onSwitch: vi.fn(),
      onPlane: vi.fn(),
      onOffset: vi.fn(),
      onCommit: vi.fn(),
      onExport: vi.fn(),
      onPick,
      sourceLost: note
    };
    rerender(<SectionToolbox {...props} picking />);
    expect(screen.queryByRole('button', { name: 'Re-pick' })).toBeNull();
    expect(screen.getByText(note)).toBeTruthy();

    // Resolved again: the state's own line is back.
    rerender(<SectionToolbox {...props} sourceLost={null} />);
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Re-pick' })).toBeNull();
  });

  it('runs the slider out to a cut its lost source left outside the model', () => {
    // The face was 10 over what is left, and the cut stays a step under it.
    const kept = { ...onFace, offset: 9.9 };
    panel(kept, {
      sourceLost: 'Face 12 · Body 1 is gone · the cut stays where it was.'
    });
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    expect(slider.getAttribute('min')).toBe('-10');
    expect(slider.getAttribute('max')).toBe('9.9');
    expect(slider.style.getPropertyValue('--section-fill')).toBe('100%');
    expect(
      Array.from(
        document.querySelectorAll('.rail-section-ends span'),
        (end) => end.textContent
      )
    ).toEqual(['-10', '9.9']);
    // Centre is the model's, not the run-out span's.
    const onOffset = vi.fn();
    cleanup();
    panel(kept, {
      sourceLost: 'Face 12 · Body 1 is gone · the cut stays where it was.',
      onOffset
    });
    fireEvent.click(screen.getByRole('button', { name: 'Center cut' }));
    expect(onOffset).toHaveBeenCalledWith(-5);
  });

  it('holds the run-out span still through a drag back into the model', async () => {
    // The model is 5 deep, 30 under the face its kept cut was on. The drag's
    // first move became the span's new end, the thumb stood pinned there,
    // and the next small move jumped the cut another tenth of the model.
    const onCommit = vi.fn();
    const moves: number[] = [];
    function Live() {
      const [offset, setOffset] = useState(-0.2);
      return (
        <SectionToolbox
          section={{ ...onFace, offset }}
          range={{ min: -35, max: -30 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={(next) => {
            moves.push(next);
            setOffset(next);
          }}
          onCommit={onCommit}
          onExport={vi.fn()}
          onPick={vi.fn()}
          sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
        />
      );
    }
    render(<Live />);
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    expect(slider.getAttribute('max')).toBe('-0.2');
    fireEvent.pointerDown(slider);
    // Nine tenths of the way along -35 … -0.2, on the model's grid.
    fireEvent.change(slider, { target: { value: '-3.68' } });
    await act(() => new Promise((done) => requestAnimationFrame(done)));
    expect(moves).toEqual([-3.675]);
    expect(slider.getAttribute('max')).toBe('-0.2');
    expect(slider.style.getPropertyValue('--section-fill')).not.toBe('100%');
    // A little further lands where the hand is.
    fireEvent.change(slider, { target: { value: '-3.5' } });
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(-3.5);
    // Let go, the span runs out to the cut as it now stands.
    expect(slider.getAttribute('max')).toBe('-3.5');
  });

  it('holds the run-out span through a key pressed mid-drag', async () => {
    // A key released while the hand still holds the thumb commits its step,
    // but the drag goes on: its span stays put until the pointer lets go.
    const onCommit = vi.fn();
    const moves: number[] = [];
    function Live() {
      const [offset, setOffset] = useState(-0.2);
      return (
        <SectionToolbox
          section={{ ...onFace, offset }}
          range={{ min: -35, max: -30 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={(next) => {
            moves.push(next);
            setOffset(next);
          }}
          onCommit={onCommit}
          onExport={vi.fn()}
          onPick={vi.fn()}
          sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
        />
      );
    }
    render(<Live />);
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '-3.68' } });
    await act(() => new Promise((done) => requestAnimationFrame(done)));
    expect(moves).toEqual([-3.675]);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(onCommit).toHaveBeenLastCalledWith(-3.7);
    // Still held: the span the drag began with.
    expect(slider.getAttribute('max')).toBe('-0.2');
    fireEvent.change(slider, { target: { value: '-3.5' } });
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenLastCalledWith(-3.5);
    expect(slider.getAttribute('max')).toBe('-3.5');
  });

  it('holds the run-out span through another pointer let go mid-drag', () => {
    function Live() {
      const [offset, setOffset] = useState(-0.2);
      return (
        <SectionToolbox
          section={{ ...onFace, offset }}
          range={{ min: -35, max: -30 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={setOffset}
          onCommit={vi.fn()}
          onExport={vi.fn()}
          onPick={vi.fn()}
          sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
        />
      );
    }
    render(<Live />);
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    // The mouse holds the thumb; a finger taps the slider and lifts.
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    fireEvent.pointerDown(slider, { pointerId: 2 });
    fireEvent.pointerUp(slider, { pointerId: 2 });
    expect(slider.getAttribute('max')).toBe('-0.2');
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(slider.getAttribute('max')).toBe('-0.225');
  });

  it('commits a release off the slider through the latest commit', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const view = (onCommit: (offset: number) => void) => (
      <SectionToolbox
        section={{ ...onFace, offset: -0.2 }}
        range={{ min: -35, max: -30 }}
        outline={{ kind: 'clipping' }}
        units="mm"
        onSwitch={vi.fn()}
        onPlane={vi.fn()}
        onOffset={vi.fn()}
        onCommit={onCommit}
        onExport={vi.fn()}
        onPick={vi.fn()}
        sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
      />
    );
    const { rerender } = render(view(first));
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: '-3.68' } });
    // A rebuild lands mid-drag and hands the panel a new commit.
    rerender(view(latest));
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith(-3.675);
  });

  it('lets go of a held span on a release off the slider, not on a middle press', () => {
    function Live() {
      const [offset, setOffset] = useState(-0.2);
      return (
        <SectionToolbox
          section={{ ...onFace, offset }}
          range={{ min: -35, max: -30 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={setOffset}
          onCommit={vi.fn()}
          onExport={vi.fn()}
          onPick={vi.fn()}
          sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
        />
      );
    }
    render(<Live />);
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    // A middle press holds nothing: a key's release lets the span go.
    fireEvent.pointerDown(slider, { pointerId: 1, button: 1 });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.225');
    // A drag let go over the page, off the slider, ends there too.
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.225');
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    });
    expect(slider.getAttribute('max')).toBe('-0.25');
    // And a later finger's drag lets go of its own span.
    fireEvent.pointerDown(slider, { pointerId: 7 });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.25');
    fireEvent.pointerUp(slider, { pointerId: 7 });
    expect(slider.getAttribute('max')).toBe('-0.275');
  });

  it('lets go of a held span on blur and on a canceled pointer', () => {
    function Live() {
      const [offset, setOffset] = useState(-0.2);
      return (
        <SectionToolbox
          section={{ ...onFace, offset }}
          range={{ min: -35, max: -30 }}
          outline={{ kind: 'clipping' }}
          units="mm"
          onSwitch={vi.fn()}
          onPlane={vi.fn()}
          onOffset={setOffset}
          onCommit={vi.fn()}
          onExport={vi.fn()}
          onPick={vi.fn()}
          sourceLost="Face 12 · Body 1 is gone · the cut stays where it was."
        />
      );
    }
    render(<Live />);
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    fireEvent.pointerDown(slider);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.pointerCancel(slider);
    expect(slider.getAttribute('max')).toBe('-0.225');
    // A canceled pointer no longer holds it: a key's release lets go.
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.225');
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.25');
    fireEvent.pointerDown(slider);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('max')).toBe('-0.25');
    fireEvent.blur(slider);
    expect(slider.getAttribute('max')).toBe('-0.275');
  });

  it('keeps the model’s span for a cut whose source resolves', () => {
    panel({ ...onFace, offset: 9.9 });
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    expect(slider.getAttribute('min')).toBe('-10');
    expect(slider.getAttribute('max')).toBe('0');
  });

  it('shows no lost note while the cut is off', () => {
    panel(onFace, {
      sourceLost: 'Face 12 · Body 1 is gone · the cut stays where it was.',
      active: false
    });
    expect(
      screen.getByText('The cut is off. Switch it on or pick a plane.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Re-pick' })).toBeNull();
  });
});
