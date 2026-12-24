import {
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref
} from 'react';
import { OVERLAY_EXIT_MS, useDelayedUnmount } from '../hooks/useDelayedUnmount';
import {
  ParameterDefinitionProvider,
  type ParameterDefinition
} from './forms/parameterDefinition';
import { lazyWithStaleChunkNotice } from '../lib/staleChunk';
import {
  TABLET_FRAME_QUERY,
  useLayoutPreference
} from '../hooks/useWorkspaceShell';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { markDocumentCompact } from '../lib/compactDocument';
import { watchShellKeyboard } from '../lib/keyboardInset';
import { WorkspacePending } from './WorkspaceLoading';
import {
  CompactAnalysisSlotContext,
  CompactCommandRowContext,
  COMPACT_OVERLAY_HOST_PENDING,
  CompactNoticeHostContext,
  CompactStatusHostContext,
  CompactOverlayHostContext,
  CompactTrayHostContext,
  type CompactChromeProps,
  type CompactTrayHost
} from './compact/compactSlots';

// The compact workspace's chrome (U12 slice 2) loads only where it is in
// force, so the regular workspace's entry chunk does not carry it.
const LazyCompactWorkspace = lazyWithStaleChunkNotice(
  () => import('./compact/CompactWorkspace')
);

// Off the entry chunk, which has no room left; it mounts long before anyone
// could have started dragging a file toward the window. Offline, its load
// waits for the connection rather than failing the whole workspace.
const LazyFileDropTarget = lazyWithStaleChunkNotice(() =>
  import('./FileDropTarget').then((module) => ({
    default: module.FileDropTarget
  }))
);

/**
 * A floating panel that can play an exit. While `closing` it is `inert` —
 * gone as far as input goes — and it gives up focus on the commit that
 * starts the exit. Inert alone is not enough: the browser only moves focus
 * out of an inert subtree at its next rendering update, so a key pressed
 * straight after the Escape that closed the inspector still landed in the
 * inspector's field, typing a shortcut into a form on its way out instead of
 * reaching the workspace. Focus goes to the body, where an unmount would
 * have left it.
 */
function ExitingFloat({
  className,
  closing,
  children
}: {
  className: string;
  closing: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (
      closing &&
      active instanceof HTMLElement &&
      ref.current?.contains(active)
    ) {
      active.blur();
    }
  }, [closing]);
  return (
    <div
      ref={ref}
      className={className}
      inert={closing}
      aria-hidden={closing || undefined}
    >
      {children}
    </div>
  );
}

interface AppShellProps {
  topBar: ReactNode;
  /** Floating strip over the viewport: a direct-mode strip, or View's bar. */
  toolBar: ReactNode;
  /**
   * The workspace column, floating over the viewport's left edge; null
   * removes it, which is what View mode does.
   */
  sidebar: ReactNode | null;
  viewer: ReactNode;
  /**
   * The command card of the moment — the direct-manipulation tool card, or
   * the closed-profile quick action — at the top of the right lane, over
   * the inspector. One anchor for every command card: it used to float over
   * the viewport's top edge, where it covered the model browser's rows.
   * Null gives the slot back.
   */
  command?: ReactNode | null;
  /** Contextual properties panel; null hides it and gives the space back. */
  inspector: ReactNode | null;
  /**
   * The inspector holds a command's form (a tool's create card) rather than
   * a selection's properties. It then owns the lane's height and a panel in
   * the phone lane gives way under it: a Hole card got 304 px of its 817 at
   * 1280×720, with its Create button and its refusal below the fold.
   */
  inspectorOwnsLane?: boolean;
  /**
   * The model panels' docks (`PanelDock`): each dock's columns against its
   * screen edge, the floating windows and the unpinned panel beside the
   * instrument rail, over the viewport. The rails and the lanes step inward
   * by the docks' widths.
   */
  panels?: ReactNode | null;
  /**
   * At a phone-width stage nothing docks: the one panel that shows takes the
   * right lane under the command card and the inspector, as the model drawer
   * did. Null while no panel shows there.
   */
  panelLane?: ReactNode | null;
  /**
   * The assistant's conversation, floating over the viewport above the search
   * bar. Null removes it entirely — what the assistant setting does.
   */
  assistant: ReactNode | null;
  /**
   * Hides the conversation without unmounting it. A direct manipulation mode
   * hides it, but the panel holds the conversation and any request still
   * streaming, so it has to stay mounted underneath.
   */
  assistantHidden?: boolean;
  /**
   * A deliberate collapse: the stream is tucked away behind the prompt line,
   * which keeps the conversation and shows a dot for replies that land.
   */
  assistantCollapsed?: boolean;
  /** The user's panel widths, in CSS pixels, published to the layout. */
  sidebarWidth: number;
  assistantWidth: number;
  /**
   * The workspace element, so a drag can write the width straight to the grid
   * for the duration of the gesture instead of re-rendering the editor.
   */
  workspaceRef?: Ref<HTMLElement>;
  /** The column's splitter. The assistant floats, so it has none. */
  sidebarResizer?: ReactNode;
  /** The status toast and the activity log, over the viewport. */
  readout?: ReactNode;
  /**
   * A workspace that takes the whole stage over the viewport (the D01
   * drawing sheet). The viewer stays mounted beneath it, so returning to the
   * model costs no rebuild of the 3D scene.
   */
  stage?: ReactNode;
  overlays?: ReactNode;
  /**
   * Files dropped on the viewer area from outside the page. Absent, the
   * area is not a drop target and the browser keeps its default.
   */
  onDropFiles?(files: File[]): void;
  /** Files dropped while a dialog is open, which are not imported. */
  onRefuseDroppedFiles?(): void;
  /**
   * Lets every expression field in the workspace define a parameter it
   * names before one exists. Absent, a field only reports the unknown name.
   */
  parameterDefinition?: ParameterDefinition | null;
  /**
   * The compact workspace (U12 slice 2): present, the shell draws a header,
   * mode tabs, the stage's floating controls and one bottom sheet instead of
   * the regular chrome, and the command card, the inspector, the in-place
   * command bar and the phone lane's panel go into that sheet. Every slot is
   * filled exactly as for the regular workspace.
   *
   * `commandOnStage`: the command card's work is a handle on the model (a
   * sketch region's Extrude arrow and its value). The sheet then comes up at
   * peek, as for a running tool's row alone, so the handle it asks to be
   * dragged is in view rather than under the card; the card is a drag up.
   */
  compact?:
    | (CompactChromeProps & {
        sheetKey: string;
        commandOnStage?: boolean;
        planePrompt?: boolean;
      })
    | null;
  /**
   * The compact workspace's tray for the mode (U12 slice 7: View's and
   * Tweak's), drawn as the sheet's row at peek with its pages over it.
   * Ignored by the regular workspace.
   */
  compactTray?: ReactNode | null;
}

/**
 * Workspace layout frame: the viewer fills the workspace, and everything else
 * — the top islands, the column, the inspector, the panels, the assistant —
 * floats over it, so the viewport keeps its full size while modeling; there
 * is no status bar.
 */
export function AppShell({
  topBar,
  toolBar,
  sidebar,
  viewer,
  command = null,
  inspectorOwnsLane = false,
  inspector,
  panels = null,
  panelLane = null,
  assistant,
  assistantHidden = false,
  assistantCollapsed = false,
  sidebarWidth,
  assistantWidth,
  workspaceRef,
  sidebarResizer,
  readout,
  stage = null,
  overlays,
  onDropFiles,
  onRefuseDroppedFiles,
  parameterDefinition = null,
  compact = null,
  compactTray = null
}: AppShellProps) {
  if (compact) {
    return (
      <CompactAppShell
        compact={compact}
        compactTray={compactTray}
        topBar={topBar}
        toolBar={toolBar}
        sidebar={sidebar}
        viewer={viewer}
        command={command}
        inspector={inspector}
        panels={panels}
        panelLane={panelLane}
        assistant={assistant}
        assistantHidden={assistantHidden}
        assistantCollapsed={assistantCollapsed}
        sidebarWidth={sidebarWidth}
        assistantWidth={assistantWidth}
        workspaceRef={workspaceRef}
        readout={readout}
        stage={stage}
        overlays={overlays}
        onDropFiles={onDropFiles}
        onRefuseDroppedFiles={onRefuseDroppedFiles}
        parameterDefinition={parameterDefinition}
      />
    );
  }
  return (
    <RegularAppShell
      topBar={topBar}
      toolBar={toolBar}
      sidebar={sidebar}
      viewer={viewer}
      command={command}
      inspectorOwnsLane={inspectorOwnsLane}
      inspector={inspector}
      panels={panels}
      panelLane={panelLane}
      assistant={assistant}
      assistantHidden={assistantHidden}
      assistantCollapsed={assistantCollapsed}
      sidebarWidth={sidebarWidth}
      assistantWidth={assistantWidth}
      workspaceRef={workspaceRef}
      sidebarResizer={sidebarResizer}
      readout={readout}
      stage={stage}
      overlays={overlays}
      onDropFiles={onDropFiles}
      onRefuseDroppedFiles={onRefuseDroppedFiles}
      parameterDefinition={parameterDefinition}
    />
  );
}

/**
 * The compact frame: the same stage and slots under a header, over mode
 * tabs, with one bottom sheet. The rails, the Tools drawer and the docks are
 * hidden by `compact-shell.css`; the right lane's cards and the phone lane's
 * panel are the sheet's content rather than islands.
 */
function CompactAppShell({
  compact,
  compactTray = null,
  topBar,
  toolBar,
  sidebar,
  viewer,
  command = null,
  inspector,
  panels = null,
  panelLane = null,
  assistant,
  assistantHidden = false,
  assistantCollapsed = false,
  sidebarWidth,
  assistantWidth,
  workspaceRef,
  readout,
  stage = null,
  overlays,
  onDropFiles,
  onRefuseDroppedFiles,
  parameterDefinition = null
}: AppShellProps & {
  compact: NonNullable<AppShellProps['compact']>;
}) {
  // Keep the tablet tools in wider Split View panes. Dock below the part
  // until there is room to put the inspector alongside it.
  // Only the chrome changes when a Split View pane crosses this boundary.
  const [layout] = useLayoutPreference();
  const roomy = useMediaQuery(TABLET_FRAME_QUERY);
  const tablet = layout === 'tablet' && roomy;
  const [commandRowHost, setCommandRowHost] = useState<HTMLElement | null>(
    null
  );
  const [commandRowPresent, setCommandRowPresent] = useState(false);
  const [overlayHost, setOverlayHost] = useState<HTMLElement | null>(null);
  const [noticeHost, setNoticeHost] = useState<HTMLElement | null>(null);
  // The sheet at full height: the status line joins the notice over it.
  const [sheetFull, setSheetFull] = useState(false);
  // A running command's bar, drawn as the tray, takes the keypad under its
  // pinned row (U12 slice 4).
  const [keypadSlot, setKeypadSlot] = useState<HTMLElement | null>(null);
  const [analysisHost, setAnalysisHost] = useState<HTMLElement | null>(null);
  const analysisSlot = useMemo(
    () => ({ host: analysisHost, setHost: setAnalysisHost }),
    [analysisHost]
  );
  // Draw's tray (U12 slice 9): the anchor the compact sheet's tray slot
  // holds, which the drawing workspace on the stage draws its tray into.
  const [trayHost, setTrayHost] = useState<CompactTrayHost | null>(null);
  const trayHostSlot = useMemo(
    () => ({ host: trayHost, setHost: setTrayHost }),
    [trayHost]
  );
  // Dialogs, menus and popovers portalled to the body sit outside the shell:
  // marking the document too gives them the compact tokens while the compact
  // workspace is up, and nothing once it leaves.
  useLayoutEffect(() => markDocumentCompact(), []);
  const shellRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => (shellRef.current ? watchShellKeyboard(shellRef.current) : undefined),
    []
  );
  const commandRowSlot = useMemo(
    () => ({
      host: commandRowHost,
      report: setCommandRowPresent,
      keypadSlot: setKeypadSlot
    }),
    [commandRowHost]
  );
  const {
    sheetKey,
    commandOnStage = false,
    planePrompt = false,
    ...chrome
  } = compact;
  const assistantDocked = Boolean(
    assistant && !assistantHidden && !assistantCollapsed
  );
  const widths = {
    '--sidebar-w': `${sidebarWidth}px`,
    '--assistant-w': `${assistantWidth}px`
  } as CSSProperties;
  const hasSheetContent = Boolean(
    command || inspector || panelLane || commandRowPresent
  );
  return (
    <ParameterDefinitionProvider value={parameterDefinition}>
      <CompactCommandRowContext.Provider value={commandRowSlot}>
        <CompactOverlayHostContext.Provider
          value={keypadSlot ?? overlayHost ?? COMPACT_OVERLAY_HOST_PENDING}
        >
          <CompactAnalysisSlotContext.Provider value={analysisSlot}>
            <CompactTrayHostContext.Provider value={trayHostSlot}>
              <CompactNoticeHostContext.Provider value={noticeHost}>
                <div
                  ref={shellRef}
                  className="app-shell column-layout"
                  data-shell="compact"
                  data-tablet-layout={layout === 'tablet' || undefined}
                  data-tablet={tablet || undefined}
                  // Always, so changing mode, opening a sketch or turning
                  // the phone never moves or repaints the header. The clear
                  // stage (lib/fitFrame) reads it too.
                  data-floating-header
                >
                  {/* Kept mounted for what it owns (its menus' file inputs, the
              rename field), and hidden: the compact header stands in. */}
                  {topBar}
                  <main
                    ref={workspaceRef}
                    className={`workspace no-sidebar column-layout${
                      assistantDocked ? ' with-assistant' : ''
                    }${sidebar ? ' has-column' : ''}`}
                    style={widths}
                  >
                    <div className="viewer-area">
                      {sidebar && (
                        <div className="workspace-column-float">{sidebar}</div>
                      )}
                      {viewer}
                      {stage && <div className="stage-takeover">{stage}</div>}
                      {toolBar && (
                        <div className="palette-float">{toolBar}</div>
                      )}
                      {panels}
                      <CompactStatusHostContext.Provider
                        value={sheetFull ? noticeHost : null}
                      >
                        {readout}
                      </CompactStatusHostContext.Provider>
                      {onDropFiles && (
                        <Suspense fallback={null}>
                          <LazyFileDropTarget
                            onDrop={onDropFiles}
                            onRefuse={onRefuseDroppedFiles}
                          />
                        </Suspense>
                      )}
                    </div>
                    {assistant}
                  </main>
                  {/* The opening screen waits for the bars: the first view is
                      framed clear of them, and with a model ready before
                      they had loaded it opened under the tray. */}
                  <Suspense fallback={<WorkspacePending />}>
                    <LazyCompactWorkspace
                      tablet={tablet}
                      tabletLayout={layout === 'tablet'}
                      {...chrome}
                      sheetKey={`${sheetKey}|${commandRowPresent ? 'row' : ''}`}
                      hasSheetContent={hasSheetContent}
                      commandRowPresent={commandRowPresent}
                      rowOnly={
                        (commandOnStage ||
                          // One row beside the model it is picked on: an
                          // iPad has the width for it.
                          (planePrompt && tablet) ||
                          (commandRowPresent && !command)) &&
                        !inspector &&
                        !panelLane
                      }
                      cardShown={Boolean(
                        (command && !commandOnStage) || inspector || panelLane
                      )}
                      tray={compactTray}
                      onCommandRowHost={setCommandRowHost}
                      onOverlayHost={setOverlayHost}
                      onNoticeHost={setNoticeHost}
                      onSheetFull={setSheetFull}
                      sheetContent={
                        hasSheetContent ? (
                          <>
                            {command && (
                              <div
                                className={`compact-sheet-card${
                                  commandOnStage ? ' is-on-stage' : ''
                                }`}
                              >
                                {command}
                              </div>
                            )}
                            {inspector && (
                              <div className="compact-sheet-card">
                                {inspector}
                              </div>
                            )}
                            {panelLane && (
                              <div className="compact-sheet-card">
                                {panelLane}
                              </div>
                            )}
                          </>
                        ) : null
                      }
                    />
                  </Suspense>
                  {overlays}
                </div>
              </CompactNoticeHostContext.Provider>
            </CompactTrayHostContext.Provider>
          </CompactAnalysisSlotContext.Provider>
        </CompactOverlayHostContext.Provider>
      </CompactCommandRowContext.Provider>
    </ParameterDefinitionProvider>
  );
}

function RegularAppShell({
  topBar,
  toolBar,
  sidebar,
  viewer,
  command = null,
  inspectorOwnsLane = false,
  inspector,
  panels = null,
  panelLane = null,
  assistant,
  assistantHidden = false,
  assistantCollapsed = false,
  sidebarWidth,
  assistantWidth,
  workspaceRef,
  sidebarResizer,
  readout,
  stage = null,
  overlays,
  onDropFiles,
  onRefuseDroppedFiles,
  parameterDefinition = null
}: Omit<AppShellProps, 'compact'>) {
  // The inspector fades out rather than vanishing. `has-inspector` still
  // follows the live prop, so the lane is released on the frame it closes.
  const inspectorExit = useDelayedUnmount(inspector || null, OVERLAY_EXIT_MS);
  // Changing mode slides the column and the strip off toward their edges
  // (view-mode.css) before they unmount.
  // While it is mounted, exit included, the workspace carries `has-column`,
  // which sizes the column as a rail (quiet-stage.css). Not the rail inside
  // it: that is a lazy chunk, and asking `:has(.command-rail)` of the whole
  // workspace drew a column-wide island until — or, missed, long after — it
  // arrived.
  const columnExit = useDelayedUnmount(sidebar || null, OVERLAY_EXIT_MS);
  const stripExit = useDelayedUnmount(toolBar || null, OVERLAY_EXIT_MS);
  const assistantDocked = Boolean(
    assistant && !assistantHidden && !assistantCollapsed
  );
  // The widths are custom properties rather than track sizes so the stylesheet
  // keeps the last word: it caps them against the window, and the narrow-screen
  // rules can ignore them entirely when the workspace stacks.
  const widths = {
    '--sidebar-w': `${sidebarWidth}px`,
    '--assistant-w': `${assistantWidth}px`
  } as CSSProperties;
  return (
    <ParameterDefinitionProvider value={parameterDefinition}>
      <div className="app-shell column-layout">
        {topBar}
        <main
          ref={workspaceRef}
          className={`workspace no-sidebar column-layout${
            assistantDocked ? ' with-assistant' : ''
          }${columnExit.rendered ? ' has-column' : ''}`}
          style={widths}
        >
          <div
            className={`viewer-area${inspector ? ' has-inspector' : ''}${
              inspector && inspectorOwnsLane ? ' inspector-owns-lane' : ''
            }${command ? ' has-command' : ''}${panelLane ? ' has-panel-lane' : ''}`}
          >
            {/* Ahead of the viewer in the document, though it floats over it:
              Tab reaches the modeling tools before the instrument rail and
              the view cube the viewer carries, which are how the model is
              looked at, not how it is made. Every island here is placed
              absolutely with its own stacking, so the order moves nothing
              on screen. */}
            {columnExit.rendered && (
              <ExitingFloat
                className={`workspace-column-float${columnExit.closing ? ' closing' : ''}`}
                closing={columnExit.closing}
              >
                {columnExit.rendered}
              </ExitingFloat>
            )}
            {viewer}
            {/* Over the viewer, under the toast lane: a takeover still
              reports through the same status readout. */}
            {stage && <div className="stage-takeover">{stage}</div>}
            {sidebar && sidebarResizer}
            {stripExit.rendered && (
              <ExitingFloat
                className={`palette-float${stripExit.closing ? ' closing' : ''}`}
                closing={stripExit.closing}
              >
                {stripExit.rendered}
              </ExitingFloat>
            )}
            {panels}
            {/* The right lane, inside the instrument rail: the command card,
              then the inspector, then (at a phone width) the one panel that
              shows, one column, so none of them pushes into the canvas or
              paints over another. The wrapper always renders and every slot
              keeps its place, so a card arriving or a panel opening never
              remounts an inspector form mid-edit. */}
            <div className="stage-right">
              {command && <div className="command-float">{command}</div>}
              {inspectorExit.rendered && (
                <ExitingFloat
                  // A panel reopened during its own exit is a fresh panel.
                  key={inspectorExit.generation}
                  className={`inspector-float${inspectorExit.closing ? ' closing' : ''}`}
                  closing={inspectorExit.closing}
                >
                  {inspectorExit.rendered}
                </ExitingFloat>
              )}
              {panelLane && <div className="panel-lane-float">{panelLane}</div>}
            </div>
            {readout}
            {onDropFiles && (
              <Suspense fallback={null}>
                <LazyFileDropTarget
                  onDrop={onDropFiles}
                  onRefuse={onRefuseDroppedFiles}
                />
              </Suspense>
            )}
          </div>
          {assistant}
        </main>
        {overlays}
      </div>
    </ParameterDefinitionProvider>
  );
}
