import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEventHandler,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref
} from 'react';
import { platformShortcutLabel } from '../lib/platformShortcut';
import { isTouchLongPress } from '../lib/touchLongPress';
import { ShortcutKeys } from './ShortcutKeys';
import { createPortal } from 'react-dom';

export const TOOLTIP_OPEN_DELAY_MS = 300;
export const TOOLTIP_HANDOFF_MS = 200;

interface TooltipTriggerProps {
  ref?: Ref<HTMLElement>;
  'aria-describedby'?: string;
  onPointerEnter?: PointerEventHandler<HTMLElement>;
  onPointerLeave?: PointerEventHandler<HTMLElement>;
  onPointerDown?: PointerEventHandler<HTMLElement>;
  onContextMenu?: MouseEventHandler<HTMLElement>;
  onFocus?: FocusEventHandler<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
}

interface TooltipProps {
  children: ReactElement;
  label: ReactNode;
  shortcut?: ReactNode;
  description?: ReactNode;
  /** Put longer explanations on their own wrapping line. */
  multiline?: boolean;
  /** One more fact about the control, on a quieter line of its own. */
  note?: ReactNode;
}

interface TooltipPosition {
  left: number;
  top: number;
  placement: 'above' | 'below' | 'left' | 'right';
  /** Beside an open rail flyout: label and shortcut only, no description. */
  compact?: boolean;
  /**
   * The help would overlap the trigger's own open flyout (ownFlyoutBoxes):
   * it stays hidden (and out of `aria-describedby`) until that flyout
   * closes, or it covers the flyout's first rows.
   */
  covered?: boolean;
}

/**
 * Open rail flyouts: the children of a rail's flyout container
 * (`data-rail-flyouts`), or a popover the rail mounts itself
 * (`data-rail-flyout`, the viewer rail's section and views panels).
 */
const RAIL_FLYOUT_SELECTOR = '[data-rail-flyouts] > *, [data-rail-flyout]';

/**
 * Icon rails, whose tooltips open beside them: toolbars, and the rails that
 * carry another role (a landmark, say) marked `data-tooltip-rail`. The Build
 * rail is a toolbar and carries the mark as well. A `data-tooltip-rail="vertical"`
 * box counts as vertical whatever its layout: the More tools fold is a grid
 * of tiles, and help below a tile covered the next row.
 */
const RAIL_SELECTOR = '[role="toolbar"], [data-tooltip-rail]';

/**
 * The side a rail's tooltips open on, toward the stage: a rail inside
 * `data-tooltip-side="left"` (the instrument rail down the stage's right
 * edge, with the sketch relations beside it) opens its help on the left;
 * every other rail opens it on the right. Declared rather than measured: the
 * viewport's middle is not the stage's once panel columns are docked, and a
 * rail past it is not necessarily on the stage's right.
 */
const TOOLTIP_SIDE_SELECTOR = '[data-tooltip-side]';

/**
 * How far from a rail's edge a flyout or another rail still counts as beside
 * it. The layout parts islands by --island-gap (10 px); this leaves slack
 * for borders without reaching across the viewport.
 */
const ADJACENT_PX = 24;

/**
 * The boxes of the trigger's own open flyout: the trigger is expanded, and
 * a shown rail flyout is (or holds, or sits in) what its `aria-controls`
 * names. Only the named flyout counts: Tweak's Parts and Parameters panels
 * can be open together, and a fold that reveals a flyout someone else
 * opened (the phone rail's More tools over an open section panel) does not
 * own it.
 */
function ownFlyoutBoxes(trigger: HTMLElement): DOMRect[] {
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    return [];
  }
  const controlled = (trigger.getAttribute('aria-controls') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => trigger.ownerDocument.getElementById(id))
    .filter((element): element is HTMLElement => element !== null);
  if (controlled.length === 0) {
    return [];
  }
  return Array.from(
    trigger.ownerDocument.querySelectorAll(RAIL_FLYOUT_SELECTOR)
  )
    .filter((flyout) =>
      controlled.some(
        (element) => flyout.contains(element) || element.contains(flyout)
      )
    )
    .map((flyout) => flyout.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
}

/**
 * Whether help of `width` × `height` placed at `position` (anchored as
 * tooltip.css's per-placement transforms anchor it) overlaps any of `boxes`.
 */
function overlapsAny(
  position: TooltipPosition,
  width: number,
  height: number,
  boxes: readonly DOMRect[]
): boolean {
  const left =
    position.placement === 'right'
      ? position.left
      : position.placement === 'left'
        ? position.left - width
        : position.left - width / 2;
  const top =
    position.placement === 'below'
      ? position.top
      : position.placement === 'above'
        ? position.top - height
        : position.top - height / 2;
  return boxes.some(
    (box) =>
      box.left < left + width &&
      box.right > left &&
      box.top < top + height &&
      box.bottom > top
  );
}

/** Sub-pixel moves are not worth a re-render. */
const POSITION_EPSILON_PX = 0.5;

let lastClosedTooltip: { id: string; at: number } | null = null;

function setRef(ref: Ref<HTMLElement> | undefined, node: HTMLElement | null) {
  if (typeof ref === 'function') {
    ref(node);
  } else if (ref) {
    ref.current = node;
  }
}

/**
 * Whether a focus event came from the keyboard rather than a pointer press.
 * A press on the trigger moves focus onto it, and help opened by that focus
 * outlived the click: "Rectangle R" stayed up through the next several
 * actions. `:focus-visible` is the browser's own answer; a press the trigger
 * saw itself settles it where that selector over-reports (test DOMs match it
 * for any focused element), and a focus event the element did not actually
 * take (a synthetic one) counts as the keyboard's, as before.
 */
function isKeyboardFocus(target: HTMLElement, pressed: boolean): boolean {
  if (pressed) {
    return false;
  }
  if (target.ownerDocument.activeElement !== target) {
    return true;
  }
  try {
    return target.matches(':focus-visible');
  } catch {
    // An engine without the selector: keep the old focus-opens behaviour.
    return true;
  }
}

function isVerticalToolbar(toolbar: Element): boolean {
  return (
    toolbar.getAttribute('aria-orientation') === 'vertical' ||
    toolbar.getAttribute('data-tooltip-rail') === 'vertical' ||
    window.getComputedStyle(toolbar).flexDirection.startsWith('column')
  );
}

/**
 * The vertical icon rail the trigger sits in, if any. Orientation comes from
 * the rail's live layout so a rail that a narrow viewport lays out in a row
 * keeps the above/below placement. A trigger outside the rail's column (a
 * flyout nested in the toolbar) does not count as on the rail.
 */
function verticalRail(trigger: HTMLElement): HTMLElement | null {
  const rail = trigger.closest<HTMLElement>(RAIL_SELECTOR);
  if (!rail) {
    return null;
  }
  if (!isVerticalToolbar(rail)) {
    return null;
  }
  const railBox = rail.getBoundingClientRect();
  const triggerBox = trigger.getBoundingClientRect();
  const slack = 1;
  return triggerBox.left >= railBox.left - slack &&
    triggerBox.right <= railBox.right + slack
    ? rail
    : null;
}

/**
 * The first of `elements` that stands beside `edge` on `side` — starting
 * within ADJACENT_PX of it — and level with the tooltip's rows. Only that
 * narrow band is probed, so the answer does not depend on the tooltip's own
 * (description-dependent) width.
 */
function besideEdge(
  edge: number,
  side: 'left' | 'right',
  top: number,
  bottom: number,
  elements: Iterable<Element>
): DOMRect | null {
  const bandLeft = side === 'right' ? edge : edge - ADJACENT_PX;
  const bandRight = side === 'right' ? edge + ADJACENT_PX : edge;
  for (const element of elements) {
    const box = element.getBoundingClientRect();
    if (
      box.width > 0 &&
      box.height > 0 &&
      box.left < bandRight &&
      box.right > bandLeft &&
      box.top < bottom &&
      box.bottom > top
    ) {
      return box;
    }
  }
  return null;
}

/** How long after a touch the focus it leaves behind can still arrive. */
const TOUCH_FOCUS_MS = 1000;

function isTouch(event: { pointerType: string }): boolean {
  return event.pointerType === 'touch' || event.pointerType === 'pen';
}

/** Styled, portal-mounted help for a single control or readout. */
export function Tooltip({
  children,
  label,
  shortcut,
  description,
  multiline = false,
  note
}: TooltipProps) {
  const tooltipId = useId();
  const trigger = children as ReactElement<TooltipTriggerProps>;
  const triggerRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(false);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const dismissedRef = useRef(false);
  /** A pointer press on the trigger that has not yet moved focus onto it. */
  const pressedRef = useRef(false);
  /** When a finger or a pen last touched the trigger, or lifted off it. */
  const touchedAtRef = useRef(-Infinity);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const openTooltip = useCallback(() => {
    clearOpenTimer();
    openRef.current = true;
    setOpen(true);
  }, [clearOpenTimer]);

  const closeTooltip = useCallback(
    (handoff = true) => {
      clearOpenTimer();
      if (openRef.current && handoff) {
        lastClosedTooltip = { id: tooltipId, at: Date.now() };
      }
      openRef.current = false;
      setOpen(false);
      setPosition(null);
    },
    [clearOpenTimer, tooltipId]
  );

  const schedulePointerOpen = useCallback(() => {
    if (dismissedRef.current || openRef.current) {
      return;
    }
    clearOpenTimer();
    const handoff =
      lastClosedTooltip !== null &&
      lastClosedTooltip.id !== tooltipId &&
      Date.now() - lastClosedTooltip.at <= TOOLTIP_HANDOFF_MS;
    if (handoff) {
      openTooltip();
      return;
    }
    openTimerRef.current = setTimeout(openTooltip, TOOLTIP_OPEN_DELAY_MS);
  }, [clearOpenTimer, openTooltip, tooltipId]);

  const onPointerEnter: PointerEventHandler<HTMLElement> = (event) => {
    trigger.props.onPointerEnter?.(event);
    if (event.defaultPrevented) {
      return;
    }
    hoveredRef.current = true;
    if (!focusedRef.current) {
      dismissedRef.current = false;
    }
    schedulePointerOpen();
  };

  const onPointerLeave: PointerEventHandler<HTMLElement> = (event) => {
    trigger.props.onPointerLeave?.(event);
    hoveredRef.current = false;
    pressedRef.current = false;
    if (isTouch(event)) touchedAtRef.current = Date.now();
    if (!focusedRef.current) {
      dismissedRef.current = false;
      closeTooltip();
    }
  };

  // Pressing the trigger is using it: its help closes at once and stays shut
  // until the pointer leaves. Otherwise the help of a button that opens a
  // fold or popover ("More tools", "Standard views") covered that popover's
  // first rows, since the tooltip layers over the stage the popover lives in.
  const onPointerDown: PointerEventHandler<HTMLElement> = (event) => {
    trigger.props.onPointerDown?.(event);
    pressedRef.current = true;
    if (isTouch(event)) touchedAtRef.current = Date.now();
    dismissedRef.current = true;
    closeTooltip(false);
  };

  // A finger cannot hover, so holding it on the trigger shows the help
  // (lib/touchLongPress.ts), unless the trigger has a menu of its own.
  const onContextMenu: MouseEventHandler<HTMLElement> = (event) => {
    trigger.props.onContextMenu?.(event);
    if (event.defaultPrevented || !isTouchLongPress(event.nativeEvent)) {
      return;
    }
    event.preventDefault();
    dismissedRef.current = false;
    openTooltip();
  };

  const onFocus: FocusEventHandler<HTMLElement> = (event) => {
    trigger.props.onFocus?.(event);
    // A finger leaves the trigger as it lifts, before the browser moves the
    // focus: a tap on the view cube read as keyboard focus and left its help
    // over the model until the next tap.
    const pressed =
      pressedRef.current || Date.now() - touchedAtRef.current < TOUCH_FOCUS_MS;
    pressedRef.current = false;
    if (event.defaultPrevented) {
      return;
    }
    // Only keyboard focus opens help; focus a click leaves behind does not.
    if (!isKeyboardFocus(event.currentTarget, pressed)) {
      return;
    }
    focusedRef.current = true;
    dismissedRef.current = false;
    openTooltip();
  };

  const onBlur: FocusEventHandler<HTMLElement> = (event) => {
    trigger.props.onBlur?.(event);
    focusedRef.current = false;
    pressedRef.current = false;
    if (!hoveredRef.current) {
      dismissedRef.current = false;
      closeTooltip();
    }
  };

  useEffect(
    () => () => {
      clearOpenTimer();
    },
    [clearOpenTimer]
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      // Escape still belongs to the workspace's command ladder. Closing help
      // must not consume the same key that cancels the active CAD operation.
      dismissedRef.current = true;
      closeTooltip();
    };
    window.addEventListener('keydown', dismissOnEscape, true);
    return () => window.removeEventListener('keydown', dismissOnEscape, true);
  }, [closeTooltip, open]);

  // Bails out on an unchanged position so the per-render re-measure below
  // settles instead of re-rendering forever.
  const applyPosition = useCallback((next: TooltipPosition) => {
    setPosition((previous) =>
      previous &&
      previous.placement === next.placement &&
      previous.compact === next.compact &&
      previous.covered === next.covered &&
      Math.abs(previous.left - next.left) < POSITION_EPSILON_PX &&
      Math.abs(previous.top - next.top) < POSITION_EPSILON_PX
        ? previous
        : next
    );
  }, []);

  const updatePosition = useCallback(() => {
    const triggerElement = triggerRef.current;
    const triggerBox = triggerElement?.getBoundingClientRect();
    const tooltipBox = tooltipRef.current?.getBoundingClientRect();
    if (!triggerElement || !triggerBox || !tooltipBox) {
      return;
    }
    // Even label-only help covered the first row of the toggle's own flyout
    // when the keyboard opened it, since focus stays on the toggle and no
    // pointer press closes the help (onPointerDown). Help that would overlap
    // that flyout, wherever it is placed (help that fits beside neither side
    // falls back below the trigger), stays hidden until the flyout closes.
    const ownFlyouts = ownFlyoutBoxes(triggerElement);
    const place = (next: TooltipPosition) =>
      applyPosition({
        ...next,
        covered: overlapsAny(
          next,
          tooltipBox.width,
          tooltipBox.height,
          ownFlyouts
        )
      });
    const gap = 8;
    const viewportPadding = 8;
    // On a vertical rail, open beside the rail rather than below the
    // button: below, the tooltip covers the rail's next buttons and, once
    // clamped into the viewport, whatever panel sits beside the rail.
    const rail = verticalRail(triggerElement);
    if (rail) {
      const railBox = rail.getBoundingClientRect();
      const halfHeight = tooltipBox.height / 2;
      const top = Math.min(
        window.innerHeight - halfHeight - viewportPadding,
        Math.max(
          halfHeight + viewportPadding,
          triggerBox.top + triggerBox.height / 2
        )
      );
      const rowTop = top - halfHeight;
      const rowBottom = top + halfHeight;
      // Another rail standing beside this one (the sketch relations beside
      // the viewer rail) is stepped over, so its buttons stay clear.
      const otherRails = Array.from(
        document.querySelectorAll(RAIL_SELECTOR)
      ).filter(
        (other) =>
          other !== rail &&
          !other.contains(rail) &&
          !rail.contains(other) &&
          isVerticalToolbar(other)
      );
      const outerEdge = (side: 'left' | 'right') => {
        const edge = side === 'right' ? railBox.right : railBox.left;
        const neighbour = besideEdge(edge, side, rowTop, rowBottom, otherRails);
        if (!neighbour) {
          return edge;
        }
        return side === 'right' ? neighbour.right : neighbour.left;
      };
      const rightEdge = outerEdge('right');
      const leftEdge = outerEdge('left');
      const needed = tooltipBox.width + gap + viewportPadding;
      const fits = {
        left: leftEdge >= needed,
        right: window.innerWidth - rightEdge >= needed
      };
      // Every tooltip on a rail opens toward the stage, whatever its width
      // (TOOLTIP_SIDE_SELECTOR). Trying the right first everywhere let
      // short help on the viewer rail open right, over the panels, while
      // longer help on the same rail opened left.
      const preferred =
        rail
          .closest(TOOLTIP_SIDE_SELECTOR)
          ?.getAttribute('data-tooltip-side') === 'left'
          ? 'left'
          : 'right';
      const fallback = preferred === 'left' ? 'right' : 'left';
      const side = fits[preferred]
        ? preferred
        : fits[fallback]
          ? fallback
          : null;
      if (side) {
        const edge = side === 'right' ? rightEdge : leftEdge;
        // An open flyout already fills that side; a label-only tooltip
        // covers as little of it as possible.
        const compact =
          besideEdge(
            edge,
            side,
            rowTop,
            rowBottom,
            document.querySelectorAll(RAIL_FLYOUT_SELECTOR)
          ) !== null;
        place({
          left: side === 'right' ? edge + gap : edge - gap,
          top,
          placement: side,
          compact
        });
        return;
      }
    }
    const roomBelow = window.innerHeight - triggerBox.bottom;
    const placement =
      roomBelow < tooltipBox.height + gap &&
      triggerBox.top >= tooltipBox.height + gap
        ? 'above'
        : 'below';
    const halfWidth = tooltipBox.width / 2;
    place({
      left: Math.min(
        window.innerWidth - halfWidth - viewportPadding,
        Math.max(
          halfWidth + viewportPadding,
          triggerBox.left + triggerBox.width / 2
        )
      ),
      top:
        placement === 'above' ? triggerBox.top - gap : triggerBox.bottom + gap,
      placement
    });
  }, [applyPosition]);

  // Re-measured after every render while open, not only on opening: the
  // trigger's own keyboard activation can mount or unmount the flyout beside
  // the rail (and change the description) while the tooltip stays up. A
  // pointer press closes it instead (onPointerDown).
  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    }
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  const shown = open && !position?.covered;
  const describedBy = [
    trigger.props['aria-describedby'],
    shown ? tooltipId : undefined
  ]
    .filter(Boolean)
    .join(' ');
  const child = cloneElement(trigger, {
    ref: (node: HTMLElement | null) => {
      triggerRef.current = node;
      setRef(trigger.props.ref, node);
    },
    'aria-describedby': describedBy || undefined,
    onPointerEnter,
    onPointerLeave,
    onPointerDown,
    onContextMenu,
    onFocus,
    onBlur
  });

  return (
    <>
      {child}
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className="tooltip"
              data-multiline={multiline || undefined}
              data-placement={position?.placement ?? 'below'}
              style={{
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                // Kept mounted while covered so it is still measured, and the
                // help returns as soon as the flyout closes.
                visibility: position && !position.covered ? 'visible' : 'hidden'
              }}
            >
              <span className="tooltip-label">{label}</span>
              {shortcut ? (
                <kbd>
                  {typeof shortcut === 'string' ? (
                    <ShortcutKeys label={platformShortcutLabel(shortcut)} />
                  ) : (
                    shortcut
                  )}
                </kbd>
              ) : null}
              {description && !position?.compact ? (
                <span className="tooltip-description">{description}</span>
              ) : null}
              {note && !position?.compact ? (
                <span className="tooltip-note">{note}</span>
              ) : null}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
