import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Ellipsis,
  Eye,
  GitBranch,
  GitCompare,
  History,
  Pencil
} from 'lucide-react';
import {
  MAX_CHECKPOINT_NAME_LENGTH,
  checkpointLabel,
  type ProjectCheckpoint
} from '@openzcad/shared';
import {
  listLocalSaveStateCheckpoints,
  onLocalSaveStatesChanged
} from '../../lib/localProjectStore';
import {
  loadCheckpointThumbnails,
  onCheckpointThumbnailsChanged
} from '../../lib/checkpointThumbnails';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useInCompactShell } from '../compact/compactSlots';
import { useRowMenu, type RowMenuItem } from '../useRowMenu';
import type { ModelPanelSource } from './modelPanelProps';

/**
 * The save points Revisions lists: the document's own, merged with the ones
 * stored only on this device, oldest first.
 */
export interface RevisionCheckpoints {
  visible: ProjectCheckpoint[];
  /** The document's own checkpoints; the rest are device-only. */
  canonicalIds: ReadonlySet<string>;
  /** The device's stored save states for the open project. */
  local: ProjectCheckpoint[];
  /** L03: this device's card for each save point that has one. */
  thumbnails?: ReadonlyMap<string, string>;
}

/**
 * Loads this device's save states for the open project and keeps them current.
 * The panel's frame calls it, not the list, because the header counts what
 * it finds.
 */
export function useRevisionCheckpoints({
  projectId,
  checkpoints,
  restorableCheckpointIds
}: Pick<
  ModelPanelSource,
  'projectId' | 'checkpoints' | 'restorableCheckpointIds'
>): RevisionCheckpoints {
  const [localSaveStates, setLocalSaveStates] = useState<{
    projectId: string;
    checkpoints: ProjectCheckpoint[];
  } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void listLocalSaveStateCheckpoints(projectId)
        .catch(() => [])
        .then((stored) => {
          if (!cancelled && request === generation)
            setLocalSaveStates({ projectId, checkpoints: stored });
        });
    };
    refresh();
    const stop = onLocalSaveStatesChanged((storedProjectId) => {
      if (storedProjectId === projectId) refresh();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [projectId, restorableCheckpointIds]);
  const canonicalCheckpointIds = new Set(
    checkpoints.map((point) => point.checkpointId)
  );
  const localCheckpoints =
    localSaveStates && localSaveStates.projectId === projectId
      ? localSaveStates.checkpoints
      : [];
  const privateCheckpoints = localCheckpoints.filter(
    (point) => !canonicalCheckpointIds.has(point.checkpointId)
  );
  const visibleCheckpoints = privateCheckpoints.length
    ? [...checkpoints, ...privateCheckpoints].sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt)
      )
    : checkpoints;
  const thumbnails = useCheckpointThumbnails(
    visibleCheckpoints.map((point) => point.checkpointId)
  );
  return {
    visible: visibleCheckpoints,
    canonicalIds: canonicalCheckpointIds,
    local: localCheckpoints,
    thumbnails
  };
}

/** Loads this device's save-point cards and keeps them current. */
function useCheckpointThumbnails(
  checkpointIds: readonly string[]
): ReadonlyMap<string, string> {
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  // Keyed on the ids, not the array: a new array arrives on every render.
  const key = checkpointIds.join(' ');
  useEffect(() => {
    const ids = key ? key.split(' ') : [];
    let cancelled = false;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void loadCheckpointThumbnails(ids)
        .catch(() => new Map<string, string>())
        .then((loaded) => {
          if (!cancelled && request === generation) setThumbnails(loaded);
        });
    };
    refresh();
    const stop = onCheckpointThumbnailsChanged((checkpointId) => {
      if (ids.includes(checkpointId)) refresh();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [key]);
  return thumbnails;
}

/** The Revisions header count. */
export function revisionCount(revisions: RevisionCheckpoints): number {
  return revisions.visible.length;
}

/**
 * When a save point was made. A same-day save shows its time: Ctrl+S makes a
 * "Manual save" each time, and a list of identical names over identical dates
 * gave no way to tell them apart.
 */
function revisionTime(createdAt: string): string {
  const created = new Date(createdAt);
  return created.toDateString() === new Date().toDateString()
    ? created.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: false
      })
    : created.toLocaleDateString();
}

/**
 * The versions list's editor column (L03): "You" for the signed-in account's
 * own saves, else the name the save recorded. Null for a save made before
 * save points recorded their author.
 */
export function revisionEditor(
  checkpoint: ProjectCheckpoint,
  currentUserId: string | null | undefined
): string | null {
  const author = checkpoint.author;
  if (!author) return null;
  if (author.userId !== undefined && author.userId === currentUserId)
    return 'You';
  if (author.userId === undefined && !currentUserId) return 'You';
  return author.name ?? (author.userId ? 'A member' : 'Signed out');
}

/** The sync column: where this save point's model is stored. */
export function revisionSync(onDevice: boolean, inAccount: boolean): string {
  if (onDevice && inAccount) return 'Device and account';
  if (onDevice) return 'This device';
  if (inAccount) return 'Account';
  return 'Not stored';
}

/**
 * Where every save point in the list is stored, said once (`syncOnce`);
 * null where the rows say it better themselves (none of them stored).
 */
export function revisionSyncNote(sync: string): string | null {
  switch (sync) {
    case 'This device':
      return 'All stored on this device';
    case 'Account':
      return 'All stored in your account';
    case 'Device and account':
      return 'All stored on this device and in your account';
    default:
      return null;
  }
}

export type RevisionsPanelProps = Pick<
  ModelPanelSource,
  | 'documentVersion'
  | 'restorableCheckpointIds'
  | 'accountCheckpointIds'
  | 'currentUserId'
  | 'onRestoreCheckpoint'
  | 'onBranchCheckpoint'
  | 'onRenameCheckpoint'
  | 'onPreviewCheckpoint'
  | 'onCompareCheckpoint'
  | 'previewingCheckpointId'
> & {
  revisions: RevisionCheckpoints;
  /**
   * Where every save point is stored, said once above the list when all of
   * them are stored alike, instead of on each row (the compact sheet's
   * timeline: "This device" on every row, owner design review N9). A row
   * stored elsewhere still says so on its own row. Without it, a list stored
   * only here says nothing while signed out: there is nowhere else.
   */
  syncOnce?: boolean;
};

/** Names a save point in place of its row's name; Escape leaves it as it was. */
function RevisionRenameForm({
  checkpoint,
  onRename,
  onDone
}: {
  checkpoint: ProjectCheckpoint;
  onRename(checkpoint: ProjectCheckpoint, name: string): void;
  onDone(): void;
}) {
  const [name, setName] = useState(checkpointLabel(checkpoint));
  function submit(event: FormEvent) {
    event.preventDefault();
    onRename(checkpoint, name);
    onDone();
  }
  return (
    <form
      className="revision-rename"
      onSubmit={submit}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        className="revision-rename-input"
        aria-label={`Name for ${checkpointLabel(checkpoint)}`}
        value={name}
        maxLength={MAX_CHECKPOINT_NAME_LENGTH}
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onDone();
          }
        }}
      />
      <button type="submit" className="revision-action">
        Save
      </button>
      <button type="button" className="revision-action" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}

export function RevisionsPanel({
  documentVersion,
  restorableCheckpointIds,
  accountCheckpointIds,
  currentUserId,
  onRestoreCheckpoint,
  onBranchCheckpoint,
  onRenameCheckpoint,
  onPreviewCheckpoint,
  onCompareCheckpoint,
  previewingCheckpointId,
  revisions,
  syncOnce = false
}: RevisionsPanelProps) {
  const {
    visible: visibleCheckpoints,
    canonicalIds: canonicalCheckpointIds,
    local: localCheckpoints
  } = revisions;
  // The row a press opened: its details and labelled actions show without
  // hover (design review I82, I87).
  const [openId, setOpenId] = useState<string | null>(null);
  const openRowRef = useRef<HTMLDivElement>(null);
  // Opened near the foot of the list, a row grew past it.
  useEffect(() => {
    if (openId) openRowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [openId]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const rowMenu = useRowMenu();
  // Under a finger in the regular layout a row has one More button; the
  // sheet opens its rows instead.
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const inCompactShell = useInCompactShell();
  const actionsInMenu = coarsePointer && !inCompactShell;
  if (visibleCheckpoints.length === 0) {
    return (
      <p className="muted sidebar-hint">
        No save points yet. Save to start one.
      </p>
    );
  }
  const syncOf = (checkpoint: ProjectCheckpoint) =>
    revisionSync(
      localCheckpoints.some(
        (point) => point.checkpointId === checkpoint.checkpointId
      ),
      accountCheckpointIds?.has(checkpoint.checkpointId) ?? false
    );
  const syncs = new Set(visibleCheckpoints.map(syncOf));
  // Said once above the list only where it is the same for every row.
  const sharedSync = syncOnce && syncs.size === 1 ? [...syncs][0]! : null;
  const syncNote = sharedSync === null ? null : revisionSyncNote(sharedSync);
  // Signed in, it is news: these saves are not in the account.
  const onlyHere =
    !currentUserId && syncs.size === 1 && syncs.has('This device');
  const list = (
    <div className="revision-list">
      {[...visibleCheckpoints].reverse().map((checkpoint, index) => {
        // The save point the open document is currently sitting on.
        // Offering to restore what is already loaded would be a no-op
        // dressed up as an action.
        const canonical = canonicalCheckpointIds.has(checkpoint.checkpointId);
        const isCurrent =
          canonical && checkpoint.documentVersion === documentVersion;
        const onDevice = localCheckpoints.some(
          (point) => point.checkpointId === checkpoint.checkpointId
        );
        const inAccount =
          accountCheckpointIds?.has(checkpoint.checkpointId) ?? false;
        const stored =
          restorableCheckpointIds.has(checkpoint.checkpointId) || onDevice;
        const open = openId === checkpoint.checkpointId;
        const renaming =
          renamingId === checkpoint.checkpointId &&
          canonical &&
          !!onRenameCheckpoint;
        const detailsId = `revision-details-${checkpoint.checkpointId}`;
        const thumbnail = revisions.thumbnails?.get(checkpoint.checkpointId);
        const label = checkpointLabel(checkpoint);
        const previewing = previewingCheckpointId === checkpoint.checkpointId;
        const editor = revisionEditor(checkpoint, currentUserId);
        const device = checkpoint.author?.device;
        // Each part carries the separator after it, but the last.
        const meta = [
          editor ? { className: 'revision-editor', text: editor } : null,
          device ? { className: 'revision-device', text: device } : null,
          syncNote === null && !onlyHere
            ? {
                className: 'revision-sync',
                text: revisionSync(onDevice, inAccount)
              }
            : null
        ].filter((part) => part !== null);
        const canPreview =
          stored && !isCurrent && !!onPreviewCheckpoint && !previewing;
        const canCompare = stored && canonical && !!onCompareCheckpoint;
        const canRename = canonical && !!onRenameCheckpoint && !renaming;
        const menuItems: RowMenuItem[] = [];
        if (canPreview)
          menuItems.push({
            id: 'preview',
            label: 'Preview',
            icon: <Eye size={14} />,
            run: () => onPreviewCheckpoint(checkpoint)
          });
        if (stored && !isCurrent)
          menuItems.push({
            id: 'restore',
            label: 'Restore',
            icon: <History size={14} />,
            run: () => onRestoreCheckpoint(checkpoint)
          });
        if (stored)
          menuItems.push({
            id: 'branch',
            label: 'Branch into a new project',
            icon: <GitBranch size={14} />,
            run: () => onBranchCheckpoint(checkpoint)
          });
        if (canCompare)
          menuItems.push({
            id: 'compare',
            label: 'Compare…',
            icon: <GitCompare size={14} />,
            run: () => onCompareCheckpoint(checkpoint)
          });
        if (canRename)
          menuItems.push({
            id: 'rename',
            label: 'Rename',
            icon: <Pencil size={14} />,
            section: true,
            run: () => setRenamingId(checkpoint.checkpointId)
          });
        const menu = {
          id: checkpoint.checkpointId,
          heading: label,
          items: menuItems
        };
        return (
          <div
            key={checkpoint.checkpointId}
            ref={open ? openRowRef : null}
            onContextMenu={(event) => rowMenu.openAt(event, menu)}
            className={`revision-row${index === 0 ? ' latest' : ''}${open ? ' is-open' : ''}${previewing ? ' is-previewing' : ''}`}
            onClick={(event) => {
              // A press anywhere on the row opens it; its own buttons act.
              if (
                (event.target as HTMLElement).closest(
                  '.revision-action, .row-more'
                )
              )
                return;
              setOpenId(open ? null : checkpoint.checkpointId);
            }}
          >
            <span className="revision-dot" aria-hidden="true" />
            {renaming ? (
              <RevisionRenameForm
                checkpoint={checkpoint}
                onRename={onRenameCheckpoint}
                onDone={() => setRenamingId(null)}
              />
            ) : (
              <button
                type="button"
                className="revision-reason"
                aria-expanded={open}
                aria-controls={detailsId}
              >
                {label}
              </button>
            )}
            <small className="revision-time mono">
              {revisionTime(checkpoint.createdAt)}
            </small>
            {actionsInMenu && menuItems.length > 0 && (
              <button
                type="button"
                className="row-more"
                aria-label={`More actions for ${label}`}
                aria-haspopup="menu"
                aria-expanded={rowMenu.openId === checkpoint.checkpointId}
                onClick={(event) =>
                  rowMenu.openBelow(event.currentTarget, menu)
                }
              >
                <Ellipsis size={16} aria-hidden="true" />
              </button>
            )}
            {stored ? (
              actionsInMenu ? null : (
                <span className="revision-actions">
                  {canPreview && (
                    <button
                      type="button"
                      className="revision-action"
                      aria-label={`Preview ${label}`}
                      onClick={() => onPreviewCheckpoint(checkpoint)}
                    >
                      <Eye size={12} aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                  )}
                  {!isCurrent && (
                    <button
                      type="button"
                      className="revision-action"
                      aria-label={`Restore ${label}`}
                      onClick={() => onRestoreCheckpoint(checkpoint)}
                    >
                      <History size={12} aria-hidden="true" />
                      <span>Restore</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="revision-action"
                    aria-label={`Branch ${label} into a new project`}
                    onClick={() => onBranchCheckpoint(checkpoint)}
                  >
                    <GitBranch size={12} aria-hidden="true" />
                    <span>Branch</span>
                  </button>
                </span>
              )
            ) : (
              // Retention drops stored documents while the checkpoints
              // naming them stay in the document, so some rows are a
              // record of a save rather than a save you can open. Saying
              // so beats a button that fails when pressed.
              <span className="revision-unavailable">history only</span>
            )}
            {/* L03 columns: who saved, on which device, and where the
                save's model is stored now (unless said once above). */}
            {meta.length > 0 ? (
              <span className="revision-meta">
                {/* A save from before save points recorded who made them
                    shows only where it is stored. Separators are text, so
                    a screen reader hears three values rather than one
                    word. */}
                {meta.map((part, at) => (
                  <span key={part.className} className={part.className}>
                    {part.text}
                    {at < meta.length - 1 ? ' · ' : null}
                  </span>
                ))}
              </span>
            ) : null}
            {open ? (
              <div id={detailsId} className="revision-details">
                {thumbnail ? (
                  <img
                    className="revision-thumb"
                    src={thumbnail}
                    alt={`The model at ${label}`}
                  />
                ) : null}
                <p>
                  {new Date(checkpoint.createdAt).toLocaleString()} · document v
                  {checkpoint.documentVersion}
                  {checkpoint.name ? ` · Saved as “${checkpoint.reason}”` : ''}
                  {canonical ? '' : ' · Stored on this device'}
                  {stored
                    ? isCurrent
                      ? '. Current. Branch copies it into a new project.'
                      : '. Restore returns to it (Undo reverts). Branch copies it into a new project.'
                    : '. Model no longer stored, so it can’t be restored or branched.'}
                </p>
                <span className="revision-detail-actions">
                  {canCompare ? (
                    <button
                      type="button"
                      className="revision-action"
                      aria-label={`Compare ${label}`}
                      onClick={() => onCompareCheckpoint(checkpoint)}
                    >
                      <GitCompare size={12} aria-hidden="true" />
                      <span>Compare</span>
                    </button>
                  ) : null}
                  {canRename ? (
                    <button
                      type="button"
                      className="revision-action"
                      aria-label={`Rename ${label}`}
                      onClick={() => setRenamingId(checkpoint.checkpointId)}
                    >
                      <Pencil size={12} aria-hidden="true" />
                      <span>Rename</span>
                    </button>
                  ) : null}
                </span>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
  // One shape whether or not the note shows: a sync state that comes or
  // goes as the account answers must not remount the rows, or a name being
  // typed into one is lost (review of #2712).
  return (
    <>
      {syncNote === null ? null : (
        <p className="revision-sync-note">{syncNote}</p>
      )}
      {list}
      {rowMenu.menu}
    </>
  );
}
