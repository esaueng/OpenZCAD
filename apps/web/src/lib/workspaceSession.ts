import type {
  DisplayMode,
  ProjectionMode,
  ViewerSettings,
  ViewportCameraState
} from '@openzcad/viewport';
import type { UnitSystem } from '@openzcad/shared';
import { isStoredSectionView, storableSectionView } from './storedSectionView';
import { isStoredUnit } from './storedUnitView';

export type { ViewportCameraState };

type Vector3Tuple = ViewportCameraState['position'];

interface HiddenReferences {
  datumIds: string[];
  imageIds: string[];
}

export const WORKSPACE_SESSION_STORAGE_KEY = 'openzcad-workspace-session:v1';

const WORKSPACE_SESSION_VERSION = 1;
const MAX_SAVED_PROJECT_VIEWS = 20;

/**
 * The camera pose lives with the camera controller that produces it; this
 * module only persists it alongside the rest of the session.
 */

export interface ProjectViewState {
  camera: ViewportCameraState | null;
  projection: ProjectionMode;
  settings: ViewerSettings;
  hiddenBodyIds: string[];
  /**
   * Sketches shown or hidden by hand, by sketch id. Absent from views
   * written before it, and from the cross-device resume state, which keeps
   * this device's own choices; an id with no entry follows the default.
   */
  sketchVisibility?: Record<string, boolean>;
  /** Datum and image visibility choices kept on this device. */
  hiddenReferences?: HiddenReferences;
  /**
   * I03: the stored unit the camera and section lengths are in. A view
   * read back in another unit (the project was converted since, here or on
   * another device) is rescaled before it is shown. Absent from views
   * written before it, which are taken to be in the project's unit.
   */
  units?: UnitSystem;
}

interface StoredProjectView extends ProjectViewState {
  updatedAt: number;
}

interface WorkspaceSession {
  version: typeof WORKSPACE_SESSION_VERSION;
  activeProjectId: string | null;
  /**
   * Bumped by every pointer write, so a snapshot sees a write that left the
   * same id behind (A→B→A, or a second return home). Sessions written before
   * it, or by hand, read as 0; the id comparison still catches those.
   */
  pointerRevision: number;
  views: Record<string, StoredProjectView>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The reopen pointer belongs to a tab; project views remain device-wide.
 * Seed a new tab from the existing device pointer once, then keep even an
 * explicit null (the library) across reloads, regardless of other tabs.
 */
function defaultActiveProjectStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    const storage = window.sessionStorage;
    if (storage.getItem(WORKSPACE_SESSION_STORAGE_KEY) === null) {
      const { activeProjectId, pointerRevision } =
        readSession(defaultStorage());
      if (
        !writeSession(
          { ...emptySession(), activeProjectId, pointerRevision },
          storage
        )
      )
        return null;
    }
    return storage;
  } catch {
    return null;
  }
}

/** Keep the last-opened fallback for new tabs and older clients. */
function rememberDeviceProject(projectId: string | null): void {
  const storage = defaultStorage();
  writeSession(withPointer(readSession(storage), projectId), storage);
}

function emptySession(): WorkspaceSession {
  return {
    version: WORKSPACE_SESSION_VERSION,
    activeProjectId: null,
    pointerRevision: 0,
    views: {}
  };
}

function isVector3Tuple(value: unknown): value is Vector3Tuple {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) =>
      typeof component === 'number' ? Number.isFinite(component) : false
    )
  );
}

function isProjectionMode(value: unknown): value is ProjectionMode {
  return value === 'perspective' || value === 'orthographic';
}

function isDisplayMode(value: unknown): value is DisplayMode {
  return (
    value === 'shaded-edges' || value === 'shaded' || value === 'wireframe'
  );
}

/**
 * At most this many per project, the newest kept; sketch ids are short, the
 * session small.
 */
const MAX_SKETCH_VISIBILITY_ENTRIES = 500;

/** Only well-formed entries survive; a bad map reads as no choices made. */
function parseSketchVisibility(
  value: unknown
): Record<string, boolean> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(
      (entry): entry is [string, boolean] =>
        entry[0].length > 0 &&
        entry[0].length <= 200 &&
        typeof entry[1] === 'boolean'
    )
    .slice(-MAX_SKETCH_VISIBILITY_ENTRIES);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function parseHiddenReferences(value: unknown): HiddenReferences | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { datumIds, imageIds } = value as Partial<HiddenReferences>;
  const readIds = (ids: unknown): string[] =>
    Array.isArray(ids)
      ? ids.filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        )
      : [];
  const hidden = { datumIds: readIds(datumIds), imageIds: readIds(imageIds) };
  return hidden.datumIds.length || hidden.imageIds.length ? hidden : undefined;
}

/** A recorded field of view, or nothing: a bad one reads as unrecorded. */
function withFieldOfView(
  value: unknown
): Pick<ViewportCameraState, 'fieldOfView'> {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value < 180
    ? { fieldOfView: value }
    : {};
}

/**
 * A recorded camera up, or nothing: a pose without one (or with an unusable
 * one) restores right way up, as every pose did before it was recorded.
 */
function withUp(value: unknown): Pick<ViewportCameraState, 'up'> {
  return isVector3Tuple(value) && Math.hypot(...value) > 1e-9
    ? { up: [...value] }
    : {};
}

function parseStoredView(value: unknown): StoredProjectView | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Partial<StoredProjectView>;
  const camera = candidate.camera;
  const settings = candidate.settings;
  if (
    (camera !== null &&
      (!camera ||
        !isVector3Tuple(camera.position) ||
        !isVector3Tuple(camera.target) ||
        !Number.isFinite(camera.orthographicZoom) ||
        camera.orthographicZoom <= 0 ||
        (camera.orthographicHalfHeight !== undefined &&
          (!Number.isFinite(camera.orthographicHalfHeight) ||
            camera.orthographicHalfHeight <= 0)))) ||
    !isProjectionMode(candidate.projection) ||
    !settings ||
    typeof settings.showGrid !== 'boolean' ||
    !isDisplayMode(settings.displayMode) ||
    !Array.isArray(candidate.hiddenBodyIds) ||
    !candidate.hiddenBodyIds.every((id) => typeof id === 'string') ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return null;
  }
  const hiddenReferences = parseHiddenReferences(candidate.hiddenReferences);
  return {
    camera: camera && {
      position: [...camera.position],
      target: [...camera.target],
      orthographicZoom: camera.orthographicZoom,
      orthographicHalfHeight: camera.orthographicHalfHeight,
      ...withFieldOfView(camera.fieldOfView),
      ...withUp(camera.up)
    },
    projection: candidate.projection,
    settings: {
      ...withoutMalformedSection(settings),
      ...(settings.xray === undefined || typeof settings.xray === 'boolean'
        ? {}
        : { xray: false })
    },
    hiddenBodyIds: [...candidate.hiddenBodyIds],
    ...withSketchVisibility(parseSketchVisibility(candidate.sketchVisibility)),
    ...(hiddenReferences ? { hiddenReferences } : {}),
    ...(isStoredUnit(candidate.units) ? { units: candidate.units } : {}),
    updatedAt: candidate.updatedAt
  };
}

/**
 * The settings without a section cut this client cannot make (a malformed
 * plane, offset, source or basis): the rest of the view still loads, and the
 * cut is simply off rather than placed on garbage.
 */
function withoutMalformedSection(settings: ViewerSettings): ViewerSettings {
  if (
    settings.sectionView === undefined ||
    isStoredSectionView(settings.sectionView)
  ) {
    return settings;
  }
  const { sectionView: _malformed, ...rest } = settings;
  return rest;
}

/**
 * The settings as they are written: a face, datum or sketch cut whose basis
 * is gone is kept as the axis cut it shows, so the next load restores that
 * cut rather than dropping it (see `storableSectionView`).
 */
function withStorableSection(settings: ViewerSettings): ViewerSettings {
  if (settings.sectionView === undefined) return settings;
  const section = storableSectionView(settings.sectionView);
  if (section === settings.sectionView) return settings;
  const { sectionView: _unusable, ...rest } = settings;
  return section ? { ...rest, sectionView: section } : rest;
}

function withSketchVisibility(
  visibility: Record<string, boolean> | undefined
): Pick<ProjectViewState, 'sketchVisibility'> {
  return visibility ? { sketchVisibility: { ...visibility } } : {};
}

function readSession(
  storage: StorageLike | null,
  requireReadable = false
): WorkspaceSession {
  if (!storage) {
    return emptySession();
  }
  try {
    const raw = storage.getItem(WORKSPACE_SESSION_STORAGE_KEY);
    if (!raw) {
      return emptySession();
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceSession>;
    if (
      parsed.version !== WORKSPACE_SESSION_VERSION ||
      !parsed.views ||
      typeof parsed.views !== 'object'
    ) {
      return emptySession();
    }
    const views = Object.fromEntries(
      Object.entries(parsed.views).flatMap(([projectId, view]) => {
        const valid = parseStoredView(view);
        return projectId && valid ? [[projectId, valid] as const] : [];
      })
    );
    return {
      version: WORKSPACE_SESSION_VERSION,
      activeProjectId:
        typeof parsed.activeProjectId === 'string'
          ? parsed.activeProjectId
          : null,
      pointerRevision:
        typeof parsed.pointerRevision === 'number' &&
        Number.isSafeInteger(parsed.pointerRevision) &&
        parsed.pointerRevision >= 0
          ? parsed.pointerRevision
          : 0,
      views
    };
  } catch (error) {
    if (requireReadable) throw error;
    return emptySession();
  }
}

function writeSession(
  session: WorkspaceSession,
  storage: StorageLike | null
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(WORKSPACE_SESSION_STORAGE_KEY, JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
}

function pointerMovedSince(
  session: WorkspaceSession,
  since: ActiveProjectSnapshot | undefined
): boolean {
  return Boolean(
    since &&
    (session.activeProjectId !== since.activeProjectId ||
      session.pointerRevision !== since.pointerRevision)
  );
}

function withPointer(
  session: WorkspaceSession,
  activeProjectId: string | null
): WorkspaceSession {
  return {
    ...session,
    activeProjectId,
    pointerRevision: session.pointerRevision + 1
  };
}

export function loadActiveProjectId(
  storage: StorageLike | null = defaultActiveProjectStorage()
): string | null {
  return readSession(storage).activeProjectId;
}

/**
 * What the active-project pointer held when an open began. Opening a project
 * awaits storage and the network before it records itself, and in that time
 * another navigation in this tab may have pointed its session somewhere newer.
 */
export interface ActiveProjectSnapshot {
  readonly activeProjectId: string | null;
  readonly pointerRevision: number;
}

export function snapshotActiveProject(
  storage: StorageLike | null = defaultActiveProjectStorage()
): ActiveProjectSnapshot {
  const { activeProjectId, pointerRevision } = readSession(storage);
  return { activeProjectId, pointerRevision };
}

/**
 * Points the session at `projectId`. Given the snapshot taken when the open
 * began, this is a compare-and-set: a pointer written since then, even back to
 * the same id, is a newer choice than this open, and is kept.
 */
export function rememberActiveProject(
  projectId: string,
  storage?: StorageLike | null,
  since?: ActiveProjectSnapshot
): boolean {
  const pointerStorage =
    storage === undefined ? defaultActiveProjectStorage() : storage;
  const session = readSession(pointerStorage);
  if (pointerMovedSince(session, since)) {
    // Already pointing here is success, but rewriting it would bump the
    // revision and make a newer open's snapshot look stale.
    return session.activeProjectId === projectId;
  }
  const saved = writeSession(withPointer(session, projectId), pointerStorage);
  if (saved && storage === undefined) rememberDeviceProject(projectId);
  return saved;
}

/** With a snapshot, keeps a pointer written since it, as remembering does. */
export function clearActiveProject(
  storage?: StorageLike | null,
  since?: ActiveProjectSnapshot
): boolean {
  const pointerStorage =
    storage === undefined ? defaultActiveProjectStorage() : storage;
  const session = readSession(pointerStorage);
  if (pointerMovedSince(session, since)) {
    return false;
  }
  const saved = writeSession(withPointer(session, null), pointerStorage);
  if (saved && storage === undefined) rememberDeviceProject(null);
  return saved;
}

/** Transfers device view state without changing its recorded camera or time. */
export function rekeyWorkspaceProject(
  sourceProjectId: string,
  targetProjectId: string,
  storage?: StorageLike | null,
  preserveSource = false
): boolean {
  const viewStorage = storage === undefined ? defaultStorage() : storage;
  // Capture this before moving the shared fallback: a tab without a pointer
  // must seed from the old identity, so it too follows an account adoption.
  const activeProjectId = storage === undefined ? loadActiveProjectId() : null;
  const session = readSession(viewStorage);
  const views = { ...session.views };
  if (views[sourceProjectId]) {
    views[targetProjectId] = views[sourceProjectId];
    if (!preserveSource) delete views[sourceProjectId];
  }
  const saved = writeSession(
    session.activeProjectId === sourceProjectId
      ? { ...withPointer(session, targetProjectId), views }
      : { ...session, views },
    viewStorage
  );
  if (storage === undefined && activeProjectId === sourceProjectId) {
    rememberActiveProject(targetProjectId);
  }
  return saved;
}

export function loadProjectView(
  projectId: string,
  storage: StorageLike | null = defaultStorage()
): ProjectViewState | null {
  const view = readSession(storage).views[projectId];
  if (!view) {
    return null;
  }
  return {
    camera: view.camera,
    projection: view.projection,
    settings: { ...view.settings },
    hiddenBodyIds: [...view.hiddenBodyIds],
    ...withSketchVisibility(view.sketchVisibility),
    ...(view.hiddenReferences
      ? { hiddenReferences: view.hiddenReferences }
      : {}),
    ...(view.units ? { units: view.units } : {})
  };
}

export function saveProjectView(
  projectId: string,
  view: ProjectViewState,
  storage: StorageLike | null = defaultStorage()
): boolean {
  const session = readSession(storage);
  const views = {
    ...session.views,
    [projectId]: {
      ...view,
      settings: withStorableSection(view.settings),
      updatedAt: Date.now()
    }
  };
  const limitedViews = Object.fromEntries(
    Object.entries(views)
      .sort((left, right) => left[1].updatedAt - right[1].updatedAt)
      .slice(-MAX_SAVED_PROJECT_VIEWS)
  );
  return writeSession({ ...session, views: limitedViews }, storage);
}

/**
 * I03: this device's remembered view of `projectId` was written in `units`
 * (the unit the device copy is stored in). Records that on a view written
 * before views recorded their unit, so it is still read in `units` after the
 * device copy is replaced by one converted elsewhere. A view that already
 * names a unit, or no view at all, is left alone; the view keeps its place in
 * the recency order. False only when the browser refused the write.
 */
export function stampProjectViewUnits(
  projectId: string,
  units: UnitSystem,
  storage: StorageLike | null = defaultStorage()
): boolean {
  if (!storage) return false;
  try {
    const session = readSession(storage, true);
    const view = session.views[projectId];
    if (!view || view.units) return true;
    return writeSession(
      {
        ...session,
        views: { ...session.views, [projectId]: { ...view, units } }
      },
      storage
    );
  } catch {
    return false;
  }
}
