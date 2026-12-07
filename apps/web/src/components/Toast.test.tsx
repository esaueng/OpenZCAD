import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastHost } from './Toast';
import { CompactNoticeHostContext } from './compact/compactSlots';
import {
  TOAST_EXIT_MS,
  TOAST_LIFETIME_MS,
  type ToastModel
} from '../lib/toasts';

function toast(overrides: Partial<ToastModel> = {}): ToastModel {
  return { id: 1, message: 'Deleted Boss', ...overrides };
}

/** The visible card; the live region beside it carries the message. */
function card(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.toast');
}

describe('ToastHost', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the message and expires on its own', () => {
    const onDismiss = vi.fn();
    render(<ToastHost toast={toast()} onDismiss={onDismiss} />);
    expect(screen.getByRole('status')).toHaveTextContent('Deleted Boss');

    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS - 1);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('marks a failure with the warning tone', () => {
    const { rerender } = render(
      <ToastHost
        toast={toast({ message: 'Could not move Bracket A.', tone: 'warning' })}
        onDismiss={vi.fn()}
      />
    );
    expect(card()).toHaveClass('toast', 'warning');
    rerender(<ToastHost toast={toast({ id: 2 })} onDismiss={vi.fn()} />);
    expect(card()).not.toHaveClass('warning');
  });

  it('wears the one toast look, a glyph for a warning (U13 owner decision 8)', () => {
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={vi.fn()} />
    );
    expect(card()).toHaveClass('oz-toast');
    expect(card()!.querySelector('.oz-toast-glyph')).toBeNull();
    expect(card()!.querySelector('.toast-message')).toHaveClass(
      'oz-toast-message'
    );
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveClass(
      'oz-toast-close'
    );
    rerender(
      <ToastHost
        toast={toast({
          id: 2,
          tone: 'warning',
          message: 'Import failed',
          action: { label: 'Retry', run: vi.fn() }
        })}
        onDismiss={vi.fn()}
      />
    );
    // A small glyph, not a coloured edge, says it is not a success.
    expect(card()!.querySelector('.oz-toast-glyph')).toHaveAttribute(
      'aria-hidden',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveClass(
      'oz-toast-action'
    );
  });

  it('waits while the pointer is on it', () => {
    const onDismiss = vi.fn();
    render(<ToastHost toast={toast()} onDismiss={onDismiss} />);
    fireEvent.pointerEnter(card()!, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS * 2);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.pointerLeave(card()!, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('is not pinned by a tap: a finger holds it only while it is down', () => {
    // A phone sends a tap's enter, and its leave only on the next tap
    // elsewhere: held by that, a tapped notice never went (beta, 2026-12).
    const onDismiss = vi.fn();
    render(<ToastHost toast={toast()} onDismiss={onDismiss} />);
    const target = card()!;
    fireEvent.pointerEnter(target, { pointerType: 'touch' });
    fireEvent.mouseEnter(target);
    fireEvent.pointerDown(target, { pointerType: 'touch', pointerId: 4 });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS * 2);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerUp(target, { pointerType: 'touch', pointerId: 4 });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('goes with a swipe sideways or up, and snaps back from a short one', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={onDismiss} />
    );
    const swipe = (to: { x: number; y: number }) => {
      const target = card()!;
      const at = { pointerType: 'touch', pointerId: 7 };
      fireEvent.pointerDown(target, { ...at, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(target, {
        ...at,
        clientX: 100 + to.x,
        clientY: 100 + to.y
      });
      fireEvent.pointerUp(target, {
        ...at,
        clientX: 100 + to.x,
        clientY: 100 + to.y
      });
    };

    // Too short: it follows the finger, then returns to its place.
    const target = card()!;
    fireEvent.pointerDown(target, {
      pointerType: 'touch',
      pointerId: 7,
      clientX: 100,
      clientY: 100
    });
    fireEvent.pointerMove(target, {
      pointerType: 'touch',
      pointerId: 7,
      clientX: 130,
      clientY: 102
    });
    expect(target.style.translate).toBe('30px 0px');
    fireEvent.pointerUp(target, {
      pointerType: 'touch',
      pointerId: 7,
      clientX: 130,
      clientY: 102
    });
    expect(target.style.translate).toBe('');
    expect(onDismiss).not.toHaveBeenCalled();

    // A pull down is no swipe.
    swipe({ x: 0, y: 80 });
    expect(card()!.style.translate).toBe('');
    expect(onDismiss).not.toHaveBeenCalled();

    swipe({ x: -90, y: 4 });
    expect(onDismiss).toHaveBeenCalledWith(1);

    onDismiss.mockClear();
    rerender(<ToastHost toast={toast({ id: 2 })} onDismiss={onDismiss} />);
    swipe({ x: 2, y: -40 });
    expect(onDismiss).toHaveBeenCalledWith(2);
  });

  it('never dismisses a notice that came in under a swiping finger', () => {
    // Review of #2871: B replaced A mid-swipe, and letting go dismissed B,
    // its Undo with it.
    const onDismiss = vi.fn();
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={onDismiss} />
    );
    const at = { pointerType: 'touch', pointerId: 3 };
    fireEvent.pointerDown(card()!, { ...at, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(card()!, { ...at, clientX: 160, clientY: 100 });
    rerender(
      <ToastHost
        toast={toast({ id: 2, action: { label: 'Undo', run: vi.fn() } })}
        onDismiss={onDismiss}
      />
    );
    expect(card()!.style.translate).toBe('');
    fireEvent.pointerMove(card()!, { ...at, clientX: 220, clientY: 100 });
    expect(card()!.style.translate).toBe('');
    fireEvent.pointerUp(card()!, { ...at, clientX: 220, clientY: 100 });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('keeps a replacing notice’s clock when the old press ends', () => {
    // Re-check of #2871: the release of a press on A, seconds into B,
    // restarted B's lifetime.
    const onDismiss = vi.fn();
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={onDismiss} />
    );
    const at = { pointerType: 'touch', pointerId: 9 };
    fireEvent.pointerDown(card()!, at);
    rerender(<ToastHost toast={toast({ id: 2 })} onDismiss={onDismiss} />);
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS - 1000);
    });
    fireEvent.pointerUp(card()!, at);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onDismiss).toHaveBeenCalledWith(2);
  });

  it('lets a press the card never saw end hold no later notice', () => {
    // Review of #2871: a swipe's notice cleared under the finger left the
    // card before the release, and the next notice never expired.
    const onDismiss = vi.fn();
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={onDismiss} />
    );
    fireEvent.pointerDown(card()!, { pointerType: 'touch', pointerId: 5 });
    rerender(<ToastHost toast={null} onDismiss={onDismiss} />);
    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(card()).toBeNull();
    rerender(<ToastHost toast={toast({ id: 2 })} onDismiss={onDismiss} />);
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(2);
  });

  it('returns to its place when the swipe loses its pointer', () => {
    const onDismiss = vi.fn();
    render(<ToastHost toast={toast()} onDismiss={onDismiss} />);
    const at = { pointerType: 'touch', pointerId: 6 };
    fireEvent.pointerDown(card()!, { ...at, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(card()!, { ...at, clientX: 180, clientY: 100 });
    expect(card()!.style.translate).toBe('80px 0px');
    // The words' own capture, handed to the card, is no end to it.
    fireEvent(
      card()!.querySelector('.toast-message')!,
      new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 6 })
    );
    expect(card()!.style.translate).toBe('80px 0px');
    fireEvent(
      card()!,
      new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 6 })
    );
    expect(card()!.style.translate).toBe('');
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('holds while a finger is down on its action', () => {
    // A press on Undo near the end of the lifetime must not see the card
    // go inert before the tap lands.
    const onDismiss = vi.fn();
    const run = vi.fn();
    render(
      <ToastHost
        toast={toast({ action: { label: 'Undo', run } })}
        onDismiss={onDismiss}
      />
    );
    const undo = screen.getByRole('button', { name: 'Undo' });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS - 10);
    });
    fireEvent.pointerDown(undo, { pointerType: 'touch', pointerId: 8 });
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerUp(undo, { pointerType: 'touch', pointerId: 8 });
    fireEvent.click(undo, { detail: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('takes no swipe from its buttons or a mouse', () => {
    const onDismiss = vi.fn();
    render(
      <ToastHost
        toast={toast({ action: { label: 'Undo', run: vi.fn() } })}
        onDismiss={onDismiss}
      />
    );
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.pointerDown(undo, { pointerType: 'touch', pointerId: 1 });
    fireEvent.pointerMove(undo, {
      pointerType: 'touch',
      pointerId: 1,
      clientX: 200
    });
    fireEvent.pointerUp(undo, {
      pointerType: 'touch',
      pointerId: 1,
      clientX: 200
    });
    const target = card()!;
    fireEvent.pointerDown(target, { pointerType: 'mouse', pointerId: 2 });
    fireEvent.pointerMove(target, {
      pointerType: 'mouse',
      pointerId: 2,
      clientX: 200
    });
    fireEvent.pointerUp(target, {
      pointerType: 'mouse',
      pointerId: 2,
      clientX: 200
    });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(target.style.translate).toBe('');
  });

  it('runs the action and then dismisses', () => {
    const onDismiss = vi.fn();
    const run = vi.fn();
    render(
      <ToastHost
        toast={toast({ action: { label: 'Undo', run } })}
        onDismiss={onDismiss}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('dismisses from its own close control and from Escape while focused', () => {
    const onDismiss = vi.fn();
    render(<ToastHost toast={toast()} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(card()!, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('stays mounted for the closing fade, then leaves', () => {
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={vi.fn()} />
    );
    rerender(<ToastHost toast={null} onDismiss={vi.fn()} />);
    expect(card()).toHaveClass('closing');

    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(card()).toBeNull();
  });

  it('replaces the current notice with the newest one', () => {
    const { rerender } = render(
      <ToastHost toast={toast()} onDismiss={vi.fn()} />
    );
    rerender(
      <ToastHost
        toast={toast({ id: 2, message: 'Exported part.step (1 body)' })}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Exported part.step');
    expect(card()).toHaveTextContent('Exported part.step');
    expect(card()).not.toHaveClass('closing');
  });
});

/** The toast with its host's state, as App holds it: dismiss clears it. */
function Host({ initial }: { initial: ToastModel }) {
  const [current, setCurrent] = useState<ToastModel | null>(initial);
  hostSetToast = setCurrent;
  return (
    <ToastHost
      toast={current}
      onDismiss={(id) =>
        setCurrent((shown) => (shown?.id === id ? null : shown))
      }
    />
  );
}
let hostSetToast: (toast: ToastModel | null) => void = () => {};

describe('ToastHost after an action', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs its action once, however fast the second click lands', () => {
    // The card stays mounted for its exit fade; a double-click's second
    // press reached the same Undo and undid a second step.
    const run = vi.fn();
    render(<Host initial={toast({ action: { label: 'Undo', run } })} />);
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(run).toHaveBeenCalledTimes(1);
    expect(card()).toHaveClass('closing');
    expect(card()).toHaveAttribute('inert');
  });

  it('still expires the next notice after one is dismissed from the keyboard', () => {
    // Focus went down with the card and no blur reached React, so the hold
    // it had set outlived it and the next notice never expired.
    render(<Host initial={toast()} />);
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    act(() => dismiss.focus());
    fireEvent.click(dismiss);
    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(card()).toBeNull();

    act(() => hostSetToast(toast({ id: 2, message: 'Exported part.step' })));
    expect(card()).toHaveTextContent('Exported part.step');
    act(() => {
      vi.advanceTimersByTime(TOAST_LIFETIME_MS);
    });
    expect(card()).toHaveClass('closing');
    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(card()).toBeNull();
  });

  it('hands focus back to where it came from after acting', () => {
    const run = vi.fn();
    render(
      <>
        <button type="button">Canvas</button>
        <Host initial={toast({ action: { label: 'Undo', run } })} />
      </>
    );
    const canvas = screen.getByRole('button', { name: 'Canvas' });
    act(() => canvas.focus());
    const undo = screen.getByRole('button', { name: 'Undo' });
    act(() => undo.focus());
    // Enter or Space on a button: a click with no pointer count.
    fireEvent.click(undo, { detail: 0 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(canvas).toHaveFocus();
  });

  it('leaves focus alone after a pointer press', () => {
    // The element focus came from may be the command bar, which focus
    // would reopen.
    render(
      <>
        <button type="button">Canvas</button>
        <Host initial={toast()} />
      </>
    );
    const canvas = screen.getByRole('button', { name: 'Canvas' });
    act(() => canvas.focus());
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    act(() => dismiss.focus());
    fireEvent.click(dismiss, { detail: 1 });
    expect(canvas).not.toHaveFocus();
  });

  it('keeps one live region mounted between notices', () => {
    // Inserted already holding its text, the region went unannounced by
    // several screen readers; it now stands empty and the text lands in it.
    render(<Host initial={toast()} />);
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Deleted Boss');
    expect(region).not.toContainElement(
      screen.getByRole('button', { name: 'Dismiss' })
    );
    act(() => hostSetToast(null));
    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(card()).toBeNull();
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toBeEmptyDOMElement();

    act(() => hostSetToast(toast({ id: 3, message: 'Suppressed Sketch 01' })));
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Suppressed Sketch 01');
  });

  it('draws the card in the compact notice host, outside an inert stage', () => {
    // The compact frame makes its stage inert while the sheet stands at
    // full height; the notice is drawn in the host on the sheet's layer,
    // so its Undo can still be tapped and focused (U12).
    const stage = document.createElement('div');
    const host = document.createElement('div');
    document.body.append(stage, host);
    stage.setAttribute('inert', '');
    const run = vi.fn();
    try {
      render(
        <CompactNoticeHostContext.Provider value={host}>
          <ToastHost
            toast={toast({ action: { label: 'Undo', run } })}
            onDismiss={vi.fn()}
          />
        </CompactNoticeHostContext.Provider>,
        { container: stage }
      );
      const undo = screen.getByRole('button', { name: 'Undo' });
      expect(host).toContainElement(undo);
      expect(undo.closest('[inert]')).toBeNull();
      // The live region stays where it was mounted.
      expect(stage).toContainElement(screen.getByRole('status'));
      fireEvent.click(undo);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      stage.remove();
      host.remove();
    }
  });

  it('publishes its height on the compact shell for the status line to clear', () => {
    // On a phone the card stands at the stage's top, where the status line
    // stands: the line steps down by the card's (wrapped) height.
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const host = document.createElement('div');
    shell.append(host);
    document.body.append(shell);
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          200,
          this.classList.contains('toast') ? 41.2 : 0
        );
      });
    const view = (model: ToastModel | null) => (
      <CompactNoticeHostContext.Provider value={host}>
        <ToastHost toast={model} onDismiss={vi.fn()} />
      </CompactNoticeHostContext.Provider>
    );
    try {
      const { rerender } = render(view(toast()));
      expect(shell.style.getPropertyValue('--compact-notice-h')).toBe('42px');
      rerender(view(null));
      act(() => {
        vi.advanceTimersByTime(TOAST_EXIT_MS);
      });
      expect(card()).toBeNull();
      expect(shell.style.getPropertyValue('--compact-notice-h')).toBe('');
    } finally {
      rect.mockRestore();
      shell.remove();
    }
  });
});
