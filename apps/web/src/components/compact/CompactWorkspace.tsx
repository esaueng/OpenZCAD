import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleHelp,
  Copy,
  Ellipsis,
  FolderOpen,
  PencilOff,
  Map as MapIcon,
  Maximize2,
  Redo2,
  Search,
  Settings,
  SquarePen,
  Undo2,
  X
} from 'lucide-react';
import {
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react';
import { WORKSPACE_MODE_OPTIONS } from '../../lib/topBarPresentation';
import { WORKSPACE_SAVE_STATE_PRESENTATION } from '../../lib/workspaceSaveStatePresentation';
import type { WorkspaceSaveState } from '../../lib/cloudProjectAutosave';
import { OWN_ENTER_ATTRIBUTE } from '../../lib/exactEntryShortcut';
import { revealInside } from '../../lib/fieldReveal';
import { AllToolsSheet } from './AllToolsSheet';
import { BuildMeasurePage } from './CompactMeasurePage';
import { BottomSheet, useSheet, type SheetPageView } from './BottomSheet';
import {
  ANALYSIS_LABELS,
  analysisRuntime,
  useAnalysisRuntime
} from '../../lib/analysis/analysisRuntime';
import CompactActionSheet from './CompactActionSheet';
import { MenuList } from './CompactMenuList';
import { CompactPanelSheet, PANEL_ICONS } from './CompactPanelSheet';
import { CompactSelectionPage } from './CompactSelectionPage';
import {
  COMPACT_PANEL_SHUT_EVENT,
  COMPACT_SHEET_LOWER_EVENT,
  COMPACT_SHEET_RAISE_EVENT,
  COMPACT_SHEET_YIELD_EVENT,
  compactTrayOptions,
  CompactAnalysisSlotContext,
  CompactTrayContext,
  EDITED_ROW_ATTRIBUTE,
  SHEET_OVERLAY_ATTRIBUTE,
  SKETCH_SELECTION_PAGE,
  TRAY_OPTIONS_ATTRIBUTE,
  type CompactChromeProps,
  type CompactSheetLower,
  type CompactSheetRaise,
  type CompactInspectProps,
  type CompactTraySlot,
  type CompactTrayWork
} from './compactSlots';
import {
  COMPACT_PANEL_TITLES,
  COMPACT_SIDE_SHEET_MEDIA,
  PANEL_SHEET_PAGE,
  type CompactPanelId
} from './panelSheet';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { TrayCaption } from './CompactTray';
import { useEscapeReturn } from './useEscapeReturn';
import { useStageRoom } from './useStageRoom';
import { SheetHeadAction } from './sheetHeadAction';
import { ContextTray } from './ContextTray';
import { ProjectSheet } from './ProjectSheet';
import { InspectPalette } from './InspectPalette';
import { DisplayPage, SectionPage, ViewsPage } from './inspectPages';
import {
  TOOL_NAME_ATTRIBUTE,
  TOOL_NAMES_SIDE_ATTRIBUTE,
  ToolNames
} from './ToolNames';
import { useToolNamesMode } from '../../hooks/useInspectPalette';

/** The save dot's tone: settled, under way, or worth a look. */
function saveTone(state: WorkspaceSaveState): 'ok' | 'busy' | 'local' | 'warn' {
  switch (state) {
    case 'synced':
      return 'ok';
    case 'saving':
    case 'syncing':
      return 'busy';
    case 'local':
    case 'room-only':
      return 'local';
    default:
      return 'warn';
  }
}

export interface CompactWorkspaceProps extends CompactChromeProps {
  /** Enough space for the tablet rail, mode switch and side inspector. */
  tablet?: boolean;
  /** Still true while Split View narrows the tablet to the phone frame. */
  tabletLayout?: boolean;
  /** The sheet's root page: what the workspace puts in it now. */
  sheetContent: ReactNode;
  /** Whether that page holds anything. */
  hasSheetContent: boolean;
  /** Changes when different content arrives, so the sheet comes up. */
  sheetKey: string;
  /**
   * A running command's bar is in the sheet (it carries its own tray row,
   * which then stands in for the mode's tray).
   */
  commandRowPresent?: boolean;
  /**
   * That bar is all the sheet holds, or the card with it asks for a handle
   * on the model to be dragged (a region's Extrude): it comes up at peek,
   * the model in view to pick on, and its Options raise it.
   */
  rowOnly?: boolean;
  /**
   * A card of the workspace's own is up (an edit, a tool's form, the
   * sketch's planes): the sheet is that card, under its own heading, and
   * the tools that would replace it are not repeated over it.
   */
  cardShown?: boolean;
  /**
   * The mode's tray (U12 slice 7: View's and Tweak's verbs), the sheet's
   * row at peek; its pages open over it through `CompactTrayContext`. A
   * tray keeps the sheet at peek rather than closed, and arriving does not
   * raise it: only a page does. Build's tray comes from `build` instead.
   */
  tray?: ReactNode;
  /** The host the in-place command bar is portalled into. */
  onCommandRowHost(element: HTMLElement | null): void;
  /**
   * The numeric keypad's host, in the sheet: outside the stage, which is
   * inert while the sheet is full.
   */
  onOverlayHost(element: HTMLElement | null): void;
  /** Where the action notice goes: over the sheet, outside the stage. */
  onNoticeHost?(element: HTMLElement | null): void;
  /**
   * The sheet stands at full height, or no longer does: the stage under it
   * is inert, and the status line moves to the notice host meanwhile.
   */
  onSheetFull?(full: boolean): void;
}

/**
 * The chrome's own controls keep their Enter: pressed on More or a tab while
 * a command runs, it presses that control rather than the workspace taking
 * it as the command's Done.
 */
const OWN_ENTER = { [OWN_ENTER_ATTRIBUTE]: '' };

/** The pages the compact chrome pushes onto the sheet, by id. */
type CompactPage =
  | 'more'
  | 'project'
  | 'selection'
  | 'all-tools'
  | typeof INSPECT_DISPLAY_PAGE
  | typeof INSPECT_SECTION_PAGE
  | typeof PANEL_SHEET_PAGE;

/** The inspection palette's pages: Display (with the views), and Section. */
const INSPECT_DISPLAY_PAGE = 'inspect-display';
const INSPECT_SECTION_PAGE = 'inspect-section';

/**
 * The pages that are menus over the current mode rather than its own
 * work, which a mode switch takes away.
 */
const MODE_TRANSIENT_PAGES: readonly CompactPage[] = [
  'more',
  'project',
  'all-tools'
];

function isInspectPage(key: string | undefined): boolean {
  return key === INSPECT_DISPLAY_PAGE || key === INSPECT_SECTION_PAGE;
}

/** The header's mode menu: each mode's one line, short enough for a phone. */
const MODE_MENU_HINTS: Readonly<
  Record<(typeof WORKSPACE_MODE_OPTIONS)[number]['mode'], string>
> = {
  view: 'Orbit, measure and inspect',
  tweak: 'Change parameters and export',
  build: 'Sketch, features and history',
  assemble: 'Join bodies and move them',
  drawing: 'Drawing sheets and PDF export'
};

/** A tray's page in the back stack: this prefix, then the tray's own key. */
const TRAY_PAGE = 'tray:';
/** Measure's page, which Measure goes off with (`useMeasurePage`). */
const MEASURE_PAGE = `${TRAY_PAGE}measure`;

/**
 * The compact workspace's chrome (U12 slice 2): a header, the mode tabs, the
 * controls floating on the stage and the one bottom sheet. It is a second
 * filling of `AppShell`, not a fork: the stage, the document and every
 * command are the regular workspace's, and each control here runs the
 * handler that workspace already has.
 */
export default function CompactWorkspace({
  tablet = false,
  tabletLayout = tablet,
  projectName,
  saveState,
  workspaceMode,
  modeLockedReason,
  shareLink,
  onWorkspaceMode,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onFit,
  onHome,
  onSearch,
  onSettings,
  onHelp,
  onGuide,
  searchOpen = false,
  onCloseSearch,
  project = null,
  fileCommands,
  selectionLabel: modelSelectionLabel,
  onClearSelection,
  onMakeCopy,
  onOpenOwnProject,
  reducedMotion,
  panels,
  selection,
  editRefusal,
  build = null,
  sketch = null,
  inspect = null,
  sheetContent,
  hasSheetContent,
  sheetKey,
  commandRowPresent = false,
  rowOnly = false,
  cardShown = false,
  tray = null,
  onCommandRowHost,
  onOverlayHost,
  onNoticeHost,
  onSheetFull
}: CompactWorkspaceProps) {
  const chromeRef = useRef<HTMLDivElement | null>(null);
  // The same element as state, for the tool-names layer it hosts.
  const [chromeElement, setChromeElement] = useState<HTMLDivElement | null>(
    null
  );
  const chromeCallback = useCallback((element: HTMLDivElement | null) => {
    chromeRef.current = element;
    setChromeElement(element);
  }, []);
  const [toolNamesMode] = useToolNamesMode();
  // Draw works on sheets, not the model: the model's pick (an edge, a
  // face) is no business of its pages, so its chip and page stand down
  // there, and the pick, kept, comes back with the 3D mode (the iPhone
  // audit: "1 edge" stayed over Draw's empty screen, a new sheet and
  // export).
  const selectionLabel =
    workspaceMode === 'drawing' ? null : modelSelectionLabel;
  const projectNameHintId = useId();
  const headerRef = useRef<HTMLElement | null>(null);
  const tabsRef = useRef<HTMLElement | null>(null);
  const floatRef = useRef<HTMLDivElement | null>(null);
  // Build's tray stands at peek while nothing runs (U12 slice 4); View's
  // and Tweak's trays come from the workspace (U12 slice 7). One mode has
  // one tray, so at most one of them is up.
  const hasModeTray = tray !== null && tray !== undefined && tray !== false;
  const trayShown = build !== null || hasModeTray;
  // An analysis left on (M09) keeps colouring the model in every mode, as in
  // the regular workspace, where its panel with Off stays over the stage.
  // Here the panel lives in View's Display page; wherever that page is not
  // showing it, a chip on the stage says what is on and turns it off.
  const analysisKind = useAnalysisRuntime((s) => s.request?.kind ?? null);
  const analysisPanelShown = Boolean(
    useContext(CompactAnalysisSlotContext)?.host
  );
  // The keypad is Build's sheet's content while it is open (U12 slice 4):
  // it lands in a host in the sheet's flow, under the tray row.
  const [keypadHost, setKeypadHost] = useState<HTMLElement | null>(null);
  const [keypadUp, setKeypadUp] = useState(false);
  // Up in either of its sheet hosts: this one, or a running command's bar.
  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const read = () =>
      setKeypadUp(
        chrome.querySelector('.compact-sheet .numeric-keypad') !== null
      );
    read();
    const observer = new MutationObserver(read);
    observer.observe(chrome, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  useEscapeReturn(chromeRef, cardShown || commandRowPresent || sketch !== null);
  // A tray is the sheet's own root too: the sheet rests at peek on it.
  const hasRoot = hasSheetContent || trayShown || keypadUp;
  const { state, dispatch } = useSheet(hasRoot);
  const stateRef = useRef(state);
  stateRef.current = state;
  // The stage goes inert under a full sheet: the shell moves the status
  // line (and its Undo) over the sheet meanwhile, as the notice is.
  const sheetFull = state.detent === 'full';
  useEffect(() => {
    onSheetFull?.(sheetFull);
  }, [onSheetFull, sheetFull]);
  useEffect(() => () => onSheetFull?.(false), [onSheetFull]);

  // Content arriving brings the sheet up to half (a running tool's row
  // alone to peek); content leaving closes a sheet that holds nothing else,
  // and brings one that keeps a tray back down to its peek (under an open
  // page, once the page goes).
  //
  // A running command's row arriving takes the sheet, wherever the command
  // was run from (the command bar, a key, the tray, All tools, a selection
  // verb, an action sheet): every page goes, as for an edit started from a
  // page, and the sheet stands at the root's height, so the row's Cancel and
  // Done show at once rather than under History until Back.
  const lastKey = useRef('');
  const lastRow = useRef(false);
  useEffect(() => {
    const key = hasSheetContent ? sheetKey : '';
    const arrived = key !== '' && key !== lastKey.current;
    const left = key === '' && lastKey.current !== '';
    const rowArrived = commandRowPresent && !lastRow.current;
    lastKey.current = key;
    lastRow.current = commandRowPresent;
    if (left && trayShown) {
      dispatch({ type: 'settle' });
      return;
    }
    dispatch({
      type: 'root',
      present: hasRoot,
      arrived,
      at: rowOnly ? 'peek' : 'half'
    });
    if (rowArrived) dispatch({ type: 'leave', toRoot: true });
  }, [
    commandRowPresent,
    dispatch,
    hasRoot,
    hasSheetContent,
    rowOnly,
    sheetKey,
    trayShown
  ]);

  // The keypad needs the room of half height at least, for as long as it is
  // open: applied or cancelled, the sheet goes back to the height it stood
  // at (a running tool's row at peek), rather than staying up at half with
  // nothing under the row. Raised by the person meanwhile, it stays.
  const keypadWasUp = useRef(false);
  // A running tool's Options gave their room back while a keypad or a
  // refusal still stood in it: the sheet comes down once that goes. Over
  // when the Options open again, or the tool ends.
  const pendingLower = useRef(false);
  /**
   * Back down to the row at peek, when only the room just given back held
   * the sheet at half. A keypad still up keeps the room until it goes (its
   * raise found the sheet already at half, so it recorded no height to go
   * back to), and a refusal keeps the room it is read in until it goes:
   * either leaves the lowering pending.
   */
  const lowerToRow = useCallback(() => {
    pendingLower.current = false;
    const current = stateRef.current;
    if (
      current.detent === 'peek' ||
      current.stack.length > 0 ||
      current.restDetent !== undefined
    ) {
      return;
    }
    const sheet = chromeRef.current?.querySelector('.compact-sheet');
    if (compactTrayOptions(chromeRef.current)?.open) return;
    if (
      sheet?.querySelector('.numeric-keypad, .in-place-command.is-tray.refused')
    ) {
      pendingLower.current = true;
      return;
    }
    dispatch({ type: 'set-detent', detent: 'peek' });
  }, [dispatch]);
  useEffect(() => {
    if (keypadUp) dispatch({ type: 'raise', detent: 'half', temporary: true });
    else if (keypadWasUp.current) {
      dispatch({ type: 'lower' });
      if (pendingLower.current) lowerToRow();
    }
    keypadWasUp.current = keypadUp;
  }, [dispatch, keypadUp, lowerToRow]);
  useEffect(() => {
    if (!commandRowPresent) pendingLower.current = false;
  }, [commandRowPresent]);

  // What in the sheet asks for room (a tool's Options, a refusal) raises it.
  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const onRaise = (event: Event) => {
      const detent = (event as CustomEvent<CompactSheetRaise>).detail;
      dispatch({ type: 'raise', detent: detent === 'full' ? 'full' : 'half' });
    };
    chrome.addEventListener(COMPACT_SHEET_RAISE_EVENT, onRaise);
    return () => chrome.removeEventListener(COMPACT_SHEET_RAISE_EVENT, onRaise);
  }, [dispatch]);

  // A running tool's Options closed from its row: the room they asked for
  // goes with them, so a sheet standing over the row alone comes back to
  // peek (the iPhone review: closing them left the row over blank space),
  // from full too: a size typed there left the whole screen blank, with the
  // model it had changed behind it. A page over the row and a temporary
  // raise (the keypad) keep their heights; Options handed over to the keypad
  // wait for it, and a refusal's going lets a lowering it held up go ahead.
  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const onLower = (event: Event) => {
      const reason = (event as CustomEvent<CompactSheetLower>).detail?.reason;
      if (reason === 'keypad') {
        pendingLower.current = true;
      } else if (reason !== 'settled' || pendingLower.current) {
        lowerToRow();
      }
    };
    chrome.addEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
    return () => chrome.removeEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
  }, [lowerToRow]);

  // The sheet back at peek shows a running tool's row alone, so its Options
  // close with it: left open under the fold, their button stayed lit over
  // nothing, and the next tap on it closed what could not be seen (the
  // iPhone review). Opened again, they raise the sheet as before.
  const atRootPeek = state.detent === 'peek' && state.stack.length === 0;
  useEffect(() => {
    if (!atRootPeek) return;
    const options = compactTrayOptions(chromeRef.current);
    if (options?.open) options.open = false;
  }, [atRootPeek]);

  // What a global key opens on the stage (the command bar) needs the stage
  // live: a full sheet comes down to half for it, pages and all.
  useEffect(() => {
    const shell = chromeRef.current?.closest('.app-shell');
    if (!shell) return;
    const onYield = () => {
      if (stateRef.current.detent === 'full') {
        dispatch({ type: 'set-detent', detent: 'half' });
      }
    };
    shell.addEventListener(COMPACT_SHEET_YIELD_EVENT, onYield);
    return () => shell.removeEventListener(COMPACT_SHEET_YIELD_EVENT, onYield);
  }, [dispatch]);

  // The keypad's host, always in the sheet: under Build's tray row as its
  // content; elsewhere (Tweak's parameters, a sketch's dimensions) at its
  // foot, so the list it types into shortens above it. It stood over the
  // screen's foot there, on the row being edited, and an iPad stretched it
  // from edge to edge (the iPhone and modes reviews).
  const keypadInRoot = build !== null;
  const [keypadFoot, setKeypadFoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    onOverlayHost(keypadInRoot ? keypadHost : keypadFoot);
  }, [keypadFoot, keypadHost, keypadInRoot, onOverlayHost]);
  // The row being edited comes along above the pad as the list shortens.
  useEffect(() => {
    if (!keypadUp || keypadInRoot) return;
    const sheet = chromeRef.current?.querySelector('.compact-sheet');
    const body = sheet?.querySelector<HTMLElement>(
      '.compact-sheet-body[data-page]'
    );
    const row = body?.querySelector<HTMLElement>(`[${EDITED_ROW_ATTRIBUTE}]`);
    if (!sheet || !body || !row) return;
    const show = () => revealInside(body, row);
    show();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(show);
    observer.observe(body);
    return () => observer.disconnect();
  }, [keypadInRoot, keypadUp]);

  // The tray's open page, wherever it is in the stack (a page such as More
  // can stand over it), and the element its content is drawn into while it
  // is the page on show.
  const trayTitles = useRef(new Map<string, string>());
  const [trayPageHost, setTrayPageHost] = useState<HTMLElement | null>(null);
  // What a tray stands on the stage, over the sheet (the sketch's
  // relations row).
  const [trayStageHost, setTrayStageHost] = useState<HTMLElement | null>(null);
  const trayEntry = state.stack.find((page) => page.key.startsWith(TRAY_PAGE));
  const trayPage = trayEntry ? trayEntry.key.slice(TRAY_PAGE.length) : null;
  const trayPageOnTop =
    trayEntry !== undefined &&
    state.stack[state.stack.length - 1]?.key === trayEntry.key;
  // The work the tray's open page holds (`useTrayWork`): the first holder's
  // stands for all of them.
  const trayWorkHolders = useRef(new Map<object, CompactTrayWork>());
  const [trayWork, setTrayWork] = useState<CompactTrayWork | null>(null);
  const holdWork = useCallback(
    (holder: object, work: CompactTrayWork | null) => {
      const holders = trayWorkHolders.current;
      if (work) holders.set(holder, work);
      else holders.delete(holder);
      const first = holders.values().next();
      setTrayWork(first.done ? null : first.value);
    },
    []
  );
  // A joint's manually selected type and a motion's edited range live in
  // the card itself. Keep its portal mounted behind inspection pages.
  const coveredTrayKey =
    trayWork?.keptUnderPage && isInspectPage(state.stack.at(-1)?.key)
      ? (trayEntry?.key ?? null)
      : null;
  const traySlot = useMemo<CompactTraySlot>(
    () => ({
      page: trayPage,
      pageHost: trayPageOnTop || coveredTrayKey ? trayPageHost : null,
      openPage(key, title) {
        trayTitles.current.set(key, title);
        // One tray page at a time: another one open goes first. A sheet
        // raised to full stays there.
        const full = stateRef.current.detent === 'full';
        if (stateRef.current.stack.length > 0) dispatch({ type: 'close' });
        dispatch({
          type: 'push',
          page: { key: `${TRAY_PAGE}${key}` },
          detent: full ? 'full' : 'half'
        });
      },
      closePage({ keepOver = false } = {}) {
        const { stack } = stateRef.current;
        const key = stack.find((page) => page.key.startsWith(TRAY_PAGE))?.key;
        dispatch(
          keepOver && key && key !== stack.at(-1)?.key
            ? { type: 'withdraw', key }
            : { type: 'close' }
        );
      },
      stageHost: trayStageHost,
      holdWork
    }),
    [
      dispatch,
      trayPage,
      coveredTrayKey,
      trayPageOnTop,
      trayPageHost,
      trayStageHost,
      holdWork
    ]
  );
  // Back from a tray page (its Back, Escape, or the page closing itself)
  // lowers the sheet to the tray's peek, unless the workspace has content
  // of its own in the sheet.
  const lastTrayPage = useRef<string | null>(null);
  useEffect(() => {
    const left = lastTrayPage.current !== null && trayPage === null;
    lastTrayPage.current = trayPage;
    if (
      left &&
      hasModeTray &&
      !hasSheetContent &&
      stateRef.current.stack.length === 0
    ) {
      dispatch({ type: 'set-detent', detent: 'peek' });
    }
  }, [dispatch, hasModeTray, hasSheetContent, trayPage]);

  // A drawing's sheet brings its own Fit.
  const fitShown = onFit !== undefined && workspaceMode !== 'drawing';

  const shell = () => chromeRef.current?.closest('.app-shell') ?? null;
  const panelBar = () => {
    const tabs = tabsRef.current;
    return tabs && !tabs.classList.contains('is-empty') ? tabs : null;
  };
  const background = useCallback(
    () => [
      shell()?.querySelector(':scope > .workspace'),
      headerRef.current,
      // The panel bar stays live over a full sheet: it is how the sheet's
      // panel changes (the sheet draws no segments while the bar stands).
      panelBar() ? null : tabsRef.current,
      floatRef.current
    ],
    []
  );
  // The notice host stands beside the sheet, outside the stage it makes
  // inert at full height: its Undo (a toast's, the status line's) is part
  // of the sheet's focus trap there.
  const noticeHostRef = useRef<HTMLDivElement | null>(null);
  const noticeHostCallback = useCallback(
    (element: HTMLDivElement | null) => {
      noticeHostRef.current = element;
      onNoticeHost?.(element);
    },
    [onNoticeHost]
  );
  const companions = useCallback(() => [noticeHostRef.current, panelBar()], []);
  const onHeight = useCallback((px: number) => {
    (shell() as HTMLElement | null)?.style.setProperty(
      '--compact-sheet-h',
      `${px}px`
    );
  }, []);
  useLayoutEffect(
    () => () => {
      (
        chromeRef.current?.closest('.app-shell') as HTMLElement | null
      )?.style.removeProperty('--compact-sheet-h');
    },
    []
  );

  // A command's Options open in the sheet's flow, under the bar: brought
  // into view as they open, rather than left below the sheet's fold.
  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const onToggle = (event: Event) => {
      const details = event.target;
      if (
        !(details instanceof HTMLDetailsElement) ||
        !details.open ||
        !details.classList.contains('in-place-command-options') ||
        !details.closest('.compact-sheet')
      ) {
        return;
      }
      // A tool's Options opened again: a lowering held up for a keypad or
      // a refusal is over, and the close that follows them decides anew.
      if (details.hasAttribute(TRAY_OPTIONS_ATTRIBUTE)) {
        pendingLower.current = false;
      }
      const body = details.closest<HTMLElement>('.compact-sheet-body');
      if (!body) return;
      // Its top into view when it opened below the sheet's fold, just
      // under the tray row pinned over it.
      const room = body.getBoundingClientRect();
      const pinned =
        body.querySelector('.compact-tray-row')?.getBoundingClientRect()
          .bottom ?? room.top;
      const top = details.getBoundingClientRect().top;
      if (top > room.bottom - 96) {
        body.scrollTop += top - Math.max(room.top, pinned) - 8;
      }
    };
    // `toggle` does not bubble.
    chrome.addEventListener('toggle', onToggle, true);
    return () => chrome.removeEventListener('toggle', onToggle, true);
  }, []);

  // A disabled verb's reason stands under the tray row: tapped at peek,
  // the sheet comes up to half to show it, and goes back to the height the
  // person chose with it (sheetState's temporary raise), even when All
  // tools opened and closed meanwhile.
  const trayReasonUp = useRef(false);
  const onTrayReason = useCallback(
    (shown: boolean) => {
      trayReasonUp.current = shown;
      dispatch(
        shown
          ? { type: 'raise', detent: 'half', temporary: true }
          : { type: 'lower' }
      );
    },
    [dispatch]
  );

  const push = (key: CompactPage, detent?: 'half' | 'full') =>
    dispatch({ type: 'push', page: { key }, ...(detent ? { detent } : {}) });
  const closePages = () => dispatch({ type: 'close' });
  // The inspection palette's pages: one at a time, standing over whatever
  // the sheet holds (a tray's page, More) rather than closing it, so an
  // Assemble card, Measure's picks or a running command's input are there
  // again behind Back. At half (a sheet pulled to full stays there).
  // Pressed again while on top, the page goes. Over a page whose work
  // would not outlive being covered (a parameter's keypad draft), it says
  // why instead.
  const openInspectPage = (
    key: typeof INSPECT_DISPLAY_PAGE | typeof INSPECT_SECTION_PAGE
  ) => {
    const current = stateRef.current;
    const top = current.stack.at(-1)?.key;
    if (top === key) {
      dispatch({ type: 'pop' });
      return;
    }
    if (trayWork && !trayWork.keptUnderPage && !isInspectPage(top)) {
      inspect?.onReason?.(trayWork.reason);
      return;
    }
    if (isInspectPage(top)) dispatch({ type: 'pop' });
    dispatch({
      type: 'push',
      page: { key },
      detent: current.detent === 'full' ? 'full' : 'half'
    });
  };
  /** The palette's page goes, back to what it stood over. */
  const closeInspectPage = () => {
    if (isInspectPage(stateRef.current.stack.at(-1)?.key)) {
      dispatch({ type: 'pop' });
    }
  };
  // More is open when it is the page in view: under a panel opened over
  // it, its button brings More back (with Search) instead of shutting the
  // sheet.
  const moreOpen = state.stack.at(-1)?.key === 'more';
  const projectOpen = state.stack.some((page) => page.key === 'project');
  const allToolsOpen = state.stack.some((page) => page.key === 'all-tools');
  // The sheet holds nothing but the mode's tray: no content of the
  // workspace's, no running tool's row, no keypad.
  const trayOnly =
    trayShown && !hasSheetContent && !commandRowPresent && !keypadUp;
  // The camera keeps the model where the sheet leaves it in view. Two
  // sheets it leaves alone: a phone's held upright under a running tool,
  // whose picks and handles stay where they were tapped (the viewer lifts a
  // covered handle clear itself), and the tray come up for a line saying
  // why a verb is off. A keypad typing into an open page (Tweak's
  // parameters) is neither: the model is what the value previews on.
  const sideSheet = useMediaQuery(COMPACT_SIDE_SHEET_MEDIA);
  const stageHasModel = workspaceMode !== 'drawing';
  useStageRoom({
    root: chromeRef,
    request: panels.onStageCovered,
    stands:
      stageHasModel && (state.detent === 'half' || state.detent === 'full'),
    asks:
      state.detent === 'half' &&
      !(trayOnly && state.stack.length === 0) &&
      (tablet ||
        sideSheet ||
        !(
          commandRowPresent ||
          (keypadUp && (sketch !== null || state.stack.length === 0))
        )),
    turns: stageHasModel && !sketch,
    tablet: tabletLayout
  });
  // Build's tray pulled up opens All tools at the height it was pulled to:
  // the tray alone at half or full was a row over blank space (the space
  // review; the owner's choice).
  //
  // A running tool's row pulled up opens its Options, at the height it was
  // pulled to: the row raised alone stood over blank space with a second
  // Close above its Cancel (the iPhone review). A tool with nothing to set
  // holds at peek, as a tray alone does (`canRowRaise`, `holdFittingRow`).
  const onRowRaise =
    build !== null && trayOnly
      ? (detent: 'half' | 'full') => {
          push('all-tools', detent);
          return true;
        }
      : commandRowPresent
        ? (detent: 'half' | 'full') => {
            const options = compactTrayOptions(chromeRef.current);
            if (!options) return false;
            if (!options.open) options.open = true;
            dispatch({ type: 'raise', detent });
            return true;
          }
        : undefined;
  const canRowRaise = commandRowPresent
    ? () => compactTrayOptions(chromeRef.current) !== null
    : undefined;
  // What that pull shows as it comes up: All tools, tile by tile under the
  // finger, so letting go only settles what is already in view.
  const rowRaisePreview =
    onRowRaise && build && trayOnly
      ? {
          title: 'All tools',
          content: <AllToolsSheet build={build} onLaunch={() => undefined} />
        }
      : undefined;
  // A page over a sheet that holds only its tray, pulled down to peek, goes
  // back to the tray's row: the pull down undoes the pull up, rather than
  // leaving the page's head over a sliver of it.
  const onPageLower =
    trayOnly && state.stack.length > 0 ? () => closePages() : undefined;
  // A page leaving a sheet that holds only its tray takes it back to peek,
  // wherever the page found it: a page opened over a raised sheet left the
  // tray standing at half over blank space when it went.
  const stackDepth = state.stack.length;
  const lastStackDepth = useRef(stackDepth);
  useEffect(() => {
    const emptied = lastStackDepth.current > 0 && stackDepth === 0;
    lastStackDepth.current = stackDepth;
    // A disabled verb's reason, still up under the tray, keeps its raise
    // until it goes (it lowers the sheet itself then).
    if (
      emptied &&
      trayOnly &&
      !trayReasonUp.current &&
      stateRef.current.detent !== 'peek'
    ) {
      dispatch({ type: 'set-detent', detent: 'peek' });
    }
  }, [dispatch, stackDepth, trayOnly]);

  // The pick cleared under its page (a tap on empty stage, an undo): the
  // page would only say Nothing picked over the stage, so it goes, and the
  // tray comes back to be picked from again.
  const selectionOpen = state.stack.some((page) => page.key === 'selection');
  const picked = selectionLabel !== null && selectionLabel !== undefined;
  useEffect(() => {
    if (selectionOpen && !picked) dispatch({ type: 'close' });
  }, [dispatch, picked, selectionOpen]);

  // A new mode's tray comes in, rather than its row of tools swapping in
  // one cut under the finger that chose it.
  const traySlotRef = useRef<HTMLDivElement | null>(null);
  const lastMode = useRef(workspaceMode);
  useEffect(() => {
    if (lastMode.current === workspaceMode) return;
    lastMode.current = workspaceMode;
    // The palette's pages belong to no mode's tray: a new mode starts
    // without them, as it starts without the last tray's.
    if (stateRef.current.stack.some((page) => isInspectPage(page.key))) {
      dispatch({ type: 'close' });
    }
    // More (and Project, which it opens in place) and All tools are
    // menus over the mode left behind: switched from the header, they stood
    // over the new mode's tools until dismissed (the iPhone audit). They
    // go; a panel they stood over stays.
    dispatch({ type: 'drop', keys: MODE_TRANSIENT_PAGES });
    const slot = traySlotRef.current;
    if (!slot) return;
    slot.classList.remove('is-entering');
    // Restarts the entrance when modes change again before it ends.
    void slot.offsetWidth;
    slot.classList.add('is-entering');
  }, [dispatch, workspaceMode]);

  // While a section pick is armed the stage is the control: the palette's
  // Section page goes down (back to what it stood over), and comes back
  // once the pick lands or is cancelled (as View's tray does with its own),
  // in the mode the pick was armed in only: another mode starts without
  // the palette's pages, and Draw has no palette at all.
  const sectionPicking = inspect?.section.picking === true;
  const inspectShown = inspect !== null;
  const pickContext = useRef({ mode: workspaceMode, inspectShown });
  pickContext.current = { mode: workspaceMode, inspectShown };
  const reopenSectionPageIn = useRef<string | null>(null);
  useEffect(() => {
    if (sectionPicking) {
      if (stateRef.current.stack.at(-1)?.key === INSPECT_SECTION_PAGE) {
        reopenSectionPageIn.current = pickContext.current.mode;
        dispatch({ type: 'pop' });
      }
    } else if (reopenSectionPageIn.current !== null) {
      const armedIn = reopenSectionPageIn.current;
      reopenSectionPageIn.current = null;
      const { mode, inspectShown: shown } = pickContext.current;
      if (armedIn === mode && shown) {
        dispatch({
          type: 'push',
          page: { key: INSPECT_SECTION_PAGE },
          detent: 'half'
        });
      }
    }
  }, [dispatch, sectionPicking]);

  // The bottom bar's panels (Diagnostics stays behind the header's warning
  // count). A sketch takes the shell over, so it has no bar.
  const panelTabs = panels.available.filter(
    (id): id is CompactPanelId => id !== 'diagnostics'
  );
  const panelBarShown = !sketch && panelTabs.length > 0;

  // The panel sheet follows the workspace's open panel (every route to a
  // panel sets it), and a sheet put away by Back, Close or Escape shuts it.
  const panelsInStack = state.stack.some(
    (page) => page.key === PANEL_SHEET_PAGE
  );
  // Keep the left thumb's targets stationary beside a side inspector.
  // When docked below, put the switcher in reach on the sheet instead.
  const wide = useMediaQuery('(min-width: 900px) and (orientation: landscape)');
  const panelInspector =
    tablet &&
    state.stack.at(-1)?.key === PANEL_SHEET_PAGE &&
    (state.detent === 'half' || state.detent === 'full');
  const panelSegments = panelInspector && !wide;
  const pinBuild =
    panelInspector && state.detent === 'half' && build !== null && trayOnly;
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const panelsWereInStack = useRef(false);
  const panelOpen = panels.open;
  const onPanelOpen = panels.onOpen;
  // An edit started from a panel (a History row) stands in for the panel,
  // which comes back, where it was scrolled to, once the edit is applied or
  // cancelled; its button stays lit meanwhile. The panel used to be gone,
  // so the next feature began with opening History again (the iPad review).
  // One started on the model goes back to the model.
  const [editedFrom, setEditedFrom] = useState<CompactPanelId | null>(null);
  const lastPanel = useRef<CompactPanelId | null>(null);
  const panelScroll = useRef(0);
  useEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    // `scroll` does not bubble.
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.dataset.page === PANEL_SHEET_PAGE &&
        panelsRef.current.open !== null
      ) {
        panelScroll.current = target.scrollTop;
      }
    };
    chrome.addEventListener('scroll', onScroll, true);
    return () => chrome.removeEventListener('scroll', onScroll, true);
  }, []);
  useEffect(() => {
    if (panelOpen !== null) {
      if (lastPanel.current !== panelOpen) panelScroll.current = 0;
      lastPanel.current = panelOpen;
      setEditedFrom(null);
    }
  }, [panelOpen]);
  // The edit over: back to the panel it came from, unless a sketch, Measure
  // or another mode took over from it.
  // A step edited on the model (a cut, a fillet) reports its row a render
  // after the panel shuts, so the workspace's own word for it counts too.
  const stepEditing = hasSheetContent || panels.editing === true;
  const editing = stepEditing || Boolean(sketch);
  // Its own frame, not the effect's: opening the panel re-runs that effect,
  // whose cleanup took back the scroll before the page was there to scroll.
  const scrollBackFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollBackFrame.current), []);
  const measureOn = build?.measure?.on === true;
  useEffect(() => {
    if (editedFrom === null) return;
    if (sketch || build === null) {
      setEditedFrom(null);
      return;
    }
    if (editing) return;
    // Measure ended the edit to take its place: the panel would cover it.
    if (measureOn) {
      setEditedFrom(null);
      return;
    }
    const top = panelScroll.current;
    onPanelOpen(editedFrom);
    // Two frames: the panel's page, then its rows.
    cancelAnimationFrame(scrollBackFrame.current);
    scrollBackFrame.current = requestAnimationFrame(() => {
      scrollBackFrame.current = requestAnimationFrame(() => {
        const body = chromeRef.current?.querySelector<HTMLElement>(
          `.compact-sheet-body[data-page="${PANEL_SHEET_PAGE}"]`
        );
        if (body && top > 0) body.scrollTop = top;
      });
    });
    // `onPanelOpen` is a new function each render: only the edit's end
    // brings the panel back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build === null, editedFrom, editing, measureOn, sketch]);
  useEffect(() => {
    if (panelsWereInStack.current && !panelsInStack) {
      panelsWereInStack.current = false;
      if (panelOpen !== null) onPanelOpen(null);
      return;
    }
    panelsWereInStack.current = panelsInStack;
    if (panelOpen !== null && !panelsInStack) {
      dispatch({ type: 'push', page: { key: PANEL_SHEET_PAGE } });
    } else if (panelOpen === null && panelsInStack) {
      // Shut from outside the sheet: an edit, a tool or an inspector started
      // from a panel (a History tap). Every page goes with it, so More, under
      // Panels, never covers the edit form that took its place. A panel put
      // away on purpose (`shutPanel`) has left the stack already, so the end
      // of an edit it was opened over does not bring it back.
      dispatch({ type: 'leave' });
      if (stepEditing && build !== null) setEditedFrom(lastPanel.current);
    }
    // What the sheet holds is read as the panel shuts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, onPanelOpen, panelOpen, panelsInStack]);

  /**
   * The panel put away by its own button, or by the key that hides the
   * panels: the page leaves the sheet first, as Close's does, and the
   * workspace hears of it from that.
   */
  const shutPanel = useCallback(() => {
    const { stack } = stateRef.current;
    // Shut over Measure's page, the panel goes back to it, as its Back
    // does: shut with every page, it would switch Measure off.
    const overMeasure =
      stack.at(-1)?.key === PANEL_SHEET_PAGE &&
      stack.some((page) => page.key === MEASURE_PAGE);
    dispatch(overMeasure ? { type: 'pop' } : { type: 'leave', toRoot: true });
  }, [dispatch]);
  useEffect(() => {
    const shell = chromeRef.current?.closest('.app-shell');
    if (!shell) return;
    shell.addEventListener(COMPACT_PANEL_SHUT_EVENT, shutPanel);
    return () => shell.removeEventListener(COMPACT_PANEL_SHUT_EVENT, shutPanel);
  }, [shutPanel]);

  /**
   * A panel's button: opens its panel, or shuts the one on top. Read
   * through refs, so the tray's Comments chip, drawn once per panel state,
   * never acts on a stale stack.
   */
  const togglePanel = useCallback(
    (id: CompactPanelId) => {
      const current = panelsRef.current;
      const { stack } = stateRef.current;
      // A page over the panels (More, a selection) gives way: the button
      // brings the panel back up rather than switching or shutting one out
      // of sight.
      const active = current.open === id;
      const onTop = stack.at(-1)?.key === PANEL_SHEET_PAGE;
      if (active && onTop) {
        shutPanel();
        return;
      }
      if (!onTop && stack.some((page) => page.key === PANEL_SHEET_PAGE)) {
        dispatch({ type: 'push', page: { key: PANEL_SHEET_PAGE } });
      }
      if (!active) current.onOpen(id);
    },
    [dispatch, shutPanel]
  );

  // Outside Build the panel bar held Comments alone: a whole bar under the
  // tray for one button. Comments ends the tray's row instead, one tap away
  // as before, and the bar goes (owner decision, 5 Dec 2026), held
  // landscape too: there the bar was 65 of the screen's 393px.
  const commentsInTray =
    panelBarShown &&
    build === null &&
    hasModeTray &&
    panelTabs.length === 1 &&
    panelTabs[0] === 'comments';
  const CommentsIcon = PANEL_ICONS.comments;
  const commentsOpen = panels.open === 'comments';
  const panelsLocked = panels.disabledReason;
  const inspectPalette = inspect !== null;
  // Measure opens its own page in place of the tray's (`useMeasurePage`):
  // over work that page holds, it says why instead of dropping the work.
  const paletteInspect: CompactInspectProps | null =
    inspect &&
    trayWork &&
    !inspect.measure.on &&
    !inspect.measure.disabledReason
      ? {
          ...inspect,
          measure: { ...inspect.measure, disabledReason: trayWork.reason }
        }
      : inspect;
  const trayValue = useMemo<CompactTraySlot>(
    () => ({
      ...traySlot,
      inspectPalette,
      iconOnly: tablet,
      trailing: commentsInTray ? (
        <button
          type="button"
          className="compact-tray-button compact-tray-panel"
          aria-label={COMPACT_PANEL_TITLES.comments}
          aria-pressed={commentsOpen}
          disabled={panelsLocked !== null}
          title={panelsLocked ?? COMPACT_PANEL_TITLES.comments}
          onClick={() => togglePanel('comments')}
          {...(tablet
            ? { [TOOL_NAME_ATTRIBUTE]: COMPACT_PANEL_TITLES.comments }
            : {})}
        >
          <CommentsIcon size={22} aria-hidden="true" />
          {tablet ? null : (
            <TrayCaption label={COMPACT_PANEL_TITLES.comments} />
          )}
        </button>
      ) : null
    }),
    [
      traySlot,
      inspectPalette,
      tablet,
      commentsInTray,
      commentsOpen,
      panelsLocked,
      togglePanel,
      CommentsIcon
    ]
  );

  // Each page is drawn from the workspace's state as it is now, so a row
  // disabled while the model was updating comes back when it finishes.
  const renderPage = (key: string): SheetPageView | null => {
    if (key.startsWith(TRAY_PAGE)) {
      const trayKey = key.slice(TRAY_PAGE.length);
      return {
        // The sketch's selection page names the pick as it is now: a paste
        // or an undo changes it under the open page.
        title:
          trayKey === SKETCH_SELECTION_PAGE
            ? (selectionLabel ?? 'Nothing picked')
            : (trayTitles.current.get(trayKey) ?? ''),
        // The tray draws the page's content in here (a portal), so it keeps
        // the tray's own state and handlers.
        content: <div ref={setTrayPageHost} className="compact-tray-page" />
      };
    }
    switch (key as CompactPage) {
      case 'project':
        return {
          title: 'Project & file',
          content: (
            <ProjectSheet
              projectName={projectName}
              fileCommands={fileCommands}
              project={project}
              done={closePages}
            />
          )
        };
      case 'more':
        return {
          title: 'More',
          content: (
            <MenuList
              label="More"
              rows={[
                // Always reachable here, even when the header is crowded.
                {
                  id: 'search',
                  label: 'Search',
                  icon: <Search size={18} />,
                  run: () => {
                    closePages();
                    onSearch();
                  }
                },
                // A shared link's visitor's way to keep the model, in any
                // mode: the regular top bar's labelled button, here. Its
                // owner is offered the project itself.
                ...(onOpenOwnProject
                  ? [
                      {
                        id: 'open-own-project',
                        label: 'My project',
                        icon: <FolderOpen size={18} />,
                        run: () => {
                          closePages();
                          onOpenOwnProject();
                        }
                      }
                    ]
                  : onMakeCopy
                    ? [
                        {
                          id: 'make-copy',
                          label: 'Make a copy',
                          icon: <Copy size={18} />,
                          run: () => {
                            closePages();
                            onMakeCopy();
                          }
                        }
                      ]
                    : []),
                {
                  id: 'settings',
                  label: 'Settings',
                  icon: <Settings size={18} />,
                  run: () => {
                    closePages();
                    onSettings();
                  }
                },
                {
                  id: 'help',
                  label: 'Help',
                  icon: <CircleHelp size={18} />,
                  run: () => {
                    closePages();
                    onHelp();
                  }
                },
                ...(onGuide
                  ? [
                      {
                        id: 'guide',
                        label: 'Guide',
                        icon: <MapIcon size={18} />,
                        run: () => {
                          closePages();
                          onGuide();
                        }
                      }
                    ]
                  : []),
                // Its name, then every File action under its own group:
                // a File list beside it held the same rows again, unsorted
                // (the settings review). The panels have the bar or the
                // rail, always in view.
                {
                  id: 'project',
                  label: 'Project & file',
                  icon: <SquarePen size={18} />,
                  drillIn: true,
                  run: () => push('project')
                },
                {
                  id: 'home',
                  label: 'All projects',
                  icon: <FolderOpen size={18} />,
                  run: () => {
                    closePages();
                    onHome();
                  }
                }
              ]}
            />
          )
        };
      case 'all-tools':
        return build
          ? {
              title: 'All tools',
              content: (
                <AllToolsSheet
                  build={build}
                  onLaunch={(tool) => {
                    closePages();
                    build.onLaunchTool(tool);
                  }}
                />
              )
            }
          : null;
      case INSPECT_DISPLAY_PAGE:
        return inspect
          ? {
              title: 'Display',
              content: (
                <>
                  <DisplayPage display={inspect.display} />
                  <ViewsPage
                    views={inspect.views}
                    onChosen={closeInspectPage}
                  />
                </>
              )
            }
          : null;
      case INSPECT_SECTION_PAGE:
        return inspect
          ? {
              title: 'Section',
              content: <SectionPage section={inspect.section} />
            }
          : null;
      case 'selection':
        return {
          title: selectionLabel ?? 'Nothing picked',
          content: selectionLabel ? (
            <CompactSelectionPage
              selection={selection}
              onDetails={
                hasSheetContent
                  ? () => {
                      // The pick's inspector is the sheet's own content.
                      closePages();
                      dispatch({ type: 'set-detent', detent: 'half' });
                    }
                  : null
              }
              onClear={
                onClearSelection
                  ? () => {
                      closePages();
                      onClearSelection();
                    }
                  : null
              }
              done={closePages}
            />
          ) : null
        };
      case PANEL_SHEET_PAGE:
        return {
          title: panels.open ? COMPACT_PANEL_TITLES[panels.open] : 'Panels',
          content: (
            <>
              {commentsInTray && panels.open === 'comments' ? (
                // The tray's Comments chip is under this page: its pressed
                // twin in the head, the solid accent of an on chip, shuts
                // Comments as the chip would.
                <SheetHeadAction>
                  <button
                    type="button"
                    className="compact-tray-button"
                    aria-label={COMPACT_PANEL_TITLES.comments}
                    aria-pressed="true"
                    onClick={() => panels.onOpen(null)}
                  >
                    <CommentsIcon size={20} aria-hidden="true" />
                  </button>
                </SheetHeadAction>
              ) : null}
              <CompactPanelSheet
                panels={
                  panelSegments &&
                  panels.warningCount === 0 &&
                  panels.open !== 'diagnostics'
                    ? { ...panels, available: panelTabs }
                    : panels
                }
                segments={panelSegments || !panelBarShown}
                showLabels={panelSegments}
              />
            </>
          )
        };
      default:
        return null;
    }
  };

  const [alertsOpen, setAlertsOpen] = useState(false);
  const pairedAlerts = Boolean(editRefusal && panels.warningCount > 0);
  const warnings = `${panels.warningCount} ${panels.warningCount === 1 ? 'warning' : 'warnings'}`;
  useEffect(() => {
    if (!pairedAlerts) setAlertsOpen(false);
  }, [pairedAlerts]);
  const reviewEdit = () => {
    // The edit returns as the sheet's content, with no page over it.
    dispatch({ type: 'leave' });
    editRefusal?.onReview();
  };
  const showDiagnostics = () => panels.onOpen('diagnostics');

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement | null>(null);
  const modeMenuId = useId();
  // The menu goes on a tap outside it, on Escape, and with the sketch
  // that takes the header over.
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!modeMenuRef.current?.contains(event.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () =>
      document.removeEventListener('pointerdown', onPointerDown, true);
  }, [modeMenuOpen]);
  useEffect(() => {
    if (sketch || tablet) setModeMenuOpen(false);
  }, [sketch, tablet]);
  useEffect(() => {
    if (!modeMenuOpen) return;
    // The current mode first; a list's querySelector would take the first
    // match in document order, which is View.
    const menu = modeMenuRef.current;
    (
      menu?.querySelector<HTMLElement>(
        '.compact-mode-item[aria-checked="true"]'
      ) ?? menu?.querySelector<HTMLElement>('.compact-mode-item:not(:disabled)')
    )?.focus();
  }, [modeMenuOpen]);
  const onModeMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setModeMenuOpen(false);
      modeMenuRef.current
        ?.querySelector<HTMLElement>('.compact-mode-button')
        ?.focus();
      return;
    }
    const step =
      event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '.compact-mode-item:not(:disabled)'
      )
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + step + items.length) % items.length]?.focus();
  };

  const openSelection = () => {
    if (sketch) {
      // A sketch's pick: its editor and actions are the tray's page.
      if (trayPage === SKETCH_SELECTION_PAGE) traySlot.closePage();
      else
        traySlot.openPage(SKETCH_SELECTION_PAGE, selectionLabel ?? 'Selection');
      return;
    }
    if (!selectionLabel) return;
    push('selection');
  };

  // A shared link's visitor sees only the modes the link opens, as on the
  // top bar; with one, there is nothing to switch.
  const modes =
    sketch && !tablet
      ? // A sketch takes over a phone's shell: Finish, not a mode, leaves it.
        // A tablet has the room, and keeps the switch where it stands.
        []
      : shareLink
        ? WORKSPACE_MODE_OPTIONS.filter(
            ({ mode }) => modeLockedReason(mode) === null
          )
        : WORKSPACE_MODE_OPTIONS;
  const historyButtons = (
    <div className="compact-history" role="group" aria-label="History">
      <button
        type="button"
        className="compact-float-button"
        aria-label="Undo"
        disabled={!canUndo}
        onClick={onUndo}
      >
        <Undo2 size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="compact-float-button"
        aria-label="Redo"
        disabled={!canRedo}
        onClick={onRedo}
      >
        <Redo2 size={20} aria-hidden="true" />
      </button>
    </div>
  );
  const presentation = WORKSPACE_SAVE_STATE_PRESENTATION[saveState];
  const currentMode =
    WORKSPACE_MODE_OPTIONS.find(({ mode }) => mode === workspaceMode) ??
    WORKSPACE_MODE_OPTIONS[0]!;

  return (
    <div ref={chromeCallback} className="compact-chrome">
      {alertsOpen && pairedAlerts ? (
        <CompactActionSheet
          menu={{
            x: 0,
            y: 0,
            heading: 'Project alerts',
            items: [
              {
                id: 'edit',
                label: 'Edit not applied',
                detail: 'Reopen edit',
                icon: <PencilOff size={20} />
              },
              {
                id: 'diagnostics',
                label: warnings,
                detail: 'Show Diagnostics',
                icon: <AlertTriangle size={20} />
              }
            ]
          }}
          onSelect={(id) => (id === 'edit' ? reviewEdit() : showDiagnostics())}
          onClose={() => setAlertsOpen(false)}
        />
      ) : null}
      {modeMenuOpen ? (
        // Takes the tap that closes the menu, so it never lands on the
        // model (a pick) or a tray under it.
        <div
          className="compact-mode-scrim"
          aria-hidden="true"
          onClick={() => setModeMenuOpen(false)}
        />
      ) : null}
      <header ref={headerRef} className="compact-header" {...OWN_ENTER}>
        <div className="compact-project-group">
          <button
            type="button"
            className="compact-icon-button"
            aria-label="Back to projects"
            onClick={onHome}
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </button>
          {sketch ? (
            <div className="compact-title">
              <h1 className="compact-project-name">{sketch.name}</h1>
              <span
                className={`compact-save-dot compact-solve-dot is-${
                  sketch.solve?.tone ?? 'unsolved'
                }`}
                role="img"
                aria-label={`Sketch state: ${sketch.solve?.label ?? 'not solved yet'}`}
                title={sketch.solve?.label ?? 'Not solved yet'}
              />
            </div>
          ) : (
            <div className="compact-title">
              <h1 className="compact-project-name">
                {/* The name opens the project sheet: rename, properties,
                sharing, revisions, export and import, units, storage. */}
                <button
                  type="button"
                  className="compact-project-button"
                  aria-expanded={projectOpen}
                  aria-describedby={projectNameHintId}
                  onClick={() => (projectOpen ? closePages() : push('project'))}
                >
                  {projectName}
                </button>
              </h1>
              <span id={projectNameHintId} className="visually-hidden">
                Opens the project sheet
              </span>
              <span
                className={`compact-save-dot is-${saveTone(saveState)}`}
                role="img"
                aria-label={presentation.topBarLabel}
                title={presentation.title}
              />
            </div>
          )}
        </div>
        {tablet && modes.length > 1 ? (
          <div
            className="tablet-modes"
            role="group"
            aria-label="Workspace mode"
          >
            {modes.map(({ mode, label, Icon }) => {
              const reason = modeLockedReason(mode);
              return (
                <button
                  type="button"
                  key={mode}
                  disabled={reason !== null}
                  aria-label={label}
                  aria-pressed={workspaceMode === mode}
                  title={reason ?? MODE_MENU_HINTS[mode]}
                  onClick={() => {
                    if (mode !== workspaceMode) {
                      closePages();
                      onWorkspaceMode(mode);
                    }
                  }}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="compact-actions">
          {sketch ? (
            <button
              type="button"
              className="compact-finish-button"
              aria-label="Finish sketch"
              onClick={sketch.onFinish}
            >
              <Check size={20} aria-hidden="true" />
              <span aria-hidden="true">Finish</span>
            </button>
          ) : null}
          {editRefusal || panels.warningCount > 0 ? (
            <div className="compact-alerts">
              {pairedAlerts ? (
                <button
                  type="button"
                  className="compact-refusal-chip"
                  aria-label={`Project alerts: edit not applied, ${warnings}`}
                  aria-haspopup="menu"
                  aria-expanded={alertsOpen}
                  onClick={() => setAlertsOpen(true)}
                >
                  <AlertTriangle size={18} aria-hidden="true" />
                  <span className="compact-warning-count mono">
                    {panels.warningCount + 1}
                  </span>
                </button>
              ) : editRefusal ? (
                <button
                  type="button"
                  className="compact-refusal-chip"
                  aria-label="Edit not applied: reopen it"
                  title={`${editRefusal.message} Reopen the edit to see why.`}
                  onClick={reviewEdit}
                >
                  <PencilOff size={19} aria-hidden="true" />
                  <span className="compact-refusal-text">Edit not applied</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="compact-warning-badge"
                  aria-label={`${warnings}: show Diagnostics`}
                  onClick={showDiagnostics}
                >
                  <AlertTriangle size={18} aria-hidden="true" />
                  <span className="compact-warning-count mono">
                    {panels.warningCount}
                  </span>
                </button>
              )}
            </div>
          ) : null}
          {!searchOpen &&
          // A phone's alert takes Search's place; a tablet has room for both.
          (tablet || (!editRefusal && !panels.warningCount)) ? (
            <button
              type="button"
              className="compact-icon-button compact-quick-search"
              aria-label="Search commands"
              onClick={() => {
                closePages();
                onSearch();
              }}
            >
              <Search size={21} aria-hidden="true" />
            </button>
          ) : null}
          {searchOpen && onCloseSearch ? (
            // The full-screen search covers the stage and the tabs: its way
            // out by touch stands where it was opened.
            <button
              type="button"
              className="compact-icon-button"
              aria-label="Close the command bar"
              aria-expanded="true"
              onClick={onCloseSearch}
            >
              <X size={22} aria-hidden="true" />
            </button>
          ) : null}
          {!tablet && modes.length > 1 ? (
            // The mode, as a menu in the header: the bottom bar is the
            // panels' now.
            <div
              className="compact-mode-switch"
              ref={modeMenuRef}
              onBlur={(event) => {
                // Focus leaving the pill or its menu (Tab or Shift+Tab out)
                // puts the menu away, as a menu does.
                const next = event.relatedTarget;
                if (
                  modeMenuOpen &&
                  next instanceof Node &&
                  !event.currentTarget.contains(next)
                ) {
                  setModeMenuOpen(false);
                }
              }}
            >
              <button
                type="button"
                className="compact-mode-button"
                aria-label={`Workspace mode: ${currentMode.label}`}
                aria-haspopup="menu"
                aria-expanded={modeMenuOpen}
                aria-controls={modeMenuId}
                onClick={() => setModeMenuOpen((open) => !open)}
              >
                <currentMode.Icon size={18} aria-hidden="true" />
                <span className="compact-mode-label" aria-hidden="true">
                  {currentMode.label}
                </span>
                <ChevronDown
                  size={16}
                  aria-hidden="true"
                  className="compact-mode-chevron"
                />
              </button>
              {modeMenuOpen ? (
                <div
                  id={modeMenuId}
                  className="compact-mode-menu"
                  role="menu"
                  aria-label="Workspace mode"
                  onKeyDown={onModeMenuKeyDown}
                >
                  {modes.map(({ mode, label, hint, Icon }) => {
                    const line = MODE_MENU_HINTS[mode] || hint;
                    const reason = modeLockedReason(mode);
                    const active = workspaceMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className={`compact-mode-item${active ? ' active' : ''}`}
                        disabled={reason !== null}
                        title={reason ?? undefined}
                        onClick={() => {
                          setModeMenuOpen(false);
                          // The picked item unmounts: the focus goes back to
                          // the pill, not to the page.
                          modeMenuRef.current
                            ?.querySelector<HTMLElement>('.compact-mode-button')
                            ?.focus();
                          if (mode !== workspaceMode) onWorkspaceMode(mode);
                        }}
                      >
                        <Icon size={20} aria-hidden="true" />
                        <span className="compact-mode-item-text">
                          <span className="compact-mode-item-label">
                            {label}
                          </span>
                          <span className="compact-mode-item-hint">
                            {reason ?? line}
                          </span>
                        </span>
                        {active ? (
                          <Check
                            size={18}
                            aria-hidden="true"
                            className="compact-mode-item-check"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
          <button
            type="button"
            className="compact-icon-button"
            aria-label="More"
            aria-expanded={moreOpen}
            onClick={() => (moreOpen ? closePages() : push('more'))}
          >
            <Ellipsis size={22} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="compact-stage-layer">
        <div ref={floatRef} className="compact-stage-controls" {...OWN_ENTER}>
          {historyButtons}
          {pinBuild ? (
            <ContextTray
              iconOnly={tablet}
              build={build}
              allToolsOpen={false}
              onAllTools={() => push('all-tools', 'half')}
              onLaunch={closePages}
            />
          ) : null}
          {analysisKind && !analysisPanelShown ? (
            <button
              type="button"
              className="compact-analysis-chip"
              aria-label={`Turn off ${ANALYSIS_LABELS[analysisKind].toLowerCase()} analysis`}
              onClick={() => analysisRuntime.off()}
            >
              <span className="compact-selection-dot" aria-hidden="true" />
              <span className="compact-selection-text" aria-hidden="true">
                {ANALYSIS_LABELS[analysisKind]}
              </span>
              <X size={18} aria-hidden="true" />
            </button>
          ) : null}
          {selectionLabel ? (
            <button
              type="button"
              className="compact-selection-chip"
              aria-label={`Selection: ${selectionLabel}`}
              onClick={openSelection}
            >
              <span className="compact-selection-dot" aria-hidden="true" />
              <span className="compact-selection-text">{selectionLabel}</span>
            </button>
          ) : null}
          {/* Last, at the row's end, whatever else the row holds: with a
              face picked, or a tool or a page up, the part is most likely
              to have left the stage, and its place went to the chip. */}
          {fitShown ? (
            <button
              type="button"
              className="compact-float-button compact-fit"
              aria-label="Fit view"
              onClick={onFit}
            >
              <Maximize2 size={20} aria-hidden="true" />
            </button>
          ) : null}
          {/* A tray's row on the stage (the sketch's relations), over the
              undo pair and the chip: last, so it wraps to a row above. */}
          <div ref={setTrayStageHost} className="compact-stage-tray" />
        </div>
        {inspect ? (
          <InspectPalette
            inspect={paletteInspect ?? inspect}
            frame={tablet ? 'tablet' : 'phone'}
            hidden={sheetFull || searchOpen || workspaceMode === 'drawing'}
            sketchOpen={Boolean(sketch)}
            displayOpen={state.stack.at(-1)?.key === INSPECT_DISPLAY_PAGE}
            onDisplay={() => openInspectPage(INSPECT_DISPLAY_PAGE)}
            onSectionPage={() => openInspectPage(INSPECT_SECTION_PAGE)}
            promptHost={trayStageHost}
            row={[
              fitShown ? 'fit' : '',
              selectionLabel ?? '',
              analysisKind && !analysisPanelShown ? analysisKind : ''
            ].join('|')}
          />
        ) : null}
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot={hasRoot}
          renderPage={renderPage}
          coveredPageKey={coveredTrayKey}
          reducedMotion={reducedMotion}
          background={background}
          companions={companions}
          onHeight={onHeight}
          onRowRaise={onRowRaise}
          rowRaisePreview={rowRaisePreview}
          onPageLower={onPageLower}
          canRowRaise={canRowRaise}
          holdFittingRow={trayOnly || commandRowPresent || rowOnly}
          foot={
            <div
              ref={setKeypadFoot}
              className="compact-keypad-host compact-sheet-foot"
              {...{ [SHEET_OVERLAY_ATTRIBUTE]: '' }}
            />
          }
        >
          {/* Outside the tray's slot, which goes while a docked panel pins
              Build's tray to the stage: the page still follows Measure. */}
          {build ? (
            <CompactTrayContext.Provider value={trayValue}>
              <BuildMeasurePage measure={build.measure} />
            </CompactTrayContext.Provider>
          ) : null}
          {/* The mode's tray first: the row the sheet shows at peek. A
              running command's bar brings its own row, and a card (an edit,
              Measure, the sketch's planes) its own heading, which stands in
              for it: Build's tray goes, and View's or Tweak's waits, hidden,
              with its state, until that ends. */}
          {trayShown && !pinBuild ? (
            <CompactTrayContext.Provider value={trayValue}>
              <div
                ref={traySlotRef}
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget) {
                    event.currentTarget.classList.remove('is-entering');
                  }
                }}
                className={`compact-tray-slot${
                  hasModeTray && !hasSheetContent && !commandRowPresent
                    ? ' is-alone'
                    : ''
                }`}
                hidden={commandRowPresent || cardShown}
              >
                {build ? (
                  commandRowPresent || cardShown ? null : (
                    <ContextTray
                      iconOnly={tablet}
                      build={build}
                      allToolsOpen={allToolsOpen}
                      onAllTools={() =>
                        allToolsOpen
                          ? closePages()
                          : push('all-tools', tablet ? 'half' : 'full')
                      }
                      onReason={onTrayReason}
                    />
                  )
                ) : (
                  <Suspense fallback={null}>{tray}</Suspense>
                )}
              </div>
            </CompactTrayContext.Provider>
          ) : null}
          {/* The in-place command bar lands here (WorkspaceReadout), first:
              its step and Done are what a running command needs in reach. */}
          <div ref={onCommandRowHost} className="compact-command-row" />
          {/* The keypad, as the sheet's content under the tray row. */}
          <div
            ref={setKeypadHost}
            className="compact-keypad-host"
            {...{ [SHEET_OVERLAY_ATTRIBUTE]: '' }}
          />
          {sheetContent}
        </BottomSheet>
        {/* The action notice (a delete's Undo): over the sheet and outside
            the stage, which is inert while the sheet stands at full. */}
        <div
          ref={noticeHostCallback}
          className="compact-notice-host"
          {...{ [SHEET_OVERLAY_ATTRIBUTE]: '' }}
        />
      </div>

      {panelBarShown && !commentsInTray && !panelSegments ? (
        <nav
          ref={tabsRef}
          className="compact-tabs"
          {...OWN_ENTER}
          role="group"
          aria-label="Panels"
          // An iPad's rail is icons alone: their names stand beside it.
          {...(tablet ? { [TOOL_NAMES_SIDE_ATTRIBUTE]: 'right' } : {})}
        >
          {panelTabs.map((id) => {
            const Icon = PANEL_ICONS[id];
            const active = panels.open === id || editedFrom === id;
            return (
              <button
                key={id}
                type="button"
                className={`compact-tab${active ? ' active' : ''}`}
                aria-label={COMPACT_PANEL_TITLES[id]}
                aria-pressed={active}
                disabled={panels.disabledReason !== null}
                title={panels.disabledReason ?? undefined}
                onClick={() => togglePanel(id)}
                {...(tablet
                  ? { [TOOL_NAME_ATTRIBUTE]: COMPACT_PANEL_TITLES[id] }
                  : {})}
              >
                <Icon size={22} aria-hidden="true" />
                {tablet ? null : (
                  <span className="compact-tab-label" aria-hidden="true">
                    {COMPACT_PANEL_TITLES[id]}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      ) : (
        <span
          ref={tabsRef}
          className="compact-tabs is-empty"
          aria-hidden="true"
        />
      )}

      <ToolNames root={chromeElement} mode={toolNamesMode} />
    </div>
  );
}
