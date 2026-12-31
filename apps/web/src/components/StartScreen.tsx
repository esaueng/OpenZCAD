import { ProjectImportButton } from './ProjectImportButton';
import { StartModelPhotos } from './StartModelPhotos';
import { TileName } from './TileName';
import { LibraryListHead } from './LibraryListHead';
import { noticeName } from '../lib/noticeName';
// Not lazy: the library is there to be used offline, and a menu whose chunk had
// not come yet opened as nothing.
import { LibraryTileMenu, type LibraryMenuItem } from './LibraryTileMenu';
import type { LibraryActionSheet } from './compact/CompactLibrary';
import { labelWithKey, useKeymap } from '../lib/keymap';
import {
  Fragment,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react';
import { useDissolveOnUnmount } from '../hooks/useDissolveOnUnmount';
import { useScrollMemory } from '../hooks/useScrollMemory';
import { useTileReorder } from '../hooks/useTileReorder';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  CloudUpload,
  Copy,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  History,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List,
  LoaderCircle,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Trash2,
  TriangleAlert,
  Share2,
  UserRound,
  X,
  type LucideIcon
} from 'lucide-react';
import { isLibraryModeStatus } from '../lib/libraryStatus';
import {
  hasSeenWelcome,
  markWelcomeSeen,
  resetWelcomeSeen
} from '../lib/welcome';
import type { AboutTab } from './AboutDialog';
import {
  lazyWithStaleChunkNotice,
  markSpeculativeFailure,
  STALE_CHUNK_MESSAGE
} from '../lib/staleChunk';
import { useCompactDocument } from '../lib/compactDocument';
import { preloadableSlot } from './PreloadableSlot';
import { prefersSavingData } from '../lib/saveData';
import {
  daysUntilPurge,
  MAX_PROJECT_NAME_LENGTH,
  PROJECT_STORAGE_FORMAT_E2EE_V1,
  projectOrganization,
  TRASH_RETENTION_DAYS,
  type AccountStorageUsage,
  type LibraryCardSize,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectSummarySharing,
  type UnitSystem
} from '@openzcad/shared';
import { generateCutePartName } from '../lib/cutePartName';
import { projectNameProblem, sameNamedProject } from '../lib/projectNameHints';
import {
  readLibraryEmpty,
  readProjectsShelfEmpty,
  readLibraryLayout,
  saveLibraryEmpty,
  saveLibraryLayout,
  type LibraryLayout
} from '../lib/libraryLayout';
import {
  createFolder,
  deleteFolder,
  folderCover,
  forgetProjects,
  moveProjectsToFolder,
  newFolderId,
  renameFolder,
  reorderFolderMembers,
  reorderFolders,
  setFolderCover,
  setFolderPinned,
  undoFolderChange,
  useLibraryFolders,
  MAX_FOLDER_NAME_LENGTH,
  type LibraryFolder,
  type LibraryFolders
} from '../lib/libraryFolders';
import { useLibraryFolderCloudSync } from '../lib/useLibraryFolderCloudSync';
import {
  bucketProjectsByShelf,
  moveItem,
  PROJECT_UPDATE_REQUIRED_LABEL,
  projectNeedsUpdate
} from '../lib/projectShelf';
import { syncRunTotals, type SyncEntry } from '../lib/syncRun';
import { isTypingTarget } from '../lib/exactEntryShortcut';
import { loadAccountShapeHint } from '../lib/accountShapeHint';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useMigrationLockedProjects } from '../lib/migrationStatus';
import { encryptedPinProblem, encryptionHeldHere } from '../lib/api';
import { pinProblemText, useEncryptedPins } from './encryptedPinsState';
import {
  demoBaseProjectId,
  shownProjectName,
  type DemoDefinition
} from '../lib/demoDefinitions';
import { BrandMark } from './BrandMark';
import { ChannelTag } from './ChannelTag';
import { DemoModelIcon } from './DemoModelIcon';
import { PartThumbnail } from './PartThumbnail';
import type { ProjectProperties } from '../lib/projectProperties';
import { formatBytes } from '../lib/formatBytes';
import { useDelayedUnmount } from '../hooks/useDelayedUnmount';
import {
  StorageBar,
  storageFigure,
  storageSegments,
  useAccountStorageUsage,
  useDeviceStorageEstimate
} from './storageUsageShared';
import { storageLevel, storageLimitOf, storedBytes } from '../lib/storageUsage';
import type { RecoveryCopies } from '../lib/recoveryCopies';

const ProjectPropertiesDialog = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./ProjectPropertiesDialog')).ProjectPropertiesDialog
}));
/** The compact storage card's fold, in and out; matches `--dur-base`. */
const STORAGE_FOLD_MS = 200;
/** Opened from the storage readout; the readout itself stays eager. */
const StorageUsagePanel = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./StorageUsagePanel')).StorageUsagePanel
}));
const FileDropTarget = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./FileDropTarget')).FileDropTarget
}));
const FolderCoverDialog = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./FolderCoverDialog')).FolderCoverDialog
}));
/** The first-visit welcome card and About, apart from the library's chunk. */
const WelcomeDialog = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./AboutDialog')).WelcomeDialog
}));
const AboutDialog = lazyWithStaleChunkNotice(async () => ({
  default: (await import('./AboutDialog')).AboutDialog
}));
/**
 * The bar that acts on several selected projects. Only a multi-select draws
 * it, so it loads apart from the library; the library warms it once idle, so
 * the first selection usually shows it in the same frame. A selection that
 * beats the warm-up (or Save-Data, which skips it) shows the bar once its
 * chunk arrives, and a chunk that cannot load leaves the library standing
 * with the bar's own "did not load" line in its place.
 */
// The compact library's head and row gestures (U12 slice 10): loaded only
// where the compact layout is in force.
const CompactLibrary = lazyWithStaleChunkNotice(
  () => import('./compact/CompactLibrary')
);
export const LibrarySelectionBar = preloadableSlot(
  'Selection actions',
  async () => ({
    default: (await import('./LibrarySelectionBar')).LibrarySelectionBar
  })
);

interface StartScreenProps {
  projects: ProjectSummary[];
  status: string;
  /** When `status` was set: the same words again are news again. */
  statusAt?: number;
  /** News the page does not otherwise show, for a toast. */
  onStatusNews?(text: string): void;
  /** A library change made here, with its way back, for a toast. */
  onNotify?(message: string, action?: { label: string; run(): void }): void;
  /** Only a closed workspace's status is suppressed on library entry. */
  previousWorkspaceStatus?: string | null;
  /**
   * Present once the version watch confirms a newer build: the footer offers
   * the reload. Download failures have their own actionable toast.
   */
  onReloadForUpdate?: () => void;
  /** Remains available after a download failure, without claiming an update. */
  onReloadForLoadFailure?: () => void;
  busy: boolean;
  /** Discovery is pending; an empty array and absent session are not results. */
  loading?: boolean;
  /** Account identity is still unknown; do not present an ungrouped device shelf. */
  scopePending?: boolean;
  /** Verified startup identity, available before account project discovery finishes. */
  folderAccountId?: string | null;
  showModelLibrary?: boolean;
  demos: DemoDefinition[];
  defaultUnits: UnitSystem;
  /** The grid's card size (Settings › Appearance); small is the original. */
  cardSize?: LibraryCardSize;
  onImportProject?(file: File): void;
  /**
   * Files dropped on the screen or picked through Import: a backup restores,
   * CAD files start a new project in the units the form shows.
   */
  onImportFiles?(files: File[], units: UnitSystem): void;
  onCreate(name: string, units: UnitSystem): void;
  onOpen(projectId: string): void;
  onOpenDemo(definition: DemoDefinition): void | Promise<void>;
  onCopyDemo(
    definition: DemoDefinition,
    project: ProjectSummary | undefined
  ): void | Promise<void>;
  /**
   * A pointer or keyboard focus reached a project tile or demo card: an open
   * is likely, so the workspace may start loading what it will need.
   */
  onOpenIntent?(): void;
  onOpenSettings(): void;
  /** Settings at its Account section; falls back to plain Settings. */
  onSignIn?(): void;
  onDuplicate(project: ProjectSummary): void;
  /**
   * Renames a project without opening it, from its tile or its Properties;
   * resolves true once the new name is stored.
   */
  onRename?(project: ProjectSummary, name: string): Promise<boolean>;
  loadProperties(project: ProjectSummary): Promise<ProjectProperties | null>;
  /**
   * Projects the account holds. Anything absent lives on this device alone —
   * but only meaningfully so when `signedIn`, because a signed-out session has
   * no account to compare against and must not label everything local-only.
   */
  cloudProjectIds: ReadonlySet<string>;
  /**
   * False when the account listing failed. In that state an absent id is
   * unknown, not proof that a project exists only on this device.
   */
  accountProjectListReached: boolean;
  /**
   * True while a listing asks an account the last one did not reach: the
   * shelf says it is checking rather than that the account is unavailable.
   */
  accountListingPending?: boolean;
  /**
   * Projects whose two copies diverged and were never reconciled. Surfaced on
   * the shelf because the divergence outlives the session that found it, and a
   * user who closed the dialog needs a way back to it.
   */
  conflictedProjectIds: ReadonlySet<string>;
  /**
   * The recovery copies this device recorded when it made them (copy id →
   * the project it was made from; `recoveryCopies.ts`). Only these are shown
   * as recovery copies: a name never makes one.
   */
  recoveryCopies?: RecoveryCopies;
  signedIn: boolean;
  /** False once this server is known to offer no sign-in. */
  signInAvailable?: boolean;
  /**
   * Sign-in itself could not be reached. The footer then says the cloud is
   * unavailable and offers Retry, instead of a Sign in that leads to a page
   * saying sign-in is unreachable (design review I8, S9).
   */
  cloudUnavailable?: boolean;
  onRetryCloud?(): void;
  /**
   * Signed in, but the account's project list could not be read: lists the
   * shelf again now instead of waiting for the next poll.
   */
  onRetryAccountListing?(): void;
  onSaveToAccount(project: ProjectSummary): void;
  onSaveAllToAccount(projects: ProjectSummary[]): void;
  /**
   * The save-to-account run in progress or most recently finished, in attempt
   * order. Null when no run has happened; entries persist after the run so
   * failures stay explorable until dismissed.
   */
  syncRun: ReadonlyArray<SyncEntry> | null;
  onRetrySync(projectId: string): void;
  onDismissSyncRun(): void;
  onMoveToShelf(project: ProjectSummary, status: ProjectStatus): void;
  /** Several projects at once, reported as one change; loops when absent. */
  onMoveManyToShelf?(projects: ProjectSummary[], status: ProjectStatus): void;
  onTogglePin(project: ProjectSummary): void;
  /** Pins or unpins several projects at once; toggles each when absent. */
  onSetPinnedMany?(projects: ProjectSummary[], pinned: boolean): void;
  /**
   * The shelf's projects in their new order, front to back, and the project a
   * drag took into or out of the pinned group, if any.
   */
  onReorder(
    projectIds: string[],
    pin?: { projectId: string; pinned: boolean }
  ): void | Promise<void>;
  /** Irreversible: destroys the project outright. */
  onDeleteForever(project: ProjectSummary): void;
  /** Irreversible: destroys every one of the projects, after one confirm. */
  onDeleteManyForever?(projects: ProjectSummary[]): void;
  /**
   * Discards this device's edited copy of a sample, so the next open builds
   * it from its definition again. Resolves to the deleted working ID or null.
   */
  onResetDemo(
    definition: DemoDefinition,
    project: ProjectSummary | undefined
  ): Promise<string | null>;
  onEmptyTrash(projects: ProjectSummary[]): void;
  /**
   * Reads a cached preview image. Deliberately not a document load: the shelf
   * must stay usable — openable, deletable — for a project too large to hold in
   * memory, which is exactly the project whose tile a viewer wants to see.
   */
  loadThumbnail(project: ProjectSummary): Promise<string | null | undefined>;
  thumbnailAccountId?: string | null;
  /**
   * Answers a cache miss and publishes an existing preview to the account.
   * Called as tiles approach the viewport, without rebuilding documents.
   */
  publishThumbnail(project: ProjectSummary): Promise<string | null | undefined>;
  /**
   * The account's storage report, for the footer's meter and its details.
   * Absent signed out or without cloud functions: the footer then measures
   * this device alone.
   */
  loadStorageUsage?(): Promise<AccountStorageUsage>;
  /** Settings at its Account section, where storage is managed. */
  onOpenAccountSettings?(): void;
  /**
   * The compact library (U12 slice 10): where this device's layout
   * preference puts the compact workspace in force, the same library drawn
   * for a phone, with a head of its own and swipe actions on its rows.
   */
  compact?: boolean;
  /**
   * The page may show the first-visit welcome card (`shouldOfferWelcome`):
   * a browser tab with no link to follow, on a device that has not seen it.
   * The card waits for the library to load and shows only to a device with
   * no projects of its own.
   */
  offerWelcome?: boolean;
  /**
   * The page can show the card at all (`canShowWelcome`): About offers Show
   * welcome again only then, never in the native shells, an installed app
   * or an E2E build that did not ask for it.
   */
  welcomeAvailable?: boolean;
  /**
   * Something the app put over the library (Settings, a shared
   * invitation): the card is neither offered nor drawn meanwhile, and comes
   * back, still unseen, once it is gone.
   */
  welcomeHeld?: boolean;
}

const LOADING_PROJECT_TILES = 10;

/** The Projects shelf's narrowing, beside its heading. */
type ShelfFilter = 'all' | 'pinned' | 'shared' | 'attention' | 'local';
type ShelfSort = 'custom' | 'edited' | 'name' | 'size';

/**
 * The size sort's order: largest first, and a row with no figure (unmeasured,
 * or locked) after every row that has one, where its size cannot mislead.
 */
function largestFirst(a: number | undefined, b: number | undefined): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return b - a;
}

/**
 * The size the list shows for a project: none for one this build cannot open,
 * or for a figure that is not a number of bytes (the column shows a dash).
 */
function shownBytes(project: ProjectSummary): number | undefined {
  const bytes = project.documentBytes;
  return projectNeedsUpdate(project) ||
    bytes === undefined ||
    !Number.isFinite(bytes)
    ? undefined
    : bytes;
}
type ShelfLayout = 'grid' | 'list';

const SHELF_FILTERS: ReadonlyArray<{ id: ShelfFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'shared', label: 'Shared' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'local', label: 'This device only' }
];

interface SharingTag {
  kind: 'with-you' | 'by-you';
  /** Its accessible name: who it is shared by. */
  label: string;
  /** The card's word for it, kept to one short line. */
  short: string;
  /** What the card's accessible name says of it, detail included. */
  spoken: string;
  /** Its tooltip: with whom, or with what access. */
  detail: string;
}

function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The tag a shared project's card wears. */
function sharingTagOf(sharing: ProjectSummarySharing): SharingTag {
  if (sharing.role !== 'owner') {
    const access = sharing.role === 'editor' ? 'edit' : 'view';
    return {
      kind: 'with-you',
      label: 'Shared with you',
      short: 'With you',
      spoken: `shared with you, you can ${access} it`,
      detail: `Shared with you. You can ${access} it.`
    };
  }
  const reach = [
    sharing.memberCount
      ? `with ${countOf(sharing.memberCount, 'person', 'people')}`
      : null,
    sharing.linkCount
      ? `by ${countOf(sharing.linkCount, 'live link', 'live links')}`
      : null
  ].filter(Boolean);
  return {
    kind: 'by-you',
    label: 'Shared',
    short: 'Shared',
    spoken: `shared by you ${reach.join(' and ')}`,
    detail: `You shared it ${reach.join(' and ')}.`
  };
}

/**
 * Its own icon each way, so a list row's icon-only mark (and a reader who
 * cannot tell the hues apart) still says which.
 */
function SharingIcon({ kind }: { kind: SharingTag['kind'] }) {
  const Icon = kind === 'with-you' ? UserRound : Share2;
  return <Icon size={11} aria-hidden="true" />;
}

/** The Shared tab's tooltip: how many each way. */
function sharedFilterTitle(projects: readonly ProjectSummary[]): string {
  let withYou = 0;
  let byYou = 0;
  for (const project of projects) {
    if (!project.sharing) continue;
    if (project.sharing.role === 'owner') byYou += 1;
    else withYou += 1;
  }
  return `${withYou} shared with you, ${byYou} shared by you`;
}

const SHELF_LAYOUT_STORAGE_KEY = 'openzcad.start.layout';

/** A per-device convenience: an unreadable store simply means the grid. */
function readShelfLayout(): ShelfLayout {
  try {
    return globalThis.localStorage?.getItem(SHELF_LAYOUT_STORAGE_KEY) === 'list'
      ? 'list'
      : 'grid';
  } catch {
    return 'grid';
  }
}

function writeShelfLayout(layout: ShelfLayout) {
  try {
    globalThis.localStorage?.setItem(SHELF_LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Private windows and blocked storage keep the choice for this visit.
  }
}

const EXAMPLES_COLLAPSED_STORAGE_KEY = 'openzcad.start.examplesCollapsed';

/** A per-device convenience: an unreadable store simply means expanded. */
function readExamplesCollapsed(): boolean {
  try {
    return (
      globalThis.localStorage?.getItem(EXAMPLES_COLLAPSED_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

function writeExamplesCollapsed(collapsed: boolean) {
  try {
    if (collapsed) {
      globalThis.localStorage?.setItem(EXAMPLES_COLLAPSED_STORAGE_KEY, '1');
    } else {
      globalThis.localStorage?.removeItem(EXAMPLES_COLLAPSED_STORAGE_KEY);
    }
  } catch {
    // Private windows and blocked storage keep the choice for this visit.
  }
}

const LIBRARY_VIEW_KEY = 'openzcad.start.view';
const LIBRARY_DRAFT_KEY = 'openzcad.start.draft';

/**
 * This page load, recorded with the draft. The draft in sessionStorage
 * outlives a reload but this does not, which is how a remount (back from a
 * project, same load) tells a suggestion to keep from one to replace.
 */
const PAGE_LOAD_ID = `${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2)}`;

/** One empty list, so effects keyed on the projects settle while pending. */
const NO_PROJECTS: ProjectSummary[] = [];

function readLibraryDraft(): {
  name: string;
  units: UnitSystem;
  /** The name is still the suggestion nobody has typed over. */
  suggested: boolean;
  /** The suggestion was made since this page loaded. */
  thisPage: boolean;
} | null {
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(LIBRARY_DRAFT_KEY) ?? 'null'
    );
    if (!stored || typeof stored !== 'object') return null;
    const { name, units, suggested, page } = stored as Record<string, unknown>;
    return typeof name === 'string' &&
      (units === 'mm' || units === 'cm' || units === 'm' || units === 'inch')
      ? {
          name,
          units,
          suggested: suggested === true,
          thisPage: page === PAGE_LOAD_ID
        }
      : null;
  } catch {
    return null;
  }
}

interface LibraryView {
  shelf: ProjectStatus;
  filter: ShelfFilter;
  sort: ShelfSort;
  query: string;
  /** The folder open on the Projects shelf, if any. */
  folder: string | null;
}

/**
 * The shelf, filter, sort and search this tab last showed, so a reload (or a
 * trip into a project and back) returns to the same view, and its scroll
 * position with it. Per tab: a new tab starts on Projects. Anything unreadable
 * falls back to the defaults.
 */
function readLibraryView(): LibraryView {
  const view: LibraryView = {
    shelf: 'active',
    filter: 'all',
    sort: 'custom',
    query: '',
    folder: null
  };
  try {
    const stored = JSON.parse(
      globalThis.sessionStorage?.getItem(LIBRARY_VIEW_KEY) ?? 'null'
    ) as Partial<Record<keyof LibraryView, unknown>> | null;
    if (!stored) {
      return view;
    }
    if (
      stored.shelf === 'active' ||
      stored.shelf === 'archived' ||
      stored.shelf === 'deleted'
    ) {
      view.shelf = stored.shelf;
    }
    if (
      stored.filter === 'pinned' ||
      stored.filter === 'shared' ||
      stored.filter === 'attention' ||
      stored.filter === 'local'
    ) {
      view.filter = stored.filter;
    }
    if (
      stored.sort === 'edited' ||
      stored.sort === 'name' ||
      stored.sort === 'size'
    ) {
      view.sort = stored.sort;
    }
    if (typeof stored.query === 'string') {
      view.query = stored.query;
    }
    if (typeof stored.folder === 'string') {
      view.folder = stored.folder;
    }
  } catch {
    // An unreadable store starts on the default view.
  }
  return view;
}

function writeLibraryView(view: LibraryView) {
  try {
    globalThis.sessionStorage?.setItem(LIBRARY_VIEW_KEY, JSON.stringify(view));
  } catch {
    // Forgetting the view is the whole failure mode.
  }
}

/** The one encryption mark a card carries: the exception, not the norm. */
const NOT_ENCRYPTED_LABEL = 'Not end-to-end encrypted';

const NO_RECOVERY_COPIES: RecoveryCopies = new Map();

function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  });
}

/**
 * The full local date and time, for the tooltip and for anything that needs
 * the exact moment rather than the shelf's shorthand.
 */
export function formatLastEditedExact(updatedAt: string): string {
  const date = new Date(updatedAt);
  return `${date.toLocaleDateString()} ${formatTime(date)}`;
}

/**
 * The shelf's date for when a project was last edited: one absolute shape for
 * every tile ("Oct 4, 2026"). The shelf used to say "Today 4:05 PM" or
 * "Tue 4:05 PM" within the week and a numeric date beyond it, so one row
 * mixed two notations and neighbours could not be compared at a glance. The
 * exact time stays in the tooltip (formatLastEditedExact).
 */
export function formatLastEdited(updatedAt: string): string {
  return new Date(updatedAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

/**
 * A recovery copy's date, ahead of its time ("Nov 12" · "7:00 AM"). The time
 * is what tells a part's copies apart, and with the year as well the date
 * clipped to "Nov 12, …" on a card. The year shows only when it is not this
 * one, and the tooltip keeps the exact moment.
 */
export function formatRecoveryDate(
  updatedAt: string,
  now: Date = new Date()
): string {
  const date = new Date(updatedAt);
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear()
      ? {}
      : { year: 'numeric' as const })
  });
}

const SHELVES: ReadonlyArray<{
  status: ProjectStatus;
  label: string;
  empty: string;
  Icon: typeof Box;
}> = [
  {
    status: 'active',
    label: 'Projects',
    empty: 'nothing saved yet',
    Icon: Box
  },
  {
    status: 'archived',
    label: 'Archive',
    empty: 'nothing archived',
    Icon: Archive
  },
  {
    status: 'deleted',
    label: 'Trash',
    empty: 'the trash is empty',
    Icon: Trash2
  }
];

/** The tile's actions button, which a closing menu hands focus back to. */
const LIBRARY_SCROLL_KEY = 'openzcad.start.scroll';
const LIBRARY_SCROLLERS = ['.start-body'] as const;
const REORDER_KEYS = 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown';
/** A tile's own keys: its controls, then its menu. */
const TILE_KEYS = 'ArrowRight ArrowLeft Shift+F10';
/** How long a project is held over another's middle before they would merge. */
const MERGE_HOLD_MS = 450;
/** How long a progress text stands before it is worth a toast of its own. */
const PROGRESS_NEWS_MS = 400;
const FOLDER_KEY_PREFIX = 'folder:';
/** The column's folder rows, keyed apart from the shelf's folder tiles. */
const SIDEBAR_FOLDER_PREFIX = 'sidebar-folder:';
const SIDEBAR_REORDER_KEYS = 'Alt+ArrowUp Alt+ArrowDown';

/** A folder's tile id, kept apart from project ids on the same shelf. */
function folderKey(folderId: string) {
  return `${FOLDER_KEY_PREFIX}${folderId}`;
}

function folderIdOf(tileId: string): string | null {
  return tileId.startsWith(FOLDER_KEY_PREFIX)
    ? tileId.slice(FOLDER_KEY_PREFIX.length)
    : null;
}

/** Space between the dragged card and the hint it carries, in CSS pixels. */
const MERGE_HINT_GAP_PX = 6;

/**
 * The make-a-folder hint, carried by the dragged card: centred on the card
 * underneath, the dragged card covered it. It rides above the card, clear of
 * the pointer, and drops below it while the shelf's top edge would cut it
 * off (a first-row card held near its row).
 */
function MergeHint({ armed }: { armed: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const hint = ref.current;
    const tile = hint?.parentElement;
    if (!hint || !tile) return;
    let frame = 0;
    // The card follows the pointer outside React, so this checks each frame
    // for as long as the hint is up.
    const place = () => {
      const shelf = hint.closest('.start-body');
      const edge = shelf ? shelf.getBoundingClientRect().top : 0;
      const room = tile.getBoundingClientRect().top - edge;
      hint.classList.toggle(
        'is-below',
        room < hint.offsetHeight + MERGE_HINT_GAP_PX
      );
      frame = window.requestAnimationFrame(place);
    };
    place();
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <span
      ref={ref}
      className={`start-tile-merge-hint${armed ? ' is-armed' : ''}`}
      aria-hidden="true"
    >
      <FolderPlus size={14} aria-hidden="true" />
      {armed ? 'Release to group' : 'Hold to make a folder'}
    </span>
  );
}

function matchesFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
}

/**
 * The control in a remounted tile that stands where `previous` stood in
 * the tile it replaced: the same kind of element, and among several (a
 * menu's items), the one with the same name. A name that changed with the
 * move (the Open button's says "pinned") still finds a control of a kind
 * the tile has only one of.
 */
function sameTileControl(
  tile: HTMLElement,
  previous: HTMLElement
): HTMLElement | null {
  const kind = [...tile.querySelectorAll<HTMLElement>(previous.tagName)].filter(
    (control) =>
      control.className === previous.className &&
      control.getAttribute('role') === previous.getAttribute('role')
  );
  if (kind.length === 1) return kind[0]!;
  const name = (control: HTMLElement) =>
    control.getAttribute('aria-label') ?? control.textContent?.trim() ?? '';
  return kind.find((control) => name(control) === name(previous)) ?? null;
}

function tileMenuOpener(tile: HTMLElement | undefined) {
  return (
    tile?.querySelector<HTMLButtonElement>('.start-tile-menu-button') ?? null
  );
}

function focusTileMenuItem(
  tile: HTMLElement | undefined,
  end: 'first' | 'last'
) {
  const items = tile?.querySelectorAll<HTMLElement>('[role="menuitem"]');
  if (items && items.length > 0) {
    items[end === 'first' ? 0 : items.length - 1]?.focus();
  }
}

function pinMenuIcon(pinned: boolean) {
  return (
    <Pin size={13} fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
  );
}

/** One tile on the shelf: a folder or a project. */
interface ShelfItem {
  key: string;
  folder?: LibraryFolder;
  project?: ProjectSummary;
}

/** A project leaving the shelf from its own tile, and who inherits focus. */
interface ShelfDeparture {
  projectId: string;
  shelf: ProjectStatus;
  /** The projects after it, then the projects before it, nearest first. */
  successors: string[];
}

/** The start screen's crossfade into the workspace. */
const START_SCREEN_DISSOLVE_MS = 240;

/** The cloud card's one sentence and its one action, for a library state. */
interface CloudSentence {
  tone: 'idle' | 'busy' | 'saved' | 'warning' | 'failed';
  Icon: LucideIcon;
  spin?: boolean;
  text: string;
  title?: string;
  progress?: { saved: number; failed: number };
  action?: {
    text: string;
    label: string;
    /** Saving waits for the library to settle; signing in does not. */
    needsIdle?: boolean;
    run(): void;
  };
}

export function StartScreen({
  projects: discoveredProjects,
  status,
  statusAt,
  onStatusNews,
  onNotify,
  previousWorkspaceStatus,
  onReloadForUpdate,
  onReloadForLoadFailure,
  busy,
  loading = false,
  scopePending = false,
  folderAccountId,
  showModelLibrary,
  demos,
  defaultUnits,
  cardSize = 'small',
  onImportProject,
  onImportFiles,
  onCreate,
  onOpen,
  onOpenDemo,
  onCopyDemo,
  onOpenIntent,
  onOpenSettings,
  onSignIn,
  onDuplicate,
  onRename,
  loadProperties,
  cloudProjectIds,
  accountProjectListReached,
  accountListingPending = false,
  conflictedProjectIds,
  recoveryCopies = NO_RECOVERY_COPIES,
  signedIn,
  signInAvailable = true,
  cloudUnavailable = false,
  onRetryCloud,
  onRetryAccountListing,
  onSaveToAccount,
  onSaveAllToAccount,
  syncRun,
  onRetrySync,
  onDismissSyncRun,
  onMoveToShelf,
  onMoveManyToShelf,
  onTogglePin,
  onSetPinnedMany,
  onReorder,
  onDeleteForever,
  onDeleteManyForever,
  onResetDemo,
  onEmptyTrash,
  loadThumbnail,
  thumbnailAccountId,
  publishThumbnail,
  loadStorageUsage,
  onOpenAccountSettings,
  compact = false,
  offerWelcome = false,
  welcomeAvailable = false,
  welcomeHeld = false
}: StartScreenProps) {
  const projects = scopePending ? NO_PROJECTS : discoveredProjects;
  const settingsKey = useKeymap().label('app-settings');
  // Prefixes the ids the shelf's tiles describe themselves by.
  const instanceId = useId();
  const [initialDraft] = useState(readLibraryDraft);
  // A typed name survives a reload; a suggestion survives only a remount
  // (back from a project), so each reload suggests a fresh name.
  const [name, setName] = useState(() => {
    if (initialDraft && (!initialDraft.suggested || initialDraft.thisPage)) {
      return initialDraft.name;
    }
    // The suggestion from before the reload is avoided too, while any other
    // name is free.
    const taken = projects.map((project) => project.name);
    if (initialDraft) taken.push(initialDraft.name);
    return generateCutePartName(undefined, taken);
  });
  const [units, setUnits] = useState<UnitSystem>(
    initialDraft?.units ?? defaultUnits
  );
  const unitsEdited = useRef(initialDraft !== null);
  // Warm the selection bar once the library is idle; Save-Data asks for
  // nothing speculative, and there it loads on the first selection.
  useEffect(() => {
    if (LibrarySelectionBar.isLoaded() || prefersSavingData()) return;
    const warm = () => {
      void LibrarySelectionBar.preload().catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(warm, { timeout: 5_000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(warm, 2_000);
    return () => window.clearTimeout(timer);
  }, []);
  // On a phone the storage details unfold into the readout's own card; a
  // first tap that waited on their chunk drew the card open with nothing
  // under it. Warm it once idle, as the selection bar is.
  useEffect(() => {
    if (!compact || prefersSavingData()) return;
    const warm = () =>
      void import('./StorageUsagePanel').catch(markSpeculativeFailure);
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(warm, { timeout: 5_000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(warm, 2_000);
    return () => window.clearTimeout(timer);
  }, [compact]);
  // The suggested name is selected when the field takes focus, so typing a
  // real one replaces it rather than landing inside "Lucky Quokka". Once
  // anything is typed the field behaves as any other, and a click places
  // the caret.
  const nameSuggested = useRef(initialDraft?.suggested ?? true);
  const keepSuggestionSelected = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** Select the replacement suggestion once it is in the focused field. */
  const reselectSuggestion = useRef(false);
  useEffect(() => {
    try {
      sessionStorage.setItem(
        LIBRARY_DRAFT_KEY,
        JSON.stringify({
          name,
          units,
          suggested: nameSuggested.current,
          page: PAGE_LOAD_ID
        })
      );
    } catch {
      // Draft persistence is optional when browser storage is unavailable.
    }
  }, [name, units]);
  const [initialView] = useState(readLibraryView);
  // Suppress the status carried from the workspace just closed; it is
  // already in the activity log. A creation refusal belongs to the library
  // and must remain visible even when it is the first status on mount.
  const [carriedStatus, setCarriedStatus] = useState<string | null>(
    previousWorkspaceStatus ?? null
  );
  if (carriedStatus !== null && status !== carriedStatus) {
    setCarriedStatus(null);
  }
  const [query, setQuery] = useState(initialView.query);
  const [shelf, setShelf] = useState<ProjectStatus>(initialView.shelf);
  const [filter, setFilter] = useState<ShelfFilter>(initialView.filter);
  // A phone offers no Pinned filter (its Pinned group heads the shelf), so
  // a Pinned view stored earlier, or by a wider window, reads as All before
  // it keys the scroll memory or the loading skeleton's saved layout.
  if (compact && filter === 'pinned') setFilter('all');
  const [sort, setSort] = useState<ShelfSort>(initialView.sort);
  const [openFolderId, setOpenFolderId] = useState<string | null>(
    initialView.folder
  );
  useEffect(() => {
    writeLibraryView({ shelf, filter, sort, query, folder: openFolderId });
  }, [shelf, filter, sort, query, openFolderId]);
  const [folderState, updateFolders] = useLibraryFolders(
    folderAccountId === undefined ? thumbnailAccountId : folderAccountId
  );
  useLibraryFolderCloudSync(thumbnailAccountId, folderState);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  // Read synchronously: Enter and Escape end the field, and the blur that
  // follows must not name the folder (or bring it back) a second time.
  const renamingFolderRef = useRef<string | null>(null);
  renamingFolderRef.current = renamingFolderId;
  // A folder made a moment ago and not yet named: Escape unmakes it.
  const justMadeFolderRef = useRef<{
    id: string;
    before: LibraryFolders;
    after: LibraryFolders;
  } | null>(null);
  // Files dropped on the screen, held while the library is still loading:
  // a project made before discovery ends would be replaced by its result.
  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  useEffect(() => {
    if (!droppedFiles || busy || !onImportFiles) return;
    setDroppedFiles(null);
    onImportFiles(droppedFiles, units);
  }, [droppedFiles, busy, onImportFiles, units]);
  // A project's name being typed in place on its tile, and what is typed.
  const [renamingProject, setRenamingProject] = useState<{
    projectId: string;
    draft: string;
  } | null>(null);
  // Which field is still open, synchronously: Enter and Escape move focus
  // back to the tile, and the blur that follows must not commit again.
  const renamingProjectRef = useRef<string | null>(null);
  renamingProjectRef.current = renamingProject?.projectId ?? null;
  const [coverFolderId, setCoverFolderId] = useState<string | null>(null);
  // Projects picked for a bulk action, by id; only those on screen count.
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const selectionAnchor = useRef<string | null>(null);
  // The card a phone's hold just picked (or unpicked): the same hold lifts
  // it, and dragging it takes the pick back, as moving a held icon puts its
  // menu away. Cleared by the next press on a card.
  const heldPick = useRef<string | null>(null);
  // What last pressed a tile, for the context menu that may follow it.
  const tilePressType = useRef('');
  // The projects a card's drag carries, read at its press: the picked set
  // when the card is picked, else that card alone. A drop reads this, not
  // the selection a pending render (a hold's pick taken back) may change.
  const draggedAtPress = useRef<string[]>([]);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [layout, setLayout] = useState<ShelfLayout>(readShelfLayout);
  const [examplesCollapsed, setExamplesCollapsed] = useState(
    readExamplesCollapsed
  );
  const [previousLayout] = useState(readLibraryLayout);
  // The library was empty when last read, or this is a first visit, and
  // nobody was signed in: drawn as the empty library it is about to be.
  // Placeholders for ten projects flashed there and the page rearranged
  // itself.
  const [expectEmpty] = useState(
    () =>
      !loadAccountShapeHint().signedIn &&
      (readLibraryEmpty() ?? (!previousLayout && !hasSeenWelcome()))
  );
  // The same, whoever was signed in: only New project's weight reads it.
  const [wasEmpty] = useState(() => expectEmpty || readLibraryEmpty() === true);
  const [shelfWasEmpty] = useState(() => readProjectsShelfEmpty() === true);
  // One column (start-screen.css): the launch form and the empty shelf stand
  // in the same view, and the examples under every shelf.
  const narrow = useMediaQuery('(max-width: 900px)');
  const roomy = useMediaQuery('(min-width: 600px) and (min-height: 600px)');
  // The tile whose menu is open, by its tile id: a project's, or a folder's
  // `folderKey`. Its move page lists the folders a project can go to.
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [menuPage, setMenuPage] = useState<'main' | 'move'>('main');
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(
    null
  );
  const [demoMenu, setDemoMenu] = useState<string | null>(null);
  const demoMenuButton = useRef<HTMLButtonElement>(null);
  const [demoActionPending, setDemoActionPending] = useState(false);

  useEffect(() => {
    if (!demoMenu) return;
    const dismiss = (event: PointerEvent) => {
      const row = demoMenuButton.current?.closest('.demo-item');
      if (event.target instanceof Node && !row?.contains(event.target)) {
        setDemoMenu(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      demoMenuButton.current?.focus();
      setDemoMenu(null);
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', escape);
    };
  }, [demoMenu]);

  async function runDemoAction(action: () => void | Promise<void>) {
    if (busy || demoActionPending) return;
    setDemoMenu(null);
    setDemoActionPending(true);
    try {
      await action();
    } finally {
      setDemoActionPending(false);
    }
  }
  const [propertiesProject, setPropertiesProject] =
    useState<ProjectSummary | null>(null);
  const tileRefs = useRef(new Map<string, HTMLElement>());
  // A tile can be remounted under the focus it holds: a pinned project moves
  // to the Pinned group once the write lands, which can be frames later, and
  // the first pin draws the Pinned and Others groups, which remounts every
  // tile. The focused control unmounts with
  // its tile and focus falls to the page; it comes back to the same control
  // in the tile's new element, wherever focus last was among the tiles. A
  // press outside that tile forgets it.
  const tileFocus = useRef<{
    projectId: string;
    element: HTMLElement;
    /** Put there by the keyboard, so it follows the tile into view. */
    visible: boolean;
  } | null>(null);
  useEffect(() => {
    const doc = globalThis.document;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      const tile =
        target instanceof HTMLElement
          ? target.closest<HTMLElement>('.start-tile-project[data-tile-id]')
          : null;
      tileFocus.current =
        tile && target instanceof HTMLElement
          ? {
              projectId: tile.dataset.tileId!,
              element: target,
              visible: matchesFocusVisible(target)
            }
          : null;
    };
    const onPointerDown = (event: PointerEvent) => {
      const tile = tileFocus.current?.element.closest('.start-tile-project');
      if (!(event.target instanceof Node && tile?.contains(event.target)))
        tileFocus.current = null;
    };
    // Scrolling the shelf away says the place is somewhere else now;
    // scrolling an open sheet's items does not.
    const onWheel = (event: WheelEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.start-tile-menu, .compact-action-sheet')
      )
        return;
      tileFocus.current = null;
    };
    doc.addEventListener('focusin', onFocusIn);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('wheel', onWheel, { capture: true, passive: true });
    return () => {
      doc.removeEventListener('focusin', onFocusIn);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('wheel', onWheel, { capture: true });
    };
  }, []);
  // Tiles to focus once a change has taken the focused control away: the
  // folder projects went to, else the first tile still there. Before the
  // restore below, which only knows the tile the control was on.
  const focusNext = useRef<string[] | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    const active = globalThis.document.activeElement;
    if (active && active !== globalThis.document.body) return;
    for (const tileId of next) {
      const open = tileRefs.current
        .get(tileId)
        ?.querySelector<HTMLElement>('.start-tile-open');
      if (!open) continue;
      tileFocus.current = null;
      open.focus({ preventScroll: true });
      if (matchesFocusVisible(open))
        open.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    partsTitleRef.current?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    const last = tileFocus.current;
    if (!last || last.element.isConnected) return;
    const doc = globalThis.document;
    const active = doc.activeElement;
    if (active && active !== doc.body && active.isConnected) return;
    tileFocus.current = null;
    const tile = tileRefs.current.get(last.projectId);
    if (!tile) return;
    const opener = tileMenuOpener(tile);
    const control = sameTileControl(tile, last.element);
    // A control the new tile does not draw (its checkbox shows only while
    // the tile holds keyboard focus) takes no focus: its ⋯ does instead.
    for (const candidate of [control, opener]) {
      if (!candidate) continue;
      candidate.focus({ preventScroll: true });
      if (doc.activeElement === candidate) {
        // The keyboard's place follows the tile out of view; a pointer's
        // does not pull the shelf after it.
        if (last.visible) candidate.scrollIntoView?.({ block: 'nearest' });
        return;
      }
    }
  });
  // Which end of a menu takes focus as it opens: ArrowUp on the opener asks
  // for the last item, everything else for the first.
  const menuFocusEnd = useRef<'first' | 'last'>('first');
  const departure = useRef<ShelfDeparture | null>(null);
  const partsTitleRef = useRef<HTMLHeadingElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  useCompactDocument(compact);
  // Opening a project crossfades into the workspace instead of cutting to it.
  useDissolveOnUnmount(screenRef, START_SCREEN_DISSOLVE_MS);
  // A reload, or a trip to a project and back, returns to the same place in the
  // library. The page shell scrolls on narrow screens, the body on wide ones.
  useScrollMemory(
    screenRef,
    LIBRARY_SCROLL_KEY,
    LIBRARY_SCROLLERS,
    [shelf, filter, query, sort, layout, openFolderId ?? ''].join('|'),
    !loading
  );
  // Settings sits on the shelf line's end, but is placed over the body, whose
  // classic scrollbar (Firefox, Windows) takes width from the window's edge;
  // the slot moves in by it, and by the body's right gutter, so it ends where
  // the line and the cards do.
  useEffect(() => {
    const screen = screenRef.current;
    const body = screen?.querySelector<HTMLElement>('.start-body');
    if (!screen || !body || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const gutter = Number.parseFloat(getComputedStyle(body).paddingRight);
      screen.style.setProperty(
        '--corner-scrollbar-w',
        `${body.offsetWidth - body.clientWidth + (Number.isFinite(gutter) ? gutter : 0)}px`
      );
    };
    measure();
    // A scrollbar appearing narrows the content box, which this observes.
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  // A shelf or folder opens at its top. The page kept its place, so a folder
  // opened from far down the shelf showed its last cards and not its name.
  const shownRef = useRef(`${shelf}/${openFolderId}`);
  useLayoutEffect(() => {
    const shown = `${shelf}/${openFolderId}`;
    if (shownRef.current === shown) return;
    shownRef.current = shown;
    const screen = screenRef.current;
    const body = screen?.querySelector<HTMLElement>('.start-body');
    const section = body?.closest<HTMLElement>('.start-section');
    if (!screen || !body || !section) return;
    body.scrollTop = 0;
    // Below 900px the whole screen scrolls, with the launch row above. The
    // compact layout pins its shelves over the top of it, and says so in the
    // screen's scroll padding: the folder's name stops below them.
    const pinned =
      Number.parseFloat(getComputedStyle(screen).scrollPaddingTop) || 0;
    const above =
      section.getBoundingClientRect().top -
      screen.getBoundingClientRect().top -
      pinned;
    if (above < 0) screen.scrollTop += above;
  }, [shelf, openFolderId]);
  // Once the shelf scrolls, its line fades the cards out beneath it. A flag,
  // not React state: a scroll must not re-render the whole library.
  useEffect(() => {
    const screen = screenRef.current;
    if (!screen) return;
    const flag = (element: Element, name: string, on: boolean) => {
      if (on) element.setAttribute(name, '');
      else element.removeAttribute(name);
    };
    // The shelf body is replaced as the library loads, so listen on the
    // screen (scroll does not bubble; capture reaches it) and read the body
    // each time rather than holding the first one.
    const update = () => {
      const body = screen.querySelector<HTMLElement>('.start-body');
      const section = body?.closest('.start-section');
      if (!body || !section) return;
      flag(section, 'data-scrolled', body.scrollTop > 0);
    };
    update();
    screen.addEventListener('scroll', update, { capture: true, passive: true });
    return () =>
      screen.removeEventListener('scroll', update, { capture: true });
  }, []);

  // The server measures the trimmed name, so the form has to agree exactly or
  // it would block names the API accepts (or vice versa).
  const trimmedName = name.trim();
  const nameTooLong = trimmedName.length > MAX_PROJECT_NAME_LENGTH;
  // Names may repeat; a second "Bracket A" is allowed, but not unannounced.
  const nameTaken = sameNamedProject(trimmedName, projects);
  // A phone shows no name or units (4 Dec 2026 review), so it creates under
  // the current suggestion and the default units, never a draft typed in the
  // regular layout: one it could neither show nor fix, a blank one least.
  const canCreate = compact
    ? !busy
    : !busy && trimmedName.length > 0 && !nameTooLong;
  // The library may arrive after the first suggestion was made; a suggestion
  // nobody has typed over moves off a name already in use.
  useEffect(() => {
    if (!nameSuggested.current || !nameTaken) return;
    const fresh = generateCutePartName(
      undefined,
      projects.map((project) => project.name)
    );
    if (sameNamedProject(fresh, projects)) return;
    // A focused suggestion stays selected, so the next key still replaces
    // it rather than appending to the new one.
    reselectSuggestion.current =
      nameInputRef.current !== null &&
      nameInputRef.current === document.activeElement;
    setName(fresh);
  }, [nameTaken, projects]);
  useLayoutEffect(() => {
    if (!reselectSuggestion.current) return;
    reselectSuggestion.current = false;
    nameInputRef.current?.select();
  }, [name]);

  useEffect(() => {
    if (!unitsEdited.current) setUnits(defaultUnits);
  }, [defaultUnits]);

  // A tile menu is a transient overlay: any click that is not inside it, and
  // Escape from anywhere, dismisses it. It takes focus as it opens, so the
  // arrow keys work on it straight away.
  useEffect(() => {
    // A phone's is an action sheet, which keeps its own keyboard and close.
    if (!openMenu || compact) {
      return;
    }
    focusTileMenuItem(tileRefs.current.get(openMenu), menuFocusEnd.current);
    menuFocusEnd.current = 'first';
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.start-tile-menu, .start-tile-menu-button')
      ) {
        return;
      }
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        // The focused item unmounts with the menu, which would drop focus to
        // the page; the opener takes it back instead.
        if (
          event.target instanceof Element &&
          event.target.closest('.start-tile-menu')
        ) {
          tileMenuOpener(tileRefs.current.get(openMenu))?.focus();
        }
        setOpenMenu(null);
      }
    };
    globalThis.document.addEventListener('pointerdown', dismiss, true);
    globalThis.document.addEventListener('keydown', onKeyDown, true);
    return () => {
      globalThis.document.removeEventListener('pointerdown', dismiss, true);
      globalThis.document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu, menuPage, compact]);

  const demoIds = new Set<string>(demos.map((demo) => demo.projectId));
  const userProjects = projects.filter(
    (project) => !demoIds.has(demoBaseProjectId(project.projectId))
  );
  const shelves = bucketProjectsByShelf(userProjects);
  const shelfProjects = shelves[shelf];

  // The first-visit welcome, decided once the library has loaded: a device
  // that already holds projects of its own is no first visit, and is never
  // offered it later either.
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [aboutTab, setAboutTab] = useState<AboutTab | null>(null);
  // Just after the card closes, About says where its content went.
  const [aboutPointed, setAboutPointed] = useState(false);
  const welcomeDecided = useRef(false);
  const libraryReady = !busy && !loading && !welcomeHeld;
  const ownProjectCount = userProjects.length;
  useEffect(() => {
    if (welcomeDecided.current || !offerWelcome || !libraryReady) return;
    welcomeDecided.current = true;
    // The page's offer is read once per visit; the Start screen mounts again
    // each time a project (a demo too) closes, and by then the card may
    // have been seen.
    if (hasSeenWelcome()) return;
    if (ownProjectCount === 0) setWelcomeOpen(true);
    else markWelcomeSeen();
  }, [offerWelcome, libraryReady, ownProjectCount]);
  useEffect(() => {
    if (!aboutPointed) return;
    const timer = window.setTimeout(() => setAboutPointed(false), 6_000);
    return () => window.clearTimeout(timer);
  }, [aboutPointed]);
  const closeWelcome = () => {
    markWelcomeSeen();
    setWelcomeOpen(false);
    setAboutPointed(true);
  };
  const activeProjectIds = new Set<string>(
    shelves.active.map((project) => project.projectId)
  );

  // Demos are rebuilt from their definitions on any device, so they are not
  // work to rescue and would only pad the offer. Trashed projects are excluded
  // for the same reason in reverse: uploading something on its way out is not
  // what "save my work" means. A project this device holds as encrypted is
  // never device only, whatever the account's listing leaves out (PR #1418):
  // saving its cached copy would send it to the account as a new project.
  const localOnlyProjects =
    signedIn && accountProjectListReached
      ? userProjects.filter(
          (project) =>
            !cloudProjectIds.has(project.projectId) &&
            !encryptionHeldHere(project.projectId) &&
            projectOrganization(project).status !== 'deleted'
        )
      : [];

  // Being encrypted in this tab, or paused or stopped with its plaintext
  // still locked: badged, and opened read-only (App.tsx).
  const migratingProjectIds = useMigrationLockedProjects();
  // Held as encrypted on this device while the switch to encryption did
  // not finish here, or while the account lists it otherwise (PR #1418).
  useEncryptedPins();
  // Encryption is opt-in during the beta (ADR-024). Where the account's own
  // projects are encrypted, encrypted is the norm and goes unmarked; the
  // exception, an account project still stored as plaintext, is what a card
  // marks. An account with none encrypted marks nothing: it would be every
  // card.
  const accountEncrypts =
    signedIn &&
    accountProjectListReached &&
    projects.some(
      (project) =>
        cloudProjectIds.has(project.projectId) &&
        project.storageFormat === PROJECT_STORAGE_FORMAT_E2EE_V1
    );
  const syncEntryById = new Map(
    (syncRun ?? []).map((entry) => [entry.projectId, entry] as const)
  );
  const syncTotals = syncRun ? syncRunTotals(syncRun) : null;
  const syncFailures = (syncRun ?? []).filter(
    (entry) => entry.state === 'failed'
  );
  // Retrying re-enters the bulk path with just the failed projects, so the
  // panel restarts scoped to what actually needs another attempt.
  const failedSummaries = syncFailures.flatMap((entry) => {
    const summary = userProjects.find(
      (project) => project.projectId === entry.projectId
    );
    return summary ? [summary] : [];
  });

  const localOnlyIds = new Set(
    localOnlyProjects.map((project) => project.projectId)
  );
  // Recovery copies stay projects in their own right (they open, sync and
  // trash like any other), but each original says how many it has, and the
  // Needs attention filter gathers them with the projects that diverged or
  // failed to save.
  const projectNames = new Map(
    projects.map((project) => [project.projectId as string, project.name])
  );
  /**
   * The id a recovery copy was made from, while that project is listed under
   * it; null otherwise. A record whose original has gone, or taken another id
   * (saved to the account), is ignored: the link is lost quietly, never shown
   * half-made.
   */
  const recoveryOriginalId = (project: ProjectSummary): string | null => {
    const original = recoveryCopies.get(project.projectId);
    return original !== undefined && projectNames.has(original)
      ? original
      : null;
  };
  // Keyed by the original's project id, as recorded when the copy was made:
  // a title never makes a project a recovery copy (#2148).
  const recoveryCounts = new Map<string, number>();
  for (const project of shelfProjects) {
    const original = recoveryOriginalId(project);
    if (original !== null) {
      recoveryCounts.set(original, (recoveryCounts.get(original) ?? 0) + 1);
    }
  }
  /** A recovery copy's original, by its current name; null otherwise. */
  const recoveryCopyOf = (project: ProjectSummary): string | null => {
    const original = recoveryOriginalId(project);
    return original === null ? null : (projectNames.get(original) ?? null);
  };

  const needsDecision = (project: ProjectSummary) =>
    conflictedProjectIds.has(project.projectId) ||
    syncEntryById.get(project.projectId)?.state === 'failed';
  const needsAttention = (project: ProjectSummary) =>
    needsDecision(project) || recoveryCopyOf(project) !== null;
  const filterMatches: Record<
    ShelfFilter,
    (project: ProjectSummary) => boolean
  > = {
    all: () => true,
    // A pinned folder heads the shelf's Pinned group, so its projects count
    // and show as pinned too.
    pinned: (project) =>
      projectOrganization(project).pinned ||
      folderByProject.get(project.projectId)?.pinned === true,
    // Shared with you, or yours with members or a live share link: the
    // account listing says which (`ProjectSummary.sharing`).
    shared: (project) => project.sharing !== undefined,
    attention: needsAttention,
    local: (project) => localOnlyIds.has(project.projectId)
  };
  // Folders live on the Projects shelf. A project in one is shown inside it, not
  // loose on the shelf; a folder left open in a view that no longer has it
  // (ungrouped in another tab, say) reads as no folder.
  const folders = scopePending ? [] : folderState.folders;
  const folderByProject = new Map<string, LibraryFolder>();
  for (const folder of folders) {
    for (const projectId of folder.projectIds) {
      folderByProject.set(projectId, folder);
    }
  }
  const openFolder =
    shelf === 'active'
      ? (folders.find((folder) => folder.id === openFolderId) ?? null)
      : null;
  const shelfById = new Map<string, ProjectSummary>(
    shelfProjects.map((project) => [project.projectId, project])
  );
  const shelfIds: ReadonlySet<string> = new Set(shelfById.keys());
  /** A folder's projects on this shelf, in the folder's order. */
  function folderMembers(folder: LibraryFolder): ProjectSummary[] {
    return folder.projectIds.flatMap((projectId) => {
      const project = shelfById.get(projectId);
      return project ? [project] : [];
    });
  }
  // What the shelf is showing before any filter: one folder, or everything.
  const baseProjects = openFolder ? folderMembers(openFolder) : shelfProjects;

  // Filters narrow the Projects shelf only; Archive and Trash are short lists.
  const filterable = shelf === 'active';
  // "This device only" means something only against an account listing;
  // signed out, or with the listing unreachable, it would hide every project.
  // Inside a folder, Pinned means nothing of its own: a pinned folder counts
  // every project in it, so it repeated All, and the folder lists its
  // projects in its own order with no pinned group. The tab is not offered
  // there, and a Pinned filter chosen on the shelf waits until the folder
  // closes. A phone never offers it (4 Dec 2026 review): its Pinned group
  // already heads the shelf, and the All / Pinned row only took space.
  const pinnedFilterShown = !openFolder && !compact;
  const activeFilter: ShelfFilter =
    !filterable ||
    (filter === 'local' && !(signedIn && accountProjectListReached)) ||
    (filter === 'pinned' && !pinnedFilterShown)
      ? 'all'
      : filter;
  const filterCounts = Object.fromEntries(
    SHELF_FILTERS.map((entry) => [
      entry.id,
      baseProjects.filter(filterMatches[entry.id]).length
    ])
  ) as Record<ShelfFilter, number>;
  // The Pinned count includes a pinned folder's projects, while the grid
  // shows that folder as one tile; the tab's tooltip says how many.
  const pinnedViaFolder = baseProjects.filter(
    (project) =>
      !projectOrganization(project).pinned &&
      folderByProject.get(project.projectId)?.pinned === true
  ).length;
  const filteredProjects =
    activeFilter === 'all'
      ? baseProjects
      : baseProjects.filter(filterMatches[activeFilter]);

  const search = query.trim().toLowerCase();
  // A recovery copy also answers to its original's current name, which is
  // what "Show … with its recovery copies" searches for: the copy keeps the
  // name it was given even after the original is renamed.
  const matchesSearch = (project: ProjectSummary) => {
    if (project.name.toLowerCase().includes(search)) return true;
    const original = recoveryCopyOf(project);
    return Boolean(original?.toLowerCase().includes(search));
  };
  const searchedProjects = search
    ? filteredProjects.filter(matchesSearch)
    : filteredProjects;
  // A search answers for the shelf in view; what it finds on the others is
  // said under it, with the way there, rather than left as "no match".
  const matchesElsewhere = !search
    ? []
    : SHELVES.flatMap((entry) => {
        const found = shelves[entry.status].filter(matchesSearch).length;
        const here = entry.status === shelf;
        // The rest of this shelf, past the open folder or the filter.
        const count = here ? found - searchedProjects.length : found;
        return count > 0 ? [{ ...entry, count, here }] : [];
      });
  // "Last edited" in Trash is by when each was deleted, the date shown there.
  const editedAt = (project: ProjectSummary) =>
    (shelf === 'deleted' && projectOrganization(project).deletedAt) ||
    project.updatedAt;
  // Pinned projects stay at the front whatever the order: pinning is the one
  // ordering a person chose on purpose.
  const matchingProjects =
    sort === 'custom'
      ? searchedProjects
      : [...searchedProjects].sort((a, b) => {
          const pinned =
            Number(projectOrganization(b).pinned) -
            Number(projectOrganization(a).pinned);
          if (pinned !== 0) return pinned;
          if (sort === 'edited') return editedAt(b).localeCompare(editedAt(a));
          if (sort === 'size') {
            const bySize = largestFirst(shownBytes(a), shownBytes(b));
            if (bySize !== 0) return bySize;
          }
          return a.name.localeCompare(b.name, undefined, { numeric: true });
        });
  // Folders gather projects only on the unfiltered shelf; a filter or a search
  // looks through them, showing every matching project on its own.
  const foldering =
    shelf === 'active' && !openFolder && activeFilter === 'all' && !search;
  const looseProjects = foldering
    ? matchingProjects.filter(
        (project) => !folderByProject.has(project.projectId)
      )
    : matchingProjects;
  const latestEdit = (folder: LibraryFolder) =>
    folderMembers(folder).reduce(
      (latest, project) =>
        project.updatedAt > latest ? project.updatedAt : latest,
      ''
    );
  const shownFolders = !foldering
    ? []
    : sort === 'custom'
      ? folders
      : [...folders].sort((a, b) => {
          if (sort === 'edited')
            return latestEdit(b).localeCompare(latestEdit(a));
          if (sort === 'size') {
            const bySize = largestFirst(
              folderBytes(folderMembers(a)),
              folderBytes(folderMembers(b))
            );
            if (bySize !== 0) return bySize;
          }
          return a.name.localeCompare(b.name, undefined, { numeric: true });
        });

  // A project sent to another shelf takes its tile, and the focused control in
  // it, off the page, which would leave focus on nothing. Once it is gone the
  // next project takes focus (the previous one at the end, the shelf's heading
  // when it was the last) — unless focus already went somewhere on purpose.
  useEffect(() => {
    const leaving = departure.current;
    if (!leaving || busy) {
      return;
    }
    if (
      leaving.shelf === shelf &&
      looseProjects.some((project) => project.projectId === leaving.projectId)
    ) {
      return;
    }
    departure.current = null;
    const focused = globalThis.document.activeElement;
    if (
      leaving.shelf !== shelf ||
      (focused && focused !== globalThis.document.body)
    ) {
      return;
    }
    for (const projectId of leaving.successors) {
      const target = tileRefs.current
        .get(projectId)
        ?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if (target) {
        target.focus();
        return;
      }
    }
    partsTitleRef.current?.focus();
  });

  // Dragging reorders positions within a shelf, which only means anything when
  // every position is on screen. Under a sort the shelf shows its sorted
  // order; a drag saves that order with the move and switches to Custom
  // order, so the arrangement holds (see commitOrder). Drops into a folder,
  // a shelf or Pinned work under any sort.
  const canReorder =
    shelf === 'active' && !search && !busy && activeFilter === 'all';
  const pinnedIds = new Set<string>(
    shelfProjects
      .filter((project) => projectOrganization(project).pinned)
      .map((project) => project.projectId)
  );
  // The tiles a drag moves among, folders (keyed apart from projects) first.
  const reorderIds = [
    ...shownFolders.map((folder) => folderKey(folder.id)),
    ...looseProjects.map((project) => project.projectId)
  ];
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  // An open folder's members as shown. A move starts from the order on
  // screen: from the stored order, under a sort, Alt+Right on the last card
  // shown did nothing because it was first in storage. Reordering needs the
  // whole shelf (no search or filter), so these are all its members.
  const shownMemberIds = matchingProjects.map((project) => project.projectId);

  /**
   * Saves a new order of the tiles on screen, and the tile a drag took into
   * or out of Pinned. Folders keep their own order on this device; projects
   * keep the shelf order, with the projects filed in folders after the loose
   * ones (a folder orders its own projects).
   */
  function commitOrder(ids: string[], moved?: { id: string; group: string }) {
    // A hand arrangement is a custom order: keep showing it as placed. The
    // sort menu already reads "Custom order", so no notice repeats it.
    if (sort !== 'custom') setSort('custom');
    if (openFolder) {
      updateFolders((state) => reorderFolderMembers(state, openFolder.id, ids));
      return;
    }
    const folderIds = ids.flatMap((id) => {
      const folderId = folderIdOf(id);
      return folderId ? [folderId] : [];
    });
    const projectIds = ids.filter((id) => !folderIdOf(id));
    const movedFolder = moved && folderIdOf(moved.id);
    if (
      movedFolder ||
      folderIds.join('\n') !==
        shownFolders.map((folder) => folder.id).join('\n')
    ) {
      updateFolders((state) => {
        const ordered = reorderFolders(state, folderIds);
        return movedFolder
          ? setFolderPinned(ordered, movedFolder, moved.group === 'pinned')
          : ordered;
      });
    }
    const loose = looseProjects.map((project) => project.projectId);
    if ((moved && !movedFolder) || projectIds.join('\n') !== loose.join('\n')) {
      const filed = shelfProjects
        .map((project) => project.projectId)
        .filter((projectId) => !projectIds.includes(projectId));
      const order = [...projectIds, ...filed];
      return moved && !movedFolder
        ? onReorder(order, {
            projectId: moved.id,
            pinned: moved.group === 'pinned'
          })
        : onReorder(order);
    }
  }

  /** Every selected project when the dragged one is among them, else just it. */
  function draggedProjectIds(projectId: string): string[] {
    return selected.has(projectId)
      ? visibleProjectIds().filter((id) => selected.has(id))
      : [projectId];
  }

  /** A drag onto Archive or Trash: the dragged projects (or picked ones) go. */
  function sendToShelf(projectIds: string[], status: ProjectStatus) {
    const chosen = projectIds.flatMap((projectId) => {
      const project = shelfProjects.find(
        (entry) => entry.projectId === projectId
      );
      return project ? [project] : [];
    });
    if (chosen.length === 0) return;
    setSelected(new Set());
    // The app answers a move to Trash or Archive with a toast that carries
    // Undo.
    if (onMoveManyToShelf) onMoveManyToShelf(chosen, status);
    else chosen.forEach((project) => onMoveToShelf(project, status));
  }

  /** Changes the folders and says so, with a way to take it back. */
  function changeFolders(
    message: string,
    change: (state: LibraryFolders) => LibraryFolders
  ) {
    const { before, after } = updateFolders(change);
    onNotify?.(message, {
      label: 'Undo',
      run: () => {
        updateFolders((state) => undoFolderChange(state, before, after));
      }
    });
  }

  function fileProjects(projectIds: string[], folderId: string | null) {
    const folder = folderId ? folderById.get(folderId) : undefined;
    const one =
      projectIds.length === 1
        ? shelfProjects.find((project) => project.projectId === projectIds[0])
        : undefined;
    const what = one
      ? noticeName(one.name)
      : `${projectIds.length} ${projectIds.length === 1 ? 'project' : 'projects'}`;
    focusNext.current = [
      ...(folder ? [folderKey(folder.id)] : []),
      ...visibleProjectIds().filter((id) => !projectIds.includes(id))
    ];
    changeFolders(
      folder
        ? `Moved ${what} to ${noticeName(folder.name)}.`
        : `Took ${what} out of the folder.`,
      (state) => moveProjectsToFolder(state, projectIds, folderId)
    );
    setSelected(new Set());
  }

  function makeFolder(projectIds: string[], pinned = false) {
    const id = newFolderId();
    const made = updateFolders((state) =>
      createFolder(state, { id, projectIds, pinned })
    );
    showFolder(null);
    setFilter('all');
    setQuery('');
    setMoveMenuOpen(false);
    setRenamingFolderId(id);
    justMadeFolderRef.current = { id, ...made };
    return id;
  }

  const reorder = useTileReorder({
    ids: openFolder ? shownMemberIds : reorderIds,
    enabled: canReorder,
    tileRefs,
    // Pinned projects and folders head the shelf as their own group: dragging
    // one into it pins it, and dragging one out unpins it. Inside a folder
    // there is just the folder.
    groupOf: (id) => {
      const folderId = folderIdOf(id);
      if (folderId) {
        return folderById.get(folderId)?.pinned ? 'pinned' : 'parts';
      }
      return !openFolder && pinnedIds.has(id) ? 'pinned' : 'parts';
    },
    // Folders sit among folders and projects among projects.
    canPlaceBeside: (dragged, target) =>
      Boolean(folderIdOf(dragged)) === Boolean(folderIdOf(target)),
    dropInto: (dragged, hit, pointer) => {
      // Onto Archive or Trash in the column: the project goes to that shelf.
      const shelfTab = hit.closest<HTMLElement>('[data-drop-shelf]');
      if (shelfTab?.dataset.dropShelf) {
        return folderIdOf(dragged)
          ? null
          : { target: `shelf:${shelfTab.dataset.dropShelf}` };
      }
      if (folderIdOf(dragged)) return null;
      const root = hit.closest<HTMLElement>('[data-drop-root]');
      if (root && openFolder) return { target: 'root' };
      const folder = hit.closest<HTMLElement>('[data-drop-folder]');
      if (folder?.dataset.dropFolder) {
        return folder.dataset.dropFolder === openFolder?.id
          ? null
          : { target: folderKey(folder.dataset.dropFolder) };
      }
      // Held over the middle of another loose project: the two become a folder.
      const tile = hit.closest<HTMLElement>('[data-tile-id]');
      const target = tile?.dataset.tileId;
      if (!tile || !target || target === dragged || openFolder) return null;
      if (folderIdOf(target)) return { target };
      const box = tile.getBoundingClientRect();
      // The middle half of the card, top to bottom, so a drag arriving from
      // the row above or below meets the merge zone first; its outer
      // quarters place the project beside it.
      const fx = (pointer.x - box.left) / box.width;
      return fx > 0.25 && fx < 0.75
        ? { target: `merge:${target}`, delay: MERGE_HOLD_MS }
        : null;
    },
    onDropInto: (dragged, target) => {
      const moving = draggedAtPress.current;
      if (target.startsWith('shelf:')) {
        sendToShelf(moving, target.slice('shelf:'.length) as ProjectStatus);
        return;
      }
      if (target === 'root') {
        fileProjects(moving, null);
        return;
      }
      const folderId = folderIdOf(target);
      if (folderId) {
        fileProjects(moving, folderId);
        return;
      }
      const other = target.slice('merge:'.length);
      makeFolder(
        [other, ...moving.filter((id) => id !== other)],
        pinnedIds.has(other)
      );
    },
    onCommit: (ids, moved) => commitOrder(ids, moved),
    onTouchDrag: (id) => {
      if (heldPick.current === id) toggleSelected(id);
      heldPick.current = null;
    }
  });
  // The column's folder list is dragged on its own, up and down. It saves
  // the same stored order the shelf shows its folders in under Custom order.
  const sidebarFolderRefs = useRef(new Map<string, HTMLElement>());
  const sidebarFolderIds = folders.map(
    (folder) => `${SIDEBAR_FOLDER_PREFIX}${folder.id}`
  );
  const canReorderSidebarFolders = !busy && folders.length > 1;
  const sidebarReorder = useTileReorder({
    ids: sidebarFolderIds,
    enabled: canReorderSidebarFolders,
    tileRefs: sidebarFolderRefs,
    groupOf: () => 'folders',
    axis: 'y',
    onCommit: (ids) => {
      updateFolders((state) =>
        reorderFolders(
          state,
          ids.map((id) => id.slice(SIDEBAR_FOLDER_PREFIX.length))
        )
      );
    }
  });
  // As stored, or as a drag would leave them.
  const sidebarFolders = sidebarReorder.order
    ? sidebarReorder.order.flatMap((id) => {
        const folder = folderById.get(id.slice(SIDEBAR_FOLDER_PREFIX.length));
        return folder ? [folder] : [];
      })
    : folders;

  /** Alt and the up or down arrow move the focused folder row one place. */
  function nudgeSidebarFolder(folderId: string, event: ReactKeyboardEvent) {
    if (!canReorderSidebarFolders || !event.altKey) return;
    const offset =
      event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (offset === 0) return;
    event.preventDefault();
    const ids = folders.map((folder) => folder.id);
    const from = ids.indexOf(folderId);
    const reordered = moveItem(ids, from, from + offset);
    if (reordered === ids) return;
    updateFolders((state) => reorderFolders(state, reordered));
  }
  // A project on the move: Archive and Trash show they will take it.
  const draggingPart =
    reorder.draggingId !== null && !folderIdOf(reorder.draggingId);
  /** Pinned as stored, or as a drag would leave it. */
  function shownPinned(project: ProjectSummary): boolean {
    const group = canReorder ? reorder.moved.get(project.projectId) : undefined;
    return group ? group === 'pinned' : projectOrganization(project).pinned;
  }
  function shownFolderPinned(folder: LibraryFolder): boolean {
    const group = canReorder
      ? reorder.moved.get(folderKey(folder.id))
      : undefined;
    return group ? group === 'pinned' : folder.pinned;
  }

  /** Alt and an arrow key move the focused card one place among its kind. */
  function nudge(id: string, offset: number) {
    const ids = openFolder ? shownMemberIds : reorderIds;
    const kind = ids.filter(
      (entry) => Boolean(folderIdOf(entry)) === Boolean(folderIdOf(id))
    );
    const from = kind.indexOf(id);
    const reordered = moveItem(kind, from, from + offset);
    if (reordered === kind) return;
    const others = ids.filter((entry) => !kind.includes(entry));
    void commitOrder(
      folderIdOf(id) ? [...reordered, ...others] : [...others, ...reordered]
    );
  }

  /** Alt and an arrow key move the focused card one place. */
  function nudgeFromKey(id: string, event: ReactKeyboardEvent) {
    if (!canReorder || !event.altKey) {
      return;
    }
    const offset =
      event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : 0;
    if (offset === 0) {
      return;
    }
    event.preventDefault();
    nudge(id, offset);
  }

  /**
   * A tile is one Tab stop, its open button (it was four: open, select, pin
   * and menu, so 50 projects took 200 Tabs). The arrow keys walk its other
   * controls and back, and Shift+F10 or the context-menu key opens its menu.
   */
  function walkTile(event: ReactKeyboardEvent<HTMLElement>, menuId?: string) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const tile = event.currentTarget.closest<HTMLElement>('.start-tile');
    if (!tile) return;
    if (
      menuId !== undefined &&
      (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
    ) {
      event.preventDefault();
      openTileMenu(menuId);
      return;
    }
    if (event.shiftKey) return;
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    // A phone draws a project's checkbox only once something is picked; the
    // keyboard's walk along the row draws it too, until focus leaves the
    // row. A mark, not a focus selector: moving focus between two of the
    // row's controls leaves the row unfocused for a moment, which undrew
    // the box as it was being focused and dropped focus to the page.
    if (compact && tile.dataset.walk === undefined) {
      tile.dataset.walk = '';
      const leave = (focus: FocusEvent) => {
        if (
          focus.relatedTarget instanceof Node &&
          tile.contains(focus.relatedTarget)
        )
          return;
        delete tile.dataset.walk;
        tile.removeEventListener('focusout', leave);
      };
      tile.addEventListener('focusout', leave);
    }
    const ring = Array.from(
      tile.querySelectorAll<HTMLElement>(
        ':scope > .start-tile-open, :scope > .start-tile-select, :scope > .start-tile-actions > button'
      )
    ).filter(
      (control) =>
        !(control as HTMLButtonElement).disabled &&
        // Not drawn: a phone's unpinned pin (compact-surfaces.css).
        control.getClientRects().length > 0
    );
    const at = ring.indexOf(event.currentTarget);
    const next = at + (event.key === 'ArrowRight' ? 1 : -1);
    if (at < 0 || next < 0 || next >= ring.length) return;
    event.preventDefault();
    ring[next]!.focus();
  }

  function shelfCount(status: ProjectStatus): number {
    return shelves[status].length;
  }

  /** Opens a tile's menu from its ⋯, or at the pointer that right-clicked. */
  /** For a menu that waited on its chunk, after the effect that would. */
  function focusOpenMenu(tileId: string) {
    focusTileMenuItem(tileRefs.current.get(tileId), menuFocusEnd.current);
  }

  function openTileMenu(
    tileId: string,
    {
      end = 'first',
      point = null
    }: { end?: 'first' | 'last'; point?: { x: number; y: number } | null } = {}
  ) {
    menuFocusEnd.current = end;
    // Safari focuses no tapped button, and the sheet hands focus back to
    // whatever held it.
    if (compact)
      tileMenuOpener(tileRefs.current.get(tileId))?.focus({
        preventScroll: true
      });
    setMenuPage('main');
    setMenuPoint(point);
    setOpenMenu(tileId);
  }

  /** ⋯ opens its menu or puts it away; a double-click leaves it open. */
  function onTileMenuButton(
    tileId: string,
    event: ReactMouseEvent<HTMLElement>
  ) {
    if (openMenu !== tileId) openTileMenu(tileId);
    else if (event.detail <= 1) setOpenMenu(null);
  }

  /** Closes a tile's menu with focus back on its opener, not on the page. */
  function closeMenu(tileId: string) {
    tileMenuOpener(tileRefs.current.get(tileId))?.focus();
    setOpenMenu(null);
  }

  /** A right-click on a tile opens its ⋯ menu where the pointer is. */
  function onTileContextMenu(
    tileId: string,
    event: ReactMouseEvent<HTMLElement>
  ) {
    const target = event.target;
    // A name being typed keeps the browser's own text menu.
    if (!(target instanceof Element) || target.closest('input')) return;
    // A finger's hold lifts the card instead (useTileReorder). Read from its
    // press: the event Chromium makes of the hold names no pointer.
    if (tilePressType.current === 'touch') return;
    event.preventDefault();
    if (busy || target.closest('.start-tile-menu')) return;
    openTileMenu(tileId, { point: { x: event.clientX, y: event.clientY } });
  }

  /** Runs an action that takes the project off this shelf (see `departure`). */
  function leaveShelf(project: ProjectSummary, action: () => void) {
    const ids = matchingProjects.map((entry) => entry.projectId);
    const at = ids.indexOf(project.projectId);
    departure.current = {
      projectId: project.projectId,
      shelf,
      successors: [...ids.slice(at + 1), ...ids.slice(0, at).reverse()]
    };
    if (openMenu === project.projectId) {
      closeMenu(project.projectId);
    }
    action();
  }

  function selectShelf(status: ProjectStatus) {
    setShelf(status);
    setOpenMenu(null);
    setOpenFolderId(null);
    setSelected(new Set());
  }

  function showFolder(folderId: string | null) {
    setShelf('active');
    setOpenFolderId(folderId);
    setOpenMenu(null);
    setSelected(new Set());
  }

  // "/" or Ctrl/⌘K goes to the search, as it does in the workspace; a page
  // or a dialog over the library keeps its own keys.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const slash =
        event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey;
      const find =
        event.key.toLowerCase() === 'k' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey;
      if (!(slash || find) || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (slash && isTypingTarget(target)) return;
      if (
        globalThis.document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"]'
        )
      )
        return;
      const field = screenRef.current?.querySelector<HTMLInputElement>(
        '.start-search input, .compact-library-search input'
      );
      if (!field) return;
      event.preventDefault();
      field.focus();
      field.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ── Selection ──────────────────────────────────────────────────────────

  /** Projects on screen, in the order they are shown. */
  function visibleProjectIds(): string[] {
    return shelfGroups.flatMap((group) =>
      group.items.flatMap((item) =>
        item.project ? [item.project.projectId] : []
      )
    );
  }

  /**
   * Adds or removes a project. With Shift, everything from the last project picked
   * to this one joins the selection instead.
   */
  function toggleSelected(projectId: string, range = false) {
    const ids = visibleProjectIds();
    const anchor = selectionAnchor.current;
    setSelected((current) => {
      const next = new Set(current);
      if (range && anchor && anchor !== projectId) {
        const from = ids.indexOf(anchor);
        const to = ids.indexOf(projectId);
        if (from >= 0 && to >= 0) {
          for (const id of ids.slice(
            Math.min(from, to),
            Math.max(from, to) + 1
          ))
            next.add(id);
          return next;
        }
      }
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
    selectionAnchor.current = projectId;
  }

  function clearSelection() {
    setSelected(new Set());
    setMoveMenuOpen(false);
    selectionAnchor.current = null;
  }

  /** Picked projects on screen, in the order shown (a folder's own order). */
  function selectedOnScreen(): ProjectSummary[] {
    return visibleProjectIds().flatMap((projectId) => {
      const project = selected.has(projectId)
        ? shelfById.get(projectId)
        : undefined;
      return project ? [project] : [];
    });
  }

  function moveSelectedToShelf(status: ProjectStatus) {
    const chosen = selectedOnScreen();
    clearSelection();
    if (chosen.length === 0) return;
    if (onMoveManyToShelf) onMoveManyToShelf(chosen, status);
    else chosen.forEach((project) => onMoveToShelf(project, status));
  }

  function pinSelected(pinned: boolean) {
    const chosen = selectedOnScreen().filter(
      (project) => projectOrganization(project).pinned !== pinned
    );
    clearSelection();
    if (chosen.length === 0) return;
    if (onSetPinnedMany) onSetPinnedMany(chosen, pinned);
    else chosen.forEach((project) => onTogglePin(project));
  }

  function deleteSelectedForever() {
    const chosen = selectedOnScreen();
    // The selection stays: a cancelled confirm must not cost the pick, and
    // destroyed projects leave the screen (and so the selection) on their own.
    setMoveMenuOpen(false);
    if (chosen.length === 0) return;
    if (onDeleteManyForever) onDeleteManyForever(chosen);
    else if (chosen.length === 1) onDeleteForever(chosen[0]!);
    else onEmptyTrash(chosen);
  }

  // A selection is a mode: Escape leaves it, and ⌘A / Ctrl+A takes in every
  // project on screen while focus is not in a field. (`selecting` counts only
  // picked projects still on screen; it is set once the shelf is grouped.)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const inField =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest('input, textarea, select') !== null);
      if (
        event.key === 'Escape' &&
        selecting &&
        !openMenu &&
        !demoMenu &&
        // An open dialog takes its own Escape.
        !propertiesProject &&
        !coverFolderId &&
        !aboutTab &&
        !welcomeOpen &&
        !inField
      ) {
        event.stopPropagation();
        // The Move menu closes first; the selection goes on the next press.
        if (moveMenuOpen) {
          setMoveMenuOpen(false);
          globalThis.document
            .querySelector<HTMLElement>(
              '.start-selection-move > [aria-haspopup="menu"]'
            )
            ?.focus();
          return;
        }
        setSelected(new Set());
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'a' &&
        !inField &&
        !propertiesProject &&
        !coverFolderId &&
        !aboutTab &&
        !welcomeOpen
      ) {
        const ids = visibleProjectIds();
        if (ids.length === 0) return;
        event.preventDefault();
        setSelected(new Set(ids));
      }
    };
    globalThis.document.addEventListener('keydown', onKeyDown, true);
    return () =>
      globalThis.document.removeEventListener('keydown', onKeyDown, true);
  });

  // ── Folders ────────────────────────────────────────────────────────────

  function newEmptyFolder() {
    makeFolder([]);
  }

  function ungroupFolder(folder: LibraryFolder) {
    setOpenMenu(null);
    if (openFolderId === folder.id) setOpenFolderId(null);
    const members = folderMembers(folder).map((project) => project.projectId);
    focusNext.current = members;
    changeFolders(
      members.length === 0
        ? `Removed ${noticeName(folder.name)}.`
        : `Ungrouped ${noticeName(folder.name)}.`,
      (state) => deleteFolder(state, folder.id)
    );
  }

  /**
   * `fromKey`: Enter ended the field, so focus goes to the folder it named
   * rather than to the page. A click elsewhere keeps the focus it took.
   */
  function commitRename(folderId: string, name: string, fromKey = false) {
    if (renamingFolderRef.current !== folderId) return;
    renamingFolderRef.current = null;
    const made = justMadeFolderRef.current;
    justMadeFolderRef.current = null;
    setRenamingFolderId(null);
    if (fromKey) focusNext.current = [folderKey(folderId)];
    const { after } = updateFolders((state) =>
      renameFolder(state, folderId, name)
    );
    if (made?.id !== folderId) return;
    const folder = after.folders.find((entry) => entry.id === folderId);
    if (!folder) return;
    onNotify?.(`Made ${noticeName(folder.name)}.`, {
      label: 'Undo',
      run: () => {
        updateFolders((state) =>
          undoFolderChange(state, made.before, made.after)
        );
      }
    });
  }

  /**
   * Escape while naming. A folder made a moment ago is unmade, its projects
   * back where they were: Escape kept a folder called "New folder" the user
   * had just declined to name. An existing folder keeps its name.
   */
  function cancelRename(folder: LibraryFolder) {
    if (renamingFolderRef.current !== folder.id) return;
    renamingFolderRef.current = null;
    setRenamingFolderId(null);
    const made = justMadeFolderRef.current;
    focusNext.current = [folderKey(folder.id)];
    if (made?.id !== folder.id) return;
    justMadeFolderRef.current = null;
    focusNext.current = folder.projectIds;
    updateFolders((state) => undoFolderChange(state, made.before, made.after));
    onNotify?.(
      folder.projectIds.length === 0
        ? 'No folder made.'
        : 'No folder made; the projects are back on the shelf.'
    );
  }

  /** `fromKey`: as `commitRename`'s, for the tile a project is named on. */
  function commitProjectRename(
    project: ProjectSummary,
    name: string,
    fromKey = false
  ) {
    if (renamingProjectRef.current !== project.projectId) return;
    renamingProjectRef.current = null;
    setRenamingProject(null);
    if (fromKey)
      tileRefs.current
        .get(project.projectId)
        ?.querySelector<HTMLElement>('.start-tile-open')
        ?.focus({ preventScroll: true });
    if (!onRename || projectNameProblem(name) || name.trim() === project.name)
      return;
    void onRename(project, name);
  }

  /** The name field a tile's Rename puts in place of its name. */
  function renderProjectRename(project: ProjectSummary) {
    if (renamingProject?.projectId !== project.projectId) return null;
    const { draft } = renamingProject;
    const problem = projectNameProblem(draft);
    const taken = problem
      ? null
      : sameNamedProject(draft, projects, project.projectId);
    const hintId = `start-rename-hint-${project.projectId}`;
    return (
      <div className="start-folder-rename-field">
        <input
          className="start-folder-rename"
          value={draft}
          aria-label={`Rename ${project.name}`}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem || taken ? hintId : undefined}
          maxLength={MAX_PROJECT_NAME_LENGTH}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) =>
            setRenamingProject({
              projectId: project.projectId,
              draft: event.target.value
            })
          }
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              commitProjectRename(project, event.currentTarget.value, true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              commitProjectRename(project, project.name, true);
            }
          }}
          onBlur={(event) =>
            commitProjectRename(project, event.currentTarget.value)
          }
        />
        {(problem || taken) && (
          <small id={hintId} className="start-rename-hint" role="status">
            {problem ?? `Another project is already called “${taken}”.`}
          </small>
        )}
      </div>
    );
  }

  function renderFolderName(folder: LibraryFolder) {
    if (renamingFolderId !== folder.id) {
      return <TileName name={folder.name} />;
    }
    return (
      <input
        className="start-folder-rename"
        defaultValue={folder.name}
        aria-label="Folder name"
        maxLength={MAX_FOLDER_NAME_LENGTH}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            commitRename(folder.id, event.currentTarget.value, true);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            cancelRename(folder);
          }
        }}
        onBlur={(event) => commitRename(folder.id, event.currentTarget.value)}
      />
    );
  }

  /**
   * A folder's size is its members' total, and only once every member has
   * one: a partial sum would read as the folder's size and undercount it.
   */
  function folderBytes(members: ProjectSummary[]): number | undefined {
    if (members.length === 0) return undefined;
    let total = 0;
    for (const member of members) {
      const bytes = shownBytes(member);
      if (bytes === undefined) return undefined;
      total += bytes;
    }
    return total;
  }

  /**
   * The list's Size cell: saved document bytes in Project properties' IEC
   * units, or a dash with the reason there is no figure. formatBytes rather
   * than formatProjectBytes, which would pull projectProperties (and the
   * document model it measures with) out of its lazy chunk.
   */
  function renderSize(
    bytes: number | undefined,
    label: string,
    unmeasured: string | undefined
  ) {
    if (bytes === undefined || !Number.isFinite(bytes)) {
      return (
        <span className="start-tile-size is-unmeasured" title={unmeasured}>
          —
        </span>
      );
    }
    // A <data> element carries the exact byte count behind the rounded label.
    return (
      <data
        className="start-tile-size"
        value={bytes}
        title={`${label}: ${formatBytes(bytes, 'iec')}. Saved model data and undo history; imported source files are not included.`}
      >
        {formatBytes(bytes, 'iec')}
      </data>
    );
  }

  /** What a folder's ⋯, or a right-click on it, offers. */
  function folderMenuItems(folder: LibraryFolder): LibraryMenuItem[] {
    const key = folderKey(folder.id);
    const pinnedNow = shownFolderPinned(folder);
    return [
      {
        id: 'open',
        label: 'Open',
        icon: <FolderOpen size={13} aria-hidden="true" />,
        run: () => showFolder(folder.id)
      },
      {
        id: 'pin',
        label: pinnedNow ? 'Unpin' : 'Pin',
        icon: pinMenuIcon(pinnedNow),
        run: () => {
          closeMenu(key);
          updateFolders((state) =>
            setFolderPinned(state, folder.id, !pinnedNow)
          );
        }
      },
      {
        id: 'rename',
        label: 'Rename',
        icon: <Pencil size={13} aria-hidden="true" />,
        run: () => {
          setOpenMenu(null);
          setRenamingFolderId(folder.id);
        }
      },
      {
        id: 'cover',
        label: 'Choose cover…',
        icon: <ImageIcon size={13} aria-hidden="true" />,
        disabled: folderMembers(folder).length === 0,
        run: () => {
          closeMenu(key);
          setCoverFolderId(folder.id);
        }
      },
      {
        id: 'ungroup',
        label: 'Ungroup',
        icon: <FolderMinus size={13} aria-hidden="true" />,
        section: true,
        run: () => ungroupFolder(folder)
      }
    ];
  }

  /** What a project's ⋯, or a right-click on it, offers on this shelf. */
  function projectMenuItems(project: ProjectSummary): LibraryMenuItem[] {
    const id = project.projectId;
    const locked = projectNeedsUpdate(project);
    const pinnedNow = shownPinned(project);
    const properties: LibraryMenuItem = {
      id: 'properties',
      label: 'Properties',
      icon: <Info size={13} aria-hidden="true" />,
      run: () => {
        // Keep a mounted opener for the modal's focus restoration.
        closeMenu(id);
        setPropertiesProject(project);
      }
    };
    if (shelf === 'deleted') {
      return [
        ...(locked ? [] : [properties]),
        {
          id: 'restore',
          label: 'Restore',
          icon: <RotateCcw size={13} aria-hidden="true" />,
          run: () => leaveShelf(project, () => onMoveToShelf(project, 'active'))
        },
        {
          id: 'delete-forever',
          label: 'Delete forever',
          icon: <Trash2 size={13} aria-hidden="true" />,
          danger: true,
          section: true,
          run: () => leaveShelf(project, () => onDeleteForever(project))
        }
      ];
    }
    const active = shelf === 'active';
    const items: LibraryMenuItem[] = [];
    if (!locked) {
      items.push({
        id: 'open',
        label: 'Open',
        icon: <Box size={13} aria-hidden="true" />,
        run: () => {
          closeMenu(id);
          onOpen(id);
        }
      });
    }
    if (active) {
      items.push({
        id: 'pin',
        label: pinnedNow ? 'Unpin' : 'Pin',
        icon: pinMenuIcon(pinnedNow),
        disabled: busy,
        run: () => {
          // Focus follows the tile to its new group (`tileFocus`).
          closeMenu(id);
          onTogglePin(project);
        }
      });
    }
    if (!locked) items.push(properties);
    if (
      !locked &&
      signedIn &&
      accountProjectListReached &&
      !cloudProjectIds.has(id) &&
      !encryptionHeldHere(id)
    ) {
      items.push({
        id: 'save',
        label: 'Save to my account',
        icon: <CloudUpload size={13} aria-hidden="true" />,
        run: () => {
          closeMenu(id);
          onSaveToAccount(project);
        }
      });
    }
    if (!locked) {
      items.push({
        id: 'duplicate',
        label: 'Duplicate',
        icon: <Copy size={13} aria-hidden="true" />,
        run: () => {
          closeMenu(id);
          onDuplicate(project);
        }
      });
      if (onRename) {
        items.push({
          id: 'rename',
          label: 'Rename',
          icon: <Pencil size={13} aria-hidden="true" />,
          run: () => {
            closeMenu(id);
            setRenamingProject({ projectId: id, draft: project.name });
          }
        });
      }
    }
    if (active) {
      items.push({
        id: 'move',
        label: 'Move to folder…',
        icon: <FolderInput size={13} aria-hidden="true" />,
        // The menu turns to its list of folders, in place: it used to pick
        // the project and open the selection bar's menu, far from the tile.
        run: () => setMenuPage('move')
      });
    }
    if (openFolder) {
      items.push(
        {
          id: 'cover',
          label: 'Use as folder cover',
          icon: <ImageIcon size={13} aria-hidden="true" />,
          run: () => {
            closeMenu(id);
            updateFolders((state) => setFolderCover(state, openFolder.id, id));
            onNotify?.(
              `${noticeName(project.name)} is now the cover of ${noticeName(openFolder.name)}.`
            );
          }
        },
        {
          id: 'take-out',
          label: 'Take out of folder',
          icon: <FolderMinus size={13} aria-hidden="true" />,
          run: () => {
            closeMenu(id);
            fileProjects([id], null);
          }
        }
      );
    }
    items.push(
      active
        ? {
            id: 'archive',
            label: 'Archive',
            icon: <Archive size={13} aria-hidden="true" />,
            section: true,
            run: () =>
              leaveShelf(project, () => onMoveToShelf(project, 'archived'))
          }
        : {
            id: 'unarchive',
            label: 'Move to projects',
            icon: <ArchiveRestore size={13} aria-hidden="true" />,
            section: true,
            run: () =>
              leaveShelf(project, () => onMoveToShelf(project, 'active'))
          },
      {
        id: 'trash',
        label: 'Move to trash',
        icon: <Trash2 size={13} aria-hidden="true" />,
        danger: true,
        run: () => leaveShelf(project, () => onMoveToShelf(project, 'deleted'))
      }
    );
    return items;
  }

  /** The folders projects can be filed in, from a tile or the selection. */
  function moveMenuItems(projectIds: string[]): LibraryMenuItem[] {
    return [
      {
        id: 'new-folder',
        // Unlike a folder that kept the name "New folder", below it.
        label: 'New folder…',
        icon: <FolderPlus size={13} aria-hidden="true" />,
        run: () => {
          makeFolder(projectIds);
        }
      },
      ...folders
        .filter((folder) => folder.id !== openFolder?.id)
        .map((folder, index) => ({
          id: folder.id,
          label: folder.name,
          icon: <Folder size={13} aria-hidden="true" />,
          section: index === 0,
          run: () => {
            setOpenMenu(null);
            setMoveMenuOpen(false);
            fileProjects(projectIds, folder.id);
          }
        }))
    ];
  }

  /** The action sheet a phone shows for the open tile, or the selection. */
  function compactActionSheet(): LibraryActionSheet | null {
    if (moveMenuOpen && selecting) {
      const chosen = selectedOnScreen();
      const one = chosen.length === 1 ? chosen[0] : undefined;
      return {
        key: 'move-selection',
        label: 'Move to folder',
        heading: one ? `Move “${one.name}”` : `Move ${chosen.length} projects`,
        items: moveMenuItems(chosen.map((project) => project.projectId)),
        onClose: () => setMoveMenuOpen(false)
      };
    }
    if (!openMenu) return null;
    const onClose = () => closeMenu(openMenu);
    const folder = folderById.get(folderIdOf(openMenu) ?? '');
    if (folder) {
      const count = folderMembers(folder).length;
      return {
        key: openMenu,
        label: `Actions for folder ${folder.name}`,
        heading: folder.name,
        detail:
          count === 0
            ? 'Empty'
            : `${count} ${count === 1 ? 'project' : 'projects'}`,
        media: <Folder aria-hidden="true" />,
        items: folderMenuItems(folder),
        onClose
      };
    }
    const project = shelfById.get(openMenu);
    if (!project) return null;
    if (menuPage === 'move') {
      return {
        key: `${openMenu}:move`,
        label: 'Move to folder',
        heading: `Move “${project.name}”`,
        items: moveMenuItems([project.projectId]),
        onClose
      };
    }
    return {
      key: openMenu,
      label: `Actions for ${project.name}`,
      heading: project.name,
      detail: formatLastEdited(project.updatedAt),
      media: projectNeedsUpdate(project) ? (
        <Lock aria-hidden="true" />
      ) : (
        <PartThumbnail
          project={project}
          accountId={thumbnailAccountId}
          loadThumbnail={loadThumbnail}
          publishThumbnail={publishThumbnail}
        />
      ),
      items: projectMenuItems(project),
      onClose
    };
  }

  function renderFolderTile(folder: LibraryFolder) {
    const key = folderKey(folder.id);
    const members = folderMembers(folder);
    const coverId = folderCover(folder, shelfIds);
    const cover = members.find((project) => project.projectId === coverId);
    const menuOpen = openMenu === key;
    const pinnedNow = shownFolderPinned(folder);
    const dropping = reorder.dropTarget?.target === key;
    const edited = latestEdit(folder);
    const editedId = `${instanceId}-edited-${folder.id.replace(/[^\w-]/g, '_')}`;
    const renaming = renamingFolderId === folder.id;
    return (
      <div
        key={key}
        ref={(element) => {
          if (element) tileRefs.current.set(key, element);
          else tileRefs.current.delete(key);
        }}
        data-tile-id={key}
        data-drop-folder={folder.id}
        className={[
          'start-tile',
          'start-tile-project',
          'start-tile-folder',
          pinnedNow ? 'is-pinned' : '',
          canReorder ? 'is-reorderable' : '',
          reorder.draggingId === key ? 'is-dragging' : '',
          reorder.draggingId === key && reorder.dropTarget?.armed
            ? 'is-over-target'
            : '',
          dropping ? 'is-drop-target' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        onPointerDown={(event) => {
          heldPick.current = null;
          tilePressType.current = event.pointerType;
          if (!renaming) reorder.onPointerDown(key, event);
        }}
        onContextMenu={(event) => onTileContextMenu(key, event)}
        onDragStart={(event) => event.preventDefault()}
      >
        <button
          type="button"
          className="start-tile-open"
          data-tile-drag=""
          disabled={busy}
          aria-label={`Open folder ${folder.name}, ${members.length} ${members.length === 1 ? 'project' : 'projects'}`}
          aria-describedby={edited ? editedId : undefined}
          aria-keyshortcuts={
            canReorder ? `${TILE_KEYS} ${REORDER_KEYS}` : TILE_KEYS
          }
          onClick={() => {
            if (!renaming) showFolder(folder.id);
          }}
          onKeyDown={(event) => {
            nudgeFromKey(key, event);
            walkTile(event, key);
          }}
        >
          <span className="start-tile-thumb start-folder-thumb">
            {/* A row's 52px thumb says "folder" rather than shrinking the
                cover. A card's cover carries no count: the line under its
                name says how many projects it holds. */}
            {layout === 'list' ? (
              <Folder className="start-folder-empty-icon" aria-hidden="true" />
            ) : cover ? (
              <PartThumbnail
                project={cover}
                accountId={thumbnailAccountId}
                loadThumbnail={loadThumbnail}
                publishThumbnail={publishThumbnail}
              />
            ) : (
              <>
                <FolderOpen
                  className="start-folder-empty-icon"
                  size={48}
                  strokeWidth={1.25}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="start-tile-thumb-empty" aria-hidden="true">
                  Drop projects here
                </span>
              </>
            )}
          </span>
          <span className="start-tile-body">
            {!renaming && renderFolderName(folder)}
            {renaming && <span className="start-folder-rename-slot" />}
            {layout === 'list' ? (
              // The row's own columns: nothing under Status, the newest
              // member's date under Edited, the count where a project's
              // saves go. One sentence in Status wrapped and left the rest
              // of the row empty.
              <>
                <span className="start-tile-flags" />
                <small className="start-tile-meta">
                  <span
                    className={`start-tile-when${edited ? '' : ' is-none'}`}
                  >
                    {edited ? formatLastEdited(edited) : '—'}
                  </span>
                  {renderSize(
                    folderBytes(members),
                    'Projects in this folder',
                    members.length === 0
                      ? undefined
                      : 'Shown once every project in this folder has a size.'
                  )}
                  <span className="start-tile-rev">
                    {members.length === 0
                      ? 'Empty'
                      : `${members.length} ${members.length === 1 ? 'project' : 'projects'}`}
                  </span>
                </small>
              </>
            ) : (
              // One short line, like a project card's date: the count with
              // the newest edit as well wrapped to two or three lines. The
              // empty folder's drop hint sits on its cover.
              <small className="start-tile-meta">
                {/* A phone's rows are clipped for their swipe, which cuts a
                    folder's tab: there the glyph says what the card is. */}
                {compact && (
                  <Folder className="start-folder-glyph" aria-hidden="true" />
                )}
                <span
                  className="start-tile-when"
                  title={
                    edited
                      ? `Last edited ${formatLastEditedExact(edited)}`
                      : undefined
                  }
                >
                  {members.length === 0
                    ? 'Empty'
                    : `${members.length} ${members.length === 1 ? 'project' : 'projects'}`}
                </span>
              </small>
            )}
            {/* The newest edit left the card's line, so the button
                describes it to a keyboard or screen reader; touch has the
                list's Edited column. */}
            {edited && (
              <span id={editedId} className="visually-hidden">
                {`Last edited ${formatLastEdited(edited)}`}
              </span>
            )}
          </span>
        </button>
        {/* The name field is a sibling of the open button: a field inside a
            button would be invalid and would open the folder on each key. */}
        {renaming && (
          <div className="start-folder-rename-field">
            {renderFolderName(folder)}
          </div>
        )}

        <div className="start-tile-actions">
          <button
            type="button"
            className="start-tile-action start-tile-pin"
            aria-pressed={pinnedNow}
            aria-label={
              pinnedNow
                ? `Unpin folder ${folder.name}`
                : `Pin folder ${folder.name}`
            }
            title={pinnedNow ? 'Unpin' : 'Pin to the front'}
            disabled={busy}
            tabIndex={-1}
            onKeyDown={walkTile}
            onClick={() =>
              updateFolders((state) =>
                setFolderPinned(state, folder.id, !pinnedNow)
              )
            }
          >
            <Pin
              size={12}
              fill={pinnedNow ? 'currentColor' : 'none'}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            className="start-tile-action start-tile-menu-button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`Actions for folder ${folder.name}`}
            disabled={busy}
            tabIndex={-1}
            onKeyDown={walkTile}
            onClick={(event) => onTileMenuButton(key, event)}
          >
            <MoreHorizontal size={compact ? 18 : 12} aria-hidden="true" />
          </button>
        </div>

        {menuOpen && !compact && (
          <LibraryTileMenu
            label={`Actions for folder ${folder.name}`}
            items={folderMenuItems(folder)}
            point={menuPoint}
            onPlaced={() => focusOpenMenu(key)}
            onClose={() => closeMenu(key)}
          />
        )}
      </div>
    );
  }

  /**
   * A swiped row's actions in the compact library; each is in its ⋯ sheet
   * and runs the handler that sheet's item runs. A swipe never deletes
   * forever: in Trash it only restores, and Delete forever stays in the
   * row's action sheet behind the regular tile menu's confirmation. Moving
   * to Trash answers with the same toast and Undo the tile menu's does.
   */
  function compactSwipeActions(projectId: string) {
    const project = shelfById.get(projectId);
    if (!project) return [];
    const leave = (status: ProjectStatus) => () =>
      leaveShelf(project, () => onMoveToShelf(project, status));
    return shelf === 'deleted'
      ? [
          {
            key: 'restore',
            text: 'Restore',
            label: `Restore ${project.name}`,
            disabled: busy,
            run: leave('active')
          }
        ]
      : [
          shelf === 'active'
            ? {
                key: 'archive',
                text: 'Archive',
                label: `Archive ${project.name}`,
                run: leave('archived')
              }
            : {
                key: 'unarchive',
                text: 'Restore',
                label: `Move ${project.name} to projects`,
                run: leave('active')
              },
          {
            key: 'trash',
            text: 'Trash',
            label: `Move ${project.name} to trash`,
            tone: 'danger' as const,
            run: leave('deleted')
          }
        ];
  }

  function selectLayout(next: ShelfLayout) {
    setLayout(next);
    writeShelfLayout(next);
  }

  function renderProjectTile(project: ProjectSummary) {
    const organization = projectOrganization(project);
    const menuOpen = openMenu === project.projectId;
    const trashed = shelf === 'deleted';
    const daysLeft = organization.deletedAt
      ? daysUntilPurge(organization.deletedAt)
      : TRASH_RETENTION_DAYS;
    const localOnly =
      signedIn &&
      accountProjectListReached &&
      !cloudProjectIds.has(project.projectId) &&
      !encryptionHeldHere(project.projectId);
    const conflicted = conflictedProjectIds.has(project.projectId);
    const syncEntry = syncEntryById.get(project.projectId);
    const recoveryOf = recoveryCopyOf(project);
    // A recovery copy can have copies of its own (taken over again).
    const copies = recoveryCounts.get(project.projectId) ?? 0;
    // Stored in a format this build cannot open (end-to-end encrypted, ADR-024
    // Phase 4): shown locked, never loaded, and offered only shelf actions.
    const locked = projectNeedsUpdate(project);
    // An encrypted project this build opens (ADR-024 Phase 4); it is
    // duplicated in the browser like any other (slice 4-8).
    const encrypted = project.storageFormat === PROJECT_STORAGE_FORMAT_E2EE_V1;
    // Being encrypted in this tab (ADR-024 Phase 7): it opens read-only.
    const migrating = migratingProjectIds.has(project.projectId);
    const pinProblem = encryptedPinProblem(project.projectId);
    // In an account whose projects are encrypted, one that is not.
    // Shared with you, or yours shared with others (the Shared tab's test).
    const sharing = trashed ? undefined : project.sharing;
    const sharingTag = sharing ? sharingTagOf(sharing) : null;
    const plaintext =
      accountEncrypts &&
      !trashed &&
      cloudProjectIds.has(project.projectId) &&
      !encrypted &&
      !locked &&
      !migrating;

    const purge = trashed && (
      <small className="start-tile-purge">
        {daysLeft === 0
          ? 'Deleting shortly'
          : `Deletes in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
      </small>
    );
    // A search looks through the folders: its results say which one.
    const inFolder =
      search && shelf === 'active' && !openFolder
        ? folderByProject.get(project.projectId)
        : undefined;
    // Trash dates a project by when it was deleted, which is what its
    // "Deletes in" counts from.
    const shownDate = (trashed && organization.deletedAt) || project.updatedAt;

    const preview = (
      <>
        <span className="start-tile-thumb">
          {locked ? (
            <>
              <Lock className="start-tile-lock" aria-hidden="true" />
              <span className="start-tile-thumb-empty" aria-hidden="true">
                End-to-end encrypted
              </span>
            </>
          ) : (
            <PartThumbnail
              project={project}
              accountId={thumbnailAccountId}
              loadThumbnail={loadThumbnail}
              publishThumbnail={publishThumbnail}
            />
          )}
          {sharingTag && layout !== 'list' && (
            <span
              className={`start-tile-share-tag is-${sharingTag.kind}`}
              role="img"
              aria-label={sharingTag.label}
              title={sharingTag.detail}
            >
              <SharingIcon kind={sharingTag.kind} />
              <span className="start-tile-share-tag-text" aria-hidden="true">
                {sharingTag.short}
              </span>
            </span>
          )}
        </span>
        <span className="start-tile-body">
          {/* Clipped names differ only in their ends ("…-Profiles" and
              "…-Profiles copy"), so the whole name is a hover away. */}
          {renamingProject?.projectId === project.projectId ? (
            <span className="start-folder-rename-slot" />
          ) : (
            <TileName name={project.name} />
          )}
          <small className="start-tile-meta">
            {/* Quiet marks for the project's standing traits, ahead of the date
                they qualify: how it is stored, where it lives, what it is. */}
            <span className="start-tile-when">
              {/* A row's preview is too small to carry it. */}
              {sharingTag && layout === 'list' && (
                <span
                  className="start-tile-mark"
                  role="img"
                  aria-label={sharingTag.label}
                  title={sharingTag.detail}
                >
                  <SharingIcon kind={sharingTag.kind} />
                </span>
              )}
              {migrating && !encrypted ? (
                <span
                  className="start-tile-mark is-encrypting"
                  role="img"
                  aria-label="Encrypting"
                  title="Being end-to-end encrypted. It opens read-only until that finishes."
                >
                  <LoaderCircle size={11} className="spin" aria-hidden="true" />
                </span>
              ) : (
                // 14 Nov 2026: a lock on every encrypted card marked the
                // norm. A locked card says so over its preview and under
                // its name.
                plaintext && (
                  <span
                    className="start-tile-mark is-plaintext"
                    role="img"
                    aria-label={NOT_ENCRYPTED_LABEL}
                    title={`${NOT_ENCRYPTED_LABEL}. It is stored in your account as plaintext.`}
                  >
                    <LockOpen size={11} aria-hidden="true" />
                  </span>
                )
              )}
              {pinProblem && !migrating && !trashed && (
                <span
                  className="start-tile-mark"
                  role="img"
                  aria-label={
                    pinProblem === 'unresolved'
                      ? 'Encryption didn’t finish on this device'
                      : 'Kept encrypted on this device'
                  }
                  title={`${pinProblemText(pinProblem)} See Settings › Encryption.`}
                >
                  <TriangleAlert size={11} aria-hidden="true" />
                </span>
              )}
              {recoveryOf !== null && !trashed && (
                <span
                  className="start-tile-mark"
                  role="img"
                  aria-label="Recovery copy"
                  title={`Recovery copy of ${recoveryOf}`}
                >
                  <History size={11} aria-hidden="true" />
                </span>
              )}
              {localOnly && !trashed && !syncEntry && !conflicted && (
                <span
                  className="start-tile-mark"
                  role="img"
                  aria-label="On this device only"
                  title="On this device only — not saved to your account."
                >
                  <CloudOff size={11} aria-hidden="true" />
                </span>
              )}
              {inFolder && layout !== 'list' && (
                <span className="start-tile-in-folder" title={inFolder.name}>
                  in {inFolder.name}
                </span>
              )}
              <time
                hidden={Boolean(inFolder) && layout !== 'list'}
                dateTime={shownDate}
                title={`${trashed ? 'Deleted' : 'Last edited'} ${formatLastEditedExact(shownDate)} · ${
                  project.revisionCount
                } ${project.revisionCount === 1 ? 'save' : 'saves'}`}
              >
                {recoveryOf === null
                  ? formatLastEdited(shownDate)
                  : formatRecoveryDate(shownDate)}
              </time>
              {/* The time is what tells a part's recovery copies apart, so
                  the date clips before it does. */}
              {recoveryOf !== null && (
                <span className="start-tile-clock">
                  {`· ${formatTime(new Date(shownDate))}`}
                </span>
              )}
            </span>
            {/* The list has Size and Saves columns; a card leaves both out. */}
            {layout === 'list' &&
              renderSize(
                shownBytes(project),
                'Document size',
                locked
                  ? undefined
                  : 'Not measured yet. Shown after the next save.'
              )}
            {layout === 'list' && (
              <span className="start-tile-rev">
                {project.revisionCount}{' '}
                {project.revisionCount === 1 ? 'save' : 'saves'}
              </span>
            )}
          </small>
          {locked && (
            <small className="start-tile-update">
              {PROJECT_UPDATE_REQUIRED_LABEL}
            </small>
          )}
          {layout !== 'list' && purge}
        </span>
        {/* Anything that wants a look: a dot in the card's corner, a word in
            the list's Status column. */}
        <span className="start-tile-flags">
          {layout === 'list' && purge}
          {layout === 'list' && inFolder && (
            <span className="start-tile-in-folder" title={inFolder.name}>
              in {inFolder.name}
            </span>
          )}
          {syncEntry && !trashed ? (
            <span
              className={`start-tile-badge is-sync-${syncEntry.state}`}
              role="img"
              aria-label={
                syncEntry.state === 'pending'
                  ? 'Waiting to save to your account'
                  : syncEntry.state === 'syncing'
                    ? 'Saving to your account'
                    : syncEntry.state === 'synced'
                      ? 'Saved to your account'
                      : 'Could not be saved to your account'
              }
              title={
                syncEntry.state === 'failed'
                  ? (syncEntry.detail ?? 'Could not be saved to your account.')
                  : syncEntry.state === 'synced'
                    ? (syncEntry.detail ?? 'Saved to your account.')
                    : syncEntry.state === 'syncing'
                      ? 'Saving to your account…'
                      : 'Waiting to save to your account.'
              }
            >
              {syncEntry.state === 'pending' ? (
                <CloudUpload size={12} aria-hidden="true" />
              ) : syncEntry.state === 'syncing' ? (
                <LoaderCircle size={12} className="spin" aria-hidden="true" />
              ) : syncEntry.state === 'synced' ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <TriangleAlert size={12} aria-hidden="true" />
              )}
              {syncEntry.state === 'failed' && (
                <span className="start-tile-badge-text">Not saved</span>
              )}
            </span>
          ) : (
            conflicted &&
            !trashed && (
              <span
                className="start-tile-badge is-conflict"
                role="img"
                aria-label="Changed in two places"
                title="This project changed here and in your account. Open it to choose which to keep."
              >
                <TriangleAlert size={12} aria-hidden="true" />
                <span className="start-tile-badge-text">
                  Changed in two places
                </span>
              </span>
            )
          )}
        </span>
      </>
    );

    const dragging = reorder.draggingId === project.projectId;
    // As the shelf shows it: a drop into or out of Pinned counts before its
    // save lands, so the pin button never offers the opposite action.
    const pinnedNow = shownPinned(project);
    // What a screen reader hears for the card: its name, when it was last
    // edited, and whatever the corner marks say, in words.
    const tileName = [
      project.name,
      `edited ${formatLastEdited(project.updatedAt)}`,
      locked
        ? PROJECT_UPDATE_REQUIRED_LABEL
        : migrating && !encrypted
          ? 'being encrypted'
          : plaintext
            ? NOT_ENCRYPTED_LABEL.toLowerCase()
            : null,
      recoveryOf !== null && !trashed ? `recovery copy of ${recoveryOf}` : null,
      sharingTag ? sharingTag.spoken : null,
      localOnly && !trashed && !syncEntry && !conflicted
        ? 'on this device only'
        : null,
      syncEntry && !trashed
        ? {
            pending: 'waiting to save to your account',
            syncing: 'saving to your account',
            synced: 'saved to your account',
            failed: 'could not be saved to your account'
          }[syncEntry.state]
        : conflicted && !trashed
          ? 'changed in two places'
          : null,
      pinnedNow && shelf === 'active' ? 'pinned' : null,
      trashed
        ? daysLeft === 0
          ? 'deleting shortly'
          : `deletes in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`
        : null
    ]
      .filter(Boolean)
      .join(', ');
    const isSelected = selected.has(project.projectId);
    const mergeTarget =
      reorder.dropTarget?.target === `merge:${project.projectId}`
        ? reorder.dropTarget
        : null;
    // The make-a-folder hint rides on the dragged card (see MergeHint).
    const carriedMerge =
      dragging && reorder.dropTarget?.target.startsWith('merge:')
        ? reorder.dropTarget
        : null;
    // While anything is selected, a click picks rather than opens; ⌘/Ctrl
    // and Shift pick from the start.
    const picks = (event: {
      metaKey: boolean;
      ctrlKey: boolean;
      shiftKey: boolean;
    }) => selecting || event.metaKey || event.ctrlKey || event.shiftKey;
    return (
      <div
        key={project.projectId}
        ref={(element) => {
          if (element) {
            tileRefs.current.set(project.projectId, element);
          } else {
            tileRefs.current.delete(project.projectId);
          }
        }}
        data-tile-id={project.projectId}
        className={[
          'start-tile',
          'start-tile-project',
          pinnedNow ? 'is-pinned' : '',
          recoveryOf !== null ? 'is-recovery' : '',
          canReorder ? 'is-reorderable' : '',
          dragging ? 'is-dragging' : '',
          // Shrunk toward the pointer, so the folder or part it would go
          // into shows (and its name reads) around it.
          dragging && reorder.dropTarget?.armed ? 'is-over-target' : '',
          isSelected ? 'is-selected' : '',
          mergeTarget?.armed ? 'is-drop-target' : '',
          mergeTarget && !mergeTarget.armed ? 'is-drop-pending' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        onPointerDown={(event) => {
          heldPick.current = null;
          tilePressType.current = event.pointerType;
          // Only the press the drag takes says what it carries: a second
          // pointer (a finger beside a mouse's drag) changes nothing.
          if (
            renamingProject?.projectId !== project.projectId &&
            reorder.onPointerDown(project.projectId, event)
          )
            draggedAtPress.current = draggedProjectIds(project.projectId);
        }}
        onContextMenu={(event) => onTileContextMenu(project.projectId, event)}
        // The preview picture is an image, which the browser would otherwise
        // drag out on its own instead of moving the card.
        onDragStart={(event) => event.preventDefault()}
      >
        {trashed || locked ? (
          // A locked card opens nothing: loading it would only fetch a
          // refusal (or ciphertext) this build cannot read. It still takes
          // focus while the shelf can be reordered, so the keyboard can move
          // it like any other card.
          <div
            className="start-tile-open is-static"
            title={locked ? PROJECT_UPDATE_REQUIRED_LABEL : undefined}
            onClick={(event) => {
              if (picks(event))
                toggleSelected(project.projectId, event.shiftKey);
            }}
            // The tile's one Tab stop, here as on an openable card: its
            // select and menu are reached from it with the arrow keys.
            tabIndex={0}
            role="group"
            aria-label={tileName}
            aria-keyshortcuts={
              canReorder ? `${TILE_KEYS} ${REORDER_KEYS}` : TILE_KEYS
            }
            onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
              nudgeFromKey(project.projectId, event);
              walkTile(event, project.projectId);
            }}
          >
            {preview}
          </div>
        ) : (
          <button
            type="button"
            className="start-tile-open"
            data-tile-drag=""
            disabled={busy}
            onPointerEnter={onOpenIntent}
            onFocus={onOpenIntent}
            // Its name and standing, once: the preview's "No geometry" and
            // the marks ran together into "No geometryLidNov 13, 2026".
            aria-label={tileName}
            aria-keyshortcuts={
              canReorder ? `${TILE_KEYS} ${REORDER_KEYS}` : TILE_KEYS
            }
            onClick={(event) => {
              if (renamingProject?.projectId === project.projectId) return;
              if (picks(event)) {
                event.preventDefault();
                toggleSelected(project.projectId, event.shiftKey);
              } else {
                onOpen(project.projectId);
              }
            }}
            onKeyDown={(event) => {
              nudgeFromKey(project.projectId, event);
              walkTile(event, project.projectId);
            }}
          >
            {preview}
          </button>
        )}
        {/* A sibling of the open button, as a folder's name field is: a
            field inside the button would open the project on each key. */}
        {renderProjectRename(project)}

        {/* Picks the project for a bulk action. Shown on hover, and on every
            card once anything is picked. */}
        <button
          type="button"
          role="checkbox"
          className="start-tile-select"
          aria-checked={isSelected}
          aria-label={`Select ${project.name}`}
          tabIndex={-1}
          onKeyDown={walkTile}
          title={isSelected ? 'Deselect' : 'Select (Shift picks a range)'}
          onClick={(event) => toggleSelected(project.projectId, event.shiftKey)}
        >
          {isSelected && <Check size={12} aria-hidden="true" />}
        </button>

        {carriedMerge && <MergeHint armed={carriedMerge.armed} />}

        <div className="start-tile-actions">
          {shelf === 'active' && (
            <button
              type="button"
              className="start-tile-action start-tile-pin"
              aria-pressed={pinnedNow}
              aria-label={
                pinnedNow ? `Unpin ${project.name}` : `Pin ${project.name}`
              }
              title={pinnedNow ? 'Unpin' : 'Pin to the front'}
              disabled={busy}
              tabIndex={-1}
              onKeyDown={walkTile}
              onClick={() => onTogglePin(project)}
            >
              {/* Filled when pinned: the marker stays on a pinned tile, and a
                  slashed pin there read as "not pinned". */}
              <Pin
                size={12}
                fill={pinnedNow ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>
          )}

          <button
            type="button"
            className="start-tile-action start-tile-menu-button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`Actions for ${project.name}`}
            disabled={busy}
            tabIndex={-1}
            onClick={(event) => onTileMenuButton(project.projectId, event)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
                walkTile(event);
                return;
              }
              event.preventDefault();
              const end = event.key === 'ArrowUp' ? 'last' : 'first';
              if (menuOpen) {
                focusTileMenuItem(tileRefs.current.get(project.projectId), end);
              } else {
                openTileMenu(project.projectId, { end });
              }
            }}
          >
            <MoreHorizontal size={compact ? 18 : 12} aria-hidden="true" />
          </button>
        </div>

        {menuOpen && !compact && (
          <LibraryTileMenu
            // Remounted for the move page, so it is placed for its own size.
            key={menuPage}
            label={
              menuPage === 'move'
                ? 'Move to folder'
                : `Actions for ${project.name}`
            }
            items={
              menuPage === 'move'
                ? moveMenuItems([project.projectId])
                : projectMenuItems(project)
            }
            point={menuPoint}
            onPlaced={() => focusOpenMenu(project.projectId)}
            onClose={() => closeMenu(project.projectId)}
          />
        )}

        {copies > 0 && !trashed && (
          // Searching by the original's name brings its copies up beside it.
          <button
            type="button"
            className="start-tile-copies"
            title={`Show its ${copies} recovery ${copies === 1 ? 'copy' : 'copies'}`}
            aria-label={`Show ${project.name} with its ${copies} recovery ${
              copies === 1 ? 'copy' : 'copies'
            }`}
            onClick={() => {
              setFilter('all');
              setQuery(project.name);
            }}
          >
            <Copy size={12} aria-hidden="true" />
            {copies}
            <span className="start-tile-copies-label">
              {' '}
              recovery {copies === 1 ? 'copy' : 'copies'}
            </span>
          </button>
        )}

        {trashed && (
          // Restore takes the row and Delete forever is an icon beside it,
          // like New project and Import: two labelled buttons overflowed a
          // narrow card. The names say which project, and match the menu's
          // "Delete forever".
          <div className="start-tile-footer">
            <button
              type="button"
              aria-label={`Restore ${project.name}`}
              disabled={busy}
              onClick={() =>
                leaveShelf(project, () => onMoveToShelf(project, 'active'))
              }
            >
              <RotateCcw size={13} aria-hidden="true" />
              Restore
            </button>
            <button
              type="button"
              className="start-tile-delete is-destructive"
              aria-label={`Delete ${project.name} forever`}
              title="Delete forever"
              disabled={busy}
              onClick={() =>
                leaveShelf(project, () => onDeleteForever(project))
              }
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    );
  }

  const layoutCounts =
    loading && previousLayout ? previousLayout : filterCounts;
  const shownFilters = SHELF_FILTERS.filter(
    (entry) =>
      // A phone's Shared is a shelf segment of its own; a tab for it under
      // the segments said the same thing twice.
      !(compact && entry.id === 'shared') &&
      (entry.id === 'all' ||
        entry.id === activeFilter ||
        ((layoutCounts[entry.id] ?? 0) > 0 &&
          (entry.id !== 'pinned' || pinnedFilterShown)))
  );
  // 14 Nov 2026: a folder with nothing pinned showed one "All 2" tab beside
  // its name, a control with nothing to choose; the note says the count
  // instead. The shelf itself keeps its tabs, which hold the toolbar's line.
  // A phone drops the lone "All" everywhere (4 Dec 2026 review): the
  // shelf's segment already carries the count, and the tab took a row.
  const showFilters =
    filterable &&
    ((loading && !expectEmpty) || shelfProjects.length > 0) &&
    ((!openFolder && !compact) || shownFilters.length > 1);
  // Pinned projects and folders head the shelf as their own group when the
  // whole shelf is on screen. Partitioned by the flag, not sliced by count: a
  // project created this session is prepended to the listing ahead of pinned
  // ones. While a drag is under way, the tiles take the order it would drop
  // into. Folders lead each group.
  const dragPositions =
    canReorder && reorder.order
      ? new Map(reorder.order.map((id, index) => [id, index]))
      : null;
  const items: ShelfItem[] = [
    ...shownFolders.map((folder) => ({ key: folderKey(folder.id), folder })),
    ...looseProjects.map((project) => ({ key: project.projectId, project }))
  ];
  const orderedItems = dragPositions
    ? [...items].sort(
        (a, b) =>
          (dragPositions.get(a.key) ?? 0) - (dragPositions.get(b.key) ?? 0)
      )
    : items;
  const itemPinned = (item: ShelfItem) =>
    item.folder ? shownFolderPinned(item.folder) : shownPinned(item.project!);
  // Grouped by the stored flags, so a drag that empties a group keeps its
  // grid on screen to drop back into.
  const storedPinned =
    looseProjects.filter((project) => projectOrganization(project).pinned)
      .length + shownFolders.filter((folder) => folder.pinned).length;
  const shelfGroups: Array<{
    label: string | null;
    group?: 'pinned' | 'parts';
    items: ShelfItem[];
  }> =
    shelf === 'active' &&
    !openFolder &&
    activeFilter === 'all' &&
    !search &&
    storedPinned > 0 &&
    // With everything pinned the Projects group stays, empty, while the shelf
    // can be reordered: it is where a card is dragged to unpin it.
    (storedPinned < items.length || canReorder)
      ? [
          {
            label: 'Pinned',
            group: 'pinned',
            items: orderedItems.filter(itemPinned)
          },
          {
            // Not "Projects": the shelf's heading already says that, so the
            // page read Projects, Pinned, Projects.
            label: 'Others',
            group: 'parts',
            items: orderedItems.filter((item) => !itemPinned(item))
          }
        ]
      : [{ label: null, items: orderedItems }];
  // A filter or search that hides every picked project ends selection mode
  // rather than leaving a bar that acts on nothing.
  const selecting = selectedOnScreen().length > 0;
  // ...and drops the picks it hid, however they left (a filter, a search, a
  // rename out of it): kept, they came back checked when the view widened,
  // and bulk actions took projects the narrowed bar never counted (#2147).
  // Loading too: local cards can be picked before the account answers.
  const shownKey = visibleProjectIds().sort().join('\n');
  useEffect(() => {
    const shown = new Set(shownKey.split('\n'));
    if (!shown.has(selectionAnchor.current ?? '')) {
      selectionAnchor.current = null;
    }
    setSelected((current) =>
      [...current].every((id) => shown.has(id))
        ? current
        : new Set([...current].filter((id) => shown.has(id)))
    );
  }, [shownKey]);
  const shownProjectCount = shelfGroups.reduce(
    (count, group) => count + group.items.filter((item) => item.project).length,
    0
  );

  const searchCount =
    search && !loading && shelfProjects.length > 0 ? (
      <>
        {matchingProjects.length} of {filteredProjects.length}
        <span className="visually-hidden"> match</span>
      </>
    ) : null;

  const { all, pinned, shared, attention, local } = filterCounts;
  const libraryEmpty = userProjects.length === 0;
  const activeCount = shelves.active.length;
  const footerPositions = shelfGroups
    .flatMap((group) => group.items)
    .flatMap((item, index) =>
      item.project && recoveryCounts.has(item.project.projectId) ? [index] : []
    )
    .join(',');
  // How many tiles the shelf holds before a filter or a search: the cards keep
  // their size while a query narrows them, and across a reload that restores
  // one, whose placeholders only know the narrowed list.
  const restingTileCount =
    openFolder || shelf !== 'active'
      ? baseProjects.length
      : folders.length +
        shelfProjects.filter(
          (project) => !folderByProject.has(project.projectId)
        ).length;
  const groupLayout = JSON.stringify(
    shelfGroups.map((group) => ({
      label: group.label,
      count: group.items.length
    }))
  );
  useEffect(() => {
    if (loading) return;
    saveLibraryEmpty(libraryEmpty, activeCount === 0);
    saveLibraryLayout({
      all,
      pinned,
      shared,
      attention,
      local,
      footers: footerPositions ? footerPositions.split(',').map(Number) : [],
      groups: JSON.parse(groupLayout) as LibraryLayout['groups'],
      tiles: restingTileCount
    });
  }, [
    loading,
    libraryEmpty,
    filterable,
    activeFilter,
    search,
    sort,
    all,
    pinned,
    shared,
    attention,
    local,
    footerPositions,
    groupLayout,
    restingTileCount,
    activeCount
  ]);

  // Matches the loaded shelf: an all-pinned shelf keeps its pinned cards
  // apart under their label, and its empty Projects group shows only
  // mid-drag.
  const loadingGroups = previousLayout?.groups
    ? previousLayout.groups
        .map((group, index, groups) => ({
          ...group,
          offset: groups
            .slice(0, index)
            .reduce((sum, entry) => sum + entry.count, 0)
        }))
        .filter((group) => group.count > 0)
    : previousLayout && previousLayout.pinned > 0
      ? [
          { label: 'Pinned', count: previousLayout.pinned, offset: 0 },
          {
            label: 'Others',
            count: previousLayout.all - previousLayout.pinned,
            offset: previousLayout.pinned
          }
        ].filter((group) => group.count > 0)
      : [
          {
            label: null,
            count: previousLayout?.all ?? LOADING_PROJECT_TILES,
            offset: 0
          }
        ];

  // Caps how wide the grid grows (start-screen.css). A search also lists what
  // is inside folders, so it can show more than the shelf holds at rest.
  const shelfTileCount = Math.max(
    restingTileCount,
    items.length,
    loading
      ? Math.max(
          previousLayout?.tiles ?? 0,
          loadingGroups.reduce((sum, group) => sum + group.count, 0)
        )
      : 0
  );

  const shelfLabel =
    SHELVES.find((entry) => entry.status === shelf) ?? SHELVES[0]!;

  function createPart() {
    if (canCreate) {
      try {
        sessionStorage.removeItem(LIBRARY_DRAFT_KEY);
      } catch {
        /* optional */
      }
      if (!compact) onCreate(trimmedName, units);
      else if (nameSuggested.current && trimmedName && !nameTooLong)
        onCreate(trimmedName, defaultUnits);
      else
        onCreate(
          generateCutePartName(
            undefined,
            projects.map((project) => project.name)
          ),
          defaultUnits
        );
    }
  }

  // The account's view of the shelf, for the column's status card. Deleted
  // projects are left out on both sides: they are on their way out, not work to
  // account for.
  const accountableProjects = userProjects.filter(
    (project) => projectOrganization(project).status !== 'deleted'
  );
  const savedToAccountCount =
    accountableProjects.length - localOnlyProjects.length;

  // With nothing saved yet the demos are the most useful thing on the page,
  // so they take the stage as full cards instead of a list in the column.
  const fresh = userProjects.length === 0 && (!loading || expectEmpty);
  const showExamples = fresh || !examplesCollapsed;
  // An empty Projects shelf is not an empty library when every project was
  // archived or trashed: the shelf says where they went instead of
  // "nothing saved yet". Null when the library really is empty.
  const partsElsewhere =
    userProjects.length === 0
      ? null
      : shelves.archived.length > 0 && shelves.deleted.length > 0
        ? 'Archive or Trash'
        : shelves.archived.length > 0
          ? 'Archive'
          : 'Trash';
  // The empty Projects shelf of a library with nothing in it: the shelf
  // itself offers "Create a project", the page's primary action
  // for as long as it is showing.
  // The compact library's Shared segment, always on screen there: its empty
  // shelf is about sharing, not a second copy of Projects' first-run prompt
  // (the phone review). The regular library hides its filter tabs on an
  // empty shelf, so a Shared filter left from the compact layout is not
  // shown there and changes nothing.
  const sharedSegment =
    compact && shelf === 'active' && activeFilter === 'shared';
  const firstProjectPrompt =
    !loading &&
    shelf === 'active' &&
    !sharedSegment &&
    shelfProjects.length === 0 &&
    partsElsewhere === null;

  // Shared is a place of its own in the compact library: empty, it says the
  // same whether or not Projects beside it holds any.
  const shelfEmpty =
    shelfProjects.length === 0 ||
    (sharedSegment && !search && filteredProjects.length === 0);

  // In one column the form above already creates a project.
  const promptCreates = firstProjectPrompt && (compact || !narrow);
  // New project is the page's primary while the Projects shelf holds none,
  // whatever Archive and Trash hold, and steps down for an empty shelf's own
  // "Create a project". With projects to open it is a secondary: a filter or
  // a search that finds none, or another shelf, changes nothing. Until the
  // list has answered, what it last held decides, so the weight does not
  // change as it lands.
  const shelfPending = loading && activeCount === 0;
  const newProjectLeads = shelfPending
    ? wasEmpty
      ? shelf !== 'active' || sharedSegment || (narrow && !compact)
      : shelfWasEmpty
    : activeCount === 0 && !promptCreates;
  // The examples are a way to start: beside a wide shelf they stay put, but
  // under another shelf in one column they read as part of it.
  const examplesHere =
    !(compact || narrow) || (shelf === 'active' && !sharedSegment);

  const cloud = describeCloud();

  // The footer's storage meter, and the details it opens. Asked again when
  // what the account holds changes — not during a save run, only once it ends.
  const [storageOpen, setStorageOpen] = useState(false);
  const storageButtonRef = useRef<HTMLButtonElement>(null);
  // On a phone the details fold back into the readout instead of vanishing
  // in a frame: kept mounted for the collapse (--dur-base).
  const storageFold = useDelayedUnmount(
    compact && storageOpen ? true : null,
    STORAGE_FOLD_MS
  );
  const storagePanelId = useId();
  const storage = useAccountStorageUsage(
    signedIn ? loadStorageUsage : undefined,
    thumbnailAccountId ?? folderAccountId,
    syncTotals?.active
      ? null
      : `${savedToAccountCount}:${shelves.archived.length}:${shelves.deleted.length}`
  );
  const deviceStorage = useDeviceStorageEstimate(storageOpen);
  const storageUsed = storage.usage ? storedBytes(storage.usage) : 0;
  const storageLimit = storageLimitOf(storage.usage);
  const storageMeter =
    storage.usage && storageLimit && !cloud.progress
      ? {
          segments: storageSegments(storage.usage),
          level: storageLevel(storageUsed, storageLimit),
          figure: storageFigure(storageUsed, storageLimit)
        }
      : null;
  const refreshStorage = storage.refresh;
  useEffect(() => {
    if (storageOpen) refreshStorage();
  }, [storageOpen, refreshStorage]);
  // A run's outcome is in the sentence, and the startup mode texts restate
  // what the sentence already says; anything else is news worth a line.
  const statusLine =
    !loading &&
    !syncRun &&
    status &&
    status !== carriedStatus &&
    !isLibraryModeStatus(status)
      ? status
      : '';

  // The library has no status bar, so its news goes to the toasts. A text
  // that only says work is under way waits, and gives way to its outcome.
  const onStatusNewsRef = useRef(onStatusNews);
  onStatusNewsRef.current = onStatusNews;
  useEffect(() => {
    if (!statusLine) return;
    const timer = window.setTimeout(
      () => onStatusNewsRef.current?.(statusLine),
      /(…|\.\.\.)$/.test(statusLine) ? PROGRESS_NEWS_MS : 0
    );
    return () => window.clearTimeout(timer);
  }, [statusLine, statusAt]);

  function describeCloud(): CloudSentence {
    if (syncTotals) {
      const progress = {
        saved: syncTotals.synced / syncTotals.total,
        failed: syncTotals.failed / syncTotals.total
      };
      if (syncTotals.active) {
        return {
          tone: 'busy',
          Icon: LoaderCircle,
          spin: true,
          text: `Saving ${syncTotals.settled + 1} of ${syncTotals.total}…`,
          progress
        };
      }
      if (syncTotals.failed > 0) {
        return {
          tone: 'failed',
          Icon: CloudAlert,
          text: `${syncTotals.failed} not saved`,
          title: `Saved ${syncTotals.synced} of ${syncTotals.total}. ${syncTotals.failed} could not be saved.`,
          progress,
          ...(failedSummaries.length > 0 && {
            action: {
              text: 'Retry',
              label:
                failedSummaries.length === 1
                  ? 'Retry it'
                  : `Retry all ${failedSummaries.length}`,
              needsIdle: true,
              run: () => onSaveAllToAccount(failedSummaries)
            }
          })
        };
      }
      return {
        tone: 'saved',
        Icon: CloudCheck,
        text:
          syncTotals.total === 1 ? 'Saved' : `All ${syncTotals.total} saved`,
        title:
          syncTotals.total === 1
            ? 'Saved to your account.'
            : `All ${syncTotals.total} saved to your account.`
      };
    }
    if (loading) {
      return { tone: 'idle', Icon: Cloud, text: 'Checking account…' };
    }
    if (!signedIn && cloudUnavailable) {
      return {
        tone: 'warning',
        Icon: CloudAlert,
        text: 'Cloud unavailable',
        title:
          'Sign-in could not be reached. Projects keep saving on this device.',
        ...(onRetryCloud
          ? {
              action: {
                text: 'Retry',
                label: 'Retry the cloud connection',
                run: onRetryCloud
              }
            }
          : {})
      };
    }
    if (!signedIn) {
      return {
        tone: 'idle',
        Icon: CloudOff,
        text: 'On this device only',
        ...(signInAvailable
          ? {
              title:
                'Projects stay on this device. Sign in to keep them across devices.',
              action: {
                text: 'Sign in',
                label: 'Sign in',
                run: onSignIn ?? onOpenSettings
              }
            }
          : { title: 'Projects stay on this device.' })
      };
    }
    if (!accountProjectListReached && accountListingPending) {
      return { tone: 'idle', Icon: Cloud, text: 'Checking account…' };
    }
    if (!accountProjectListReached) {
      return {
        tone: 'warning',
        Icon: CloudAlert,
        text: 'Account unavailable',
        title:
          'Can’t reach your account right now. Projects still save on this device.',
        ...(onRetryAccountListing
          ? {
              action: {
                text: 'Retry',
                label: 'Retry reaching the account',
                run: onRetryAccountListing
              }
            }
          : {})
      };
    }
    if (localOnlyProjects.length > 0) {
      const count = localOnlyProjects.length;
      return {
        tone: 'warning',
        Icon: CloudAlert,
        text: `${count} on this device only`,
        title: `${savedToAccountCount} of ${accountableProjects.length} projects are in your account; ${count === 1 ? 'one is' : `${count} are`} on this device only.`,
        progress: {
          saved: savedToAccountCount / accountableProjects.length,
          failed: 0
        },
        action: {
          text: 'Save',
          label:
            count === 1
              ? 'Save it to my account'
              : 'Save them all to my account',
          needsIdle: true,
          run: () => onSaveAllToAccount(localOnlyProjects)
        }
      };
    }
    const saved = accountableProjects.length;
    // Archived projects are saved too, but the Projects count leaves them
    // out: a number here that differs from it read as missing projects.
    const archived = shelves.archived.length;
    return {
      tone: 'saved',
      Icon: CloudCheck,
      text:
        saved === 0
          ? 'Signed in'
          : archived > 0
            ? 'All saved'
            : saved === 1
              ? '1 saved'
              : `All ${saved} saved`,
      ...(saved > 0 && {
        title:
          saved === 1
            ? '1 project saved to your account.'
            : archived > 0
              ? `All ${saved} projects saved to your account, including ${archived} archived.`
              : `All ${saved} projects saved to your account.`
      })
    };
  }

  return (
    <div
      ref={screenRef}
      className={[
        'start-screen',
        fresh ? 'is-fresh' : '',
        // The floating selection bar needs room under the last row.
        selecting ? 'is-selecting' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      data-shell={compact ? 'compact' : undefined}
    >
      {compact && (
        <Suspense
          fallback={<div className="compact-library-head is-pending" />}
        >
          <CompactLibrary
            rootRef={screenRef}
            onCreate={createPart}
            canCreate={canCreate}
            createLeads={newProjectLeads}
            sort={sort}
            sortable={layoutCounts.all > 1}
            onSort={setSort}
            {...(onImportProject && { onImport: onImportProject })}
            {...(onImportFiles && {
              onImportFiles: (files: File[]) => onImportFiles(files, units)
            })}
            importDisabled={busy}
            shelf={
              shelf === 'active' && activeFilter === 'shared' ? 'shared' : shelf
            }
            counts={
              loading
                ? null
                : {
                    active: shelfCount('active'),
                    archived: shelfCount('archived'),
                    deleted: shelfCount('deleted'),
                    shared: shelves.active.filter(filterMatches.shared).length
                  }
            }
            onShelf={(next) => {
              selectShelf(next === 'shared' ? 'active' : next);
              // Shared is the Projects shelf's filter: any other segment
              // leaves it, so Projects comes back showing everything.
              if (next === 'shared') setFilter('shared');
              else if (filter === 'shared') setFilter('all');
            }}
            query={query}
            onQuery={setQuery}
            searchCount={searchCount}
            {...(shelf === 'active' &&
              !openFolder &&
              !loading &&
              shelfProjects.length > 0 && {
                onNewFolder: newEmptyFolder
              })}
            layout={layout}
            onLayout={selectLayout}
            onOpenSettings={onOpenSettings}
            swipeActions={compactSwipeActions}
            actionSheet={compactActionSheet()}
            dropShelves={canReorder}
            dropTarget={reorder.dropTarget?.target}
            onHold={(projectId) => {
              heldPick.current = projectId;
              selectionAnchor.current = projectId;
              toggleSelected(projectId);
            }}
          />
        </Suspense>
      )}
      {/* The column is the page's frame: the product at its head, on the
          pixels the workspace's logo takes, and where the projects are kept at
          its foot. No bar across the top: the library and Settings are
          pages, not a workspace, and the column says so. */}
      <header className="start-brand">
        <h1 className="brand">
          <BrandMark compact />
          OpenZCAD <ChannelTag />
        </h1>
      </header>

      {/* A phone names nothing up front: the head's New project takes the
          suggested name and the default units, both changed later in the
          project sheet (the 4 Dec 2026 start page review). */}
      {!compact && (
        <section className="start-launch" aria-label="New project">
          <form
            className="start-launch-form"
            onSubmit={(event) => {
              event.preventDefault();
              createPart();
            }}
            onKeyDown={(event) => {
              // The Enter that commits an IME composition (CJK input) is not
              // a request to create the project from a half-typed name. Safari
              // reports that keystroke with isComposing already false.
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                return;
              }
              // Enter creates from any field, including the units select.
              if (
                event.key === 'Enter' &&
                !(event.target instanceof HTMLButtonElement)
              ) {
                event.preventDefault();
                createPart();
              }
            }}
          >
            {/* The two ways to start: a new project, or a backup brought in.
              New project is the form's one submit, so the card needs no
              separate Create button under its fields. */}
            <div className="start-launch-head">
              <button
                type="submit"
                className={`${newProjectLeads ? 'primary' : 'secondary'} start-launch-create`}
                disabled={!canCreate}
              >
                <Plus size={14} aria-hidden="true" />
                New project
              </button>
              {onImportProject && (
                <ProjectImportButton
                  onImport={onImportProject}
                  {...(onImportFiles && {
                    onImportFiles: (files: File[]) =>
                      onImportFiles(files, units)
                  })}
                  disabled={busy}
                  className="start-launch-import"
                  shortLabel="Import"
                  title={
                    onImportFiles
                      ? 'Import an .openzcad project backup, or CAD files as a new project'
                      : 'Import an .openzcad project backup'
                  }
                />
              )}
            </div>
            {/* No visible Name and Units captions: the fields sit under New
              project, and "mm" names its own field. The captions read as
              form chrome over a one-click action. Name and units share one
              box, the units as its suffix: two boxes side by side read as
              two separate questions. */}
            <div className="start-launch-field">
              <label className="start-field start-field-name">
                <input
                  ref={nameInputRef}
                  value={name}
                  aria-label="Project name"
                  placeholder="Project name"
                  aria-invalid={nameTooLong || undefined}
                  aria-describedby={
                    nameTooLong ? 'project-name-error' : undefined
                  }
                  onFocus={(event) => {
                    if (!nameSuggested.current) return;
                    event.currentTarget.select();
                    keepSuggestionSelected.current = true;
                  }}
                  // The click that focused the field would otherwise collapse
                  // the selection to a caret where it landed.
                  onMouseUp={(event) => {
                    if (keepSuggestionSelected.current) event.preventDefault();
                    keepSuggestionSelected.current = false;
                  }}
                  onBlur={() => {
                    keepSuggestionSelected.current = false;
                  }}
                  onChange={(event) => {
                    nameSuggested.current = false;
                    keepSuggestionSelected.current = false;
                    setName(event.target.value);
                  }}
                />
              </label>
              <label className="start-field start-field-units">
                <select
                  value={units}
                  aria-label="Units"
                  onChange={(event) => {
                    unitsEdited.current = true;
                    setUnits(event.target.value as UnitSystem);
                  }}
                >
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">m</option>
                  <option value="inch">in</option>
                </select>
              </label>
            </div>
            {nameTooLong ? (
              <small
                id="project-name-error"
                className="field-error start-launch-error"
                role="alert"
              >
                Project name must be at most {MAX_PROJECT_NAME_LENGTH}{' '}
                characters.
              </small>
            ) : nameTaken ? (
              <small className="start-launch-hint is-taken" role="status">
                You already have a project called “{nameTaken}”. The new one is
                kept separately.
              </small>
            ) : (
              <small className="start-launch-hint">
                Name and units can be changed later.
              </small>
            )}
          </form>
        </section>
      )}

      <nav className="start-library" aria-label="Library">
        <span className="start-eyebrow">Library</span>
        <div className="start-shelf-tabs" role="tablist">
          {SHELVES.map((entry, index) => (
            <button
              key={entry.status}
              id={`start-shelf-tab-${entry.status}`}
              type="button"
              role="tab"
              aria-selected={shelf === entry.status}
              aria-controls="start-shelf-panel"
              // One tab stop for the strip; the arrow keys move along it.
              tabIndex={shelf === entry.status ? 0 : -1}
              // Archive and Trash take projects dragged off the Projects shelf.
              data-drop-shelf={
                canReorder && entry.status !== 'active'
                  ? entry.status
                  : undefined
              }
              className={
                [
                  // An open folder is the place shown, so its row wears the
                  // highlight; the shelf holding it steps back (is-parent),
                  // lit again only where the folder list is not shown.
                  shelf === entry.status
                    ? openFolder
                      ? 'is-parent'
                      : 'is-active'
                    : '',
                  reorder.dropTarget?.target === `shelf:${entry.status}`
                    ? 'is-drop-target'
                    : '',
                  draggingPart && entry.status !== 'active'
                    ? 'is-drop-ready'
                    : ''
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              onClick={() => selectShelf(entry.status)}
              onKeyDown={(event) => {
                const step =
                  event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                    ? -1
                    : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                      ? 1
                      : 0;
                const target =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? SHELVES.length - 1
                      : step !== 0
                        ? (index + step + SHELVES.length) % SHELVES.length
                        : -1;
                const next = SHELVES[target];
                if (!next) {
                  return;
                }
                event.preventDefault();
                selectShelf(next.status);
                event.currentTarget.parentElement
                  ?.querySelectorAll<HTMLElement>('[role="tab"]')
                  [target]?.focus();
              }}
            >
              <entry.Icon size={15} aria-hidden="true" />
              {entry.label}
              <span
                className={
                  !loading && shelfCount(entry.status) === 0
                    ? 'start-shelf-count is-zero'
                    : 'start-shelf-count'
                }
              >
                {loading ? '…' : shelfCount(entry.status)}
              </span>
            </button>
          ))}
        </div>
        {!loading && userProjects.length > 0 && (
          <div className="start-folders">
            <div className="start-folders-head">
              <span className="start-eyebrow">Folders</span>
              <button
                type="button"
                className="start-folders-new"
                aria-label="New folder"
                title="New folder"
                disabled={busy}
                onClick={newEmptyFolder}
              >
                <FolderPlus size={13} aria-hidden="true" />
              </button>
            </div>
            {folders.length === 0 ? (
              <p className="start-folders-hint">
                Drag one project onto another to group them.
              </p>
            ) : (
              <ul
                className={
                  sidebarReorder.draggingId
                    ? 'start-folders-list is-reordering'
                    : 'start-folders-list'
                }
              >
                {sidebarFolders.map((folder) => {
                  const open = openFolder?.id === folder.id;
                  const key = `${SIDEBAR_FOLDER_PREFIX}${folder.id}`;
                  return (
                    <li
                      key={folder.id}
                      ref={(element) => {
                        if (element)
                          sidebarFolderRefs.current.set(key, element);
                        else sidebarFolderRefs.current.delete(key);
                      }}
                      data-tile-id={key}
                      className={
                        sidebarReorder.draggingId === key
                          ? 'start-folder-row is-dragging'
                          : 'start-folder-row'
                      }
                      onPointerDown={(event) =>
                        sidebarReorder.onPointerDown(key, event)
                      }
                      onDragStart={(event) => event.preventDefault()}
                    >
                      <button
                        type="button"
                        className={
                          open
                            ? 'start-folder-link is-active'
                            : 'start-folder-link'
                        }
                        aria-current={open ? 'page' : undefined}
                        aria-keyshortcuts={
                          canReorderSidebarFolders
                            ? SIDEBAR_REORDER_KEYS
                            : undefined
                        }
                        data-drop-folder={folder.id}
                        data-tile-drag=""
                        title={folder.name}
                        onClick={() => showFolder(folder.id)}
                        onKeyDown={(event) =>
                          nudgeSidebarFolder(folder.id, event)
                        }
                      >
                        {open ? (
                          <FolderOpen size={14} aria-hidden="true" />
                        ) : (
                          <Folder size={14} aria-hidden="true" />
                        )}
                        <span className="start-folder-link-name">
                          {folder.name}
                        </span>
                        {folder.pinned && (
                          <Pin
                            size={10}
                            fill="currentColor"
                            className="start-folder-link-pin"
                            aria-label="Pinned"
                          />
                        )}
                        <span className="start-shelf-count">
                          {
                            folder.projectIds.filter((projectId) =>
                              activeProjectIds.has(projectId)
                            ).length
                          }
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </nav>

      <main className="start-stage">
        <section
          id="start-shelf-panel"
          className="start-section"
          role="tabpanel"
          aria-labelledby={`start-shelf-tab-${shelf}`}
          aria-busy={loading}
        >
          <div
            className={`start-toolbar ${openFolder || (showFilters && shownFilters.length > 1) ? 'is-crowded' : ''}`}
          >
            <div className="start-toolbar-title">
              {openFolder && (
                // The way back out, and a drop target that takes projects out
                // of the folder.
                <>
                  <button
                    type="button"
                    className="start-crumb"
                    data-drop-root=""
                    onClick={() => showFolder(null)}
                  >
                    Projects
                  </button>
                  <ChevronRight
                    size={14}
                    className="start-crumb-separator"
                    aria-hidden="true"
                  />
                </>
              )}
              {/* Focusable from script only: it catches focus when the last
                  project leaves the shelf (see `departure`). */}
              <h2
                id="start-parts-title"
                ref={partsTitleRef}
                tabIndex={-1}
                className={openFolder ? 'start-folder-title' : undefined}
                title={openFolder?.name}
              >
                {openFolder ? openFolder.name : shelfLabel.label}
              </h2>
              {/* The filters carry the count once they show; the note keeps
                  the empty, loading and search states. On a phone the
                  shelf's segment carries the count and the empty shelf says
                  it is empty, so the note speaks only while loading or in a
                  folder. What a search found is counted in its field: here
                  the count pushed the tabs along as it was typed. */}
              {!showFilters &&
                (!compact || (loading && !expectEmpty) || openFolder) && (
                  <span className="start-section-note">
                    {loading
                      ? 'Loading projects…'
                      : openFolder && baseProjects.length === 0
                        ? 'empty'
                        : shelfProjects.length === 0
                          ? shelf === 'active' && partsElsewhere
                            ? 'none on this shelf'
                            : shelfLabel.empty
                          : `${baseProjects.length} ${
                              baseProjects.length === 1 ? 'project' : 'projects'
                            }`}
                  </span>
                )}
            </div>

            {showFilters && (
              <div
                className="start-filters"
                role="group"
                aria-label="Show projects"
              >
                {shownFilters.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    disabled={loading}
                    aria-pressed={activeFilter === entry.id}
                    title={
                      entry.id === 'pinned' && !loading && pinnedViaFolder > 0
                        ? `${filterCounts.pinned} ${filterCounts.pinned === 1 ? 'project' : 'projects'}, ${pinnedViaFolder} of them in pinned folders`
                        : entry.id === 'shared' && !loading
                          ? sharedFilterTitle(baseProjects)
                          : undefined
                    }
                    className={[
                      'start-filter',
                      activeFilter === entry.id ? 'is-active' : '',
                      entry.id === 'attention' ? 'is-attention' : '',
                      // Recovery copies alone are a standing state, not news:
                      // the count turns amber only for a conflict or failure.
                      entry.id === 'attention' &&
                      !loading &&
                      baseProjects.some(needsDecision)
                        ? 'is-urgent'
                        : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => {
                      setFilter(entry.id);
                      setOpenMenu(null);
                    }}
                  >
                    {entry.label}
                    <span className="start-filter-count">
                      {loading ? '…' : filterCounts[entry.id]}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* A phone's search, order and layout are the head's and its
                ⋯ sheet's (CompactLibrary). */}
            {!compact &&
              ((loading && !expectEmpty) || userProjects.length > 0) && (
                <div className="start-toolbar-tools">
                  {/* Before the search, so it comes and goes at the line's
                      open end: with one project there is nothing to sort.
                      After it, the search jumped 128px between Projects and
                      Archive, or stood off the layout by an empty slot. */}
                  {(layoutCounts.all > 1 || (loading && !previousLayout)) && (
                    <label className="start-sort">
                      <span className="visually-hidden">Sort projects</span>
                      <select
                        value={sort}
                        disabled={loading}
                        onChange={(event) =>
                          setSort(event.target.value as ShelfSort)
                        }
                      >
                        <option value="custom">Custom order</option>
                        <option value="edited">Last edited</option>
                        <option value="name">Name</option>
                        <option value="size">Size</option>
                      </select>
                    </label>
                  )}
                  <div className="start-search">
                    <Search size={13} aria-hidden="true" />
                    <input
                      value={query}
                      type="text"
                      aria-label="Search projects"
                      // Short enough for a phone's half-width field, which
                      // cut "Search projects…" to "Search proje"; the label
                      // still says what it searches.
                      placeholder="Search…"
                      title="Search projects (/)"
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && query) {
                          // Escape belongs to the field while it has a query;
                          // swallowing it stops the app's Escape ladder from also
                          // reacting to a keystroke the user aimed here.
                          event.stopPropagation();
                          setQuery('');
                        }
                      }}
                    />
                    {searchCount && (
                      <span className="start-search-count" role="status">
                        {searchCount}
                      </span>
                    )}
                    {query && (
                      <button
                        type="button"
                        className="start-search-clear"
                        aria-label="Clear search"
                        onClick={() => setQuery('')}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div
                    className="start-layout oz-segmented"
                    role="group"
                    aria-label="Layout"
                  >
                    <button
                      type="button"
                      className="start-layout-button oz-segment"
                      aria-label="Grid"
                      aria-pressed={layout === 'grid'}
                      title="Grid"
                      onClick={() => selectLayout('grid')}
                    >
                      <LayoutGrid size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="start-layout-button oz-segment"
                      aria-label="List"
                      aria-pressed={layout === 'list'}
                      title="List"
                      onClick={() => selectLayout('list')}
                    >
                      <List size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
          </div>

          <div
            className="start-body"
            style={{ '--start-shelf-tiles': shelfTileCount } as CSSProperties}
          >
            {shelf === 'deleted' && shelfProjects.length > 0 && (
              <div className="start-shelf-bar">
                <span className="start-shelf-hint">
                  Deleted projects are kept for {TRASH_RETENTION_DAYS} days,
                  then destroyed.
                </span>
                <button
                  type="button"
                  className="start-shelf-action is-destructive"
                  disabled={busy}
                  onClick={() => onEmptyTrash(shelfProjects)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Empty trash
                </button>
              </div>
            )}

            {/* The heading and cloud card show refresh progress; announce it once. */}
            {loading && (
              <div
                className="start-loading visually-hidden"
                role="status"
                aria-label="Loading library"
              >
                Loading your projects and account…
              </div>
            )}
            {loading && fresh && (
              // The empty shelf's box, before it can say it is empty.
              <div className="start-empty is-pending" aria-hidden="true" />
            )}
            {loading && !fresh && userProjects.length === 0 && (
              <>
                {loadingGroups.map((group, groupIndex) => (
                  <Fragment key={group.label ?? 'all'}>
                    {group.label && (
                      <h3 className="start-group-label" aria-hidden="true">
                        {group.label}
                      </h3>
                    )}
                    {/* Where the loaded list puts it: under the first label. */}
                    {layout === 'list' && groupIndex === 0 && (
                      <LibraryListHead sort={sort} />
                    )}
                    <div
                      className={`start-tile-grid ${layout === 'list' ? 'is-list' : `is-${cardSize}`}`}
                      aria-hidden="true"
                    >
                      {Array.from({ length: group.count }, (_, index) => (
                        <div
                          className="start-tile start-tile-placeholder"
                          key={index}
                        >
                          <div className="start-tile-open">
                            <span className="start-tile-thumb" />
                            {/* The real tile's text rows also own list sizing. */}
                            <span className="start-tile-body">
                              <strong className="start-tile-name">
                                &nbsp;
                              </strong>
                              <small className="start-tile-meta">
                                <span className="start-tile-when">
                                  <time>&nbsp;</time>
                                </span>
                                {layout === 'list' && (
                                  <>
                                    <span className="start-tile-size">
                                      &nbsp;
                                    </span>
                                    <span className="start-tile-rev">
                                      &nbsp;
                                    </span>
                                  </>
                                )}
                              </small>
                            </span>
                            <span className="start-tile-flags" />
                          </div>
                          {/* Only a row grows by its copies line; a card
                              keeps its count in the corner. */}
                          {layout === 'list' &&
                            previousLayout?.footers.includes(
                              group.offset + index
                            ) && <div className="start-tile-copies" />}
                        </div>
                      ))}
                    </div>
                  </Fragment>
                ))}
              </>
            )}

            {openFolder && !loading && baseProjects.length === 0 && (
              <div className="start-empty start-folder-empty" role="status">
                <FolderOpen size={28} aria-hidden="true" />
                <strong>This folder is empty</strong>
                <span>Drag projects here, or select them and use Move to.</span>
              </div>
            )}

            {items.length > 0 && (
              <>
                {shelfGroups.map((group) =>
                  // An empty group only shows as a drop target mid-drag.
                  group.items.length === 0 && !reorder.draggingId ? null : (
                    <Fragment key={group.label ?? 'all'}>
                      {/* Without it the Pinned group's short row read as a
                          gap in the grid rather than a group of its own. */}
                      {group.label && (
                        <h3 className="start-group-label">{group.label}</h3>
                      )}
                      {/* Under the first group's label, over the rows it
                          names: above the label it headed "Pinned" instead. */}
                      {layout === 'list' &&
                        group ===
                          shelfGroups.find(
                            (candidate) =>
                              candidate.items.length > 0 || reorder.draggingId
                          ) && (
                          <LibraryListHead
                            sort={sort}
                            onSort={setSort}
                            trashed={shelf === 'deleted'}
                          />
                        )}
                      <div
                        className={[
                          'start-tile-grid',
                          layout === 'list' ? 'is-list' : `is-${cardSize}`,
                          // Every card here is pinned, and the label or the
                          // filter already says so: no pin on each card.
                          group.group === 'pinned' || activeFilter === 'pinned'
                            ? 'is-all-pinned'
                            : ''
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-tile-group={canReorder ? group.group : undefined}
                      >
                        {group.items.map((item) =>
                          item.folder
                            ? renderFolderTile(item.folder)
                            : renderProjectTile(item.project!)
                        )}
                        {group.items.length === 0 && (
                          <p className="start-drop-zone">
                            {group.group === 'pinned'
                              ? 'Drop here to pin'
                              : 'Drop here to unpin'}
                          </p>
                        )}
                      </div>
                    </Fragment>
                  )
                )}
              </>
            )}

            {!loading &&
              !search &&
              !sharedSegment &&
              activeFilter !== 'all' &&
              shelfProjects.length > 0 &&
              matchingProjects.length === 0 && (
                <p className="start-no-matches" role="status">
                  No projects here right now.
                  <button type="button" onClick={() => setFilter('all')}>
                    Show all projects
                  </button>
                </p>
              )}

            {!loading && shelfEmpty && (
              <div className="start-empty" role="status">
                <span className="start-empty-mark" aria-hidden="true">
                  <BrandMark />
                </span>
                {sharedSegment ? (
                  // Shared before "all your projects are in Archive": this
                  // tab is about sharing, whatever else is on the shelves.
                  !signedIn && !syncTotals ? (
                    <>
                      <strong>
                        {cloudUnavailable
                          ? 'Cloud unavailable'
                          : 'Nothing shared yet'}
                      </strong>
                      {!cloudUnavailable && signInAvailable && (
                        <span>Sign in to see projects shared with you.</span>
                      )}
                      {cloud.action && (
                        <div className="start-empty-actions">
                          <button
                            type="button"
                            className="primary"
                            onClick={cloud.action.run}
                          >
                            {cloud.action.text}
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <strong>Nothing shared yet</strong>
                  )
                ) : shelf === 'active' && partsElsewhere ? (
                  <>
                    <strong>No projects on this shelf</strong>
                    <span>{`All your projects are in ${partsElsewhere}.`}</span>
                  </>
                ) : firstProjectPrompt ? (
                  <>
                    <strong>No projects yet</strong>
                    {compact && !roomy ? null : (
                      <span>Start fresh, or try a demo below.</span>
                    )}
                    {promptCreates && (
                      <div className="start-empty-actions">
                        <button
                          type="button"
                          className="primary"
                          disabled={!canCreate}
                          onClick={createPart}
                        >
                          <Plus size={16} aria-hidden="true" />
                          Create a project
                        </button>
                      </div>
                    )}
                  </>
                ) : shelf === 'archived' ? (
                  <>
                    <strong>Nothing archived.</strong>
                    {compact ? null : (
                      <span>
                        Archive projects to keep them out of the grid.
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <strong>Nothing in the trash.</strong>
                    <span>
                      {compact
                        ? `Deleted projects are kept at least ${TRASH_RETENTION_DAYS} days, then destroyed.`
                        : `Deleted projects wait here for ${TRASH_RETENTION_DAYS} days before they are destroyed.`}
                    </span>
                  </>
                )}
              </div>
            )}

            {search &&
              shelfProjects.length > 0 &&
              matchingProjects.length === 0 && (
                <p className="start-no-matches" role="status">
                  No projects match “{query.trim()}”.
                  <button type="button" onClick={() => setQuery('')}>
                    Clear search
                  </button>
                </p>
              )}

            {!loading &&
              matchesElsewhere.map((entry) => (
                <p
                  key={entry.status}
                  className="start-no-matches start-matches-elsewhere"
                >
                  {`${entry.count} ${entry.count === 1 ? 'match' : 'matches'} ${
                    entry.here ? 'in the rest of' : 'in'
                  } ${entry.label}`}
                  <button
                    type="button"
                    onClick={() => {
                      selectShelf(entry.status);
                      setFilter('all');
                    }}
                  >
                    Show
                  </button>
                </p>
              ))}
          </div>
        </section>
        {selecting && (
          <LibrarySelectionBar
            count={selectedOnScreen().length}
            total={shownProjectCount}
            shelf={shelf}
            busy={busy}
            folders={folders}
            inFolderId={openFolder?.id ?? null}
            allPinned={selectedOnScreen().every(
              (project) => projectOrganization(project).pinned
            )}
            moveMenuOpen={moveMenuOpen}
            onMoveMenuOpenChange={setMoveMenuOpen}
            moveMenuInSheet={compact}
            onSelectAll={() => setSelected(new Set(visibleProjectIds()))}
            onClear={clearSelection}
            onMoveToFolder={(folderId) => {
              setMoveMenuOpen(false);
              fileProjects(
                selectedOnScreen().map((project) => project.projectId),
                folderId
              );
            }}
            onNewFolder={() => {
              makeFolder(
                selectedOnScreen().map((project) => project.projectId)
              );
            }}
            onRemoveFromFolder={() =>
              fileProjects(
                selectedOnScreen().map((project) => project.projectId),
                null
              )
            }
            onPin={pinSelected}
            onMoveToShelf={moveSelectedToShelf}
            onDeleteForever={deleteSelectedForever}
          />
        )}
      </main>

      <section
        hidden={!examplesHere}
        className={showExamples ? 'start-learn' : 'start-learn is-collapsed'}
        aria-labelledby="start-demos-title"
      >
        <div className="start-learn-head">
          {/* Collapsible in the column; on the first run the examples are
              the way in, so they always show. */}
          {fresh ? (
            <h2 id="start-demos-title">Example projects</h2>
          ) : (
            <h2 id="start-demos-title">
              <button
                type="button"
                className="start-learn-toggle"
                aria-expanded={showExamples}
                aria-controls={`${instanceId}-demo-list`}
                onClick={() => {
                  const next = !examplesCollapsed;
                  setDemoMenu(null);
                  setExamplesCollapsed(next);
                  writeExamplesCollapsed(next);
                }}
              >
                <ChevronRight
                  size={12}
                  className="start-learn-chevron"
                  aria-hidden="true"
                />
                Example projects
              </button>
            </h2>
          )}
          {showModelLibrary ? (
            // One of the two labels shows: the column has no room for the
            // full name beside the heading. The link's name holds both.
            <a
              className="start-model-library"
              href="/models"
              aria-label="More in the Model library"
              title="Model library"
            >
              <span className="start-model-library-words">
                <span className="start-model-library-name">Model library</span>
                <span className="start-model-library-more">More</span>
              </span>
              {/* Two arrows in one slot: on hover the first leaves to the
                  right as the second comes in behind it. */}
              <span className="start-model-library-arrow" aria-hidden="true">
                <ArrowRight size={14} />
                <ArrowRight size={14} />
              </span>
            </a>
          ) : showExamples && !compact ? (
            <span className="start-section-note">
              working parts and assemblies to try
            </span>
          ) : null}
        </div>
        <div
          id={`${instanceId}-demo-list`}
          className="demo-list"
          hidden={!showExamples}
        >
          {demos.map((demo) => {
            const opened = projects.find(
              (project) =>
                demoBaseProjectId(project.projectId) === demo.projectId
            );
            const title = shownProjectName(demo.name);
            const menuOpen = demoMenu === demo.key;
            const actionsId = `${instanceId}-demo-actions-${demo.key}`;
            const activateAction = (action: () => void | Promise<void>) => {
              if (menuOpen) demoMenuButton.current?.focus();
              void runDemoAction(action);
            };
            return (
              <div
                key={demo.key}
                className="demo-item"
                onPointerMove={(event) => {
                  if (
                    event.pointerType !== 'touch' &&
                    !event.currentTarget.hasAttribute('data-pointer-hover')
                  ) {
                    event.currentTarget.dataset.pointerHover = '';
                  }
                }}
                onPointerLeave={(event) => {
                  delete event.currentTarget.dataset.pointerHover;
                }}
                onPointerDown={(event) => {
                  if (event.pointerType === 'touch') {
                    delete event.currentTarget.dataset.pointerHover;
                  }
                }}
                onBlur={(event) => {
                  if (
                    menuOpen &&
                    event.relatedTarget instanceof Node &&
                    !event.currentTarget.contains(event.relatedTarget)
                  ) {
                    setDemoMenu(null);
                  }
                }}
              >
                <button
                  type="button"
                  className="demo-card"
                  disabled={busy}
                  aria-disabled={demoActionPending || undefined}
                  // Named as one thing, because that is what it is: a card whose
                  // name was otherwise assembled from its heading, its tagline
                  // and three loose revision chips read in sequence.
                  aria-label={`Open demo: ${title} — ${demo.tagline}`}
                  onPointerEnter={onOpenIntent}
                  onFocus={onOpenIntent}
                  onClick={() => void runDemoAction(() => onOpenDemo(demo))}
                >
                  <span className="demo-card-head">
                    <span className="demo-card-icon">
                      <DemoModelIcon demoKey={demo.key} />
                    </span>
                    <span className="demo-card-title">
                      <strong>{title}</strong>
                      <span className="demo-card-tagline">{demo.tagline}</span>
                      <span className="demo-card-summary">
                        {demo.summary ?? demo.tagline}
                      </span>
                    </span>
                  </span>
                  {demo.revisions.length > 0 && (
                    <span className="demo-card-revs">
                      {demo.revisions.map((revision) => {
                        const [letter, ...rest] = revision.split(' — ');
                        return (
                          <span key={revision} className="demo-rev">
                            <span className="demo-rev-letter">{letter}</span>
                            <span className="demo-rev-label">
                              {rest.join(' — ') || revision}
                            </span>
                          </span>
                        );
                      })}
                    </span>
                  )}
                  {demo.components && (
                    <span className="demo-card-parts">
                      {demo.components.map((component) => (
                        <span key={component} className="demo-rev">
                          <span className="demo-rev-letter">
                            <Box size={11} aria-hidden="true" />
                          </span>
                          <span className="demo-rev-label">{component}</span>
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="demo-card-cta">
                    Open demo
                    <ArrowRight size={13} aria-hidden="true" />
                  </span>
                </button>
                <button
                  type="button"
                  className="demo-actions-toggle"
                  ref={menuOpen ? demoMenuButton : null}
                  aria-label={`More actions for ${title}`}
                  aria-expanded={menuOpen}
                  aria-controls={actionsId}
                  disabled={busy}
                  aria-disabled={demoActionPending || undefined}
                  onClick={() => {
                    if (!demoActionPending)
                      setDemoMenu(menuOpen ? null : demo.key);
                  }}
                >
                  <MoreHorizontal size={18} aria-hidden="true" />
                </button>
                <div
                  id={actionsId}
                  className="demo-actions"
                  data-open={menuOpen}
                >
                  <button
                    type="button"
                    className="demo-action"
                    aria-label={`Save a copy of ${title} to your projects`}
                    title="Save a copy to your projects"
                    disabled={busy}
                    aria-disabled={demoActionPending || undefined}
                    onClick={() =>
                      activateAction(() => onCopyDemo(demo, opened))
                    }
                  >
                    <Copy size={16} aria-hidden="true" />
                    <span className="demo-action-label">Save a copy</span>
                  </button>
                  <button
                    type="button"
                    className="demo-action"
                    aria-label={`Reset ${title} to the original`}
                    title="Reset to the original"
                    disabled={busy}
                    aria-disabled={demoActionPending || undefined}
                    onClick={() =>
                      activateAction(async () => {
                        const removed = await onResetDemo(demo, opened);
                        if (removed) {
                          // A reset example reuses its id and starts outside any folder.
                          updateFolders((state) =>
                            forgetProjects(state, [removed])
                          );
                        }
                      })
                    }
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                    <span className="demo-action-label">Reset</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Under the examples, and gone with them under another shelf. */}
      {fresh && showModelLibrary && !compact && examplesHere && (
        <StartModelPhotos />
      )}

      <section className="start-column-foot" aria-label="Account and app">
        <aside className="start-cloud" aria-label="Cloud sync">
          {onReloadForUpdate || onReloadForLoadFailure ? (
            // Module failures can stay cached until navigation. This action
            // outlives the toast, whether or not an update was confirmed.
            <span
              className={`start-update ${onReloadForUpdate ? 'is-update' : 'is-failure'}`}
              role="alert"
            >
              <span className="start-update-dot" aria-hidden="true" />
              {/* Two words beside Reload, like the update's; the full
                  sentence is in the tooltip and read to screen readers. */}
              <span
                className="start-update-text"
                title={onReloadForUpdate ? undefined : STALE_CHUNK_MESSAGE}
                aria-hidden={onReloadForUpdate ? undefined : true}
              >
                {onReloadForUpdate ? 'New version ready' : 'Load failed'}
              </span>
              {!onReloadForUpdate && (
                <span className="visually-hidden">{STALE_CHUNK_MESSAGE}</span>
              )}
              <button
                type="button"
                onClick={onReloadForUpdate ?? onReloadForLoadFailure}
              >
                Reload
                <RotateCw size={13} aria-hidden="true" />
              </button>
            </span>
          ) : null}
          <div
            className={`start-account is-${cloud.tone}${storageOpen ? ' is-open' : ''}`}
            role="status"
            aria-live="polite"
          >
            {/* The whole readout opens the storage details: one button
                drawn under the line and its meter, with the line's own
                actions standing above it. */}
            <div className="start-account-head">
              <button
                ref={storageButtonRef}
                type="button"
                className="start-account-open"
                aria-label={
                  storageMeter
                    ? `Storage details, ${storageMeter.figure} used`
                    : 'Storage details'
                }
                title={cloud.title}
                // On a phone the details unfold in place, a disclosure
                // rather than a popover.
                aria-haspopup={compact ? undefined : 'dialog'}
                aria-expanded={storageOpen}
                aria-controls={storageOpen ? storagePanelId : undefined}
                onClick={() => setStorageOpen((open) => !open)}
              />
              <div className="start-account-row">
                <cloud.Icon
                  size={14}
                  aria-hidden="true"
                  className={cloud.spin ? 'spin' : undefined}
                />
                <span className="start-account-text" title={cloud.title}>
                  {cloud.text}
                </span>
                {storageMeter && !cloud.action && (
                  <span className="start-account-figure" aria-hidden="true">
                    {storageMeter.figure}
                  </span>
                )}
                {cloud.action && (
                  <button
                    type="button"
                    className="start-account-action"
                    aria-label={cloud.action.label}
                    title={cloud.action.label}
                    disabled={cloud.action.needsIdle && busy}
                    onClick={cloud.action.run}
                  >
                    {cloud.action.text}
                  </button>
                )}
                {syncTotals && !syncTotals.active && (
                  <button
                    type="button"
                    className="start-account-dismiss"
                    aria-label="Dismiss sync results"
                    onClick={onDismissSyncRun}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
                {compact && (
                  // Says the card unfolds, and turns as it does.
                  <ChevronDown
                    size={16}
                    aria-hidden="true"
                    className="start-account-chevron"
                  />
                )}
              </div>
              {cloud.progress && (
                <div className="start-account-track" aria-hidden="true">
                  <span
                    className="start-account-fill"
                    style={{ width: `${cloud.progress.saved * 100}%` }}
                  />
                  <span
                    className="start-account-fill is-failed"
                    style={{ width: `${cloud.progress.failed * 100}%` }}
                  />
                </div>
              )}
              {storageMeter ? (
                <StorageBar
                  segments={storageMeter.segments}
                  limit={storageLimit}
                  level={storageMeter.level}
                  label="Account storage used"
                  valueText={storageMeter.figure}
                />
              ) : cloud.progress ||
                (compact &&
                  ((!signedIn && !loading) ||
                    storage.state === 'failed')) ? null : (
                // The meter's place, kept while the account is checked and
                // its first figure loads (and when there is none), so the
                // library below never jumps when the meter lands. A save
                // run's own track stands in that place instead. On a phone,
                // signed out (once the library has loaded) or after the
                // report failed, no meter comes, and the readout is a card
                // at the page's end with nothing below to jump: no empty
                // band.
                <span
                  className="storage-bar is-small is-placeholder"
                  aria-hidden="true"
                />
              )}
            </div>
            {/* What the one-line readout cannot hold hangs below it. */}
            {syncFailures.length > 0 && (
              <div className="start-account-details">
                <ul className="start-sync-failures">
                  {syncFailures.map((entry) => (
                    <li key={entry.projectId} className="start-sync-failure">
                      <span
                        className="start-sync-failure-name"
                        title={entry.detail ?? 'Could not be saved.'}
                      >
                        {entry.name}
                      </span>
                      <button
                        type="button"
                        className="start-account-action"
                        aria-label={`Retry ${entry.name}`}
                        title={entry.detail ?? 'Could not be saved.'}
                        disabled={busy}
                        onClick={() => onRetrySync(entry.projectId)}
                      >
                        Retry
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {(storageOpen || storageFold.closing) && (
            <Suspense fallback={null}>
              <StorageUsagePanel
                closing={storageFold.closing}
                id={storagePanelId}
                signedIn={signedIn}
                usage={storage.usage}
                usageState={
                  signedIn && !loadStorageUsage ? 'failed' : storage.state
                }
                onRetryUsage={storage.refresh}
                device={deviceStorage}
                deviceProjectCount={userProjects.length}
                localOnlyCount={localOnlyProjects.length}
                anchorRef={storageButtonRef}
                inline={compact}
                // Inline, the details leave out the figure when the readout
                // above already says it; a line action or a save run's
                // track takes its place there, and then the details say it.
                usageInReadout={Boolean(storageMeter) && !cloud.action}
                onClose={() => setStorageOpen(false)}
                onShowTrash={() => {
                  selectShelf('deleted');
                  // The panel that held focus is going away; the Trash tab
                  // it led to takes it, as a click on the tab would.
                  globalThis.document
                    .getElementById('start-shelf-tab-deleted')
                    ?.focus();
                }}
                {...((onOpenAccountSettings ?? onSignIn) && {
                  onOpenAccountSettings: onOpenAccountSettings ?? onSignIn
                })}
                signInAvailable={signInAvailable}
                {...(onSignIn &&
                  signInAvailable &&
                  // Inline under a readout that already offers Sign in,
                  // a second one would only repeat it.
                  !(
                    compact &&
                    !signedIn &&
                    cloud.action?.label === 'Sign in'
                  ) && {
                    onSignIn
                  })}
              />
            </Suspense>
          )}
        </aside>
        <button
          type="button"
          className={`start-about-button${aboutPointed ? ' is-pointed' : ''}`}
          aria-haspopup="dialog"
          onClick={() => {
            setAboutPointed(false);
            setAboutTab('overview');
          }}
        >
          <Info size={14} aria-hidden="true" />
          About OpenZCAD
          {aboutPointed && (
            // Visual only: the card itself said where it would be, and the
            // button's name stays "About OpenZCAD".
            <span className="start-about-pointer" aria-hidden="true">
              Find it here
            </span>
          )}
        </button>
      </section>

      {welcomeOpen && !welcomeHeld && (
        <Suspense fallback={null}>
          <WelcomeDialog
            onClose={closeWelcome}
            onGetStarted={() => {
              closeWelcome();
              // After the dialog hands focus back to where it was.
              window.requestAnimationFrame(() => nameInputRef.current?.focus());
            }}
            onShowPlans={() => {
              markWelcomeSeen();
              setWelcomeOpen(false);
              setAboutTab('plans');
            }}
          />
        </Suspense>
      )}
      {aboutTab && (
        <Suspense fallback={null}>
          <AboutDialog
            initialTab={aboutTab}
            onClose={() => setAboutTab(null)}
            {...(welcomeAvailable && {
              onShowWelcomeAgain: () => {
                resetWelcomeSeen();
                setAboutTab(null);
                setWelcomeOpen(true);
              }
            })}
          />
        </Suspense>
      )}
      {coverFolderId && folderById.get(coverFolderId) && (
        <Suspense fallback={null}>
          <FolderCoverDialog
            folderName={folderById.get(coverFolderId)!.name}
            members={folderMembers(folderById.get(coverFolderId)!)}
            coverProjectId={folderCover(
              folderById.get(coverFolderId)!,
              shelfIds
            )}
            thumbnailAccountId={thumbnailAccountId}
            loadThumbnail={loadThumbnail}
            publishThumbnail={publishThumbnail}
            onChoose={(projectId) =>
              updateFolders((state) =>
                setFolderCover(state, coverFolderId, projectId)
              )
            }
            onClose={() => setCoverFolderId(null)}
          />
        </Suspense>
      )}
      {/* Settings on the shelf line's end, on the workspace Settings
          button's line; Settings puts its way back in the same place. Last
          in the page's order, though drawn at its top: Tab started there,
          ahead of New project. */}
      <div className="corner-slot">
        <button
          className="corner-action start-settings-button"
          type="button"
          aria-label="Open settings"
          title={labelWithKey('Settings', settingsKey)}
          onClick={onOpenSettings}
        >
          <Settings size={15} aria-hidden="true" />
        </button>
      </div>
      {propertiesProject && (
        <Suspense fallback={null}>
          <ProjectPropertiesDialog
            project={propertiesProject}
            loadProperties={loadProperties}
            accountStatus={
              !signedIn
                ? signInAvailable
                  ? 'Sign in to check'
                  : 'This device only'
                : cloudProjectIds.has(propertiesProject.projectId)
                  ? 'Saved to my account'
                  : accountProjectListReached
                    ? 'This device only'
                    : 'Unknown — account listing unavailable'
            }
            // Facts only: the dialog's lazy chunk words them, which keeps
            // the status text out of the start screen's entry bundle. The
            // format comes from the current listing: `propertiesProject` is
            // the summary as it was when the dialog opened, and a migration
            // can change it while the dialog is still open.
            encryptionFacts={{
              storageFormat: (
                projects.find(
                  (candidate) =>
                    candidate.projectId === propertiesProject.projectId
                ) ?? propertiesProject
              ).storageFormat,
              inAccount: cloudProjectIds.has(propertiesProject.projectId)
            }}
            {...(onRename &&
              !projectNeedsUpdate(propertiesProject) && {
                // The listed project, whose name a rename here has moved on.
                onRename: (name: string) =>
                  onRename(
                    projects.find(
                      (candidate) =>
                        candidate.projectId === propertiesProject.projectId
                    ) ?? propertiesProject,
                    name
                  ),
                projects
              })}
            onClose={() => setPropertiesProject(null)}
          />
        </Suspense>
      )}
      {onImportFiles && (
        // Without a target here the browser took a dropped file and opened
        // or downloaded it in place of the library.
        <Suspense fallback={null}>
          <FileDropTarget
            title="Drop to make a project"
            hint="STEP, DXF or a mesh file starts a new project; an .openzcad backup restores one"
            onDrop={setDroppedFiles}
          />
        </Suspense>
      )}
    </div>
  );
}
