import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  type ReactNode
} from 'react';
import type { WorkspaceMode } from '../../lib/panelState';
import type { RequestClearStage } from '../../lib/autoCamera';
import type {
  SelectionCalloutVerb,
  SelectionCalloutVerbId
} from '../../lib/selectionCallout';
import type { CompactPanelId } from './panelSheet';
import type { WorkspaceSaveState } from '../../lib/cloudProjectAutosave';
import type { CommandContext } from '../../lib/commandContext';
import type { ToolAvailability, ToolId } from '../../lib/tools';
import type { PaletteCommand } from '../CommandBar';
import type { TopBarProps } from '../TopBar';
import type { UnusedMeshPayloadsProps } from '../UnusedMeshPayloads';
import type {
  CompactDisplayControls,
  CompactSectionControls,
  CompactViewsControls
} from './inspectPages';

/**
 * Where an in-place command's bar goes in the compact workspace (U12 slice
 * 2): into the bottom sheet rather than the stage's foot. The shell provides
 * the sheet's host element; `WorkspaceReadout` portals its command row there
 * and reports whether one is up, which tells the sheet it has content.
 * Absent (the regular workspace), the row stays where it always was.
 */
export interface CompactCommandRowSlot {
  host: HTMLElement | null;
  report(present: boolean): void;
  /**
   * Where a running command's bar, drawn as the tray, takes the keypad: in
   * the bar under its pinned row (U12 slice 4), so the keypad scrolls under
   * Cancel and Done rather than pushing them out of the sheet. Null when the
   * bar goes.
   */
  keypadSlot?(element: HTMLElement | null): void;
}

export const CompactCommandRowContext =
  createContext<CompactCommandRowSlot | null>(null);

/**
 * Marks what owns its own keys and focus inside or over the compact sheet
 * (the numeric keypad's hosts): the sheet neither pulls focus out of it
 * nor takes its Escape.
 */
export const SHEET_OVERLAY_ATTRIBUTE = 'data-sheet-overlay';

/**
 * Marks the row of an open sheet page that the keypad is typing into, which
 * the sheet scrolls into view over the pad.
 */
export const EDITED_ROW_ATTRIBUTE = 'data-edited-row';

/** The compact sheet's command-row host, or null in the regular workspace. */
export function useCompactCommandRowHost(present: boolean): HTMLElement | null {
  const slot = useContext(CompactCommandRowContext);
  const report = slot?.report;
  useLayoutEffect(() => {
    if (!report) return;
    report(present);
    return () => report(false);
  }, [report, present]);
  return slot?.host ?? null;
}

/** Whether this is drawn inside the compact workspace's shell (U12). */
export function useInCompactShell(): boolean {
  return useContext(CompactCommandRowContext) !== null;
}

/**
 * Whether a running command's bar is drawn as the compact sheet's tray (U12
 * slice 4): one pinned row of the tool's icon, its step, Options, Cancel and
 * Done, with everything else in the sheet's flow under it. False on the
 * regular stage, where the bar keeps its own layout.
 */
export const CompactCommandTrayContext = createContext(false);

export function useCompactCommandTray(): boolean {
  return useContext(CompactCommandTrayContext);
}

/** The tray bar's ref for its keypad slot; a no-op outside the tray. */
export function useCompactKeypadSlot(): (element: HTMLElement | null) => void {
  const slot = useContext(CompactCommandRowContext);
  const tray = useContext(CompactCommandTrayContext);
  const keypadSlot = slot?.keypadSlot;
  return useCallback(
    (element: HTMLElement | null) => {
      if (tray) keypadSlot?.(element);
    },
    [keypadSlot, tray]
  );
}

/**
 * Asks the compact sheet holding `from` to stand at least this high: a
 * bar's Options, a refusal or the keypad need room the tray row has not.
 * A DOM event, so a command drawn anywhere in the sheet can ask without
 * knowing the sheet; outside one it goes nowhere.
 */
export const COMPACT_SHEET_RAISE_EVENT = 'openzcad:compact-sheet-raise';

export type CompactSheetRaise = 'half' | 'full';

export function raiseCompactSheet(
  from: Element | null,
  detent: CompactSheetRaise = 'half'
): void {
  from?.dispatchEvent(
    new CustomEvent<CompactSheetRaise>(COMPACT_SHEET_RAISE_EVENT, {
      bubbles: true,
      detail: detent
    })
  );
}

/**
 * Tells the compact sheet holding `from` that the room it was raised for
 * has gone (a running tool's Options closed from its row): a sheet standing
 * over its tray row alone comes back down to peek, rather than staying up
 * over blank space. A page open over the row keeps its height. Outside a
 * sheet it goes nowhere.
 *
 * A keypad or a refusal still in the sheet keeps the room until it goes:
 * the lowering waits for it. Its `reason`:
 * - `options`: the Options closed from the row;
 * - `keypad`: they closed for the keypad, which takes their room;
 * - `settled`: a refusal went, so a lowering it held up may go ahead.
 */
export const COMPACT_SHEET_LOWER_EVENT = 'openzcad:compact-sheet-lower';

export type CompactSheetLowerReason = 'options' | 'keypad' | 'settled';

export interface CompactSheetLower {
  reason: CompactSheetLowerReason;
}

export function lowerCompactSheet(
  from: Element | null,
  reason: CompactSheetLowerReason = 'options'
): void {
  from?.dispatchEvent(
    new CustomEvent<CompactSheetLower>(COMPACT_SHEET_LOWER_EVENT, {
      bubbles: true,
      detail: { reason }
    })
  );
}

/**
 * Marks a tool's Options closed because the keypad took over from them
 * (a value's button there), so their closing hands the sheet's room to
 * the keypad rather than giving it back.
 */
export const KEYPAD_HANDOFF_ATTRIBUTE = 'data-keypad-handoff';

/**
 * Marks the disclosure a running tool's tray row opens as its Options
 * (`compactTrayOptions`), apart from any other it draws (a refusal's
 * Technical details).
 */
export const TRAY_OPTIONS_ATTRIBUTE = 'data-tray-options';

/**
 * The Options of the running tool drawn as the tray in `root`'s sheet (its
 * root page, not a page over it), or null when there is none: a tool with
 * nothing to set, or no tool running.
 */
export function compactTrayOptions(
  root: ParentNode | null | undefined
): HTMLDetailsElement | null {
  return (
    root?.querySelector<HTMLDetailsElement>(
      '.compact-sheet > .compact-sheet-body:not([data-page]) .in-place-command.is-tray > details[data-tray-options]'
    ) ?? null
  );
}

/**
 * Asks the compact sheet of the shell holding `from` to come down from full
 * height to half (U12 review), so the stage it holds inert takes focus and
 * taps again. What a global key opens on the stage (the command bar, the
 * assistant) asks first, from the keymap, so it opens usable. Below full it
 * does nothing; outside a compact shell it goes nowhere.
 */
export const COMPACT_SHEET_YIELD_EVENT = 'openzcad:compact-sheet-yield';

export function yieldCompactSheet(from: Element | null): void {
  from
    ?.closest('.app-shell')
    ?.dispatchEvent(new CustomEvent(COMPACT_SHEET_YIELD_EVENT));
}

/**
 * Asks the compact shell to put its open panel away as the panel's own
 * button does, for the key that hides the panels. Shut through the
 * workspace's state alone, it reads as handed over to the edit running
 * under it, and comes back when that edit ends.
 */
export const COMPACT_PANEL_SHUT_EVENT = 'openzcad:compact-panel-shut';

export function shutCompactPanel(): void {
  document
    .querySelector('.app-shell[data-shell="compact"]')
    ?.dispatchEvent(new CustomEvent(COMPACT_PANEL_SHUT_EVENT));
}

/**
 * The compact frame is up but its chrome (loaded lazily) has not yet given
 * the host: what goes there waits rather than drawing on the stage first.
 */
export const COMPACT_OVERLAY_HOST_PENDING = 'pending';

export type CompactOverlayHost =
  HTMLElement | typeof COMPACT_OVERLAY_HOST_PENDING | null;

/**
 * Where what must stay usable over the compact sheet at any height goes (U12
 * slice 2): the numeric keypad. The stage is inert while the sheet stands at
 * full, so a keypad drawn on it could be neither focused nor tapped; the
 * compact chrome provides a host outside the stage instead. Null in the
 * regular workspace, where the keypad stays on the stage.
 */
export const CompactOverlayHostContext =
  createContext<CompactOverlayHost>(null);

/**
 * The compact overlay host; `COMPACT_OVERLAY_HOST_PENDING` while the compact
 * frame waits for it; null in the regular workspace.
 */
export function useCompactOverlayHost(): CompactOverlayHost {
  return useContext(CompactOverlayHostContext);
}

/**
 * Where the action notice (a delete's Undo, as `ToastHost` draws it) goes in
 * the compact workspace: a host on the sheet's own layer, over the sheet and
 * outside the stage. The stage is inert while the sheet stands at full, so a
 * notice drawn on it could be neither tapped nor focused there. Null in the
 * regular workspace and until the compact chrome is up, where the notice
 * stays on the stage.
 */
export const CompactNoticeHostContext = createContext<HTMLElement | null>(null);

/** The compact notice host; null in the regular workspace. */
export function useCompactNoticeHost(): HTMLElement | null {
  return useContext(CompactNoticeHostContext);
}

/**
 * Where the status line ("Added box." and its Undo, as `WorkspaceReadout`
 * draws it) goes while the compact sheet stands at full height: the notice
 * host, outside the stage the full sheet makes inert, so its Undo still
 * takes a tap and focus there. Null at peek and half, where the status line
 * stays on the stage as it was (nothing else floats over the model), and in
 * the regular workspace.
 */
export const CompactStatusHostContext = createContext<HTMLElement | null>(null);

/** The status line's host over a full compact sheet, or null. */
export function useCompactStatusHost(): HTMLElement | null {
  return useContext(CompactStatusHostContext);
}

/**
 * Marks what the compact sheet made inert while it stands at full height
 * (U12 slice 5). The workspace keymap reads it: a stage held behind the
 * sheet is out of reach of the model's keys, but the global ones (Ctrl+\,
 * Ctrl+K, Undo and the rest) still apply, as they do over the regular
 * workspace's panels.
 */
export const SHEET_INERT_ATTRIBUTE = 'data-sheet-inert';

/**
 * What the compact workspace's own controls need from the workspace: every
 * one runs a handler the regular workspace already has.
 */
export interface CompactChromeProps {
  projectName: string;
  saveState: WorkspaceSaveState;
  workspaceMode: WorkspaceMode;
  /** Why each mode is locked, or null where it is open. */
  modeLockedReason(mode: WorkspaceMode): string | null;
  /** A shared link shows only the modes it opens, as the top bar does. */
  shareLink: boolean;
  onWorkspaceMode(mode: WorkspaceMode): void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  /** Available when there is a model to frame. */
  onFit?(): void;
  onHome(): void;
  onSearch(): void;
  onSettings(): void;
  onHelp(): void;
  /** Brings the modeling guide back from its first step (More › Modeling guide). */
  onGuide?(): void;
  /**
   * The command search is open: the header's search button closes it, as
   * the full-screen search has no other way out by touch.
   */
  searchOpen?: boolean;
  onCloseSearch?(): void;
  /** What the project sheet holds beyond the File menu's actions. */
  project?: CompactProjectSheet | null;
  /** The File menu's actions, as the command bar lists them. */
  fileCommands: readonly PaletteCommand[];
  /** The current pick's name, or null with nothing picked. */
  selectionLabel: string | null;
  onClearSelection?(): void;
  /**
   * A shared link's visitor: copy the model into a project of their own.
   * Offered whenever the regular top bar offers it, whatever the link's
   * mode; absent outside a share session.
   */
  onMakeCopy?(): void;
  /**
   * The signed-in viewer owns the shared project: More offers it in place
   * of Make a copy, as the regular top bar does.
   */
  onOpenOwnProject?(): void;
  reducedMotion: boolean;
  /** The panel sheet (slice 5): History, Objects and the rest. */
  panels: CompactPanels;
  /** What the selection sheet offers for the current pick (slice 5). */
  selection: CompactSelectionSheet | null;
  /**
   * The top bar's "Edit not applied": the latest refused edit, with the
   * handler that brings it back (its message, its form and the value
   * tried). Null while there is none.
   */
  editRefusal: { message: string; onReview(): void } | null;
  /**
   * Build's tray at rest (U12 slice 4): the suggested verbs and the All
   * tools sheet. Null outside Build, while a sketch is open and while
   * modeling is locked, where the tray has nothing of Build's to offer.
   */
  build?: CompactBuildProps | null;
  /**
   * An open sketch (U12 slice 6), which takes over the shell: the header
   * names the sketch with its solve state and Finish, the mode tabs go, and
   * the sketch's tray (the workspace's `compactTray`) stands at peek. The
   * selection chip opens the tray's selection page. Null outside a sketch.
   */
  sketch?: CompactSketchChrome | null;
  /**
   * The floating inspection palette (U12, U13): Display, Measure and
   * Section in every 3D mode, without leaving it. Null where the stage
   * shows no model to inspect (Draw) or outside the compact workspace.
   */
  inspect?: CompactInspectProps | null;
}

/**
 * What the inspection palette runs: the handlers View's tray, bar and rail
 * already run, so the palette and the tray can never drift apart.
 */
export interface CompactInspectProps {
  measure: {
    on: boolean;
    toggle(next: boolean): void;
    /**
     * Why Measure cannot start now (a sketch open, a command with input
     * of its own running), or null. Starting it would end that command
     * and its unapplied input with it, so the palette says why instead.
     */
    disabledReason?: string | null;
  };
  section: CompactSectionControls;
  display: CompactDisplayControls;
  views: CompactViewsControls;
  /** Says a refusal in the status line, as the rails' refusals are. */
  onReason?(reason: string): void;
}

/** What the compact header shows of an open sketch. */
export interface CompactSketchChrome {
  name: string;
  /** The last solve's state, or null before one has run. */
  solve: { tone: 'ok' | 'info' | 'warn'; label: string } | null;
  onFinish(): void;
}

/**
 * The sketch tray's page for the current pick: the entity's editor and the
 * selection's actions (select all, copy, paste). The selection chip opens it.
 */
export const SKETCH_SELECTION_PAGE = 'sketch-selection';

/**
 * The panel sheet (U12 slice 5): one segmented sheet page for the model
 * panels and Comments. The workspace holds which panel is open, so every
 * route to a panel (More, the command bar, Ctrl+\, the warning count)
 * opens the same page.
 */
export interface CompactPanels {
  /** The panel shown, or null while the sheet is shut. */
  open: CompactPanelId | null;
  /** The segments on offer, in order. */
  available: readonly CompactPanelId[];
  /** Why the panels cannot open now (a mode without them), or null. */
  disabledReason: string | null;
  /** The open panel's body, drawn from the workspace's current state. */
  content: ReactNode;
  /** Opens a panel, or shuts the sheet with null. */
  onOpen(panel: CompactPanelId | null): void;
  /**
   * A feature is being edited in place, its row on its way to the sheet: a
   * panel it was opened from comes back once the edit is over.
   */
  editing?: boolean;
  /** Warnings on the model; the header's count opens Diagnostics. */
  warningCount: number;
  /**
   * Asks for the model to be kept clear of the compact sheet, and for the
   * room back once it has gone (`useStageRoom`); the viewer reframes only if
   * part of the model is covered. The returned call takes a request back.
   */
  onStageCovered?: RequestClearStage;
}

/** One action the selection sheet offers. */
export interface CompactSelectionAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Why it cannot run now, shown in place of running it; null runs. */
  disabledReason?: string | null;
  run(): void;
}

/**
 * The selection sheet (U12 slice 5): the pick's verbs as the verb rail
 * offers them, the picks a double-click makes on the regular stage, and
 * the selection filter.
 */
export interface CompactSelectionSheet {
  /** The verb rail's verbs for the pick, as the rail draws them. */
  verbs: readonly SelectionCalloutVerb[];
  onVerb(id: SelectionCalloutVerbId): void;
  /** Select body, Select connected: each only where it applies. */
  picks: readonly CompactSelectionAction[];
  filter: {
    options: readonly { id: string; label: string }[];
    /** The filter in force. */
    current: string;
    onChange(id: string): void;
  } | null;
}

/** A stored file the File menu lists, ready to save. */
export interface CompactStoredFile {
  id: string;
  name: string;
  /** Its kind and size, as the File menu words them. */
  detail: string;
  download(): void;
}

/**
 * The project sheet (U12 slice 10), opened by a tap on the header's project
 * name: everything the regular workspace keeps in the top bar's name field,
 * the File menu and the library tile's Properties. Every action runs the
 * handler the regular workspace already has; the File menu's own rows come
 * from `fileCommands`.
 */
export interface CompactProjectSheet {
  /** Why the project cannot be renamed here, or null where it can. */
  renameDisabledReason: string | null;
  onRename(name: string): void;
  /** Opens the project's Properties; null where there are none to show. */
  onProperties: (() => void) | null;
  /** Project sharing, or the way to sign in for it; null where it is off. */
  share: { label: string; run(): void } | null;
  /** The comments pinned to the model; null where they are off. */
  onComments: (() => void) | null;
  /** The File menu's Units row and Convert stored units…. */
  displayUnits: TopBarProps['displayUnits'] | null;
  /** IGES shares the File menu's STEP row. */
  exportIges: {
    disabledReason: string | null;
    /** The mesh references IGES leaves out, named before it runs (#2102). */
    note?: string | null;
    run(): void;
  } | null;
  /**
   * #2097, #2102: the sheet is open, so STEP and IGES read the kernel's
   * plan of their export; the returned function says it closed.
   */
  onExactExportShown?(): () => void;
  /** Imports kept only on this device, to archive to the account. */
  archiveLocalSources: {
    count: number;
    disabledReason: string | null;
    run(): void;
  } | null;
  storedFiles: readonly CompactStoredFile[];
  /** The File menu's clean-up of unused mesh files, where the owner has one. */
  meshCleanup?: UnusedMeshPayloadsProps;
  /** The account's storage, in Settings; null signed out. */
  onStorage: (() => void) | null;
}

/** What Build's tray and its All tools sheet need from the workspace. */
export interface CompactBuildProps {
  /** What is picked, as the verb rail reads it: the tray suggests for it. */
  context: CommandContext;
  /**
   * The pick's own verbs, which take the tools' place while something is
   * picked, as on the verb rail; null with nothing picked.
   */
  pick: {
    verbs: readonly SelectionCalloutVerb[];
    /** Whether the verb can run now (the rail's hold rule). */
    enabled(verb: SelectionCalloutVerb): boolean;
    onVerb(id: SelectionCalloutVerbId): void;
  } | null;
  availability: ToolAvailability;
  /** The tool running now, lit in the All tools sheet. */
  activeTool: ToolId | null;
  /** Recently launched tools, newest first: they lead the suggestions. */
  recentTools: readonly ToolId[];
  /** The verb rail's pins, which lead All tools before anything is used. */
  pinnedTools: readonly ToolId[];
  /** Launches a tool through the workspace's own launch path. */
  onLaunchTool(tool: ToolId): void;
  /** Measure's page, the one View's and Tweak's trays open. */
  measure?: CompactMeasure;
}

/** Measure, shared by every mode: the workbench while Measure is on. */
export interface CompactMeasure {
  on: boolean;
  toggle(next: boolean): void;
  /** The measurement workbench, present while Measure is on. */
  dock: ReactNode;
}

/**
 * A mode's tray in the compact sheet (U12 slice 7): View's and Tweak's verbs
 * at peek, each opening a page over the tray. The compact chrome provides
 * this to the tray it draws; the tray draws its open page's content into
 * `pageHost` (a portal), so the page carries the sheet's Back, title and
 * Escape like any page in the back stack. Null outside a tray.
 */
export interface CompactTraySlot {
  /** The page open over the tray, by the tray's own key, or null. */
  page: string | null;
  /** Where that page's content goes while the sheet draws it, else null. */
  pageHost: HTMLElement | null;
  /** Opens a page over the tray at half height; `title` heads the sheet. */
  openPage(key: string, title: string): void;
  /**
   * Back to the tray, the sheet at peek. With `keepOver`, a page standing
   * over it (History, Display) stays, at its height.
   */
  closePage(options?: { keepOver?: boolean }): void;
  /**
   * Where the tray draws what stands on the stage just above the sheet
   * (the sketch's relations row), or null until the stage layer is up.
   */
  stageHost: HTMLElement | null;
  /**
   * What the tray's row ends with, after its own verbs: the Comments chip,
   * where the panel bar would hold Comments alone (a phone held upright,
   * outside Build), so the row is the one bar at the foot. Null otherwise.
   */
  trailing?: ReactNode;
  /**
   * The inspection palette stands on the stage (`InspectPalette`): it says
   * an armed section pick's prompt, so a tray leaves that to it.
   */
  inspectPalette?: boolean;
  /**
   * An iPad's tray (U13): fixed-size icons with no word under them, each
   * name shown beside its button on demand, or always (`ToolNames`), as
   * Build's tray does.
   */
  iconOnly?: boolean;
  /**
   * Says (or, with null, withdraws) the work the tray's open page holds
   * that leaving it would drop (`useTrayWork` in `CompactTray`). `holder`
   * tells several holders apart.
   */
  holdWork?(holder: object, work: CompactTrayWork | null): void;
}

/**
 * Work a tray's open page holds that leaving the page would drop: an
 * Assemble card being set up, a parameter's keypad draft. Measure, which
 * opens a page of its own in the page's place, says `reason` instead of
 * starting; the inspection palette's pages, which stand over it, say it
 * too unless the work outlives being covered (`keptUnderPage`).
 */
export interface CompactTrayWork {
  reason: string;
  /** The work is kept while another page stands over its page. */
  keptUnderPage?: boolean;
}

export const CompactTrayContext = createContext<CompactTraySlot | null>(null);

/** The tray's page controls; null outside the compact sheet's tray. */
export function useCompactTray(): CompactTraySlot | null {
  return useContext(CompactTrayContext);
}

/**
 * Where a mode that keeps its own state on the stage draws its tray (U12
 * slice 9: Draw). The drawing workspace owns its sheets, tools and
 * selection, so its tray cannot be drawn by the workspace the way View's
 * and Tweak's are: the compact sheet's tray slot holds an anchor element
 * instead, and the drawing workspace portals its tray there, under the
 * tray's own page controls. The compact frame provides this slot (null in
 * the regular workspace, which is how the drawing workspace knows which
 * layout it is in); `host` is null until the anchor is up.
 */
export interface CompactTrayHost {
  element: HTMLElement;
  tray: CompactTraySlot;
}

export interface CompactTrayHostSlot {
  host: CompactTrayHost | null;
  setHost(host: CompactTrayHost | null): void;
}

export const CompactTrayHostContext = createContext<CompactTrayHostSlot | null>(
  null
);

/** The compact frame's tray host slot; null in the regular workspace. */
export function useCompactTrayHost(): CompactTrayHostSlot | null {
  return useContext(CompactTrayHostContext);
}

/**
 * Where the analysis panel (M09's legend, provenance and limits) goes in the
 * compact workspace: View's Display page provides a host, and the viewer
 * draws the panel there rather than over the stage's foot, where the sheet
 * stands. Null in the regular workspace.
 */
export interface CompactAnalysisSlot {
  host: HTMLElement | null;
  setHost(element: HTMLElement | null): void;
}

export const CompactAnalysisSlotContext =
  createContext<CompactAnalysisSlot | null>(null);
