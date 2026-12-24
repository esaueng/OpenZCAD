import {
  Suspense,
  useState,
  useRef,
  type CSSProperties,
  type DragEvent,
  type ReactNode
} from 'react';
import {
  Axis3d,
  Box,
  ChevronRight,
  CircleDashed,
  Combine,
  Ellipsis,
  Eye,
  EyeOff,
  FileBox,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Link2,
  Link2Off,
  Move3d,
  Palette,
  Pencil,
  PenLine,
  RotateCw,
  Scan,
  Search,
  SquareDashed,
  Trash2
} from 'lucide-react';
import {
  findSketch,
  listObjectFolders,
  nextObjectFolderName,
  objectFolderPlacements,
  type ObjectFolderCreateInput,
  type ObjectFolderMoveInput
} from '@openzcad/document-core';
import {
  createId,
  DEFAULT_BODY_COLOR,
  type BodyId,
  type DerivedBodyRepresentation,
  type FeatureNode,
  type ObjectFolder,
  type ProjectDocument
} from '@openzcad/shared';
import { useArrivals } from '../../hooks/useArrivals';
import { WindowedRow, WINDOWED_ROW_THRESHOLD } from '../WindowedRow';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useRowMenu, type RowMenuFor, type RowMenuItem } from '../useRowMenu';
import { useCollapsedFolders } from '../../lib/objectFolderView';
import { datumPlaneRows } from '../../lib/datumPlanes';
import { useKeyboardRowEnter } from '../../lib/keyboardRowEnter';
import { datumAxisRows } from '../../lib/datumAxes';
import {
  referenceImageDatumNote,
  referenceImageDatumState
} from '../../lib/referenceImageDisplay';
import {
  projectionRoleLabel,
  sketchProjectionRows
} from '../../lib/sketch/projection';
import type { ModelPanelSource } from './modelPanelProps';
import type { ObjectsView } from './panelViews';
import { ObjectRenameField } from './ObjectRenameField';
import { useInCompactShell } from '../compact/compactSlots';
import { BodyAppearanceEditor } from './BodyAppearanceEditor';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import {
  SAVE_PREVIEW_LIVE_ONLY_NOTE,
  SAVE_PREVIEW_LIVE_ONLY_TAG,
  previewedVersionPanelNote
} from '../../lib/saveStatePreview';
// D07: the PMI rows and their modules load on first use, off every
// eagerly loaded chunk.
const PmiRows = lazyWithStaleChunkNotice(() =>
  import('./PmiRows').then((module) => ({ default: module.PmiRows }))
);

/** What the Objects list is built from, and all its header count needs. */
export type ObjectsSource = Pick<
  ModelPanelSource,
  'features' | 'representations' | 'document' | 'parameterValues'
>;

export type ObjectsPanelProps = ObjectsSource &
  Pick<
    ModelPanelSource,
    | 'geometryPending'
    | 'incoming'
    | 'previewedVersion'
    | 'selectedFeatureNodeId'
    | 'selectedSketchProfileId'
    | 'selectedBodyIds'
    | 'hiddenBodyIds'
    | 'failedFeatureIds'
    | 'hiddenSketchIds'
    | 'hiddenDatumIds'
    | 'onHiddenDatumIdsChange'
    | 'hiddenReferenceImageIds'
    | 'onHiddenReferenceImageIdsChange'
    | 'selectedReferenceImageId'
    | 'onSelectReferenceImage'
    | 'onPmiCommand'
    | 'onSelectFeature'
    | 'onSelectBody'
    | 'onToggleBodyVisibility'
    | 'onIsolateBody'
    | 'isolatedBodyId'
    | 'onToggleSketchVisibility'
    | 'onRenameBody'
    | 'bodyAppearancePreview'
    | 'onPreviewBodyAppearance'
    | 'onCommitBodyAppearance'
    | 'objectFolderActions'
    | 'pickOnlyBodyIds'
  > & { view: ObjectsView };

/**
 * What the Objects folders (U06, ZC-128) ask of the host. Each edit is one
 * undoable command there; visibility and selection are view state.
 */
export interface ObjectFolderActions {
  /**
   * The project accepts model edits now. False in View, Tweak and Draw, on
   * a read-only seat or with the project open elsewhere: folders still
   * select and hide their bodies, but New folder, rename, delete and drag
   * are not offered.
   */
  editable: boolean;
  /** False when the command was refused; the host says why. */
  create(input: ObjectFolderCreateInput): boolean;
  rename(folderId: string, name: string): void;
  /** Deletes the folder only; what it held moves up a level. */
  remove(folderId: string): void;
  move(input: ObjectFolderMoveInput): void;
  setBodiesHidden(bodyIds: BodyId[], hidden: boolean): void;
  selectBodies(bodyIds: BodyId[], additive: boolean): void;
}

/** What a drag in the Objects list carries. */
interface ObjectDrag {
  bodyIds: BodyId[];
  folderIds: string[];
}

/** The drop target id of the top level. */
const ROOT_DROP = '';

const depthStyle = (depth: number) =>
  ({ '--object-depth': depth }) as CSSProperties;

// Resolving folders walks every body's lineage; once per immutable document.
const placementCache = new WeakMap<
  ProjectDocument,
  ReturnType<typeof objectFolderPlacements>
>();

function cachedPlacements(document: ProjectDocument) {
  let placements = placementCache.get(document);
  if (!placements) {
    placements = objectFolderPlacements(document);
    placementCache.set(document, placements);
  }
  return placements;
}

/** Body kind icons mirror the feature icons so the two lists read as one. */
// Constant elements: every row of a long body list re-renders on each
// commit, and React skips an element it has reconciled only when it is the
// same object (see the History panel's row icons).
const BODY_SOURCE_ICONS = {
  primitive: <Box size={13} aria-hidden="true" />,
  sketch: <PenLine size={13} aria-hidden="true" />,
  extrude: <Layers size={13} aria-hidden="true" />,
  revolve: <RotateCw size={13} aria-hidden="true" />,
  boolean: <Combine size={13} aria-hidden="true" />,
  transform: <Move3d size={13} aria-hidden="true" />
} as const;
const OTHER_BODY_ICON = <FileBox size={13} aria-hidden="true" />;
const RENAME_ICON = <Pencil size={12} aria-hidden="true" />;
const ISOLATE_ICON = <Scan size={12} aria-hidden="true" />;
const SHOWN_ICON = <Eye size={12} aria-hidden="true" />;
const HIDDEN_ICON = <EyeOff size={12} aria-hidden="true" />;
const MORE_ICON = <Ellipsis size={16} aria-hidden="true" />;

function bodyIcon(body: DerivedBodyRepresentation) {
  return (
    BODY_SOURCE_ICONS[body.source as keyof typeof BODY_SOURCE_ICONS] ??
    OTHER_BODY_ICON
  );
}

/** #2431: the tag on a row the previewed version does not have. */
const LIVE_ONLY_FLAG = (
  <span
    className="feature-flag is-live-only"
    title={SAVE_PREVIEW_LIVE_ONLY_NOTE}
  >
    {SAVE_PREVIEW_LIVE_ONLY_TAG}
  </span>
);

const PREVIEW_NOTE_ICON = <CircleDashed size={13} aria-hidden="true" />;

/** How long a new row keeps `.is-arrival`: its accent wash drains in 900ms. */
const ARRIVAL_MS = 900;

/** Every body, consumed ones included. */
export function modelBodies({
  features,
  representations
}: Pick<
  ObjectsSource,
  'features' | 'representations'
>): DerivedBodyRepresentation[] {
  // Bodies in feature-history order so the tree matches the timeline below.
  const bodies: DerivedBodyRepresentation[] = [];
  const seen = new Set<string>();
  for (const feature of features) {
    if (feature.bodyId && !seen.has(feature.bodyId)) {
      const body = representations[feature.bodyId];
      if (body) {
        seen.add(feature.bodyId);
        bodies.push(body);
      }
    }
  }
  for (const body of Object.values(representations)) {
    if (!seen.has(body.bodyId)) {
      seen.add(body.bodyId);
      bodies.push(body);
    }
  }
  return bodies;
}

/**
 * Bodies that are an earlier state of a later body rather than an input to
 * it: the target of a fillet, chamfer, hole, shell, offset, direct edit or
 * any other single-body step that writes one new body of its own. A
 * Boolean's operands are not here; they are the sources the result was
 * built from. Nor is a body an operation consumed into several results (a
 * Split's two halves): no single result is that body's later state, so it
 * is their source.
 *
 * A union rounded twice consumes three bodies named "Union 1" on the way, so
 * counting them as sources read "4 source bodies" beside a History that shows
 * a box and a cylinder going in. The earlier states are History's steps.
 */
export function earlierBodyVersionIds(
  features: readonly FeatureNode[]
): Set<string> {
  const earlier = new Set<string>();
  for (const feature of features) {
    const data = feature.data as {
      featureKind: string;
      targetBodyId?: unknown;
      /** A second result body (Split's other half). */
      secondBodyId?: unknown;
    };
    if (
      data.featureKind !== 'boolean' &&
      typeof data.targetBodyId === 'string' &&
      typeof data.secondBodyId !== 'string' &&
      feature.bodyId &&
      feature.bodyId !== data.targetBodyId
    ) {
      earlier.add(data.targetBodyId);
    }
  }
  return earlier;
}

function modelSketches({ features }: Pick<ObjectsSource, 'features'>) {
  return features.filter((feature) => feature.data.featureKind === 'sketch');
}

type DatumRows = ReturnType<typeof buildDatums>;

function buildDatums({
  document,
  parameterValues
}: Pick<ObjectsSource, 'document' | 'parameterValues'>) {
  // R01 datums: planes, then axes, each in history order, sharing one row.
  return [
    ...(document ? datumPlaneRows(document, parameterValues) : []).map(
      (row) => ({ ...row, datum: 'plane' as const })
    ),
    ...(document ? datumAxisRows(document, parameterValues) : []).map(
      (row) => ({ ...row, datum: 'axis' as const })
    )
  ];
}

// The header count and the panel both need the datum rows, and building them
// scans the whole history for each datum's dependents. Rows are cached per
// (immutable) document and parameter scope so a render builds them once; the
// WeakMap lets a closed project's document be collected.
const datumCache = new WeakMap<
  object,
  { parameterValues: ObjectsSource['parameterValues']; rows: DatumRows }
>();

function modelDatums(
  source: Pick<ObjectsSource, 'document' | 'parameterValues'>
): DatumRows {
  const { document } = source;
  if (!document) {
    return buildDatums(source);
  }
  const cached = datumCache.get(document);
  if (cached?.parameterValues === source.parameterValues) {
    return cached.rows;
  }
  const rows = buildDatums(source);
  datumCache.set(document, { parameterValues: source.parameterValues, rows });
  return rows;
}

/**
 * The Objects header count: live bodies, sketches and datums, before any
 * filter or search. The panel always shows, empty or not.
 */
export function objectCount(source: ObjectsSource): number {
  return (
    modelBodies(source).filter((body) => !body.consumed).length +
    modelSketches(source).length +
    modelDatums(source).length +
    (source.document?.referenceImages?.images.length ?? 0)
  );
}

/** "No planes yet. Use Plane to…" → "No planes yet." */
function firstSentence(text: string): string {
  const end = text.indexOf('. ');
  return end === -1 ? text : text.slice(0, end + 1);
}

export function ObjectsPanel({
  features,
  representations,
  document,
  parameterValues,
  geometryPending = false,
  incoming = null,
  selectedFeatureNodeId,
  selectedSketchProfileId,
  selectedBodyIds,
  hiddenBodyIds,
  failedFeatureIds,
  hiddenSketchIds,
  hiddenDatumIds,
  onHiddenDatumIdsChange,
  hiddenReferenceImageIds,
  onHiddenReferenceImageIdsChange,
  selectedReferenceImageId = null,
  onSelectReferenceImage,
  onPmiCommand,
  onSelectFeature,
  onSelectBody,
  onToggleBodyVisibility,
  onIsolateBody,
  isolatedBodyId = null,
  onToggleSketchVisibility,
  onRenameBody,
  bodyAppearancePreview,
  onPreviewBodyAppearance,
  onCommitBodyAppearance,
  objectFolderActions,
  pickOnlyBodyIds,
  previewedVersion = null,
  view
}: ObjectsPanelProps) {
  // The phone keeps an empty filter to its first sentence: the how-to after
  // it names a tool All tools already shows (4 Dec 2026 review).
  const compactShell = useInCompactShell();
  const foldersEditable = objectFolderActions?.editable ?? false;
  // Enter on a row reached by keyboard picks it, as Space does.
  const rowEnter = useKeyboardRowEnter();
  const rowMenu = useRowMenu();
  // Under a finger in the regular layout a row has one More button instead
  // of 24px icons that show on hover; the touch layouts size their own.
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const actionsInMenu = coarsePointer && !compactShell;
  // The body whose name is a field right now (ZC-127): double-click or F2.
  const [renamingBodyId, setRenamingBodyId] = useState<string | null>(null);
  const [appearanceBodyId, setAppearanceBodyId] = useState<BodyId | null>(null);
  const appearanceAnchorRef = useRef<HTMLButtonElement>(null);
  const {
    filter: objectFilter,
    setFilter: setObjectFilter,
    query: objectQuery,
    setQuery: setObjectQuery,
    showConsumed,
    setShowConsumed
  } = view;
  const objectNeedle = objectQuery.trim().toLowerCase();
  const emptyHint = (text: string) =>
    compactShell && !objectNeedle && text.startsWith('No ')
      ? firstSentence(text)
      : text;
  // Name search narrows the rows only: identities, selection and visibility
  // are untouched, and clearing the field brings back exactly the same list.
  const matchesObject = (name: string) =>
    !objectNeedle || name.toLowerCase().includes(objectNeedle);
  const allSketches = modelSketches({ features });
  const sketches = allSketches.filter((sketch) => matchesObject(sketch.name));
  const sketchArrivals = useArrivals(
    allSketches.map((sketch) => sketch.id),
    ARRIVAL_MS
  );
  const bodies = modelBodies({ features, representations });
  // Consumed bodies live behind a disclosure row: in a model built from
  // booleans nearly every body is an input to a later feature, and a list
  // that is mostly dead entries buries the ones that still exist.
  const bodyArrivals = useArrivals(
    bodies.map((body) => body.bodyId),
    ARRIVAL_MS
  );
  const matchingBodies = bodies.filter((body) => matchesObject(body.name));
  const liveBodies = matchingBodies.filter((body) => !body.consumed);
  // Every live body, searched for or not: a search narrows the rows, never
  // the selection that New folder and a drag act on.
  const allLiveBodyIds = new Set(
    bodies
      .filter((body) => !body.consumed && !pickOnlyBodyIds?.has(body.bodyId))
      .map((body) => body.bodyId)
  );
  // Only true sources go behind the disclosure; an earlier state of a body
  // still listed is a step in History, not another body.
  const earlierVersions = earlierBodyVersionIds(features);
  const consumedBodies = matchingBodies.filter(
    (body) => body.consumed && !earlierVersions.has(body.bodyId)
  );
  const showBodies = objectFilter === 'all' || objectFilter === 'bodies';
  const showSketches = objectFilter === 'all' || objectFilter === 'sketches';
  const showPlanes = objectFilter === 'all' || objectFilter === 'planes';
  const showAxes = objectFilter === 'all' || objectFilter === 'axes';
  const allPlanes = modelDatums({ document, parameterValues });
  const planes = allPlanes.filter(
    (plane) =>
      matchesObject(plane.name) &&
      (plane.datum === 'plane' ? showPlanes : showAxes)
  );
  // Folders (ZC-128) show while bodies are listed and nothing is searched: a
  // search lists its matches flat, and clearing it brings the tree back.
  const folders = document ? listObjectFolders(document) : [];
  const treeShown = showBodies && !objectNeedle;
  const placements = document ? cachedPlacements(document) : null;
  const collapsedFolders = useCollapsedFolders(document?.projectId ?? null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [drag, setDrag] = useState<ObjectDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const folderOf = (bodyId: BodyId): string | null =>
    (treeShown && placements?.get(bodyId)) || null;
  const foldersIn = new Map<string | null, ObjectFolder[]>();
  for (const folder of treeShown ? folders : []) {
    const siblings = foldersIn.get(folder.parentId) ?? [];
    siblings.push(folder);
    foldersIn.set(folder.parentId, siblings);
  }
  const bodiesIn = new Map<string | null, DerivedBodyRepresentation[]>();
  for (const body of liveBodies) {
    const folderId = folderOf(body.bodyId);
    const members = bodiesIn.get(folderId) ?? [];
    members.push(body);
    bodiesIn.set(folderId, members);
  }
  /** Every live body in a folder and the folders inside it. */
  const folderBodyIds = (folderId: string): BodyId[] => [
    ...(bodiesIn.get(folderId) ?? []).map((body) => body.bodyId),
    ...(foldersIn.get(folderId) ?? []).flatMap((child) =>
      folderBodyIds(child.id)
    )
  ];
  const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
  /** A drop is refused where it would put a folder inside itself. */
  const canDropInto = (target: string | null): boolean => {
    if (!drag) return false;
    for (let at = target; at !== null; at = parentOf.get(at) ?? null) {
      if (drag.folderIds.includes(at)) return false;
    }
    return true;
  };

  const showImages = objectFilter === 'all' || objectFilter === 'images';
  const images = showImages
    ? (document?.referenceImages?.images ?? []).filter((image) =>
        matchesObject(image.name)
      )
    : [];
  // #2431: the list is the project's over a previewed version too (its
  // actions are, and are refused meanwhile); a row the version does not
  // have is tagged, so it does not read as part of what is on screen.
  const liveOnlyBody = (bodyId: string) =>
    previewedVersion !== null && !previewedVersion.bodyIds.has(bodyId);
  const liveOnlyFeature = (featureId: string) =>
    previewedVersion !== null && !previewedVersion.featureIds.has(featureId);
  const liveOnlyImage = (imageId: string) =>
    previewedVersion !== null && !previewedVersion.imageIds.has(imageId);
  // #3001: folders and PMI annotations made since the version, too.
  const liveOnlyFolder = (folderId: string) =>
    previewedVersion !== null &&
    !(previewedVersion.version.objectFolders?.folders ?? []).some(
      (folder) => folder.id === folderId
    );
  const liveOnlyPmi = (pmiId: string) =>
    previewedVersion !== null &&
    !(previewedVersion.version.pmi?.annotations ?? []).some(
      (annotation) => annotation.pmiId === pmiId
    );
  const previewNote = previewedVersionPanelNote(
    previewedVersion,
    bodies.filter((body) => !body.consumed && liveOnlyBody(body.bodyId))
      .length +
      allSketches.filter((sketch) => liveOnlyFeature(sketch.featureId)).length +
      allPlanes.filter((plane) => liveOnlyFeature(plane.featureId)).length +
      (document?.referenceImages?.images ?? []).filter((image) =>
        liveOnlyImage(image.imageId)
      ).length +
      folders.filter((folder) => liveOnlyFolder(folder.id)).length +
      // PMI is listed only where its commands are wired.
      (onPmiCommand ? (document?.pmi?.annotations ?? []) : []).filter(
        (annotation) => liveOnlyPmi(annotation.pmiId)
      ).length,
    { one: 'object', many: 'objects' }
  );
  const filteredCount =
    (showBodies ? matchingBodies.length : 0) +
    (showSketches ? sketches.length : 0) +
    planes.length +
    (treeShown ? folders.length : 0) +
    images.length;

  function endDrag() {
    setDrag(null);
    setDropTarget(null);
  }

  function startDrag(event: DragEvent, payload: ObjectDrag, label: string) {
    event.dataTransfer.effectAllowed = 'move';
    // Some engines start no drag without data.
    event.dataTransfer.setData('text/plain', label);
    setDrag(payload);
  }

  function dropZone(target: string | null) {
    const id = target ?? ROOT_DROP;
    return {
      onDragOver(event: DragEvent) {
        if (!canDropInto(target)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dropTarget !== id) setDropTarget(id);
      },
      onDragLeave(event: DragEvent) {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        if (dropTarget === id) setDropTarget(null);
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        const payload = drag;
        endDrag();
        if (!payload || !canDropInto(target)) return;
        objectFolderActions?.move({ parentId: target, ...payload });
        if (target) collapsedFolders.expand(target);
      }
    };
  }

  function createFolder() {
    if (!objectFolderActions || !foldersEditable || !document) return;
    const bodyIds = (selectedBodyIds as BodyId[]).filter((id) =>
      allLiveBodyIds.has(id)
    );
    // Selected bodies that share a folder get the new one beside them.
    const homes = new Set(bodyIds.map((id) => placements?.get(id) ?? null));
    const parentId = homes.size === 1 ? [...homes][0]! : null;
    const folderId = createId<'ObjectFolderId'>('folder');
    const created = objectFolderActions.create({
      folderId,
      name: nextObjectFolderName(document, parentId),
      parentId,
      ...(bodyIds.length > 0 ? { bodyIds } : {})
    });
    if (!created) return;
    // Show it where it was made, with its name ready to type over.
    setObjectQuery('');
    if (!showBodies) setObjectFilter('all');
    if (parentId) collapsedFolders.expand(parentId);
    setRenamingFolderId(folderId);
  }

  function focusRow(selector: string) {
    requestAnimationFrame(() =>
      globalThis.document.querySelector<HTMLElement>(selector)?.focus()
    );
  }

  function renderFolderChildren(
    parentId: string | null,
    depth: number
  ): ReactNode[] {
    return [
      ...(foldersIn.get(parentId) ?? []).flatMap((folder) =>
        renderFolder(folder, depth)
      ),
      ...(bodiesIn.get(parentId) ?? []).map((body) =>
        renderBodyRow(body, depth)
      )
    ];
  }

  /** A row's More button, in place of its hover icons under a finger. */
  function moreButton(name: string, row: RowMenuFor) {
    return (
      <button
        type="button"
        className="row-more"
        title="More actions"
        aria-label={`More actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={rowMenu.openId === row.id}
        onClick={(event) => rowMenu.openBelow(event.currentTarget, row)}
      >
        {MORE_ICON}
      </button>
    );
  }

  function folderMenu(
    folder: ObjectFolder,
    bodyIds: BodyId[],
    allHidden: boolean
  ): RowMenuFor {
    const items: RowMenuItem[] = [];
    if (foldersEditable)
      items.push({
        id: 'rename',
        label: 'Rename',
        icon: <Pencil size={14} />,
        shortcut: 'F2',
        run: () => setRenamingFolderId(folder.id)
      });
    if (bodyIds.length > 0)
      items.push({
        id: 'hide',
        label: allHidden ? 'Show' : 'Hide',
        icon: allHidden ? <Eye size={14} /> : <EyeOff size={14} />,
        run: () => objectFolderActions?.setBodiesHidden(bodyIds, !allHidden)
      });
    if (foldersEditable)
      items.push({
        id: 'delete',
        label: 'Delete folder',
        detail: 'Keeps what it holds',
        icon: <Trash2 size={14} />,
        danger: true,
        section: true,
        run: () => objectFolderActions?.remove(folder.id)
      });
    return { id: folder.id, heading: folder.name, items };
  }

  function bodyMenu(
    body: DerivedBodyRepresentation,
    state: { live: boolean; hidden: boolean; isolated: boolean }
  ): RowMenuFor {
    const items: RowMenuItem[] = [];
    if (state.live) {
      if (onRenameBody)
        items.push({
          id: 'rename',
          label: 'Rename',
          icon: <Pencil size={14} />,
          shortcut: 'F2',
          run: () => setRenamingBodyId(body.bodyId)
        });
      if (onPreviewBodyAppearance && onCommitBodyAppearance)
        items.push({
          id: 'color',
          label: 'Color and opacity…',
          icon: <Palette size={14} />,
          run: () => setAppearanceBodyId(body.bodyId)
        });
      if (onIsolateBody)
        items.push({
          id: 'isolate',
          label: state.isolated ? 'Exit isolation' : 'Isolate',
          icon: <Scan size={14} />,
          run: () => onIsolateBody(body.bodyId)
        });
      items.push({
        id: 'hide',
        label: state.hidden ? 'Show' : 'Hide',
        icon: state.hidden ? <Eye size={14} /> : <EyeOff size={14} />,
        run: () => onToggleBodyVisibility(body.bodyId)
      });
    }
    return { id: body.bodyId, heading: body.name, items };
  }

  function renderFolder(folder: ObjectFolder, depth: number): ReactNode[] {
    const expanded = !collapsedFolders.collapsed.has(folder.id);
    const bodyIds = folderBodyIds(folder.id);
    const allHidden =
      bodyIds.length > 0 && bodyIds.every((id) => hiddenBodyIds.has(id));
    const allSelected =
      bodyIds.length > 0 && bodyIds.every((id) => selectedBodyIds.includes(id));
    const editable = foldersEditable;
    const menu = folderMenu(folder, bodyIds, allHidden);
    const icon = expanded ? (
      <FolderOpen size={13} aria-hidden="true" />
    ) : (
      <Folder size={13} aria-hidden="true" />
    );
    const row = (
      <div
        key={`folder-${folder.id}`}
        className={`object-row object-folder-row${allSelected ? ' selected' : ''}${allHidden ? ' hidden-body' : ''}${dropTarget === folder.id ? ' drop-target' : ''}${liveOnlyFolder(folder.id) ? ' is-live-only' : ''}`}
        role="listitem"
        style={depthStyle(depth)}
        draggable={editable && renamingFolderId !== folder.id}
        onDragStart={(event) =>
          startDrag(event, { bodyIds: [], folderIds: [folder.id] }, folder.name)
        }
        onDragEnd={endDrag}
        onContextMenu={(event) => rowMenu.openAt(event, menu)}
        {...dropZone(folder.id)}
      >
        <button
          type="button"
          className="object-folder-toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} folder ${folder.name}`}
          onClick={() => collapsedFolders.toggle(folder.id)}
        >
          <ChevronRight
            size={12}
            className="disclosure-chevron"
            aria-hidden="true"
          />
        </button>
        {editable && renamingFolderId === folder.id ? (
          <ObjectRenameField
            name={folder.name}
            label={`Rename folder ${folder.name}`}
            icon={icon}
            onCommit={(name) => objectFolderActions?.rename(folder.id, name)}
            onDone={(refocus) => {
              setRenamingFolderId(null);
              if (refocus)
                focusRow(`[data-folder-row="${CSS.escape(folder.id)}"]`);
            }}
          />
        ) : (
          <button
            type="button"
            className="body-row-main"
            data-folder-row={folder.id}
            aria-pressed={allSelected}
            aria-keyshortcuts={editable ? 'F2' : undefined}
            title={`${folder.name} — click to select its bodies${editable ? ', drag to move, double-click or F2 to rename' : ''}`}
            onClick={(event) =>
              objectFolderActions?.selectBodies(
                bodyIds,
                event.shiftKey || event.metaKey || event.ctrlKey
              )
            }
            onDoubleClick={() => {
              if (editable) setRenamingFolderId(folder.id);
            }}
            onKeyDown={(event) => {
              if (editable && event.key === 'F2') {
                event.preventDefault();
                setRenamingFolderId(folder.id);
              }
            }}
          >
            <span className="feature-icon">{icon}</span>
            <span className="feature-name">{folder.name}</span>
            <span className="feature-flag">{bodyIds.length}</span>
            {liveOnlyFolder(folder.id) ? LIVE_ONLY_FLAG : null}
          </button>
        )}
        {actionsInMenu ? (
          menu.items.length > 0 && moreButton(folder.name, menu)
        ) : (
          <>
            {editable && (
              <span className="row-hover-actions">
                {renamingFolderId !== folder.id && (
                  <button
                    type="button"
                    className="row-visibility object-rename"
                    title={`Rename folder ${folder.name} (F2)`}
                    aria-label={`Rename folder ${folder.name}`}
                    onClick={() => setRenamingFolderId(folder.id)}
                  >
                    <Pencil size={12} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="row-visibility object-folder-delete"
                  title={`Delete folder ${folder.name} — what it holds moves up a level`}
                  aria-label={`Delete folder ${folder.name}`}
                  onClick={() => objectFolderActions?.remove(folder.id)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {bodyIds.length > 0 && (
              <button
                type="button"
                className={`row-visibility${allHidden ? ' is-hidden' : ''}`}
                title={
                  allHidden
                    ? `Show folder ${folder.name}`
                    : `Hide folder ${folder.name}`
                }
                aria-label={
                  allHidden
                    ? `Show folder ${folder.name}`
                    : `Hide folder ${folder.name}`
                }
                aria-pressed={allHidden}
                onClick={() =>
                  objectFolderActions?.setBodiesHidden(bodyIds, !allHidden)
                }
              >
                {allHidden ? (
                  <EyeOff size={12} aria-hidden="true" />
                ) : (
                  <Eye size={12} aria-hidden="true" />
                )}
              </button>
            )}
          </>
        )}
      </div>
    );
    return expanded
      ? [row, ...renderFolderChildren(folder.id, depth + 1)]
      : [row];
  }

  function renderBodyRow(body: DerivedBodyRepresentation, depth = 0) {
    const hidden = hiddenBodyIds.has(body.bodyId);
    const selected = selectedBodyIds.includes(body.bodyId);
    const isolated = isolatedBodyId === body.bodyId;
    // A consumed body is history's input, not a thing the user still has:
    // it keeps the name it had when it was combined. A row a command lists
    // only to pick from (U11) acts on nothing either.
    const live = !body.consumed && !pickOnlyBodyIds?.has(body.bodyId);
    const renamable = Boolean(onRenameBody) && live;
    const appearanceOpen =
      appearanceBodyId === body.bodyId &&
      Boolean(onPreviewBodyAppearance && onCommitBodyAppearance) &&
      live;
    const preview =
      bodyAppearancePreview?.bodyId === body.bodyId
        ? bodyAppearancePreview
        : null;
    const color = preview?.color ?? body.color ?? DEFAULT_BODY_COLOR;
    const menu = bodyMenu(body, { live, hidden, isolated });
    const draggable =
      foldersEditable &&
      live &&
      renamingBodyId !== body.bodyId &&
      !appearanceOpen;
    return (
      <WindowedRow
        enabled={bodies.length > WINDOWED_ROW_THRESHOLD}
        pinned={selected || appearanceOpen || renamingBodyId === body.bodyId}
        key={body.bodyId}
        className={`body-row ${selected ? 'selected' : ''} ${body.consumed ? 'consumed' : ''} ${hidden ? 'hidden-body' : ''}${bodyArrivals.has(body.bodyId) ? ' is-arrival' : ''}${liveOnlyBody(body.bodyId) ? ' is-live-only' : ''}`}
        role="listitem"
        style={depth > 0 ? depthStyle(depth) : undefined}
        draggable={draggable}
        onDragStart={(event) => {
          // A selected body carries the rest of the selection with it.
          const bodyIds =
            selected && selectedBodyIds.length > 1
              ? (selectedBodyIds as BodyId[]).filter((id) =>
                  allLiveBodyIds.has(id)
                )
              : [body.bodyId];
          startDrag(event, { bodyIds, folderIds: [] }, body.name);
        }}
        onDragEnd={endDrag}
        onContextMenu={(event) => rowMenu.openAt(event, menu)}
      >
        {(expanded) => (
          <>
            {renamable && renamingBodyId === body.bodyId ? (
              <ObjectRenameField
                name={body.name}
                label={`Rename body ${body.name}`}
                icon={bodyIcon(body)}
                onCommit={(name) => onRenameBody?.(body.bodyId, name)}
                onDone={(refocus) => {
                  setRenamingBodyId(null);
                  if (refocus)
                    focusRow(`[data-body-row="${CSS.escape(body.bodyId)}"]`);
                }}
              />
            ) : (
              <button
                type="button"
                className="body-row-main"
                data-body-row={body.bodyId}
                aria-pressed={selected}
                aria-keyshortcuts={renamable ? 'F2' : undefined}
                title={`${body.name}${body.consumed ? ' — combined into a later feature' : ''} — click to select, ⇧click to add${draggable ? ', drag into a folder' : ''}${renamable ? ', double-click or F2 to rename' : ''}`}
                onClick={(event) => {
                  setAppearanceBodyId(null);
                  onSelectBody(
                    body.bodyId,
                    event.shiftKey || event.metaKey || event.ctrlKey
                  );
                }}
                onDoubleClick={() => {
                  if (renamable) setRenamingBodyId(body.bodyId);
                }}
                onKeyDown={(event) => {
                  if (renamable && event.key === 'F2') {
                    event.preventDefault();
                    setRenamingBodyId(body.bodyId);
                  }
                }}
              >
                {expanded && (
                  <span className="feature-icon">{bodyIcon(body)}</span>
                )}
                <span className="feature-name">{body.name}</span>
                {liveOnlyBody(body.bodyId) ? LIVE_ONLY_FLAG : null}
              </button>
            )}
            {live && !actionsInMenu && (
              // Over the end of the name while the row is in use, so at rest
              // the name has the whole row and the swatches one column at
              // the panel's edge.
              <span className="row-hover-actions">
                {renamable && renamingBodyId !== body.bodyId && (
                  // Double-click alone is not enough: the first click selects, and
                  // the Inspector that opens for the selection can move the row
                  // before the second click lands.
                  <button
                    type="button"
                    className="row-visibility object-rename"
                    title={`Rename body ${body.name} (F2)`}
                    aria-label={`Rename body ${body.name}`}
                    onClick={() => setRenamingBodyId(body.bodyId)}
                  >
                    {expanded && RENAME_ICON}
                  </button>
                )}
                {live && onIsolateBody && (
                  <button
                    type="button"
                    className={`row-visibility${isolated ? ' is-active' : ''}`}
                    title={isolated ? 'Exit isolation' : `Isolate ${body.name}`}
                    aria-label={
                      isolated
                        ? `Exit isolation of ${body.name}`
                        : `Isolate body ${body.name}`
                    }
                    aria-pressed={isolated}
                    onClick={() => onIsolateBody(body.bodyId)}
                  >
                    {expanded && ISOLATE_ICON}
                  </button>
                )}
                {live && (
                  <button
                    type="button"
                    className={`row-visibility ${hidden ? 'is-hidden' : ''}`}
                    title={
                      hidden
                        ? `Show body ${body.name}`
                        : `Hide body ${body.name}`
                    }
                    aria-label={
                      hidden
                        ? `Show body ${body.name}`
                        : `Hide body ${body.name}`
                    }
                    aria-pressed={hidden}
                    onClick={() => onToggleBodyVisibility(body.bodyId)}
                  >
                    {expanded && (hidden ? HIDDEN_ICON : SHOWN_ICON)}
                  </button>
                )}
              </span>
            )}
            {live && (
              <button
                type="button"
                className="object-color-swatch"
                ref={appearanceOpen ? appearanceAnchorRef : undefined}
                data-body-color={body.bodyId}
                aria-label={`Change color of ${body.name}`}
                aria-expanded={appearanceOpen}
                aria-controls={
                  appearanceOpen ? `body-appearance-${body.bodyId}` : undefined
                }
                disabled={!onPreviewBodyAppearance || !onCommitBodyAppearance}
                title={`${body.name}: ${color}${!onCommitBodyAppearance ? ' — editing unavailable' : ' — color and opacity'}`}
                style={{ '--body-color': color } as CSSProperties}
                onClick={() =>
                  setAppearanceBodyId(appearanceOpen ? null : body.bodyId)
                }
              />
            )}
            {live && actionsInMenu && expanded && moreButton(body.name, menu)}
            {appearanceOpen &&
              onPreviewBodyAppearance &&
              onCommitBodyAppearance && (
                <BodyAppearanceEditor
                  body={body}
                  anchorRef={appearanceAnchorRef}
                  onPreview={onPreviewBodyAppearance}
                  onCommit={(patch) =>
                    onCommitBodyAppearance(body.bodyId, patch)
                  }
                  onDismiss={(restoreFocus) => {
                    // Pin secondary controls through the dismissal commit even
                    // when the editor's row has scrolled outside the window.
                    if (restoreFocus)
                      globalThis.document
                        .querySelector<HTMLElement>(
                          `[data-body-row="${CSS.escape(body.bodyId)}"]`
                        )
                        ?.focus({ preventScroll: true });
                    setAppearanceBodyId(null);
                    if (restoreFocus)
                      focusRow(
                        `[data-body-color="${CSS.escape(body.bodyId)}"]`
                      );
                  }}
                />
              )}
          </>
        )}
      </WindowedRow>
    );
  }

  return (
    <>
      {previewNote && (
        <p className="model-preview-note" role="note">
          {PREVIEW_NOTE_ICON}
          <span>{previewNote}</span>
        </p>
      )}
      {/* Find and the type filter share one row: two full-width rows of
          controls stood above a list that was often one row long. */}
      <div className="object-toolbar">
        <div className="object-filter object-filter-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            aria-label="Find an object by name"
            placeholder="Find objects"
            value={objectQuery}
            onChange={(event) => setObjectQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && objectQuery) {
                event.preventDefault();
                event.stopPropagation();
                setObjectQuery('');
              }
            }}
          />
          {foldersEditable && document && (
            <button
              type="button"
              className="object-folder-new"
              aria-label="New folder"
              title="New folder — the selected bodies go into it"
              onClick={createFolder}
            >
              <FolderPlus size={13} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="object-filter object-filter-type">
          <Layers size={13} aria-hidden="true" />
          <select
            aria-label="Filter objects by type"
            value={objectFilter}
            onChange={(event) => setObjectFilter(event.target.value)}
          >
            <option value="all">All objects</option>
            <option value="bodies">Bodies</option>
            <option value="sketches">Sketches</option>
            <option value="planes">Planes</option>
            <option value="axes">Axes</option>
            <option value="images">Images</option>
          </select>
        </div>
      </div>
      <div
        className="feature-list"
        role="list"
        aria-label="Objects"
        {...rowEnter}
      >
        {filteredCount === 0 && !geometryPending && (
          <p className="muted sidebar-hint" role="listitem">
            {emptyHint(
              objectNeedle
                ? `No objects match “${objectQuery.trim()}”.`
                : // A file on its way in brings bodies, never planes, axes,
                  // images or sketches of its own.
                  incoming &&
                    (objectFilter === 'all' || objectFilter === 'bodies')
                  ? `${incoming.verb} ${incoming.fileName}. Its objects appear here once it’s built.`
                  : objectFilter === 'all'
                    ? 'No objects yet. Create a body or sketch to get started.'
                    : objectFilter === 'bodies'
                      ? 'No bodies yet. Create a primitive or extrude a sketch.'
                      : objectFilter === 'planes'
                        ? 'No planes yet. Use Plane to offset one from a plane or face.'
                        : objectFilter === 'axes'
                          ? 'No axes yet. Use Axis to run one through points, an edge or a cylinder.'
                          : objectFilter === 'images'
                            ? 'No images yet. Use Image to place a picture on a plane or face.'
                            : 'No sketches yet. Start a sketch on a plane or face.'
            )}
          </p>
        )}
        {showBodies &&
          (treeShown
            ? renderFolderChildren(null, 0)
            : liveBodies.map((body) => renderBodyRow(body)))}
        {drag && treeShown && (
          // Only while dragging: the way out of every folder.
          <div
            role="listitem"
            className={`object-drop-root${dropTarget === ROOT_DROP ? ' drop-target' : ''}`}
            {...dropZone(null)}
          >
            Move to top level
          </div>
        )}
        {showSketches &&
          sketches.map((sketch) => {
            if (sketch.data.featureKind !== 'sketch') return null;
            const sketchId = sketch.data.sketchId;
            const hidden = hiddenSketchIds.has(sketchId);
            const selected =
              selectedFeatureNodeId === sketch.id ||
              selectedSketchProfileId === sketchId;
            // I01: what the sketch projects from the model, and how.
            const sketchNode = document
              ? findSketch(document, sketchId)
              : undefined;
            const projections =
              document && sketchNode
                ? sketchProjectionRows(document, sketchNode)
                : [];
            const broken = projections.filter(
              (row) => row.state === 'broken'
            ).length;
            return [
              <div
                key={sketch.id}
                className={`object-row${selected ? ' selected' : ''}${hidden ? ' hidden-body' : ''}${sketchArrivals.has(sketch.id) ? ' is-arrival' : ''}${liveOnlyFeature(sketch.featureId) ? ' is-live-only' : ''}`}
                role="listitem"
              >
                <button
                  type="button"
                  className="body-row-main"
                  aria-pressed={selected}
                  title={`${sketch.name} — click to select sketch`}
                  onClick={() => onSelectFeature(sketch.id)}
                >
                  <span className="feature-icon">
                    <PenLine size={13} aria-hidden="true" />
                  </span>
                  <span className="feature-name">{sketch.name}</span>
                  {liveOnlyFeature(sketch.featureId) ? (
                    LIVE_ONLY_FLAG
                  ) : broken > 0 && !geometryPending ? (
                    <span
                      className="feature-flag error"
                      title="A projection lost its edge. Open the sketch to re-pick or unlink."
                    >
                      broken projection
                    </span>
                  ) : projections.length > 0 ? (
                    <span className="feature-flag">
                      {projections.length} projected
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className={`row-visibility${hidden ? ' is-hidden' : ''}`}
                  title={
                    hidden
                      ? `Show sketch ${sketch.name}`
                      : `Hide sketch ${sketch.name}`
                  }
                  aria-label={
                    hidden
                      ? `Show sketch ${sketch.name}`
                      : `Hide sketch ${sketch.name}`
                  }
                  aria-pressed={hidden}
                  onClick={() => onToggleSketchVisibility(sketchId)}
                >
                  {hidden ? (
                    <EyeOff size={12} aria-hidden="true" />
                  ) : (
                    <Eye size={12} aria-hidden="true" />
                  )}
                </button>
              </div>,
              ...projections.map((row) => {
                const role = projectionRoleLabel(row);
                const name = `Projected ${row.objectKind}`;
                return (
                  <div
                    key={`${sketch.id}:${row.objectId}`}
                    className="object-row projection-row"
                    role="listitem"
                    aria-label={`${name}: ${role}`}
                    title={row.reason ? `${role}: ${row.reason}` : role}
                  >
                    <span className="feature-icon">
                      {row.mode === 'linked' ? (
                        <Link2 size={12} aria-hidden="true" />
                      ) : (
                        <Link2Off size={12} aria-hidden="true" />
                      )}
                    </span>
                    <span className="feature-name">
                      {name}
                      {row.sourceName ? ` · ${row.sourceName}` : ''}
                    </span>
                    <span
                      className={`feature-flag${row.state === 'broken' && !geometryPending ? ' error' : ''}`}
                    >
                      {row.mode === 'unlinked'
                        ? 'independent'
                        : row.state === 'broken' && !geometryPending
                          ? 'broken'
                          : 'linked'}
                    </span>
                  </div>
                );
              })
            ];
          })}
        {planes.map((plane) => {
          const hidden = hiddenDatumIds?.has(plane.featureId) ?? false;
          const selected = selectedFeatureNodeId === plane.nodeId;
          const noun = plane.datum === 'axis' ? 'axis' : 'plane';
          const used =
            plane.dependents.length === 0
              ? 'Not used yet'
              : `Used by ${plane.dependents.join(', ')}`;
          return (
            <div
              key={plane.nodeId}
              className={`object-row${selected ? ' selected' : ''}${hidden ? ' hidden-body' : ''}${liveOnlyFeature(plane.featureId) ? ' is-live-only' : ''}`}
              role="listitem"
            >
              <button
                type="button"
                className="body-row-main"
                aria-pressed={selected}
                aria-description={`${plane.description ?? `Datum ${noun}`}. ${used}.`}
                title={`${plane.name} — ${plane.description ?? `datum ${noun}`} · ${used}`}
                onClick={() => onSelectFeature(plane.nodeId)}
              >
                <span className="feature-icon">
                  {plane.datum === 'axis' ? (
                    <Axis3d size={13} aria-hidden="true" />
                  ) : (
                    <SquareDashed size={13} aria-hidden="true" />
                  )}
                </span>
                <span className="feature-name">{plane.name}</span>
                {liveOnlyFeature(plane.featureId) ? (
                  LIVE_ONLY_FLAG
                ) : plane.suppressed ? (
                  <span className="feature-flag">suppressed</span>
                ) : !plane.resolved && !geometryPending ? (
                  <span className="feature-flag error">unresolved</span>
                ) : plane.dependents.length > 0 ? (
                  <span className="feature-flag">
                    {plane.dependents.length} use
                    {plane.dependents.length === 1 ? '' : 's'}
                  </span>
                ) : null}
              </button>
              {onHiddenDatumIdsChange ? (
                <button
                  type="button"
                  className={`row-visibility${hidden ? ' is-hidden' : ''}`}
                  title={
                    hidden
                      ? `Show ${noun} ${plane.name}`
                      : `Hide ${noun} ${plane.name}`
                  }
                  aria-label={
                    hidden
                      ? `Show ${noun} ${plane.name}`
                      : `Hide ${noun} ${plane.name}`
                  }
                  aria-pressed={hidden}
                  onClick={() => {
                    const next = new Set(hiddenDatumIds);
                    if (hidden) next.delete(plane.featureId);
                    else next.add(plane.featureId);
                    onHiddenDatumIdsChange(next);
                  }}
                >
                  {hidden ? (
                    <EyeOff size={12} aria-hidden="true" />
                  ) : (
                    <Eye size={12} aria-hidden="true" />
                  )}
                </button>
              ) : null}
            </div>
          );
        })}
        {images.map((image) => {
          const hidden = hiddenReferenceImageIds?.has(image.imageId) ?? false;
          const selected = selectedReferenceImageId === image.imageId;
          // #2343: a picture its datum cannot carry says so, apart from the
          // eye, which is only the user's own show or hide.
          const datumState = document
            ? referenceImageDatumState(document, image.plane)
            : null;
          const unavailable =
            datumState &&
            (datumState.state !== 'unresolved' || !geometryPending)
              ? datumState
              : null;
          return (
            <div
              key={image.imageId}
              className={`object-row${selected ? ' selected' : ''}${hidden ? ' hidden-body' : ''}${liveOnlyImage(image.imageId) ? ' is-live-only' : ''}`}
              role="listitem"
            >
              <button
                type="button"
                className="body-row-main"
                aria-pressed={selected}
                aria-description={`Reference image. Not part of the model or its exports.${unavailable ? ` ${referenceImageDatumNote(unavailable)}` : ''}`}
                title={`${image.name} — reference image · click to place, scale or fade it`}
                onClick={() => onSelectReferenceImage?.(image.imageId)}
              >
                <span className="feature-icon">
                  <ImageIcon size={13} aria-hidden="true" />
                </span>
                <span className="feature-name">{image.name}</span>
                {liveOnlyImage(image.imageId) ? (
                  LIVE_ONLY_FLAG
                ) : unavailable ? (
                  <span
                    className={`feature-flag${unavailable.state === 'deleted' || unavailable.state === 'unresolved' ? ' error' : ''}`}
                    title={referenceImageDatumNote(unavailable)}
                  >
                    {unavailable.state === 'rolled-back'
                      ? 'plane rolled back'
                      : `plane ${unavailable.state}`}
                  </span>
                ) : null}
              </button>
              {onHiddenReferenceImageIdsChange ? (
                <button
                  type="button"
                  className={`row-visibility${hidden ? ' is-hidden' : ''}`}
                  title={
                    hidden
                      ? `Show image ${image.name}`
                      : `Hide image ${image.name}`
                  }
                  aria-label={
                    hidden
                      ? `Show image ${image.name}`
                      : `Hide image ${image.name}`
                  }
                  aria-pressed={hidden}
                  onClick={() => {
                    const next = new Set(hiddenReferenceImageIds);
                    if (hidden) next.delete(image.imageId);
                    else next.add(image.imageId);
                    onHiddenReferenceImageIdsChange(next);
                  }}
                >
                  {hidden ? (
                    <EyeOff size={12} aria-hidden="true" />
                  ) : (
                    <Eye size={12} aria-hidden="true" />
                  )}
                </button>
              ) : null}
            </div>
          );
        })}
        {onPmiCommand && objectFilter === 'all' ? (
          <Suspense fallback={null}>
            <PmiRows
              document={document}
              editable={foldersEditable}
              representations={representations}
              hiddenBodyIds={hiddenBodyIds}
              failedFeatureIds={failedFeatureIds}
              bodyNames={
                new Map(
                  Object.values(document?.nodes ?? {}).flatMap((node) =>
                    node.kind === 'body' ? [[node.bodyId, node.name]] : []
                  )
                )
              }
              onCommand={onPmiCommand}
              liveOnlyTag={(pmiId) =>
                liveOnlyPmi(pmiId) ? LIVE_ONLY_FLAG : null
              }
            />
          </Suspense>
        ) : null}
        {showBodies && consumedBodies.length > 0 && (
          <div role="listitem">
            <button
              type="button"
              className="consumed-toggle"
              aria-expanded={showConsumed}
              onClick={() => setShowConsumed((current) => !current)}
              title={
                showConsumed
                  ? 'Hide the earlier bodies this model was built from'
                  : 'Show the earlier bodies combined into later features'
              }
            >
              <ChevronRight
                size={12}
                className="disclosure-chevron"
                aria-hidden="true"
              />
              <span>
                {consumedBodies.length} source{' '}
                {consumedBodies.length === 1 ? 'body' : 'bodies'}
              </span>
            </button>
          </div>
        )}
        {showBodies &&
          showConsumed &&
          consumedBodies.map((body) => renderBodyRow(body))}
      </div>
      {rowMenu.menu}
    </>
  );
}
