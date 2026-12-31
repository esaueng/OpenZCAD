import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react';
import { Blocks, X } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useAssemblyRuntime } from '../../lib/assembly/assemblyRuntime';
import { watchSheetKeyboard } from '../../lib/keyboardInset';
import { PANEL_LANE_REST_MAX_WIDTH } from '../../lib/panelLayout';
import { reducesMotion } from '../../lib/reducedMotion';

/**
 * A phone held upright: Assemble's panel is a sheet over the foot of the
 * stage (phone-stage.css), like Tweak's. 540px and under is a phone on its
 * side, which keeps the sidebar.
 */
export const ASSEMBLY_SHEET_MEDIA = `(max-width: ${PANEL_LANE_REST_MAX_WIDTH}px) and (min-height: 541px)`;

interface AssemblyFloatState {
  sheet: boolean;
  closed: boolean;
  onClose?: () => void;
}

const FloatContext = createContext<AssemblyFloatState>({
  sheet: false,
  closed: false
});

/**
 * Last in the panel's header: puts a phone's sheet away, as Tweak's sheet is.
 * Nothing in a sidebar, nor in the compact workspace's own sheet. A joint or
 * a motion being set up has its own way out in its place.
 */
export function AssemblySheetClose() {
  const { onClose } = useContext(FloatContext);
  if (!onClose) return null;
  return (
    <button
      type="button"
      className="model-panel-action assembly-sheet-close"
      aria-label="Close Assembly panel"
      onClick={onClose}
    >
      <X size={16} aria-hidden="true" />
    </button>
  );
}

/**
 * Mounted beside the panel, once it has loaded: says that it is up over the
 * model. Again each time a phone's sheet is opened, and where a phone turned
 * upright makes a sheet of the sidebar; never as the panel's content changes.
 */
export function AssemblyPanelShown({
  onShown
}: {
  /** What it returns takes that back, unanswered. */
  onShown(): void | (() => void);
}) {
  const { sheet, closed } = useContext(FloatContext);
  const wasSheet = useRef(false);
  useEffect(() => {
    if (closed) return;
    // Turned on its side, the phone keeps its view.
    if (wasSheet.current && !sheet) return;
    wasSheet.current = sheet;
    return onShown();
  }, [onShown, sheet, closed]);
  return null;
}

/**
 * Half a phone's height shows two or three rows, so the sheet follows what is
 * being done in it. A part or joint chosen, there or in the view, scrolls to
 * its controls, which opened past the sheet's foot. And where something comes
 * up under the sheet and cuts it short (the keyboard, an animation's timeline,
 * a refusal), what brought that up stays in view: the animation just tapped
 * stood behind the new foot.
 */
export function useSheetFollowsChoice(panelRef: RefObject<HTMLElement | null>) {
  const { sheet, closed } = useContext(FloatContext);
  const chosen = useAssemblyRuntime((s) =>
    (s.jointTool ?? s.motionSetup ?? s.gearMesh)
      ? null
      : (s.selectedJointId ?? s.selectedComponentId)
  );
  useEffect(() => {
    if (!sheet || closed || chosen === null) return;
    const row = panelRef.current
      ?.querySelector('.assembly-row-main[aria-expanded="true"]')
      ?.closest('.assembly-row');
    const body = row?.closest('.assembly-panel-body');
    if (!row || !body) return;
    const at = row.getBoundingClientRect();
    const view = body.getBoundingClientRect();
    const above = at.top - view.top - CHOICE_GAP_PX;
    const below = at.bottom - view.bottom + CHOICE_GAP_PX * 2;
    if (above >= 0 && below <= 0) return;
    // By hand: `scrollIntoView` scrolls the stage behind the sheet as well.
    body.scrollTo?.({
      top: body.scrollTop + (above < 0 ? above : Math.min(above, below)),
      behavior: reducesMotion(
        document.documentElement.dataset.reducedMotion === 'true'
      )
        ? 'auto'
        : 'smooth'
    });
  }, [panelRef, sheet, closed, chosen]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!sheet || !panel || typeof ResizeObserver === 'undefined') return;
    let height = panel.getBoundingClientRect().height;
    const observer = new ResizeObserver(() => {
      const now = panel.getBoundingClientRect();
      const before = height;
      height = now.height;
      if (height >= before) return;
      // A tap leaves no focus on a button in Safari: the choice stands in.
      const { activeElement } = panel.ownerDocument;
      const control = panel.contains(activeElement)
        ? activeElement
        : panel.querySelector(CHOICE);
      // An animation's button is shorter than the row it lights. The row
      // clears the list's fade, and fills a list too short for that.
      const row = control?.closest('.assembly-study-row');
      const list = row?.closest('.assembly-panel-body')?.clientHeight ?? 0;
      const used = row ?? control;
      const short =
        !!row && list < row.getBoundingClientRect().height + CHOICE_GAP_PX * 4;
      const bottom = used?.getBoundingClientRect().bottom ?? 0;
      // Only what was in view: a list scrolled elsewhere stays there.
      if (bottom > now.bottom - CHOICE_GAP_PX * 2 && bottom <= now.top + before)
        used?.scrollIntoView?.({ block: short ? 'center' : 'nearest' });
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [panelRef, sheet]);
}

/** Between a chosen row and the sheet's edge, in CSS px; its foot fades. */
const CHOICE_GAP_PX = 8;
const CHOICE =
  ".assembly-row.is-selected > .assembly-row-line, .assembly-study-select[aria-pressed='true']";

/**
 * The place of Assemble's one panel over the stage: the sidebar on the left,
 * or a phone's half-height sheet, which can be put away for the whole of the
 * model and brought back with the button it leaves. A joint, a motion or a
 * pair of gears being set up has its card in the panel, so starting one
 * brings the sheet up.
 */
export function AssemblyFloat({ children }: { children: ReactNode }) {
  const sheet = useMediaQuery(ASSEMBLY_SHEET_MEDIA);
  const [putAway, setPutAway] = useState(false);
  const settingUp = useAssemblyRuntime(
    (s) => s.jointTool !== null || s.motionSetup !== null || s.gearMesh !== null
  );
  const closed = sheet && putAway && !settingUp;
  const floatRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  const press = (away: boolean) => {
    pressed.current = true;
    setPutAway(away);
  };
  // The control pressed goes with what it closed or opened: focus goes to
  // the one that undoes it, as Tweak's sheet hands it to the rail. Nor is
  // there a press where the sheet goes back down with the card it came up
  // for, which had the focus; what has it elsewhere by then keeps it.
  const wasSettingUp = useRef(settingUp);
  useEffect(() => {
    const cardGone = wasSettingUp.current && !settingUp;
    wasSettingUp.current = settingUp;
    const { activeElement, body } = document;
    const float = floatRef.current;
    const lost =
      closed &&
      (float?.contains(activeElement) ||
        (cardGone && (activeElement === null || activeElement === body)));
    if (!pressed.current && !lost) return;
    pressed.current = false;
    const target = closed
      ? openRef.current
      : float?.querySelector<HTMLElement>('.assembly-sheet-close');
    target?.focus({ preventScroll: true });
  }, [closed, settingUp]);
  // Typing in the sheet: it stands on the keyboard, its field in view.
  useLayoutEffect(
    () =>
      sheet && floatRef.current
        ? watchSheetKeyboard(floatRef.current)
        : undefined,
    [sheet]
  );
  const state = useMemo(
    () => ({
      sheet,
      closed,
      ...(sheet ? { onClose: () => press(true) } : {})
    }),
    [sheet, closed]
  );
  return (
    <FloatContext.Provider value={state}>
      <div
        ref={floatRef}
        className={`assembly-panel-float${sheet ? ' is-sheet' : ''}${closed ? ' is-closed' : ''}`}
      >
        {children}
      </div>
      {closed && (
        <button
          ref={openRef}
          type="button"
          className="assembly-sheet-open"
          aria-expanded={false}
          onClick={() => press(false)}
        >
          <Blocks size={16} aria-hidden="true" />
          Assembly
        </button>
      )}
    </FloatContext.Provider>
  );
}
