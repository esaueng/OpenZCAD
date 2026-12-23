import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ToolNamesMode } from '../../lib/inspectPalette';

/**
 * Tool names for the touch workspace's icon-only controls (U12, U13): the
 * inspection palette, and on an iPad the panel rail and Build's tray. Each
 * control keeps its accessible name; its name is shown as text beside it,
 * outside its button, with no box: a halo of the page's own background
 * keeps it readable over the model, the grid and either theme, without
 * reading pixels back from the canvas.
 *
 * - A pointer resting on a control (a mouse, or Apple Pencil hovering over
 *   an iPad) shows its name after `TOOL_NAME_HOVER_MS`.
 * - A tap runs the control at once, and shows its name for
 *   `TOOL_NAME_TAP_MS`, so the result can be matched to the icon.
 * - A press held for `TOOL_NAME_HOLD_MS` shows the name without running the
 *   control: lifting the finger then does nothing.
 * - Keyboard focus shows the name of the control it is on.
 * - With Always show (Settings › Controls), every name stays shown, beside
 *   its control: the buttons never grow to make room for words.
 *
 * Controls opt in with `TOOL_NAME_ATTRIBUTE` (the name to show), inside a
 * container marked with `TOOL_NAMES_SIDE_ATTRIBUTE`, whose value says which
 * side of it the names stand on.
 */
export const TOOL_NAME_ATTRIBUTE = 'data-tool-name';
export const TOOL_NAMES_SIDE_ATTRIBUTE = 'data-tool-names';

export type ToolNameSide = 'left' | 'right' | 'above' | 'below';

export const TOOL_NAME_HOVER_MS = 250;
export const TOOL_NAME_TAP_MS = 1200;
export const TOOL_NAME_HOLD_MS = 450;

/** A finger that moves this far is scrolling a row, not holding a button. */
const HOLD_SLOP_PX = 10;
/** How far a name stands from its control's container. */
const NAME_GAP = 6;
/** How near the window's edge a name may come. */
const EDGE = 4;

const NAMED = `[${TOOL_NAMES_SIDE_ATTRIBUTE}] [${TOOL_NAME_ATTRIBUTE}]`;

/** The named control `target` is in, inside `root`, or null. */
function namedControl(
  root: HTMLElement,
  target: EventTarget | null
): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const control = target.closest<HTMLElement>(`[${TOOL_NAME_ATTRIBUTE}]`);
  if (!control || !root.contains(control)) return null;
  return control.closest(`[${TOOL_NAMES_SIDE_ATTRIBUTE}]`) ? control : null;
}

function sideOf(control: Element): ToolNameSide {
  const value = control
    .closest(`[${TOOL_NAMES_SIDE_ATTRIBUTE}]`)
    ?.getAttribute(TOOL_NAMES_SIDE_ATTRIBUTE);
  return value === 'left' || value === 'above' || value === 'below'
    ? value
    : 'right';
}

/** Whether `control` is on screen and can be used. */
function shown(control: HTMLElement): boolean {
  return (
    control.isConnected &&
    control.getClientRects().length > 0 &&
    control.closest('[inert], [hidden]') === null
  );
}

/**
 * Where a name of `size` stands for `control`, in viewport pixels: outside
 * the container the control is in, level with the control (or centred on
 * it, above and below), and inside the window.
 */
export function toolNamePosition(
  control: Element,
  size: { width: number; height: number },
  viewport: { width: number; height: number } = {
    width: window.innerWidth,
    height: window.innerHeight
  }
): { left: number; top: number; side: ToolNameSide } {
  let side = sideOf(control);
  const rect = control.getBoundingClientRect();
  const box =
    control
      .closest(`[${TOOL_NAMES_SIDE_ATTRIBUTE}]`)
      ?.getBoundingClientRect() ?? rect;
  // The cut bar prefers names opposite it. At an edge that could put
  // the name on the button itself, so use the inward side instead.
  const palette = control.closest('.inspect-palette');
  if (palette) {
    if (
      side === 'right' &&
      box.right + NAME_GAP + size.width > viewport.width - EDGE
    )
      side = 'left';
    else if (side === 'left' && box.left - NAME_GAP - size.width < EDGE)
      side = 'right';
    if (side === 'above' && box.top - NAME_GAP - size.height < EDGE)
      side = 'below';
    else if (
      side === 'below' &&
      box.bottom + NAME_GAP + size.height > viewport.height - EDGE
    )
      side = 'above';
  }
  let left: number;
  let top: number;
  if (side === 'above' || side === 'below') {
    left = rect.left + (rect.width - size.width) / 2;
    top =
      side === 'above'
        ? box.top - NAME_GAP - size.height
        : box.bottom + NAME_GAP;
  } else {
    top = rect.top + (rect.height - size.height) / 2;
    left =
      side === 'left' ? box.left - NAME_GAP - size.width : box.right + NAME_GAP;
  }
  const bar = palette?.parentElement
    ?.querySelector('.inspect-section-bar')
    ?.getBoundingClientRect();
  if (
    bar &&
    left < bar.right &&
    left + size.width > bar.left &&
    top < bar.bottom &&
    top + size.height > bar.top
  ) {
    top =
      bar.bottom + NAME_GAP + size.height <= viewport.height - EDGE
        ? bar.bottom + NAME_GAP
        : bar.top - NAME_GAP - size.height;
  }
  return {
    side,
    left: Math.min(Math.max(EDGE, left), viewport.width - size.width - EDGE),
    top: Math.min(Math.max(EDGE, top), viewport.height - size.height - EDGE)
  };
}

function place(name: HTMLElement | null, control: HTMLElement) {
  if (!name) return;
  const { left, top, side } = toolNamePosition(control, {
    width: name.offsetWidth,
    height: name.offsetHeight
  });
  // Written only when changed: the layer's own writes are no reason to
  // look again.
  const x = `${Math.round(left)}px`;
  const y = `${Math.round(top)}px`;
  if (name.style.left !== x) name.style.left = x;
  if (name.style.top !== y) name.style.top = y;
  if (name.dataset.side !== side) name.dataset.side = side;
}

interface ShownName {
  control: HTMLElement;
  /** Kept up until its timer or a release ends it, not by the pointer leaving. */
  pinned: boolean;
}

/**
 * The names layer for the compact chrome under `root`: one name on demand,
 * or every name with `mode` Always show.
 */
export function ToolNames({
  root,
  mode
}: {
  root: HTMLElement | null;
  mode: ToolNamesMode;
}) {
  const [name, setName] = useState<ShownName | null>(null);
  const nameRef = useRef(name);
  nameRef.current = name;
  const [always, setAlways] = useState<HTMLElement[]>([]);
  const nameElement = useRef<HTMLSpanElement | null>(null);
  const alwaysElements = useRef(new Map<HTMLElement, HTMLSpanElement>());

  // The pointer and focus rules, on the whole chrome at once.
  useEffect(() => {
    if (!root) return;
    let hoverTimer: number | undefined;
    let holdTimer: number | undefined;
    let hideTimer: number | undefined;
    let held: HTMLElement | null = null;
    let suppress: HTMLElement | null = null;
    let suppressTimer: number | undefined;
    let press: { x: number; y: number } | null = null;
    const clear = (timer: number | undefined) => window.clearTimeout(timer);
    const hide = () => {
      clear(hideTimer);
      setName(null);
    };
    const show = (control: HTMLElement, pinned: boolean, forMs?: number) => {
      clear(hideTimer);
      setName({ control, pinned });
      if (forMs !== undefined) {
        hideTimer = window.setTimeout(() => setName(null), forMs);
      }
    };
    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const control = namedControl(root, event.target);
      if (!control || control.contains(event.relatedTarget as Node | null)) {
        return;
      }
      clear(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        if (shown(control)) show(control, false);
      }, TOOL_NAME_HOVER_MS);
    };
    const onPointerOut = (event: PointerEvent) => {
      const control = namedControl(root, event.target);
      if (!control || control.contains(event.relatedTarget as Node | null)) {
        return;
      }
      clear(hoverTimer);
      const current = nameRef.current;
      if (current?.control === control && !current.pinned) hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      clear(hoverTimer);
      // A fresh touch after a hold is a new action even if the platform
      // never sent the synthetic click for the previous press.
      suppress = null;
      const control = namedControl(root, event.target);
      press = control
        ? {
            x: event.clientX,
            y: event.clientY
          }
        : null;
      held = null;
      clear(holdTimer);
      if (!control || event.pointerType === 'mouse') return;
      holdTimer = window.setTimeout(() => {
        held = control;
        show(control, true);
      }, TOOL_NAME_HOLD_MS);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!press || held) return;
      if (
        Math.hypot(event.clientX - press.x, event.clientY - press.y) >
        HOLD_SLOP_PX
      ) {
        clear(holdTimer);
      }
    };
    const onPointerUp = () => {
      clear(holdTimer);
      if (!held) return;
      // The hold was a look, not a press: the click it ends is dropped.
      suppress = held;
      clear(suppressTimer);
      suppressTimer = window.setTimeout(() => {
        suppress = null;
      }, 600);
      show(held, true, TOOL_NAME_TAP_MS);
      held = null;
    };
    const onPointerCancel = () => {
      clear(holdTimer);
      if (held) hide();
      held = null;
      press = null;
    };
    const onClick = (event: MouseEvent) => {
      const control = namedControl(root, event.target);
      if (suppress && control === suppress) {
        event.preventDefault();
        event.stopPropagation();
        suppress = null;
        return;
      }
      // After a pointer click or tap, the control has run;
      // its name stays a moment so the change can be matched to it.
      if (control && event.detail > 0 && press) {
        const still = control;
        window.requestAnimationFrame(() => {
          if (shown(still)) show(still, true, TOOL_NAME_TAP_MS);
        });
      }
      press = null;
    };
    const onFocusIn = (event: FocusEvent) => {
      const control = namedControl(root, event.target);
      if (!control) return;
      let visible: boolean;
      try {
        visible = control.matches(':focus-visible');
      } catch {
        visible = false;
      }
      if (visible) show(control, false);
    };
    const onFocusOut = (event: FocusEvent) => {
      const control = namedControl(root, event.target);
      const current = nameRef.current;
      if (control && current?.control === control && !current.pinned) hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && nameRef.current) hide();
    };
    root.addEventListener('pointerover', onPointerOver);
    root.addEventListener('pointerout', onPointerOut);
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerup', onPointerUp);
    root.addEventListener('pointercancel', onPointerCancel);
    root.addEventListener('click', onClick, true);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('keydown', onKeyDown);
    return () => {
      [hoverTimer, holdTimer, hideTimer, suppressTimer].forEach(clear);
      root.removeEventListener('pointerover', onPointerOver);
      root.removeEventListener('pointerout', onPointerOut);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('pointercancel', onPointerCancel);
      root.removeEventListener('click', onClick, true);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('keydown', onKeyDown);
    };
  }, [root]);

  // Every name, with Always show: the controls on screen now, and where
  // each stands, kept up as the chrome changes (the palette dragged, the
  // sheet moving, a rotation).
  useEffect(() => {
    if (!root) return;
    let frame: number | null = null;
    const update = () => {
      frame = null;
      if (mode === 'always') {
        const controls = [...root.querySelectorAll<HTMLElement>(NAMED)].filter(
          shown
        );
        setAlways((current) =>
          current.length === controls.length &&
          current.every((control, index) => control === controls[index])
            ? current
            : controls
        );
        for (const [control, element] of alwaysElements.current) {
          if (shown(control)) place(element, control);
        }
      }
      const current = nameRef.current;
      if (current) {
        if (!shown(current.control)) setName(null);
        else place(nameElement.current, current.control);
      }
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(update);
    };
    schedule();
    const mutations = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            !(record.target instanceof Element) ||
            !record.target.closest('.tool-names-layer')
        )
      ) {
        schedule();
      }
    });
    mutations.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'style',
        'class',
        'hidden',
        'inert',
        'data-detent',
        TOOL_NAME_ATTRIBUTE,
        TOOL_NAMES_SIDE_ATTRIBUTE
      ]
    });
    // WorkspaceLoading reveals the already mounted controls by clearing
    // inert on an ancestor outside the chrome. Nothing inside need change.
    const reveal = root.closest('.workspace-reveal');
    if (reveal) {
      mutations.observe(reveal, {
        attributes: true,
        attributeFilter: ['inert']
      });
    }
    const shell = root.closest('.app-shell');
    if (shell) {
      mutations.observe(shell, {
        attributes: true,
        attributeFilter: ['style', 'data-tablet']
      });
    }
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      mutations.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
    };
  }, [mode, root]);

  useEffect(() => {
    if (mode !== 'always') setAlways([]);
  }, [mode]);

  useLayoutEffect(() => {
    if (name) place(nameElement.current, name.control);
  }, [name]);
  useLayoutEffect(() => {
    for (const [control, element] of alwaysElements.current) {
      place(element, control);
    }
  }, [always]);

  if (!root) return null;
  const single =
    name && !(mode === 'always' && always.includes(name.control)) ? name : null;
  return createPortal(
    <div className="tool-names-layer" aria-hidden="true">
      {single ? (
        <span
          key={single.control.getAttribute(TOOL_NAME_ATTRIBUTE) ?? ''}
          ref={nameElement}
          className="tool-name is-on-demand"
        >
          {single.control.getAttribute(TOOL_NAME_ATTRIBUTE)}
        </span>
      ) : null}
      {always.map((control, index) => (
        <span
          key={`${index}:${control.getAttribute(TOOL_NAME_ATTRIBUTE) ?? ''}`}
          ref={(element) => {
            if (element) alwaysElements.current.set(control, element);
            else alwaysElements.current.delete(control);
          }}
          className={`tool-name is-always${
            name?.control === control ? ' is-pointed' : ''
          }`}
        >
          {control.getAttribute(TOOL_NAME_ATTRIBUTE)}
        </span>
      ))}
    </div>,
    root
  );
}
