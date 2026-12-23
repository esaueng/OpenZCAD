import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolNamesMode } from '../../lib/inspectPalette';
import {
  TOOL_NAME_HOLD_MS,
  TOOL_NAME_HOVER_MS,
  TOOL_NAME_TAP_MS,
  ToolNames,
  toolNamePosition
} from './ToolNames';

beforeEach(() => {
  vi.useFakeTimers();
  // A laid-out control: happy-dom draws none.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
    {}
  ] as unknown as DOMRectList);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Chrome({
  mode = 'on-demand',
  onMeasure = vi.fn()
}: {
  mode?: ToolNamesMode;
  onMeasure?: () => void;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setRoot} className="compact-chrome">
      <div data-tool-names="left">
        <button
          type="button"
          aria-label="Measure"
          data-tool-name="Measure"
          onClick={onMeasure}
        >
          M
        </button>
        <button type="button" aria-label="Section" data-tool-name="Section">
          S
        </button>
      </div>
      {/* Not in a named container: never named. */}
      <button type="button" aria-label="Undo" data-tool-name="Undo">
        U
      </button>
      <ToolNames root={root} mode={mode} />
    </div>
  );
}

const names = () =>
  [...document.querySelectorAll('.tool-name')].map((name) => name.textContent);

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('tool names', () => {
  it('names a control a pointer rests on, after a moment', () => {
    render(<Chrome />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    fireEvent.pointerOver(measure, { pointerType: 'pen' });
    advance(TOOL_NAME_HOVER_MS - 10);
    expect(names()).toEqual([]);
    advance(20);
    expect(names()).toEqual(['Measure']);
    // Outside its button, never a box: aria-hidden text beside it.
    expect(document.querySelector('.tool-names-layer')).toHaveAttribute(
      'aria-hidden',
      'true'
    );
    fireEvent.pointerOut(measure, { pointerType: 'pen' });
    expect(names()).toEqual([]);
  });

  it('runs a tapped control at once, and names it for a moment', () => {
    const onMeasure = vi.fn();
    render(<Chrome onMeasure={onMeasure} />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    fireEvent.pointerDown(measure, { pointerType: 'touch', clientX: 5 });
    fireEvent.pointerUp(measure, { pointerType: 'touch', clientX: 5 });
    fireEvent.click(measure, { detail: 1 });
    expect(onMeasure).toHaveBeenCalledOnce();
    advance(16);
    expect(names()).toEqual(['Measure']);
    advance(TOOL_NAME_TAP_MS);
    expect(names()).toEqual([]);
  });

  it('names a held control without running it', () => {
    const onMeasure = vi.fn();
    render(<Chrome onMeasure={onMeasure} />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    fireEvent.pointerDown(measure, { pointerType: 'touch', clientX: 5 });
    advance(TOOL_NAME_HOLD_MS);
    expect(names()).toEqual(['Measure']);
    fireEvent.pointerUp(measure, { pointerType: 'touch', clientX: 5 });
    fireEvent.click(measure, { detail: 1 });
    expect(onMeasure).not.toHaveBeenCalled();
    // The name stays a moment after the finger lifts.
    advance(TOOL_NAME_TAP_MS - 50);
    expect(names()).toEqual(['Measure']);
    advance(100);
    expect(names()).toEqual([]);
    // The next tap runs it again.
    fireEvent.pointerDown(measure, { pointerType: 'touch', clientX: 5 });
    fireEvent.pointerUp(measure, { pointerType: 'touch', clientX: 5 });
    fireEvent.click(measure, { detail: 1 });
    expect(onMeasure).toHaveBeenCalledOnce();
  });

  it('accepts the next tap when the platform swallowed a held click', () => {
    const onMeasure = vi.fn();
    render(<Chrome onMeasure={onMeasure} />);
    const button = screen.getByRole('button', { name: 'Measure' });
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    advance(TOOL_NAME_HOLD_MS);
    fireEvent.pointerUp(button);
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    fireEvent.pointerUp(button);
    fireEvent.click(button, { detail: 1 });
    expect(onMeasure).toHaveBeenCalledOnce();
  });

  it('lets a finger that slides off a row scroll it, not hold a button', () => {
    render(<Chrome />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    fireEvent.pointerDown(measure, {
      pointerType: 'touch',
      clientX: 5,
      clientY: 5
    });
    fireEvent.pointerMove(measure, {
      pointerType: 'touch',
      clientX: 40,
      clientY: 5
    });
    advance(TOOL_NAME_HOLD_MS);
    expect(names()).toEqual([]);
  });

  it('keeps every name shown with Always show, and none outside a named group', () => {
    render(<Chrome mode="always" />);
    advance(16);
    expect(names()).toEqual(['Measure', 'Section']);
    expect(document.querySelectorAll('.tool-name.is-always')).toHaveLength(2);
  });
});

describe('where a name stands', () => {
  function control(side: string) {
    const group = document.createElement('div');
    group.setAttribute('data-tool-names', side);
    const button = document.createElement('button');
    group.append(button);
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({
      left: 300,
      top: 400,
      right: 352,
      bottom: 600
    } as DOMRect);
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      left: 304,
      top: 450,
      right: 348,
      bottom: 494,
      width: 44,
      height: 44
    } as DOMRect);
    return button;
  }
  const viewport = { width: 390, height: 844 };
  const size = { width: 60, height: 18 };

  it('stands outside the palette, level with its control', () => {
    expect(toolNamePosition(control('left'), size, viewport)).toEqual({
      side: 'left',
      left: 300 - 6 - 60,
      top: 463
    });
    expect(toolNamePosition(control('above'), size, viewport)).toEqual({
      side: 'above',
      left: 296,
      top: 400 - 6 - 18
    });
  });

  it('keeps names outside a palette dragged to the right edge', () => {
    const button = control('right');
    button.parentElement!.classList.add('inspect-palette');
    expect(toolNamePosition(button, size, viewport)).toEqual({
      side: 'left',
      left: 234,
      top: 463
    });
  });

  it('stays inside the window', () => {
    expect(toolNamePosition(control('right'), size, viewport).left).toBe(
      390 - 60 - 4
    );
  });
});
