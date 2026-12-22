import {
  CAD_IMPORT_ACCEPT,
  CAD_IMPORT_FORMAT_LINE,
  cadImportTitle,
  fileAccept
} from '../lib/appleTouch';
import { ProjectImportButton } from './ProjectImportButton';
import { labelWithKey, useKeymap } from '../lib/keymap';
import { platformShortcutLabel } from '../lib/platformShortcut';
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import {
  Box,
  Check,
  CircleUserRound,
  CloudOff,
  Copy,
  Download,
  Files,
  FolderOpen,
  Info,
  Link2,
  LoaderCircle,
  Pencil,
  RotateCw,
  Ruler,
  MessageSquare,
  Save,
  Settings as SettingsIcon,
  TriangleAlert,
  Upload,
  UserPlus,
  Users
} from 'lucide-react';
import {
  avoidWindowsReservedName,
  displayLengthName,
  UNIT_SYSTEM_NAMES,
  type ArtifactRecord,
  type AuthSession,
  type UnitSystem
} from '@openzcad/shared';
import { BrandMark } from './BrandMark';
import { ChannelTag } from './ChannelTag';
import type { EncryptionIndicatorProps } from './EncryptionIndicator';
import { preloadableSlot } from './PreloadableSlot';
import { isEncryptedProject } from '../lib/api';
import type { WorkspaceMode } from '../lib/panelState';
import type { CollaborationStatus } from '../lib/useCollaboration';
import { COLLABORATION_LABELS } from '../lib/collaborationLabels';
import {
  listedStoredFiles,
  projectSharingOffered
} from '../lib/projectMenuGates';
import type { WorkspaceSaveState } from '../lib/cloudProjectAutosave';
import { WORKSPACE_SAVE_STATE_PRESENTATION } from '../lib/workspaceSaveStatePresentation';
import { StableLabel } from './StableLabel';
import { Tooltip } from './Tooltip';
import {
  ACCOUNT_LABEL_RESERVE,
  COLLABORATION_LABEL_RESERVE,
  WORKSPACE_MODE_OPTIONS,
  nextWorkspaceMode,
  saveGlyphFor,
  type SaveGlyph
} from '../lib/topBarPresentation';
import { createLazyPanel } from './LazyPanel';
import {
  NEW_VERSION_MESSAGE,
  STALE_CHUNK_MESSAGE,
  type ReloadPrompt
} from '../lib/staleChunk';
import type { UnusedMeshPayloadsProps } from './UnusedMeshPayloads';
import {
  EXACT_EXPORT_CHECKING,
  type ExactExportControls
} from '../lib/exactExportScope';

// Only an end-to-end encrypted project shows the lock, so a plaintext
// workspace never loads it: it waits in its own chunk, outside the entry
// chunk, which runs at its budget (`scripts/report-bundle-sizes.mjs`).
const EncryptionIndicator = preloadableSlot('Encryption status', () =>
  import('./EncryptionIndicator').then((module) => ({
    default: module.EncryptionIndicator
  }))
);

/** Loads the encryption lock ahead of its first render (tests, warm-up). */
export function preloadEncryptionIndicator(): Promise<void> {
  return EncryptionIndicator.preload();
}

const UnusedMeshPayloads = createLazyPanel<UnusedMeshPayloadsProps>(
  'Mesh cleanup',
  () => import('./UnusedMeshPayloads'),
  'menu-section'
);

/** What File › CNC DXF writes, when it can. */
const CNC_LAYOUT_TITLE =
  'Bodies laid flat as DXF outlines, one layer per height';

/**
 * What the save button says, per state. Every one of these except `saving`
 * means the work is already stored on this device — the wording differentiates
 * how far it has got beyond that, and never implies work is at risk when it is
 * not.
 */
export interface TopBarProps {
  projectName: string | null;
  units: UnitSystem | null;
  canExport: boolean;
  /** Name of the body the export will target, or null for "all bodies". */
  exportScope: string | null;
  /** Recovery guidance when no bodies are available in the export scope. */
  exportUnavailableReason?: string | null;
  /**
   * Why export is holding bodies back: they stand in for a feature that
   * failed to rebuild. Shown in the File menu beside the export items.
   */
  exportWithheld?: string | null;
  /**
   * #2097, #2102: what STEP and IGES say beside the shared scope. They
   * leave mesh references out (`note`, `scopeLabel`) and are unavailable
   * when the scope holds nothing else (`unavailableReason`).
   */
  exactExport?: ExactExportControls | null;
  /**
   * F06: why STEP and IGES of the row they export (the one View shows, else
   * the active row) cannot start, or null when they can. Given, it gates
   * them in place of `canExport`, which counts the active row's bodies.
   */
  exactExportDisabledReason?: string | null;
  /**
   * #2097, #2102: the File menu opened, so STEP and IGES read the kernel's
   * plan of their export; the returned function says it closed.
   */
  onExactExportShown?(): () => void;
  /**
   * #2942: nothing has read STEP and IGES's plan yet
   * (`exactExportUnread`), so the menu's opening reads it. Closed, the
   * menu says Checking… for them already.
   */
  exactExportUnread?: boolean;
  saveState: WorkspaceSaveState;
  geometryPending?: boolean;
  geometryFailed?: boolean;
  /** A proposed direct edit has not passed validation or been saved yet. */
  editPending?: boolean;
  editRefusal?: string | null;
  /**
   * The chip reopens the failed edit itself (its card, Why and choices)
   * rather than the Activity log.
   */
  editRefusalReopens?: boolean;
  onReviewEditFailure?(): void;
  /**
   * Reopens the conflict question left with "Decide later". With it, the
   * Conflict chip is a button rather than a readout (design review I74).
   */
  onReviewConflict?(): void;
  /**
   * Import sources that exist only in this browser because their cloud
   * archival failed. Nonzero shows the File-menu action that retries the
   * upload without reimporting.
   */
  localOnlySourceCount: number;
  artifacts: ArtifactRecord[];
  meshCleanup?: UnusedMeshPayloadsProps;
  session: AuthSession | null;
  accountState: 'checking' | 'signed-in' | 'signed-out' | 'unavailable';
  collaborationStatus: CollaborationStatus;
  collaborationFailure?: string | null;
  /**
   * This seat may only look (a viewer, or a room that answered read-only):
   * the chip says "Read-only" in words, not only on disabled mode buttons
   * (design review I77).
   */
  readOnlySeat?: boolean;
  collaboratorCount: number;
  projectSharingEnabled: boolean;
  /**
   * A share-link visitor's session (design review I73): the top bar says
   * "Shared model · Tweak only" instead of "Local only", "Signed out" and
   * "Offline", none of which describe it, and offers a labelled Make a copy.
   */
  shareSession?: {
    mode: 'view' | 'tweak';
    /** L08: the owner shared the finished model without its history. */
    withoutHistory?: boolean;
    onMakeCopy(): void;
    /**
     * The signed-in viewer owns the shared project: the bar offers opening
     * it in place of Make a copy, which made a second project of their own
     * model.
     */
    onOpenOwnProject?: () => void;
  } | null;
  workspaceMode: WorkspaceMode;
  canRenameProject: boolean;
  /**
   * Why Build is unavailable, or null when it is. A read-only share has no
   * build workspace to switch to, so the control says so rather than offering
   * a mode that would refuse every edit.
   */
  buildModeDisabledReason: string | null;
  /**
   * Why Tweak is unavailable, or null when it is. A read-only collaborator
   * cannot change parameters either, so the reason usually matches Build's.
   */
  tweakModeDisabledReason: string | null;
  /** Why the Drawing workspace cannot open, or null (absent: never locked). */
  drawingModeDisabledReason?: string | null;
  /** Why Assemble is locked (AS01): it edits the document's assembly. */
  assembleModeDisabledReason?: string | null;
  onWorkspaceMode(mode: WorkspaceMode): void;
  /** The pointer or focus reached a mode's switch: warm what it opens. */
  onWorkspaceModeIntent?(mode: WorkspaceMode): void;
  saveToAccount?: boolean;
  /**
   * The project is known to be on this device only (see
   * `knownDeviceOnlyProject`): signed out and never in the account, or the
   * account's project list was read without it. Only then is "Not shared" a
   * fact; an unreachable account cannot say whether the project is in it,
   * and keeps the room's own status.
   */
  knownDeviceOnly?: boolean;
  /** Saves a revision: File › Save revision and the save chip's actions. */
  onSave(): void;
  /**
   * The chip's "Save to my account": the one save that sends a device-only
   * project to the account. Without it the chip falls back to `onSave`.
   */
  onSaveToAccount?(): void;
  /** Opens the naming dialog: File › Save revision as…. */
  onSaveAs(): void;
  onImportFiles(files: File[]): void;
  /**
   * #2233: why Import CAD files would be refused here (Draw, View, Tweak,
   * a read-only seat), said before its picker opens, not after a file.
   */
  cadImportDisabledReason?: string | null;
  projectTransferBusy?: boolean;
  onImportProject?(file: File): void;
  /** Brings another project's bodies into this one: File › Insert project…. */
  onInsertProject?(file: File): void;
  onExportProject?(): void;
  onDownloadArtifact?(artifact: ArtifactRecord): void;
  onExportStep(): void;
  /** I06: write the shown bodies as exact IGES B-rep solids. */
  onExportIges?(): void;
  /** Opens the mesh export dialog (3MF / STL with quality control). */
  onOpenMeshExport(): void;
  /**
   * L09: writes the CNC cut layout DXF — the export's bodies laid flat,
   * their upward faces on a layer per height. Absent hides the item.
   */
  onExportCncLayout?(): void;
  /** Opens the image export dialog (view PNG / sketch SVG). */
  onOpenImageExport?(): void;
  /**
   * I03: the unit lengths are shown and typed in, the unit the project
   * stores, and the switch between them. Absent hides the Units row.
   */
  displayUnits?: {
    shown: UnitSystem;
    stored: UnitSystem;
    onChange(units: UnitSystem): void;
    /** Why the unit cannot change now; the row is read-only then. */
    disabledReason?: string | null;
    /**
     * I03 phase 6: opens the stored-unit conversion review. Absent hides
     * "Convert stored units…"; the shown unit is the everyday answer.
     */
    onConvertStored?(): void;
    /** Why converting is unavailable here; the item is disabled then. */
    convertDisabledReason?: string | null;
  };
  /**
   * M16: opens the sheet-metal flat-pattern view (layered DXF, SVG, bend
   * table). Absent when the project has no sheet-metal part.
   */
  onOpenFlatPattern?(): void;
  onArchiveLocalSources(): void;
  onRenameProject(name: string): void;
  onGoHome(): void;
  onOpenSharing(): void;
  /** L08: opens the project's review comments; absent hides the item. */
  onOpenComments?(): void;
  /** The open project's facts: where it is saved, its size, its formats. */
  onOpenProperties?(): void;
  /**
   * Where the sharing chip goes while signed out: Settings → Account, so the
   * one action it points at is a click away instead of a dead button.
   */
  onSignIn?(): void;
  onOpenSettings(): void;
  /**
   * The open project's encryption status, only for an end-to-end encrypted
   * project (ADR-024 Phase 4). Absent or null, nothing is shown.
   */
  encryption?: EncryptionIndicatorProps | null;
  /**
   * A newer build is out, or part of the app did not download. The reload is
   * the user's call (the workspace may hold unsaved edits), so this is one
   * quiet chip that waits rather than a notice that interrupts.
   */
  reloadPrompt?: ReloadPrompt | null;
}

/**
 * One glyph per presence state, so the icon-only chip tells them apart
 * without its tooltip: an invitation while nothing is shared, the group
 * faded while joining and struck through while offline. Colour still marks
 * live (green) and the states that need a look (amber), via the chip.
 */
function PresenceGlyph({
  status
}: {
  status: CollaborationStatus | 'not-shared';
}) {
  if (status === 'not-shared') {
    return <UserPlus size={14} aria-hidden="true" />;
  }
  return (
    <span
      className={`presence-glyph${status === 'connecting' ? ' is-joining' : status === 'offline' ? ' is-offline' : ''}`}
      aria-hidden="true"
    >
      <Users size={14} />
    </span>
  );
}

/**
 * The wide bar spends about 170px on the wordmark and the "Saved" word. A
 * long project name would be cut short for them, so where it would be, the
 * bar drops both, then an actionable status's words, then the mode and
 * action labels — as it does for every name below 1200px (responsive.css,
 * topbar.css). Measured with the full identity in place, so the answer
 * never depends on itself, and written straight to the header: the toggle
 * and the measure happen in one layout pass, with no render between.
 *
 * The question is the name's own: is it cut? Comparing the island's need
 * with its grid track allowed a pixel for rounding, and that pixel was
 * exactly the ellipsis an encrypted project's lock left at 1366px.
 */
function fitProjectName(topbar: HTMLElement): boolean {
  const labelRoom = topbar.dataset.labelRoom;
  fitProjectNameSteps(topbar);
  // Whether the mode labels came or went, so the thumb can follow at once.
  return topbar.dataset.labelRoom !== labelRoom;
}

function fitProjectNameSteps(topbar: HTMLElement) {
  const name = topbar.querySelector<HTMLElement>(
    '.topbar-identity .breadcrumb strong'
  );
  if (!name) {
    return;
  }
  const cut = () => name.scrollWidth > name.clientWidth;
  delete topbar.dataset.nameRoom;
  delete topbar.dataset.saveRoom;
  delete topbar.dataset.labelRoom;
  if (!cut()) {
    return;
  }
  topbar.dataset.nameRoom = 'tight';
  // Still cut without them: an actionable status ("Save to my account")
  // folds to its glyph too (topbar.css). Below 1200px the wordmark is
  // already gone, so at a 1000px window this is the step that frees room.
  if (!cut()) {
    return;
  }
  topbar.dataset.saveRoom = 'glyph';
  // Still cut: the mode switch and the action row shed their words, as the
  // whole bar does below 960px (view-mode.css, responsive.css). The labelled
  // switch is about 220px wider than its icons, and the flanks are equal,
  // so the name gains half of that. The name outranks the labels: the
  // tooltips and accessible names still carry them.
  if (cut()) {
    topbar.dataset.labelRoom = 'glyph';
  }
}

/**
 * Lays the mode switch's thumb under the active segment. The segments are
 * as wide as their labels, so the thumb takes its offset and width from the
 * one it marks; CSS slides it (view-mode.css). It starts animating only
 * after its first placement, so a page load does not grow it from nothing.
 */
function placeModeThumb(topbar: HTMLElement, snap = false) {
  const modeSwitch = topbar.querySelector<HTMLElement>('.mode-switch');
  const active = modeSwitch?.querySelector<HTMLElement>(
    '.mode-switch-option.active'
  );
  if (!modeSwitch || !active) {
    return;
  }
  // The segments jumped to new widths with the labels, so the thumb jumps
  // with them rather than sliding from where the old ones stood.
  if (snap) {
    delete modeSwitch.dataset.thumb;
  }
  modeSwitch.style.setProperty('--mode-thumb-x', `${active.offsetLeft}px`);
  modeSwitch.style.setProperty('--mode-thumb-w', `${active.offsetWidth}px`);
  if (snap) {
    // Settle the new place with transitions off before they come back on
    // (the frame callback below runs before the browser's own style pass).
    void getComputedStyle(modeSwitch, '::before').transform;
  }
  if (!modeSwitch.dataset.thumb) {
    requestAnimationFrame(() => {
      modeSwitch.dataset.thumb = 'placed';
    });
  }
}

/**
 * The one word the chip shows while an ordinary edit is in flight: its exact
 * check, the device write and the account upload all read "Saving". Naming
 * each step (Checking, Saving, Syncing, then Saved) flipped the label three
 * times in two seconds on every edit (beta recording, 2026-12-12); the
 * tooltip and the chip's `data-phase` still tell them apart.
 */
const SAVE_BUSY_LABEL = WORKSPACE_SAVE_STATE_PRESENTATION.saving.topBarLabel;

/**
 * The labels one ordinary edit moves the save chip between: the busy label
 * and where it comes to rest, "Saved" in an account and "Local only"
 * without one. The chip reserves the wider so the cycle never resizes it,
 * and reserves nothing wider: a ghost "Checking" left a gap after "Saved"
 * at rest. Other states (a conflict, a repair) are rare enough to take their
 * own width.
 */
function routineSaveLabels(signedIn: boolean): readonly string[] {
  return [
    SAVE_BUSY_LABEL,
    WORKSPACE_SAVE_STATE_PRESENTATION[signedIn ? 'synced' : 'local'].topBarLabel
  ];
}
export function TopBar({
  projectName,
  units,
  canExport,
  exportScope,
  exportWithheld = null,
  exportUnavailableReason = null,
  exactExport: exactExportShown = null,
  exactExportDisabledReason: exactExportDisabledShown,
  onExactExportShown,
  exactExportUnread = false,
  saveState,
  geometryPending = false,
  geometryFailed = false,
  editPending = false,
  editRefusal: proposedEditRefusal = null,
  editRefusalReopens = false,
  onReviewEditFailure,
  onReviewConflict,
  reloadPrompt = null,
  localOnlySourceCount,
  artifacts: storedArtifacts,
  meshCleanup,
  session,
  accountState,
  collaborationStatus,
  collaborationFailure,
  readOnlySeat = false,
  collaboratorCount,
  projectSharingEnabled: sharingAvailable,
  shareSession = null,
  workspaceMode,
  canRenameProject,
  buildModeDisabledReason,
  tweakModeDisabledReason,
  drawingModeDisabledReason = null,
  assembleModeDisabledReason = null,
  onWorkspaceMode,
  onWorkspaceModeIntent,
  saveToAccount = false,
  knownDeviceOnly = false,
  onSave,
  onSaveToAccount,
  onSaveAs,
  onImportFiles,
  cadImportDisabledReason = null,
  projectTransferBusy,
  onImportProject,
  onInsertProject,
  onExportProject,
  onDownloadArtifact,
  onExportStep,
  onExportIges,
  onExportCncLayout,
  onOpenMeshExport,
  onOpenImageExport,
  displayUnits,
  onOpenFlatPattern,
  onArchiveLocalSources,
  onRenameProject,
  onGoHome,
  onOpenSharing,
  onOpenComments,
  onOpenProperties,
  onSignIn,
  onOpenSettings,
  encryption = null
}: TopBarProps) {
  // A share-link session has nothing to share into (design review I73).
  const projectSharingEnabled = projectSharingOffered({
    sharingAvailable,
    shareSession
  });
  const keymap = useKeymap();
  const modeLockedReason = (mode: WorkspaceMode): string | null =>
    mode === 'build'
      ? buildModeDisabledReason
      : mode === 'tweak'
        ? tweakModeDisabledReason
        : mode === 'drawing'
          ? drawingModeDisabledReason
          : mode === 'assemble'
            ? assembleModeDisabledReason
            : null;
  const cycleTarget = nextWorkspaceMode(workspaceMode, modeLockedReason);
  // A shared link's visitor sees only the modes the link opens: Build,
  // Assemble and the rest were greyed tabs that only said "Make a copy".
  // With View alone left, the switch has nothing to switch and goes.
  const modeOptions = shareSession
    ? WORKSPACE_MODE_OPTIONS.filter(
        ({ mode }) => modeLockedReason(mode) === null
      )
    : WORKSPACE_MODE_OPTIONS;
  const showModeSwitch = modeOptions.length > 1;
  const saveKey = keymap.label('file-save');
  const saveNamedKey = keymap.label('file-save-named');
  // A mesh payload is the import's internal triangles, not a file anyone
  // picked or would download; the original upload is listed beside it. A
  // reference image's picture is internal to its image in the same way.
  const artifacts = listedStoredFiles(storedArtifacts);
  const [editingProjectName, setEditingProjectName] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState(projectName ?? '');
  const projectNameInputRef = useRef<HTMLInputElement>(null);
  const projectTitleButtonRef = useRef<HTMLButtonElement>(null);
  // Enter and Escape end the rename with focus in the field it removes;
  // the title takes it back. A blur commit leaves focus where it went.
  const refocusProjectTitleRef = useRef(false);
  const fileMenuRef = useRef<HTMLDetailsElement>(null);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  // #2913: a layout effect, so the open menu's STEP and IGES say Checking…
  // in the same task that renders the menu open. A passive effect left them
  // on for the frames until the plan's check began, then off: a press that
  // landed as they turned off did nothing, and the menu stayed open.
  useLayoutEffect(
    () => (fileMenuOpen ? onExactExportShown?.() : undefined),
    [fileMenuOpen, onExactExportShown]
  );
  // #2942: the browser shows the menu open a task before its `toggle`,
  // whose hold (above) starts the plan's check. A plan nothing had read
  // yet said nothing until then, so STEP and IGES showed on for that frame
  // ("Export all bodies as STEP"), even for a row of mesh references
  // alone, such as one View had just switched to (the switch closes the
  // menu). Closed, they say Checking… already, as the hold makes them say.
  const exactExportAwaitsHold = exactExportUnread && !fileMenuOpen;
  const exactExport: ExactExportControls | null = exactExportAwaitsHold
    ? { unavailableReason: EXACT_EXPORT_CHECKING, note: null, scopeLabel: null }
    : exactExportShown;
  const exactExportDisabledReason =
    exactExportAwaitsHold && exactExportDisabledShown === null
      ? EXACT_EXPORT_CHECKING
      : exactExportDisabledShown;
  const importInputRef = useRef<HTMLInputElement>(null);
  const insertProjectInputRef = useRef<HTMLInputElement>(null);
  const topbarRef = useRef<HTMLElement>(null);
  // A saved document can still be preparing its model. Keep the storage
  // label and show preparation separately, rather than relying on a spinner.
  const modelPending =
    !saveToAccount && saveState === 'synced' && geometryPending;
  // The saved revision is still safe, but the proposed edit is not in it.
  // Keep actionable storage failures visible rather than masking them.
  const checkingEdit =
    !saveToAccount &&
    editPending &&
    (saveState === 'synced' || saveState === 'local');
  // A refused proposal must not cover a device/account save failure or a
  // newer validation in progress. The saved revision remains unchanged.
  const editRefusal =
    !editPending && ['local', 'synced', 'syncing'].includes(saveState)
      ? proposedEditRefusal
      : null;
  const saveGlyph: SaveGlyph = checkingEdit
    ? 'busy'
    : editRefusal
      ? 'warning'
      : modelPending && geometryFailed
        ? 'warning'
        : saveGlyphFor(saveState);

  useEffect(() => {
    if (editingProjectName) {
      projectNameInputRef.current?.select();
    } else if (refocusProjectTitleRef.current) {
      refocusProjectTitleRef.current = false;
      projectTitleButtonRef.current?.focus();
    }
  }, [editingProjectName]);

  useEffect(() => {
    function closeFileMenuOnOutsidePointer(event: PointerEvent) {
      const fileMenu = fileMenuRef.current;
      if (
        fileMenu?.open &&
        event.target instanceof Node &&
        !fileMenu.contains(event.target)
      ) {
        fileMenu.open = false;
      }
    }

    // Escape closes it like any other menu, handing focus back to its
    // button. It used to ignore the key and stay open.
    function closeFileMenuOnEscape(event: KeyboardEvent) {
      const fileMenu = fileMenuRef.current;
      if (event.key !== 'Escape' || !fileMenu?.open) {
        return;
      }
      event.stopPropagation();
      fileMenu.open = false;
      if (fileMenu.contains(document.activeElement)) {
        fileMenu.querySelector('summary')?.focus();
      }
    }

    document.addEventListener('pointerdown', closeFileMenuOnOutsidePointer);
    // Capture, so the workspace's own Escape (clear the selection) waits for
    // the next press rather than doing both at once.
    document.addEventListener('keydown', closeFileMenuOnEscape, true);
    return () => {
      document.removeEventListener(
        'pointerdown',
        closeFileMenuOnOutsidePointer
      );
      document.removeEventListener('keydown', closeFileMenuOnEscape, true);
    };
  }, []);

  /**
   * ArrowDown/ArrowUp on the File button open the menu at its first or last
   * item; inside, the arrows, Home and End move between the enabled items,
   * wrapping round. Tab still leaves, as before.
   */
  function moveInFileMenu(event: ReactKeyboardEvent<HTMLDetailsElement>) {
    const key = event.key;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const menu = event.currentTarget;
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>(
        '.topbar-menu-panel :is(button, a[href]):not([disabled])'
      )
      // The units are one stop, the chosen one, as they are to Tab.
    ).filter((item) => item.tabIndex >= 0);
    if (items.length === 0) return;
    if ((event.target as Element).matches('summary')) {
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      event.preventDefault();
      menu.open = true;
      (key === 'ArrowDown' ? items[0] : items.at(-1))?.focus();
      return;
    }
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? items.length - 1
          : key === 'ArrowDown'
            ? (current + 1) % items.length
            : current <= 0
              ? items.length - 1
              : current - 1;
    event.preventDefault();
    items[next]?.focus();
  }

  /**
   * Closes the menu for an item that opens a dialog. The dialog hands focus
   * back to whatever had it when it opened, and an item inside the closed
   * menu cannot take it — focus fell to <body> — so the File button takes
   * it first.
   */
  function closeFileMenuForDialog() {
    const fileMenu = fileMenuRef.current;
    if (!fileMenu) {
      return;
    }
    fileMenu.querySelector('summary')?.focus();
    fileMenu.open = false;
  }

  /**
   * Export mesh… opens a dialog, and the menu stayed open underneath it,
   * still showing when the dialog closed. Items that act in place (the
   * stored-file list) keep the menu open as before.
   */
  function openMeshExportFromMenu() {
    closeFileMenuForDialog();
    onOpenMeshExport();
  }

  /**
   * A STEP export runs in the background and reports its progress and result
   * in the activity pill and status line. With the menu left open over them
   * the click looked like it had done nothing, so the menu closes first and
   * the File button keeps focus, as it does for a dialog.
   */
  // STEP and IGES stay focusable while off (aria-disabled), so their
  // reason is read: pressing one then does nothing.
  function exportStepFromMenu() {
    if (!canExportExact) return;
    closeFileMenuForDialog();
    onExportStep();
  }

  function exportIgesFromMenu() {
    if (!canExportExact) return;
    closeFileMenuForDialog();
    onExportIges?.();
  }

  /**
   * Export project, like a STEP export, reports in the status line: the
   * backup's notice (an IGES import kept only as its STEP translation, #2430)
   * sat under the open menu, nearly unreadable at phone width.
   */
  function exportProjectFromMenu() {
    closeFileMenuForDialog();
    onExportProject?.();
  }

  function exportCncLayoutFromMenu() {
    closeFileMenuForDialog();
    onExportCncLayout?.();
  }

  function openImageExportFromMenu() {
    closeFileMenuForDialog();
    onOpenImageExport?.();
  }

  function openFlatPatternFromMenu() {
    closeFileMenuForDialog();
    onOpenFlatPattern?.();
  }

  function beginProjectRename() {
    if (!projectName || !canRenameProject) {
      return;
    }
    setProjectNameDraft(projectName);
    setEditingProjectName(true);
  }

  function commitProjectRename() {
    const nextName = projectNameDraft.trim();
    setEditingProjectName(false);
    if (canRenameProject && nextName && nextName !== projectName) {
      onRenameProject(nextName);
      return;
    }
    setProjectNameDraft(projectName ?? '');
  }

  // The chip takes a click only where its label names an action: saving a
  // local project to the account, restoring a broken account copy, or
  // uploading a source that exists only here. Elsewhere it is a readout.
  const reviewRefusal = Boolean(editRefusal && onReviewEditFailure);
  const reviewConflict = Boolean(
    !reviewRefusal && saveState === 'conflict' && onReviewConflict
  );
  const saveChipActs =
    reviewRefusal ||
    reviewConflict ||
    saveToAccount ||
    saveState === 'repair' ||
    saveState === 'local-source';
  const presentation = WORKSPACE_SAVE_STATE_PRESENTATION[saveState];
  const saveText = editRefusal
    ? 'Edit not applied'
    : saveToAccount
      ? 'Save to my account'
      : checkingEdit
        ? SAVE_BUSY_LABEL
        : presentation.topBarLabel;
  // Which step the chip stands for, now that the busy steps share a label.
  const savePhase = checkingEdit ? 'checking' : saveState;
  const modelReadiness =
    !checkingEdit && !editRefusal && modelPending
      ? geometryFailed
        ? 'model unavailable'
        : 'preparing model'
      : null;
  const readinessVisible = modelReadiness !== null && geometryFailed;
  // The revision is saved; the model is still being built. A cube drawing
  // itself stands in for the check until it is ready. A spinner beside
  // "Saved" read as a save still in flight.
  const modelPreparing = modelReadiness !== null && !geometryFailed;
  // The accessible name keeps the readiness the glyph shows, and still
  // begins with the visible label (WCAG 2.5.3).
  const saveLabel = modelReadiness
    ? `${saveText} · ${modelReadiness}`
    : saveText;
  const saveTitle = editRefusal
    ? editRefusalReopens
      ? `${editRefusal} Reopen the edit to see why.`
      : `${editRefusal} Open the activity log for details.`
    : checkingEdit
      ? `Checking the edit before saving. ${presentation.title}`
      : `${presentation.title}${geometryPending ? (geometryFailed ? ' Exact geometry is unavailable; see the activity log.' : ' Preparing exact geometry. Face and edge edits wait for it.') : ''}`;
  const saveChipContent = (
    <>
      <StableLabel reserve={[saveText, ...routineSaveLabels(Boolean(session))]}>
        {/* Keyed by the glyph, not the state: saving → syncing keeps the
            same ring turning, and only a change of kind pops. */}
        <span
          key={modelPreparing ? 'model' : saveGlyph}
          className="save-state-icon"
          aria-hidden="true"
        >
          {modelPreparing ? (
            <Box size={14} className="save-model-glyph" />
          ) : saveGlyph === 'busy' ? (
            <LoaderCircle className="spin" size={14} />
          ) : saveGlyph === 'warning' ? (
            <TriangleAlert size={14} />
          ) : saveGlyph === 'saved' ? (
            <Check size={14} />
          ) : (
            <CloudOff size={14} />
          )}
        </span>
        {/* Keyed by the words, so a new label fades in rather than
            snapping over the last one. */}
        <span key={saveText} className="save-state-text">
          {saveText}
        </span>
      </StableLabel>
      {/* Readiness is announced alongside the storage label. Preparing is
          shown by the cube alone (the tooltip spells it out); a failed
          model stays in words, as it needs a look. */}
      {modelReadiness ? (
        <span
          className={`save-model-readiness${readinessVisible ? '' : ' visually-hidden'}`}
        >
          {' '}
          · {modelReadiness}
        </span>
      ) : null}
    </>
  );

  /** Save items close the menu: Save as… opens a dialog over it. */
  function saveFromMenu(name: boolean) {
    closeFileMenuForDialog();
    if (name) {
      onSaveAs();
    } else {
      onSave();
    }
  }

  const exportTitle = (format: string) =>
    canExport
      ? `Export ${exportScope ?? 'all bodies'} as ${format}${exportWithheld ? `. ${exportWithheld}` : ''}`
      : (exportWithheld ??
        exportUnavailableReason ??
        'Create a body before exporting');
  // #2097, #2102: STEP and IGES write no mesh reference. They name the ones
  // they leave out, and are off, saying why, when nothing else is in scope.
  const exactExportScope = exactExport?.scopeLabel ?? exportScope;
  const canExportExact =
    exactExportDisabledReason !== undefined
      ? exactExportDisabledReason === null
      : canExport && !exactExport?.unavailableReason;
  const exactExportTitle = (format: string) =>
    canExportExact
      ? `Export ${exactExportScope ?? 'all bodies'} as ${format}${exportWithheld ? `. ${exportWithheld}` : ''}${exactExport?.note ? `. ${exactExport.note}` : ''}`
      : (exactExportDisabledReason ??
        (canExport && exactExport?.unavailableReason
          ? exactExport.unavailableReason
          : exportTitle(format)));
  // #2460: why STEP and IGES are off, or the mesh references they leave
  // out, as a line under their row. A phone or a touch screen shows it
  // (a tooltip is out of a finger's reach); a wide window with a pointer
  // keeps it for assistive technology only, beside the tooltip.
  const exactExportReason = canExportExact
    ? (exactExport?.note ?? null)
    : exactExportTitle('STEP');
  // A project that is not in the account has no room to join, so its room
  // status is `offline` — which, beside "Save to my account", read as a
  // connection problem rather than the plain fact that nothing is shared yet.
  // "Read-only" names the seat only while the room itself is fine: a viewer
  // whose copy now conflicts, or who went offline, needs that state instead.
  const namesReadOnlySeat =
    readOnlySeat &&
    (collaborationStatus === 'connecting' ||
      collaborationStatus === 'live' ||
      collaborationStatus === 'read-only');
  const collaborationLabel = knownDeviceOnly
    ? 'Not shared'
    : namesReadOnlySeat
      ? 'Read-only'
      : collaborationStatus === 'live'
        ? `${collaboratorCount} live`
        : COLLABORATION_LABELS[collaborationStatus];
  // Signed out, archiving can only fail: no amber dot calls for it (I8).
  const archiveAttention = localOnlySourceCount > 0 && Boolean(session);
  const accountLabel =
    accountState === 'checking'
      ? 'Checking'
      : accountState === 'signed-in'
        ? 'Signed in'
        : accountState === 'signed-out'
          ? 'Signed out'
          : // The start screen and Settings name this state the same way.
            'Cloud unavailable';
  const accountDescription =
    accountState === 'unavailable'
      ? 'Cloud unavailable. Projects still save on this device.'
      : `Cloud account: ${accountLabel.toLowerCase()}`;

  const breadcrumb = (
    <div className="breadcrumb">
      {projectName ? (
        editingProjectName && canRenameProject ? (
          <input
            ref={projectNameInputRef}
            className="project-title-input"
            value={projectNameDraft}
            maxLength={200}
            aria-label="Project name"
            onChange={(event) => setProjectNameDraft(event.target.value)}
            onBlur={commitProjectRename}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                refocusProjectTitleRef.current = true;
                commitProjectRename();
              } else if (event.key === 'Escape') {
                // The rename's own cancel; in a sketch the workspace would
                // also climb the sketch's Escape ladder.
                event.preventDefault();
                event.stopPropagation();
                refocusProjectTitleRef.current = true;
                setProjectNameDraft(projectName);
                setEditingProjectName(false);
              }
            }}
          />
        ) : canRenameProject ? (
          <h1 aria-label={projectName}>
            <button
              ref={projectTitleButtonRef}
              className="project-title-button"
              type="button"
              // Carries the name it shows (WCAG 2.5.3). The action leads: a
              // project named after a command would otherwise answer to that
              // command's name.
              aria-label={`Rename project ${projectName}`}
              title="Rename project"
              onClick={beginProjectRename}
            >
              <strong>{projectName}</strong>
              <Pencil size={11} aria-hidden="true" />
            </button>
          </h1>
        ) : (
          <h1>
            <strong>{projectName}</strong>
          </h1>
        )
      ) : (
        <strong>No project</strong>
      )}
      {projectName && <span className="mono">{units ?? ''}</span>}
    </div>
  );

  // The header is pinned to the window's edges, so it resizes only with the
  // window; observing it never feeds back into its own size.
  useLayoutEffect(() => {
    const topbar = topbarRef.current;
    if (!topbar || typeof ResizeObserver === 'undefined') {
      return;
    }
    // A breakpoint drops the mode labels, which resizes every segment.
    const fit = () => {
      placeModeThumb(topbar, fitProjectName(topbar));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(topbar);
    // The name and the labels are first measured in the fallback face.
    void document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (topbarRef.current) {
      placeModeThumb(topbarRef.current);
    }
  }, [workspaceMode, modeOptions.length]);

  const reloadDescriptionId = useId();
  const exactExportReasonId = useId();
  const cadImportReasonId = useId();
  const exportWithheldId = useId();
  // On, the line under STEP and IGES stands in for their tooltip as their
  // description, so it keeps the tooltip's rebuild warning beside it.
  const exactExportDescribedBy = exactExportReason
    ? canExportExact && exportWithheld
      ? `${exportWithheldId} ${exactExportReasonId}`
      : exactExportReasonId
    : undefined;
  const reloadMessage =
    reloadPrompt === 'update'
      ? NEW_VERSION_MESSAGE
      : reloadPrompt === 'interrupted'
        ? STALE_CHUNK_MESSAGE
        : '';

  // What the island holds changes its need without resizing the header.
  const encrypted = encryption !== null;
  useLayoutEffect(() => {
    if (topbarRef.current) {
      // Fitting may drop or restore the mode labels, which moves the thumb.
      placeModeThumb(topbarRef.current, fitProjectName(topbarRef.current));
    }
  }, [
    projectName,
    editingProjectName,
    saveText,
    saveChipActs,
    encrypted,
    reloadPrompt
  ]);

  return (
    <header ref={topbarRef} className="topbar">
      {/* Three islands over the stage: who and what (identity), the mode,
          then the actions. The header itself is transparent and lets the
          viewport show between them. */}
      <div className="topbar-island topbar-identity">
        <button
          className="brand"
          type="button"
          onClick={onGoHome}
          title="Back to projects"
        >
          <BrandMark compact />
          OpenZCAD <ChannelTag />
        </button>
        <div className="topbar-divider" />
        {breadcrumb}
        {/* Beside the breadcrumb, not in it: the breadcrumb clips overflow
            for the name's ellipsis, and would clip the popover too. */}
        {encryption && projectName ? (
          <EncryptionIndicator {...encryption} />
        ) : null}
        {/* The save status belongs to the document, so it follows its name.
            This island is anchored at its left edge with open stage beyond
            it, so a label change moves nothing; the actions island keeps a
            fixed width with no status slot to reserve. */}
        {shareSession ? (
          // Nothing here is saved or synced until a copy is made, so the
          // save chip's "Local only" (saved on this device) was false.
          <Tooltip
            label="Shared model"
            description={
              shareSession.onOpenOwnProject
                ? 'Your share link, as visitors see it. Changes here aren’t kept.'
                : shareSession.withoutHistory
                  ? shareSession.mode === 'tweak'
                    ? 'Shared without history. Parameter changes stay in this tab.'
                    : 'Shared as a finished solid, without history. Copy it to edit.'
                  : shareSession.mode === 'view'
                    ? 'Shared to view. Make a copy to keep or change it.'
                    : 'Try parameter changes here. Make a copy to keep them.'
            }
            multiline
          >
            <span
              className="topbar-share-state topbar-action"
              role="status"
              aria-label={`Shared model · ${shareSession.mode === 'view' ? 'View only' : 'Tweak only'}${shareSession.withoutHistory ? ' · No history' : ''}`}
              tabIndex={0}
            >
              {/* The glyph stays when a phone's bar drops every chip's
                  words (responsive.css), so the chip is never an empty box.
                  One word on the bar; the tooltip and the accessible name
                  say what the visitor may do. */}
              <Link2 size={14} aria-hidden="true" />
              Shared
            </span>
          </Tooltip>
        ) : saveChipActs ? (
          <button
            className={`save-state topbar-action is-${saveState}`}
            data-phase={savePhase}
            type="button"
            // Enter on "Edit not applied" asks for the refused edit, never
            // Done on a command that happens to be running (OWN_ENTER_ATTRIBUTE).
            data-own-enter={reviewRefusal ? '' : undefined}
            disabled={!projectName}
            onClick={
              reviewRefusal
                ? onReviewEditFailure
                : reviewConflict
                  ? onReviewConflict
                  : saveToAccount && !editRefusal
                    ? (onSaveToAccount ?? onSave)
                    : onSave
            }
            aria-label={
              reviewConflict ? `${saveLabel}: choose a version` : saveLabel
            }
            title={
              saveToAccount && !editRefusal
                ? 'Save this local project and its source files to your account.'
                : reviewConflict
                  ? `${saveTitle} Choose which version to keep.`
                  : saveTitle
            }
          >
            {saveChipContent}
          </button>
        ) : (
          // A readout, not a control: clicking "Local only" or "Saved" used
          // to save a revision unasked. Saving is on File and the shortcut.
          // Its reason and next step open on hover, keyboard focus and a
          // touch long-press, not only in a `title` (design review I77).
          <Tooltip
            label={saveLabel}
            description={`${saveTitle} Save a revision from File${saveKey ? ` or with ${platformShortcutLabel(saveKey)}` : ''}.`}
            multiline
          >
            <span
              className={`save-state topbar-action is-readout is-${saveState}`}
              data-phase={savePhase}
              role="status"
              aria-label={saveLabel}
              tabIndex={0}
            >
              {saveChipContent}
            </span>
          </Tooltip>
        )}
        {/* Polite, not an alert: the chip appears and waits. The live
            region is always present (and out of the flow), so its first
            message is announced; the chip beside it takes room only when
            there is something to reload for. */}
        <span className="visually-hidden" role="status">
          {reloadMessage}
        </span>
        {reloadPrompt ? (
          <button
            type="button"
            className={`topbar-reload-chip is-${reloadPrompt}`}
            title={reloadMessage}
            aria-describedby={reloadDescriptionId}
            onClick={() => window.location.reload()}
          >
            <RotateCw size={12} aria-hidden="true" />
            <span>{reloadPrompt === 'update' ? 'Update' : 'Reload'}</span>
            <span id={reloadDescriptionId} hidden>
              {reloadMessage}
            </span>
          </button>
        ) : null}
      </div>
      {showModeSwitch ? (
        <div
          className="mode-switch topbar-island"
          data-active={workspaceMode}
          role="group"
          aria-label="Workspace mode"
        >
          {modeOptions.map(({ mode, label, hint, Icon }) => {
            const disabledReason = modeLockedReason(mode);
            // The cycle key belongs to the mode it goes to next, not to each.
            const cycleKey =
              mode === cycleTarget
                ? keymap.label('workspace-mode-cycle')
                : undefined;
            return (
              <Tooltip
                key={mode}
                multiline
                label={label}
                description={disabledReason ?? hint}
                shortcut={cycleKey}
              >
                <button
                  type="button"
                  className={`mode-switch-option${workspaceMode === mode ? ' active' : ''}`}
                  aria-pressed={workspaceMode === mode}
                  aria-label={label}
                  disabled={disabledReason !== null}
                  title={disabledReason ?? undefined}
                  onClick={() => onWorkspaceMode(mode)}
                  onPointerEnter={() => onWorkspaceModeIntent?.(mode)}
                  onFocus={() => onWorkspaceModeIntent?.(mode)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span className="mode-switch-label">
                    <StableLabel reserve={[label]}>{label}</StableLabel>
                  </span>
                </button>
              </Tooltip>
            );
          })}
        </div>
      ) : null}
      {/* The island frame wraps the group rather than padding it: the
          group's children own exactly its width at every breakpoint. */}
      <div className="topbar-island topbar-actions-island">
        <div
          className="topbar-actions"
          role="group"
          aria-label="Workspace actions"
        >
          {/* Signed in is the happy default and the save status already shows
            cloud state, so the account chip appears only when something
            needs attention. */}
          {shareSession?.onOpenOwnProject ? (
            <button
              type="button"
              className="primary topbar-share-copy"
              title="This is your project’s share link, as visitors see it"
              onClick={shareSession.onOpenOwnProject}
            >
              <FolderOpen size={14} aria-hidden="true" />
              Open your project
            </button>
          ) : shareSession ? (
            <button
              type="button"
              className="primary topbar-share-copy"
              onClick={shareSession.onMakeCopy}
            >
              <Copy size={14} aria-hidden="true" />
              Make a copy
            </button>
          ) : null}
          {accountState !== 'signed-in' && !shareSession && (
            <span
              className={`account-state is-${accountState}`}
              role="status"
              title={accountDescription}
              aria-label={accountDescription}
            >
              {accountState === 'checking' ? (
                <LoaderCircle className="spin" size={13} aria-hidden="true" />
              ) : (
                // A person, not a cloud: at icon-only widths this chip and the
                // "Local only" save chip beside it were two identical
                // cloud-off glyphs.
                <CircleUserRound size={13} aria-hidden="true" />
              )}
              <StableLabel reserve={ACCOUNT_LABEL_RESERVE} align="center">
                {accountLabel}
              </StableLabel>
            </span>
          )}
          {projectSharingEnabled ? (
            // Signed out there is nothing to share into, so the chip says so
            // and takes the user to where signing in happens. It used to be
            // aria-disabled: a button that did nothing when pressed.
            <Tooltip
              label={session ? 'Project sharing' : 'Sign in to share'}
              description={
                session
                  ? collaborationFailure && collaborationStatus === 'rejected'
                    ? `Connection refused: ${collaborationFailure} Edits stay on this device. Open sharing to retry.`
                    : namesReadOnlySeat
                      ? 'You can view this shared project, not edit it.'
                      : collaborationLabel
                  : collaborationLabel
              }
              multiline
            >
              <button
                type="button"
                // `is-read-only` keeps "Read-only" in words where the wide
                // bar shows only the glyph (topbar.css, design review I77).
                className={`collaboration-state ${collaborationStatus}${namesReadOnlySeat ? ' is-read-only' : ''}`}
                // Each name carries the label the chip shows (WCAG 2.5.3).
                aria-label={
                  session
                    ? `Open project sharing · ${collaborationLabel}`
                    : `${collaborationLabel} · Sign in to share`
                }
                disabled={!projectName}
                onClick={session ? onOpenSharing : onSignIn}
              >
                <PresenceGlyph
                  status={knownDeviceOnly ? 'not-shared' : collaborationStatus}
                />
                {collaborationStatus === 'live' ? (
                  // Only drawn once the row has collapsed to icons; the label
                  // carries the count everywhere else.
                  <span className="live-badge" aria-hidden="true">
                    {collaboratorCount}
                  </span>
                ) : null}
                <StableLabel
                  reserve={COLLABORATION_LABEL_RESERVE}
                  align="center"
                >
                  {collaborationLabel}
                </StableLabel>
              </button>
            </Tooltip>
          ) : null}
          <details
            ref={fileMenuRef}
            className="topbar-menu file-menu"
            onToggle={(event) => setFileMenuOpen(event.currentTarget.open)}
            // Tabbing past its last item left it open over the stage. Only a
            // move to another control closes it: a press on its own labels
            // drops focus to nothing, and the pointer handler covers clicks.
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (next instanceof Node && !event.currentTarget.contains(next)) {
                event.currentTarget.open = false;
              }
            }}
            // Arrow keys move through the items as they do in Panel layout
            // and every other menu here; File took only Tab (I24).
            onKeyDown={(event) => moveInFileMenu(event)}
          >
            <summary
              className="secondary topbar-action"
              title="File: save, import and export"
              aria-label={`File${
                artifacts.length > 0
                  ? ` · ${artifacts.length} stored ${artifacts.length === 1 ? 'file' : 'files'}`
                  : ''
              }${
                archiveAttention
                  ? ` · ${localOnlySourceCount} import ${localOnlySourceCount === 1 ? 'source needs' : 'sources need'} archiving`
                  : ''
              }`}
            >
              <FolderOpen size={14} aria-hidden="true" />
              File
              {archiveAttention ? (
                <i className="file-menu-attention" aria-hidden="true" />
              ) : null}
              {artifacts.length > 0 ? (
                <>
                  {' '}
                  <span className="file-menu-count">{artifacts.length}</span>
                </>
              ) : null}
            </summary>
            <div className="topbar-menu-panel oz-popover oz-menu">
              <strong className="topbar-menu-label">Save</strong>
              <button
                type="button"
                className="topbar-menu-item"
                disabled={!projectName}
                title="Save a revision of this project"
                onClick={() => saveFromMenu(false)}
              >
                <Save size={13} aria-hidden="true" />
                <span>Save revision</span>
                {saveKey && (
                  <kbd className="topbar-menu-key">
                    {platformShortcutLabel(saveKey)}
                  </kbd>
                )}
              </button>
              <button
                type="button"
                className="topbar-menu-item"
                disabled={!projectName}
                title="Save a revision under a name of your choosing"
                onClick={() => saveFromMenu(true)}
              >
                <Save size={13} aria-hidden="true" />
                <span>Save revision as…</span>
                {saveNamedKey && (
                  <kbd className="topbar-menu-key">
                    {platformShortcutLabel(saveNamedKey)}
                  </kbd>
                )}
              </button>
              {onOpenProperties ? (
                <button
                  type="button"
                  className="topbar-menu-item"
                  disabled={!projectName}
                  onClick={() => {
                    closeFileMenuForDialog();
                    onOpenProperties();
                  }}
                >
                  <Info size={13} aria-hidden="true" />
                  <span>Project properties…</span>
                </button>
              ) : null}
              {onOpenComments ? (
                <>
                  <div className="topbar-menu-sep" />
                  <strong className="topbar-menu-label">Review</strong>
                  <button
                    type="button"
                    className="topbar-menu-item"
                    disabled={!projectName}
                    title="Comments pinned to points on the model"
                    onClick={() => {
                      if (fileMenuRef.current) fileMenuRef.current.open = false;
                      onOpenComments();
                    }}
                  >
                    <MessageSquare size={13} aria-hidden="true" />
                    <span>Comments</span>
                  </button>
                </>
              ) : null}
              <div className="topbar-menu-sep" />
              <strong className="topbar-menu-label">Import</strong>
              {/* A button beside its input, as ProjectImportButton is: a
                  label around a display:none input took no focus, so Tab
                  went past it. */}
              <button
                type="button"
                className="topbar-menu-item"
                // Off, it stays focusable as STEP does, so its reason is read.
                aria-disabled={cadImportDisabledReason !== null || undefined}
                title={
                  cadImportDisabledReason ?? cadImportTitle({ shaprPair: true })
                }
                // The format list stays in its title: in the name it made
                // this item answer to "STEP" beside Export STEP.
                aria-label="Import CAD files…"
                aria-describedby={
                  cadImportDisabledReason ? cadImportReasonId : undefined
                }
                onClick={() => {
                  if (cadImportDisabledReason === null)
                    importInputRef.current?.click();
                }}
              >
                <Upload size={13} aria-hidden="true" />
                <span>Import CAD files…</span>
                <small>{CAD_IMPORT_FORMAT_LINE}</small>
              </button>
              {cadImportDisabledReason && (
                <span id={cadImportReasonId} className="topbar-menu-reason">
                  {cadImportDisabledReason}
                </span>
              )}
              <input
                ref={importInputRef}
                type="file"
                aria-label="Import STEP or a mesh file…"
                accept={fileAccept(CAD_IMPORT_ACCEPT)}
                multiple
                hidden
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = '';
                  if (files.length > 0) {
                    onImportFiles(files);
                  }
                }}
              />
              {onImportProject && (
                <ProjectImportButton
                  onImport={onImportProject}
                  disabled={projectTransferBusy}
                  // It opens a file picker, as Import CAD files… does, and
                  // the command bar names it with the same ellipsis (I24).
                  shortLabel="Import project…"
                  hint=".openzcad backup"
                />
              )}
              {onInsertProject && (
                <>
                  <button
                    type="button"
                    className="topbar-menu-item"
                    title="Copy another project's bodies in, without its history"
                    disabled={projectTransferBusy}
                    onClick={() => insertProjectInputRef.current?.click()}
                  >
                    <Upload size={13} aria-hidden="true" />
                    <span>Insert project…</span>
                    <small>.openzcad into this project</small>
                  </button>
                  <input
                    ref={insertProjectInputRef}
                    type="file"
                    aria-label="Insert a project backup into this project"
                    accept={fileAccept('.openzcad')}
                    hidden
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) onInsertProject(file);
                    }}
                  />
                </>
              )}
              <div className="topbar-menu-sep" />
              <strong className="topbar-menu-label">Export</strong>
              {exportWithheld && (
                <span
                  id={exportWithheldId}
                  className="topbar-menu-note"
                  role="note"
                >
                  {exportWithheld}
                </span>
              )}
              {/* IGES shares STEP's row: a row of its own pushed the File
                  menu past a 900px window's height. */}
              {/* #2097, #2102: off, STEP and IGES stay in the Tab order
                  and say why (the plan's refusal, or Checking…) as their
                  description, not only in a tooltip; on, the mesh
                  references they leave out (#2460). */}
              <div className="topbar-menu-item-row">
                <button
                  type="button"
                  className="topbar-menu-item"
                  aria-disabled={!canExportExact || undefined}
                  aria-describedby={exactExportDescribedBy}
                  title={exactExportTitle('STEP')}
                  onClick={exportStepFromMenu}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Export STEP</span>
                  <small>{exactExportScope ?? 'all bodies'}</small>
                </button>
                {onExportIges && (
                  <button
                    type="button"
                    className="topbar-menu-item topbar-menu-item-compact"
                    aria-disabled={!canExportExact || undefined}
                    aria-describedby={exactExportDescribedBy}
                    title={exactExportTitle('IGES')}
                    aria-label="Export IGES"
                    onClick={exportIgesFromMenu}
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>IGES</span>
                  </button>
                )}
              </div>
              {exactExportReason && (
                <span id={exactExportReasonId} className="topbar-menu-reason">
                  {exactExportReason}
                </span>
              )}
              {/* The CNC cut layout shares the mesh row, as IGES shares
                  STEP's: both are maker hand-offs, and a row of its own
                  would push the File menu past a 900px window. */}
              <div className="topbar-menu-item-row">
                <button
                  type="button"
                  className="topbar-menu-item"
                  disabled={!canExport}
                  title={exportTitle('3MF, STL, OBJ, glTF or PLY')}
                  onClick={openMeshExportFromMenu}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Export mesh…</span>
                  <small>3MF · STL · OBJ · glTF · PLY</small>
                </button>
                {onExportCncLayout && (
                  <button
                    type="button"
                    className="topbar-menu-item topbar-menu-item-compact"
                    disabled={!canExport}
                    // #2431: off, it says why, as Export mesh beside it does
                    // (a previewed version, nothing in scope, a failure).
                    title={
                      canExport
                        ? CNC_LAYOUT_TITLE
                        : exportTitle('a CNC cut layout (DXF)')
                    }
                    aria-label="Export CNC cut layout (DXF)"
                    onClick={exportCncLayoutFromMenu}
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>CNC DXF</span>
                  </button>
                )}
              </div>
              {onOpenImageExport && (
                <button
                  type="button"
                  className="topbar-menu-item"
                  disabled={!projectName}
                  title="Export the current view as a PNG, or a sketch as an exact SVG"
                  onClick={openImageExportFromMenu}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Export image…</span>
                  <small>PNG view · SVG sketch</small>
                </button>
              )}
              {onOpenFlatPattern && (
                <button
                  type="button"
                  className="topbar-menu-item"
                  title="Sheet-metal flat pattern: DXF, SVG and bend table"
                  onClick={openFlatPatternFromMenu}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Flat pattern…</span>
                  <small>sheet metal · DXF · bend table</small>
                </button>
              )}
              {onExportProject && (
                <button
                  type="button"
                  className="topbar-menu-item"
                  disabled={!projectName || projectTransferBusy}
                  onClick={exportProjectFromMenu}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Export project</span>
                  <small>complete .openzcad backup</small>
                </button>
              )}
              {localOnlySourceCount > 0 ? (
                <>
                  <div className="topbar-menu-sep" />
                  <button
                    type="button"
                    className="topbar-menu-item"
                    title={
                      session
                        ? 'Upload device-only imports so other devices can rebuild'
                        : 'Sign in to archive imports to your account'
                    }
                    // Signed out the upload can only fail, so it says what
                    // it needs instead (I8).
                    disabled={!session}
                    onClick={onArchiveLocalSources}
                  >
                    <Upload size={13} aria-hidden="true" />
                    <span>
                      Archive local sources
                      <span className="topbar-menu-badge">
                        {localOnlySourceCount} file
                        {localOnlySourceCount === 1 ? '' : 's'}
                      </span>
                    </span>
                    <small>
                      {!session
                        ? 'Sign in to archive imports'
                        : localOnlySourceCount === 1
                          ? 'one import exists only on this device'
                          : 'these imports exist only on this device'}
                    </small>
                  </button>
                </>
              ) : null}
              {/* I03: after Export, so adding it moved none of the actions
                  above it under panels that float over the menu. */}
              {displayUnits ? (
                <DisplayUnitsRow
                  {...displayUnits}
                  inMenu
                  {...(displayUnits.onConvertStored
                    ? {
                        onConvertStored: () => {
                          closeFileMenuForDialog();
                          displayUnits.onConvertStored?.();
                        }
                      }
                    : {})}
                />
              ) : null}
              <div className="topbar-menu-sep" />
              <strong className="topbar-menu-label">
                <Files size={12} aria-hidden="true" />
                Stored files
              </strong>
              {artifacts.length === 0 ? (
                <span className="topbar-menu-empty">
                  No archived imports or exports yet.
                </span>
              ) : (
                artifacts.map((artifact) => (
                  <a
                    key={artifact.artifactId}
                    className="topbar-menu-item"
                    // An encrypted project's file has no plaintext route:
                    // the click decrypts it and saves it from a blob URL.
                    {...(isEncryptedProject(artifact.projectId)
                      ? { href: '#' }
                      : {
                          href: `/api/artifacts/${artifact.artifactId}/download`,
                          // #2508: never a device name, as the save is.
                          download: avoidWindowsReservedName(artifact.name)
                        })}
                    onClick={
                      onDownloadArtifact
                        ? (event) => {
                            event.preventDefault();
                            onDownloadArtifact(artifact);
                          }
                        : undefined
                    }
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>{artifact.name}</span>
                    <small>
                      {artifact.bytes === undefined
                        ? artifact.kind
                        : `${artifact.kind} · ${Math.max(1, Math.round(artifact.bytes / 1024))} KB`}
                    </small>
                  </a>
                ))
              )}
              {fileMenuOpen && meshCleanup ? (
                <UnusedMeshPayloads
                  key={meshCleanup.document.projectId}
                  {...meshCleanup}
                />
              ) : null}
              {/* The support exports (diagnostics, the interaction log) are
                  in Settings › Advanced and the command palette: a primary
                  menu is for the work, not for troubleshooting it. */}
            </div>
          </details>
          <button
            className="secondary topbar-action settings-action"
            type="button"
            title={labelWithKey('Settings', keymap.label('app-settings'))}
            aria-label="Open settings"
            onClick={onOpenSettings}
          >
            <SettingsIcon size={14} aria-hidden="true" />
            Settings
          </button>
        </div>
      </div>
    </header>
  );
}

const DISPLAY_UNIT_CHOICES: readonly UnitSystem[] = ['mm', 'cm', 'm', 'inch'];

/**
 * I03: the File menu's Units row. A radio group, so the menu stays open
 * while the choice is read back: switching only changes how lengths read,
 * and the note says the model itself is untouched.
 */
export function DisplayUnitsRow({
  shown,
  stored,
  onChange,
  disabledReason,
  onConvertStored,
  convertDisabledReason,
  omitPlainNote = false,
  inMenu = false
}: NonNullable<TopBarProps['displayUnits']> & {
  /**
   * Leaves out the note while shown and stored units agree (the phone's
   * project sheet: the chosen unit already says what lengths read in).
   */
  omitPlainNote?: boolean;
  /**
   * In a menu whose items the up and down arrows walk (File): only left and
   * right choose here, and they stop at the ends. Going down the menu used
   * to change the project's units on the way through.
   */
  inMenu?: boolean;
}) {
  const labelId = useId();
  const noteId = useId();
  const disabled = Boolean(disabledReason);
  const showNote = !omitPlainNote || shown !== stored;
  return (
    <>
      <div className="topbar-menu-sep" />
      <strong className="topbar-menu-label" id={labelId}>
        Units
      </strong>
      <div
        className="topbar-units oz-segmented"
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={showNote ? noteId : undefined}
        // A native radio group's keys: Tab reaches the chosen unit only,
        // and the arrows move to the next one and choose it (`inMenu`).
        onKeyDown={(event) => {
          const step =
            event.key === 'ArrowRight' || (!inMenu && event.key === 'ArrowDown')
              ? 1
              : event.key === 'ArrowLeft' ||
                  (!inMenu && event.key === 'ArrowUp')
                ? -1
                : 0;
          if (step === 0 || disabled) return;
          event.preventDefault();
          const count = DISPLAY_UNIT_CHOICES.length;
          const at = DISPLAY_UNIT_CHOICES.indexOf(shown) + step;
          if (inMenu && (at < 0 || at >= count)) return;
          const next = DISPLAY_UNIT_CHOICES[(at + count) % count]!;
          onChange(next);
          event.currentTarget
            .querySelector<HTMLButtonElement>(`[data-unit="${next}"]`)
            ?.focus();
        }}
      >
        {DISPLAY_UNIT_CHOICES.map((unit) => (
          <button
            key={unit}
            type="button"
            role="radio"
            aria-checked={shown === unit}
            aria-label={UNIT_SYSTEM_NAMES[unit]}
            data-unit={unit}
            tabIndex={shown === unit ? 0 : -1}
            className={`oz-segment${shown === unit ? ' active' : ''}`}
            disabled={disabled}
            title={disabledReason ?? UNIT_SYSTEM_NAMES[unit]}
            onClick={() => {
              if (unit !== shown) onChange(unit);
            }}
          >
            {displayLengthName(unit)}
          </button>
        ))}
      </div>
      {showNote ? (
        <small className="topbar-units-note" id={noteId}>
          {shown === stored
            ? `Lengths are shown and typed in ${displayLengthName(shown)}.`
            : `Shown in ${displayLengthName(shown)}, stored in ${displayLengthName(stored)}. Sizes stay exact.`}
        </small>
      ) : null}
      {onConvertStored ? (
        <button
          type="button"
          className="topbar-menu-item"
          disabled={Boolean(convertDisabledReason)}
          title={
            convertDisabledReason ??
            'Rewrite every stored length. To only display another unit, pick it above.'
          }
          onClick={onConvertStored}
        >
          <Ruler size={13} aria-hidden="true" />
          <span>Convert stored units…</span>
          <small>
            {convertDisabledReason ?? 'rare · rewrites the model’s numbers'}
          </small>
        </button>
      ) : null}
    </>
  );
}
