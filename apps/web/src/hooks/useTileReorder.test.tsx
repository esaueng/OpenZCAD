import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TOUCH_HOLD_MS,
  useTileReorder,
  type TileDropTarget
} from './useTileReorder';

/*
 * The library's drag, driven by its pointer events. Tiles stand in one row,
 * 100px each at y 200–300 (happy-dom lays nothing out, so their boxes and
 * the hit test are drawn here from the order on screen). A tile's middle
 * half, held, makes a folder; its outer quarters place the dragged tile
 * beside it, as StartScreen's dropInto does.
 */
const TILE = 100;
const TOP = 200;
const MERGE_HOLD_MS = 450;
const ROW_Y = TOP + TILE / 2;

interface Calls {
  commits: string[][];
  dropped: [string, string][];
  dragged: string[];
}

function Shelf({
  calls,
  mergeAnywhere = false,
  enabled = true
}: {
  calls: Calls;
  /** False as the library's search or a busy shelf makes it. */
  enabled?: boolean;
  /**
   * The whole tile makes a folder, as a List row does for a finger already
   * over its middle: a drift across the edge lands in the next row's zone.
   */
  mergeAnywhere?: boolean;
}) {
  const [ids, setIds] = useState(['a', 'b', 'c']);
  const tileRefs = useRef(new Map<string, HTMLElement>());
  const reorder = useTileReorder({
    ids,
    enabled,
    tileRefs,
    groupOf: () => 'parts',
    dropInto: (dragged, hit, pointer): TileDropTarget | null => {
      const tile = hit.closest<HTMLElement>('[data-tile-id]');
      const target = tile?.dataset.tileId;
      if (!tile || !target || target === dragged) return null;
      const box = tile.getBoundingClientRect();
      const fx = (pointer.x - box.left) / box.width;
      return mergeAnywhere || (fx > 0.25 && fx < 0.75)
        ? { target: `merge:${target}`, delay: MERGE_HOLD_MS }
        : null;
    },
    onDropInto: (dragged, target) => {
      calls.dropped.push([dragged, target]);
    },
    onCommit: (next) => {
      calls.commits.push(next);
      setIds(next);
    },
    onTouchDrag: (id) => calls.dragged.push(id)
  });
  const shown = reorder.order ?? ids;
  return (
    <div data-tile-group="parts">
      {shown.map((id) => (
        <div
          key={id}
          data-tile-id={id}
          ref={(element) => {
            if (element) tileRefs.current.set(id, element);
            else tileRefs.current.delete(id);
          }}
          className={[
            'tile',
            reorder.draggingId === id ? 'is-dragging' : '',
            reorder.dropTarget?.target === `merge:${id}`
              ? reorder.dropTarget.armed
                ? 'is-drop-target'
                : 'is-drop-pending'
              : ''
          ]
            .filter(Boolean)
            .join(' ')}
          onPointerDown={(event) => reorder.onPointerDown(id, event)}
        >
          <button type="button" data-tile-drag="">
            {id}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Where a tile is drawn: its slot in the row, by its place in the DOM. */
function slotOf(tile: HTMLElement): number {
  return [...tile.parentElement!.children].indexOf(tile);
}

function tile(id: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-tile-id="${id}"]`)!;
}

function shownOrder(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-tile-id]')].map(
    (element) => element.dataset.tileId!
  );
}

let calls: Calls;
let originalRect: typeof Element.prototype.getBoundingClientRect;
let originalHit: typeof document.elementFromPoint;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  calls = { commits: [], dropped: [], dragged: [] };
  originalRect = Element.prototype.getBoundingClientRect;
  originalHit = document.elementFromPoint;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this instanceof HTMLElement && this.dataset.tileId) {
      const left = slotOf(this) * TILE;
      return DOMRect.fromRect({ x: left, y: TOP, width: TILE, height: TILE });
    }
    return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
  };
  // The dragged tile lets the pointer through, as `pointer-events: none`
  // does: the hit is the slot beneath it.
  document.elementFromPoint = (x: number, y: number) => {
    if (y < TOP || y >= TOP + TILE) return null;
    const under = [
      ...document.querySelectorAll<HTMLElement>('[data-tile-id]')
    ].find(
      (element) =>
        !element.classList.contains('is-dragging') &&
        Math.floor(x / TILE) === slotOf(element)
    );
    return under?.querySelector('button') ?? null;
  };
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
  document.elementFromPoint = originalHit;
  vi.useRealTimers();
  document.documentElement.className = '';
});

function finger(pointerId: number, x: number, y = ROW_Y) {
  return {
    pointerId,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y
  };
}

/** A finger that comes down while another is down: never the primary one. */
function second(pointerId: number, x: number, y = ROW_Y) {
  return { ...finger(pointerId, x, y), isPrimary: false };
}

function press(id: string, init: ReturnType<typeof finger>) {
  fireEvent.pointerDown(tile(id).querySelector('button')!, init);
}

function moveTo(init: ReturnType<typeof finger>) {
  act(() => {
    window.dispatchEvent(new PointerEvent('pointermove', init));
  });
}

function lift(init: ReturnType<typeof finger>) {
  act(() => {
    window.dispatchEvent(new PointerEvent('pointerup', init));
  });
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** A finger's move over a tile: whether it would still scroll the page. */
function scrolls(id: string): boolean {
  const move = new Event('touchmove', { bubbles: true, cancelable: true });
  tile(id).dispatchEvent(move);
  return !move.defaultPrevented;
}

describe('useTileReorder by touch', () => {
  it('lifts a tile held still, then drags it into a new place', () => {
    render(<Shelf calls={calls} />);
    press('a', finger(1, 50));
    wait(TOUCH_HOLD_MS - 1);
    expect(tile('a')).not.toHaveClass('is-dragging');
    wait(1);
    // Lifted under the finger before it moves, and the page held still.
    expect(tile('a')).toHaveClass('is-dragging');
    expect(document.documentElement).toHaveClass('is-tile-lifted');
    expect(scrolls('a')).toBe(false);

    // Over the far side of c: the others reflow live, nothing saved yet.
    moveTo(finger(1, 290));
    expect(shownOrder()).toEqual(['b', 'c', 'a']);
    expect(calls.dragged).toEqual(['a']);
    expect(calls.commits).toEqual([]);

    lift(finger(1, 290));
    expect(calls.commits).toEqual([['b', 'c', 'a']]);
    expect(tile('a')).not.toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    // The page scrolls again once the tile is down.
    expect(scrolls('a')).toBe(true);
  });

  it('holds the page still though the node the finger touched has left it', () => {
    // A preview that loads under the finger replaces the placeholder it
    // touched; the finger's moves still go to that placeholder, off the
    // page, where neither the tile nor the window hears them.
    render(<Shelf calls={calls} />);
    const placeholder = document.createElement('span');
    tile('a').querySelector('button')!.append(placeholder);
    fireEvent.pointerDown(placeholder, finger(8, 50));
    placeholder.remove();
    wait(TOUCH_HOLD_MS);
    expect(tile('a')).toHaveClass('is-dragging');
    const move = new Event('touchmove', { bubbles: true, cancelable: true });
    placeholder.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    lift(finger(8, 50));
  });

  it('leaves a touch that moves before its hold to the scroll', () => {
    render(<Shelf calls={calls} />);
    press('a', finger(2, 50));
    wait(100);
    moveTo(finger(2, 50, ROW_Y + 30));
    expect(scrolls('a')).toBe(true);
    wait(TOUCH_HOLD_MS);
    expect(tile('a')).not.toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    moveTo(finger(2, 290, ROW_Y + 30));
    lift(finger(2, 290, ROW_Y + 30));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(calls.commits).toEqual([]);

    // The scroll let go of the press: the next one held still lifts.
    press('b', finger(3, 150));
    wait(TOUCH_HOLD_MS);
    expect(tile('b')).toHaveClass('is-dragging');
    lift(finger(3, 150));
  });

  it('puts a lifted tile back down where it was when the finger lifts without moving', () => {
    const opened = vi.fn();
    render(<Shelf calls={calls} />);
    tile('a').querySelector('button')!.addEventListener('click', opened);
    press('a', finger(4, 50));
    wait(TOUCH_HOLD_MS);
    expect(tile('a')).toHaveClass('is-dragging');
    // A finger's jitter is not a drag.
    moveTo(finger(4, 54, ROW_Y + 3));
    expect(calls.dragged).toEqual([]);
    lift(finger(4, 54, ROW_Y + 3));
    expect(tile('a')).not.toHaveClass('is-dragging');
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(calls.commits).toEqual([]);
    // The click the hold may still end in opens nothing.
    wait(50);
    fireEvent.click(tile('a').querySelector('button')!, { detail: 1 });
    expect(opened).not.toHaveBeenCalled();
  });

  for (const [how, interrupt] of [
    [
      'the system takes the touch',
      () =>
        act(() => {
          window.dispatchEvent(
            new PointerEvent('pointercancel', finger(5, 290))
          );
        })
    ],
    [
      'a second finger comes down',
      () => fireEvent.pointerDown(tile('b'), second(6, 150))
    ],
    [
      'the app leaves the screen',
      () => {
        const visibility = vi
          .spyOn(document, 'hidden', 'get')
          .mockReturnValue(true);
        act(() => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        visibility.mockRestore();
      }
    ]
  ] as const) {
    it(`puts the order back and saves nothing when ${how}`, () => {
      render(<Shelf calls={calls} />);
      press('a', finger(5, 50));
      wait(TOUCH_HOLD_MS);
      moveTo(finger(5, 290));
      expect(shownOrder()).toEqual(['b', 'c', 'a']);
      interrupt();
      expect(shownOrder()).toEqual(['a', 'b', 'c']);
      expect(tile('a')).not.toHaveClass('is-dragging');
      expect(document.documentElement).not.toHaveClass('is-tile-lifted');
      lift(finger(5, 290));
      expect(calls.commits).toEqual([]);
      expect(calls.dropped).toEqual([]);
    });
  }

  it('lets the second finger that cancelled a drag start none of its own', () => {
    render(<Shelf calls={calls} />);
    press('a', finger(10, 50));
    wait(TOUCH_HOLD_MS);
    moveTo(finger(10, 290));
    // The second finger lands on b: the first drag is put back, and this
    // finger, held and dragged, is no drag either.
    fireEvent.pointerDown(tile('b').querySelector('button')!, second(11, 150));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    wait(TOUCH_HOLD_MS);
    expect(tile('b')).not.toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    moveTo(second(11, 290));
    lift(second(11, 290));
    lift(finger(10, 290));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(calls.commits).toEqual([]);
    expect(calls.dropped).toEqual([]);

    // Every finger up, a new press held still lifts again.
    press('b', finger(12, 150));
    wait(TOUCH_HOLD_MS);
    expect(tile('b')).toHaveClass('is-dragging');
    lift(finger(12, 150));
  });

  it('aims at nothing while a lifted tile only wobbles under the finger', () => {
    render(<Shelf calls={calls} mergeAnywhere />);
    // Held by a's very edge: a few pixels' drift lands over b, all of which
    // would make a folder.
    press('a', finger(13, 97));
    wait(TOUCH_HOLD_MS);
    moveTo(finger(13, 104));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(document.querySelector('.is-drop-pending')).toBeNull();
    wait(MERGE_HOLD_MS);
    lift(finger(13, 104));
    expect(calls.commits).toEqual([]);
    expect(calls.dropped).toEqual([]);
  });

  it('lets a keyboard click through after a lift, still swallowing the tap', () => {
    const pressed = vi.fn();
    const opened = vi.fn();
    render(<Shelf calls={calls} />);
    const control = tile('b').querySelector('button')!;
    control.addEventListener('click', pressed);
    tile('a').querySelector('button')!.addEventListener('click', opened);
    press('a', finger(14, 50));
    wait(TOUCH_HOLD_MS);
    lift(finger(14, 50));
    // Enter on a focused control clicks it (a click with no pointer)...
    fireEvent.keyDown(control, { key: 'Enter' });
    fireEvent.click(control, { detail: 0 });
    expect(pressed).toHaveBeenCalledTimes(1);
    // ...and the finger's own click, arriving after it, is still not a tap.
    fireEvent.click(tile('a').querySelector('button')!, { detail: 1 });
    expect(opened).not.toHaveBeenCalled();
  });

  it('puts a drag back when the shelf stops taking one under the finger', () => {
    const { rerender } = render(<Shelf calls={calls} mergeAnywhere />);
    press('a', finger(15, 50));
    wait(TOUCH_HOLD_MS);
    // Over c, a merge armed: then a search (from a keyboard) turns the
    // shelf's reordering off while the finger stays down.
    moveTo(finger(15, 250));
    wait(MERGE_HOLD_MS);
    expect(tile('c')).toHaveClass('is-drop-target');
    rerender(<Shelf calls={calls} mergeAnywhere enabled={false} />);
    expect(tile('a')).not.toHaveClass('is-dragging');
    expect(tile('c')).not.toHaveClass('is-drop-target');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    lift(finger(15, 250));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(calls.commits).toEqual([]);
    expect(calls.dropped).toEqual([]);
  });

  it('arms a merge when the lifted tile rests on another, and drops into it', () => {
    render(<Shelf calls={calls} />);
    press('a', finger(7, 50));
    wait(TOUCH_HOLD_MS);
    // Onto c's middle: pending until the rest arms it.
    moveTo(finger(7, 250));
    expect(tile('c')).toHaveClass('is-drop-pending');
    wait(MERGE_HOLD_MS);
    expect(tile('c')).toHaveClass('is-drop-target');
    lift(finger(7, 250));
    expect(calls.dropped).toEqual([['a', 'merge:c']]);
    expect(calls.commits).toEqual([]);
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
  });
});

describe('useTileReorder by mouse', () => {
  function mouse(x: number, y = ROW_Y) {
    return {
      pointerId: 9,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: x,
      clientY: y
    };
  }

  it('drags on travel alone, with no hold, and never lifts by holding', () => {
    render(<Shelf calls={calls} />);
    // Held still, a mouse press stays a click.
    fireEvent.pointerDown(tile('a').querySelector('button')!, mouse(50));
    wait(TOUCH_HOLD_MS * 2);
    expect(tile('a')).not.toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    // Six pixels and it is a drag at once.
    moveTo(mouse(56));
    expect(tile('a')).toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    moveTo(mouse(290));
    expect(shownOrder()).toEqual(['b', 'c', 'a']);
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', mouse(290)));
    });
    expect(calls.commits).toEqual([['b', 'c', 'a']]);
    expect(calls.dragged).toEqual([]);
  });

  it('puts the order back on Escape', () => {
    render(<Shelf calls={calls} />);
    fireEvent.pointerDown(tile('a').querySelector('button')!, mouse(50));
    moveTo(mouse(290));
    expect(shownOrder()).toEqual(['b', 'c', 'a']);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', mouse(290)));
    });
    expect(calls.commits).toEqual([]);
    expect(screen.getAllByRole('button')).toHaveLength(3);
  });
});
