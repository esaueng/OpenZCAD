import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import {
  useCompactTray,
  useCompactTrayHost,
  type CompactTrayWork
} from './compactSlots';
import { SheetHeadActionHost } from './sheetHeadAction';
import { trayLabel } from './shortLabels';
import { TOOL_NAME_ATTRIBUTE, TOOL_NAMES_SIDE_ATTRIBUTE } from './ToolNames';

/**
 * One verb in a mode's tray: a 44 px icon, its short word under it, and its
 * full name for assistive tech.
 */
export interface TrayItem {
  /** The page it opens, or its own id for a verb that opens none. */
  key: string;
  label: string;
  icon: ReactNode;
  /** A switch's state (Measure); absent for a verb that opens a page. */
  pressed?: boolean;
  /** A dot on the icon: the page's subject is on (a section cut). */
  on?: boolean;
  disabledReason?: string | null;
  onPress(): void;
}

/**
 * A mode's tray (U12 slice 7): the sheet's row at peek, each icon with a
 * short word under it (`trayLabel`). Each verb opens its page over the
 * tray, where the sheet's Back returns. On an iPad (U13) the row is icons
 * alone, as Build's is: each keeps its full name for assistive tech, and
 * its short word stands above it on demand, or always (`ToolNames`).
 */
export function TrayRow({
  label,
  items,
  page
}: {
  label: string;
  items: readonly TrayItem[];
  page: string | null;
}) {
  const tray = useCompactTray();
  const trailing = tray?.trailing ?? null;
  const iconOnly = tray?.iconOnly === true;
  return (
    <div
      className={`compact-tray is-mode${iconOnly ? ' is-icon-only' : ''}`}
      role="toolbar"
      aria-label={label}
      {...(iconOnly ? { [TOOL_NAMES_SIDE_ATTRIBUTE]: 'above' } : {})}
    >
      <div className="compact-tray-tools">
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`compact-tray-button${item.on ? ' is-on' : ''}`}
            aria-label={item.label}
            title={item.disabledReason ?? item.label}
            disabled={Boolean(item.disabledReason)}
            {...(item.pressed === undefined
              ? { 'aria-expanded': page === item.key }
              : { 'aria-pressed': item.pressed })}
            data-tray-item={item.key}
            {...(iconOnly
              ? { [TOOL_NAME_ATTRIBUTE]: trayLabel(item.label) }
              : {})}
            onClick={item.onPress}
          >
            {item.icon}
            {iconOnly ? null : <TrayCaption label={trayLabel(item.label)} />}
          </button>
        ))}
      </div>
      <TrayTrailing>{trailing}</TrayTrailing>
    </div>
  );
}

/**
 * The short word under a tray icon. The button's accessible name is the
 * full name, so the word is hidden from assistive tech rather than read
 * twice; its colour is the button's, whatever its state.
 */
export function TrayCaption({ label }: { label: string }) {
  return (
    <span className="compact-tray-caption" aria-hidden="true">
      {label}
    </span>
  );
}

/**
 * What a tray's row ends with (the Comments chip, `CompactTraySlot`'s
 * `trailing`): pushed to the row's trailing end, where Build has All
 * tools, after a thin rule that sets it apart from the mode's own verbs.
 */
export function TrayTrailing({ children }: { children: ReactNode }) {
  if (children === null || children === undefined || children === false) {
    return null;
  }
  return (
    <>
      <span className="compact-tray-divider" aria-hidden="true" />
      {children}
    </>
  );
}

/** How long a sheet's change of height takes at most (its spring). */
const SHEET_SETTLE_MS = 420;

/**
 * Runs `run` once the sheet around `from` has stopped moving: its height
 * transition ended, or the longest one has had time to. Returns a cancel.
 */
export function whenSheetSettles(
  from: Element | null,
  run: () => void
): () => void {
  const sheet = from?.closest('.compact-sheet') ?? null;
  let done = false;
  const onEnd = (event: Event) => {
    if (
      event.target === sheet &&
      (event as TransitionEvent).propertyName === 'height'
    ) {
      finish();
    }
  };
  const timer = window.setTimeout(() => finish(), SHEET_SETTLE_MS);
  sheet?.addEventListener('transitionend', onEnd);
  function stop() {
    done = true;
    window.clearTimeout(timer);
    sheet?.removeEventListener('transitionend', onEnd);
  }
  function finish() {
    if (done) return;
    stop();
    run();
  }
  return stop;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A field the on-screen keyboard rises for. */
function isTextEntry(element: HTMLElement): boolean {
  if (element instanceof HTMLTextAreaElement || element.isContentEditable) {
    return true;
  }
  return (
    element instanceof HTMLInputElement &&
    ![
      'button',
      'checkbox',
      'radio',
      'range',
      'color',
      'file',
      'submit',
      'reset',
      'image'
    ].includes(element.type)
  );
}

/**
 * Tablet layout changes continue the opening fit. The camera timestamps
 * start at -Infinity, so any gesture or subsequent view request (including
 * restoring a saved view) takes precedence over these layout requests.
 */
export const TABLET_OPENING_FIT = { since: 0 } as const;

/**
 * A phone turned continues the opening fit, as a tablet's layout changes
 * do (`TABLET_OPENING_FIT`): turned upright, the camera's distance framed
 * for the wider, shorter stage held landscape ran the model off both sides
 * of the narrow one (the iPhone 17 Pro Max simulator review). A view the
 * user chose stands, unless the turn left none of the model on the screen
 * (`ClearStageRequest.rescue`): Fit pressed beside the side sheet framed it
 * left of the middle, and upright that was off the screen.
 */
export const PHONE_TURN_FIT = { since: 0, rescue: true } as const;

/**
 * Runs `run` each time the window turns between upright and landscape, not
 * on any other resize (a keyboard, a toolbar folding away). Returns a
 * cancel.
 */
export function whenWindowTurns(
  run: () => void,
  measure: () => { width: number; height: number } = () => ({
    width: window.innerWidth,
    height: window.innerHeight
  })
): () => void {
  const upright = () => {
    const { width, height } = measure();
    return height > width;
  };
  let last = upright();
  const onResize = () => {
    const now = upright();
    if (now === last) return;
    last = now;
    run();
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

/**
 * The open page's content, drawn into the sheet's page (a portal), so it
 * keeps the tray's state and the workspace's handlers. Focus follows the
 * page in: the sheet moves it into a page as it opens, but this content
 * arrives a render later, after the sheet has settled for its grabber.
 * Opening a page also asks for the model to be kept in view above the
 * sheet (I47), once the sheet has risen.
 */
export function TrayPage({
  page,
  children,
  onStageCovered
}: {
  page: string;
  children: ReactNode;
  onStageCovered?(options?: { since?: number }): void;
}) {
  const tray = useCompactTray();
  const host = tray?.page === page ? tray.pageHost : null;
  // Drawn from the tray's own tree, the page finds the head's slot beside
  // Close by where it lands (SheetHeadAction).
  const head =
    host
      ?.closest('.compact-sheet')
      ?.querySelector<HTMLElement>('.compact-sheet-head-actions') ?? null;
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!host || focused.current === host) return;
    focused.current = host;
    const active = document.activeElement;
    const sheet = host.closest('.compact-sheet');
    const onSheetChrome =
      active === document.body ||
      active === null ||
      Boolean(active.closest('.compact-sheet-head')) ||
      !active.isConnected;
    if (sheet && onSheetChrome) {
      // Its first control, though never a text field, as the sheet's own
      // pages: Draw's Properties focused the sheet name, and the keyboard
      // left the drawing a sliver beside it (the space review). A page of
      // fields alone leaves focus on the sheet's grabber.
      [...host.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .find((element) => !isTextEntry(element))
        ?.focus({ preventScroll: true });
    }
  }, [host]);
  const coveredRef = useRef(onStageCovered);
  coveredRef.current = onStageCovered;
  useEffect(() => {
    if (!host) return;
    return whenSheetSettles(host, () => {
      if (host.closest('.app-shell[data-tablet-layout]'))
        coveredRef.current?.(TABLET_OPENING_FIT);
      else coveredRef.current?.();
    });
  }, [host]);
  return host
    ? createPortal(
        <SheetHeadActionHost.Provider value={head}>
          {children}
        </SheetHeadActionHost.Provider>,
        host
      )
    : null;
}

/**
 * The tray slot's anchor for a mode whose tray is drawn from the stage
 * (U12 slice 9: Draw): it hands its element and the tray's page controls
 * to the compact frame, and the drawing workspace portals its tray into
 * it. Leaving, it takes its open page with it, as a tray does.
 */
export function CompactTrayAnchor() {
  const tray = useCompactTray();
  const setHost = useCompactTrayHost()?.setHost;
  const [element, setElement] = useState<HTMLElement | null>(null);
  useTrayPagesLeaveWithTray();
  useLayoutEffect(() => {
    if (!setHost) return;
    setHost(element && tray ? { element, tray } : null);
  }, [element, setHost, tray]);
  useLayoutEffect(() => () => setHost?.(null), [setHost]);
  return <div ref={setElement} className="compact-tray-anchor" />;
}

/**
 * Says the work a tray's open page holds while `work` is set (an Assemble
 * card being set up, a parameter's keypad draft), so what would take the
 * page away or cover it (Measure, the inspection palette's pages) says
 * why instead of dropping it (`CompactTrayWork`). Withdrawn when `work`
 * goes back to null or the holder unmounts.
 */
export function useTrayWork(work: CompactTrayWork | null) {
  const holdWork = useCompactTray()?.holdWork;
  const holder = useRef({}).current;
  const reason = work?.reason ?? null;
  const keptUnderPage = work?.keptUnderPage === true;
  useEffect(() => {
    if (!holdWork || reason === null) return;
    holdWork(holder, { reason, keptUnderPage });
    return () => holdWork(holder, null);
  }, [holdWork, holder, reason, keptUnderPage]);
}

/**
 * A tray leaving (another mode's tray takes its place, or a mode without
 * one) takes its open page with it: the sheet would otherwise keep a page
 * whose content no tray draws any more.
 */
export function useTrayPagesLeaveWithTray() {
  const tray = useCompactTray();
  const trayRef = useRef(tray);
  trayRef.current = tray;
  useEffect(
    () => () => {
      if (trayRef.current?.page) trayRef.current.closePage();
    },
    []
  );
}
