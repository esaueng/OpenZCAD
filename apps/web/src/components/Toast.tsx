import { TriangleAlert, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { useCompactNoticeHost } from './compact/compactSlots';
import { useDelayedUnmount } from '../hooks/useDelayedUnmount';
import { useNoticePlaced } from '../hooks/useNoticePlaced';
import {
  TOAST_EXIT_MS,
  TOAST_LIFETIME_MS,
  toastSwipeAxis,
  toastSwipeDismisses,
  toastSwipeOffset,
  type ToastModel,
  type ToastSwipeAxis
} from '../lib/toasts';

interface ToastHostProps {
  toast: ToastModel | null;
  onDismiss(id: number): void;
}

/** A touch on the card, from its press until it lets go. */
interface ToastGesture {
  /** The notice pressed: one that replaces it mid-press is not swiped. */
  toastId: number;
  /** False for a press on the action or the close: held, never swiped. */
  swipable: boolean;
  pointerId: number;
  x: number;
  y: number;
  axis: ToastSwipeAxis | null;
}

/** Where a swipe has carried the card. `flung` once it is let go to leave. */
interface ToastSwipe {
  id: number;
  x: number;
  y: number;
  flung: boolean;
}

/** The custom property the compact stage's status line clears the card by. */
export const COMPACT_NOTICE_HEIGHT_PROPERTY = '--compact-notice-h';

/**
 * One transient notice over the viewport: at the foot of the regular stage,
 * at the top of a phone's (compact-shell.css), as a phone's banners stand.
 * It expires on its own, waits while a mouse pointer or the focus is on it
 * (a finger only while it is down: a tap must not pin it for good), goes
 * with a swipe sideways or up, and carries at most one action — the action
 * a user reaches for right after the thing the toast reports, which so far
 * is always Undo. Every notice is also in Settings › Activity log (App's
 * `announce`).
 */
export function ToastHost({ toast, onDismiss }: ToastHostProps) {
  const { rendered, closing } = useDelayedUnmount(toast, TOAST_EXIT_MS);
  const [held, setHeld] = useState(false);
  // A finger down on the card holds it, as a hovering mouse does, but only
  // until it lifts, and only the notice it pressed: a press whose release
  // never reached the card (it left under the finger) holds no later one.
  const [touchedId, setTouchedId] = useState<number | null>(null);
  const [swipe, setSwipe] = useState<ToastSwipe | null>(null);
  const gestureRef = useRef<ToastGesture | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const cardCallback = useCallback((element: HTMLDivElement | null) => {
    cardRef.current = element;
    setCard(element);
  }, []);
  useNoticePlaced(card);
  // Where focus was before it entered the card, for when the card leaves.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // The toast whose action has run: the card stays mounted for its exit
  // fade, and a double-click's second press undid a second step.
  const actedRef = useRef<number | null>(null);
  // The compact workspace draws the card over its sheet, outside the stage
  // it makes inert at full height, so Undo stays in reach there (U12).
  const noticeHost = useCompactNoticeHost();

  // Whether a finger holds this notice: a press on one it replaced ending
  // restarts no clock (the dependency only changes for this notice's own).
  const fingerHeld = toast !== null && touchedId === toast.id;
  useEffect(() => {
    if (!toast || held || fingerHeld) {
      return;
    }
    const timer = window.setTimeout(
      () => onDismiss(toast.id),
      TOAST_LIFETIME_MS
    );
    return () => window.clearTimeout(timer);
  }, [toast, held, fingerHeld, onDismiss]);

  // On a phone the card stands at the stage's top, where the status line
  // stands too: the line steps down by the card's height while it is up
  // (compact-shell.css). The card wraps, so its height is measured.
  useLayoutEffect(() => {
    const shell = noticeHost?.closest<HTMLElement>('.app-shell') ?? null;
    if (!shell || !card) return;
    const measure = () => {
      const height = card.getBoundingClientRect().height;
      if (height > 0)
        shell.style.setProperty(
          COMPACT_NOTICE_HEIGHT_PROPERTY,
          `${Math.ceil(height)}px`
        );
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(card);
    return () => {
      observer?.disconnect();
      shell.style.removeProperty(COMPACT_NOTICE_HEIGHT_PROPERTY);
    };
  }, [noticeHost, card]);

  const id = rendered?.id;
  /**
   * `fromKeyboard`: focus goes back where it came from rather than down to
   * <body> with the card. A pointer press leaves it be: the element it came
   * from may be the command bar, which focus would reopen.
   */
  const dismiss = (fromKeyboard: boolean) => {
    if (id === undefined) {
      return;
    }
    // A card removed under the focus or the pointer sends React no blur or
    // mouseleave, so the hold it set would outlive it and keep every later
    // notice up for good.
    if (fromKeyboard && cardRef.current?.contains(document.activeElement)) {
      const back = returnFocusRef.current;
      if (back?.isConnected) {
        back.focus({ preventScroll: true });
      }
    }
    returnFocusRef.current = null;
    gestureRef.current = null;
    setHeld(false);
    setTouchedId(null);
    onDismiss(id);
  };
  const endGesture = () => {
    gestureRef.current = null;
    setTouchedId(null);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // A mouse holds the card by hovering; its action and close are clicked.
    if (event.pointerType === 'mouse' || closing || id === undefined) return;
    gestureRef.current = {
      toastId: id,
      // A press on the action or the close holds the card until the tap
      // lands, but is that button's, not a swipe.
      swipable: !(
        event.target instanceof Element &&
        event.target.closest('button') !== null
      ),
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      axis: null
    };
    setTouchedId(id);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (
      !gesture?.swipable ||
      gesture.pointerId !== event.pointerId ||
      gesture.toastId !== id
    )
      return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.axis) {
      gesture.axis = toastSwipeAxis(dx, dy);
      if (!gesture.axis) return;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // The pointer has already gone; the card follows what arrives.
      }
    }
    setSwipe({ id, ...toastSwipeOffset(gesture.axis, dx, dy), flung: false });
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    endGesture();
    // A notice that came in under the finger is not the one swiped.
    if (!gesture.swipable || !gesture.axis || gesture.toastId !== id) {
      setSwipe(null);
      return;
    }
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!toastSwipeDismisses(gesture.axis, dx, dy)) {
      setSwipe(null);
      return;
    }
    // Carried on out the way it was going while it fades.
    const box = event.currentTarget.getBoundingClientRect();
    setSwipe(
      gesture.axis === 'x'
        ? { id, x: Math.sign(dx) * box.width, y: 0, flung: true }
        : { id, x: 0, y: -box.height, flung: true }
    );
    dismiss(false);
  };
  // Cancelled, or its capture lost: the card returns to its place.
  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (gestureRef.current?.pointerId !== event.pointerId) return;
    endGesture();
    setSwipe(null);
  };
  const swiped = swipe && swipe.id === id ? swipe : null;
  const swipeStyle: CSSProperties | undefined = swiped
    ? {
        translate: `${swiped.x}px ${swiped.y}px`,
        // Under the finger it follows at once; let go, it eases on out.
        ...(swiped.flung ? {} : { transition: 'none' })
      }
    : undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      dismiss(true);
    }
  };

  return (
    <>
      {/* Mounted between notices so each message lands in a region that
          already exists: one inserted already holding its text goes
          unannounced by several screen readers. */}
      <div className="visually-hidden" role="status" aria-live="polite">
        {toast?.message ?? ''}
      </div>
      {rendered
        ? withHost(
            noticeHost,
            <div
              ref={cardCallback}
              // The one toast look (primitives.css, U13 owner decision 8):
              // a line on a soft card, a glyph for a warning, a quiet
              // action and a close that shows on hover or focus.
              className={`toast oz-toast${rendered.tone === 'warning' ? ' warning' : ''}${closing ? ' closing' : ''}`}
              inert={closing}
              style={swipeStyle}
              // A touch screen sends a tap's mouse events too, and its
              // leave only on the next tap elsewhere: held by those, a
              // tapped notice stood until then.
              onPointerEnter={(event) => {
                if (event.pointerType === 'mouse') setHeld(true);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === 'mouse') setHeld(false);
              }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
              onLostPointerCapture={(event) => {
                // A touch starts captured by what it pressed (the words):
                // handing the capture to the card loses that one, which is
                // no end to the swipe.
                if (event.target === event.currentTarget)
                  onPointerCancel(event);
              }}
              onFocus={(event) => {
                const from = event.relatedTarget;
                if (!(
                  from instanceof Node && event.currentTarget.contains(from)
                )) {
                  returnFocusRef.current =
                    from instanceof HTMLElement ? from : null;
                }
                setHeld(true);
              }}
              onBlur={() => setHeld(false)}
              onKeyDown={onKeyDown}
            >
              {rendered.tone === 'warning' ? (
                <TriangleAlert
                  className="oz-toast-glyph"
                  size={14}
                  aria-hidden="true"
                />
              ) : null}
              <span
                className="toast-message oz-toast-message"
                title={rendered.message}
              >
                {rendered.message}
              </span>
              {rendered.action && (
                <button
                  type="button"
                  className="toast-action oz-toast-action"
                  onClick={(event) => {
                    if (closing || actedRef.current === rendered.id) {
                      return;
                    }
                    actedRef.current = rendered.id;
                    rendered.action?.run();
                    // A keyboard press is a click with no pointer count.
                    dismiss(event.detail === 0);
                  }}
                >
                  {rendered.action.label}
                </button>
              )}
              <button
                type="button"
                className="toast-dismiss oz-toast-close"
                aria-label="Dismiss"
                onClick={(event) => dismiss(event.detail === 0)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          )
        : null}
    </>
  );
}

function withHost(host: HTMLElement | null, card: ReactNode): ReactNode {
  return host ? createPortal(card, host) : card;
}
