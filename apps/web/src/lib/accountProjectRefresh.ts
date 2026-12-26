import type { ProjectDocument } from '@openzcad/shared';
import { isProjectDocumentUnavailableError } from './api';
import {
  LocalProjectSaveSupersededError,
  LocalProjectWriteFencedError
} from './localProjectStore';
import {
  pinProjectStorageAcquisition,
  writeOwnedProjectStorage,
  type ProjectStorageOwnership
} from './projectTabOwnership';

/**
 * What a freshness poll fetched for the open project: the newer account
 * document, a verdict that the account copy needs repair, or nothing to act
 * on (an outage or a missing copy, which the next poll or write rediscovers).
 * A version this browser cannot open is reported as an unreadable account
 * copy (ADR-024 Phase 1), and the poll must stop sync the way opening does.
 */
export async function loadAccountRefresh(
  load: () => Promise<ProjectDocument | null>
): Promise<
  | { kind: 'document'; document: ProjectDocument }
  | { kind: 'repair'; error: Error }
  | { kind: 'skip' }
> {
  try {
    const document = await load();
    return document ? { kind: 'document', document } : { kind: 'skip' };
  } catch (error) {
    return isProjectDocumentUnavailableError(error)
      ? { kind: 'repair', error }
      : { kind: 'skip' };
  }
}

/**
 * The device writes a freshness pull makes, held to this tab's storage claim
 * the way autosave's are: true once one landed, false when nothing was
 * written because this tab does not hold the project (another tab owns it,
 * or took it while the write waited, say on quota relief) or a later save of
 * the project committed first. Either way the stored copy is someone else's
 * newer work, so the pull must neither hydrate nor acknowledge its document.
 *
 * Every write is pinned to the acquisition `read` answers when this is
 * called ({@link pinProjectStorageAcquisition}): pass a read pinned where
 * the pull began to cover its fetch as well. Once this tab loses the
 * project, every later write of the pull is refused, even after it regains
 * it: the tab that held it meanwhile may have saved over what the pull read.
 *
 * `authorized` is what else must hold for that one write, asked before it
 * starts and again where its transaction opens: a write that waited on
 * quota relief is refused although this tab kept the project all along,
 * when the pull itself was called off meanwhile.
 */
export function ownedRefreshWrite(
  read: () => ProjectStorageOwnership | null | undefined,
  save: (
    document: ProjectDocument,
    options: { fence: () => boolean }
  ) => Promise<void>
): (document: ProjectDocument, authorized?: () => boolean) => Promise<boolean> {
  const pinned = pinProjectStorageAcquisition(read);
  return async (document, authorized = () => true) => {
    if (!authorized()) return false;
    try {
      const written = await writeOwnedProjectStorage(
        pinned,
        document.projectId,
        (held) => save(document, { fence: () => held() && authorized() })
      );
      // The transaction may have started under this claim but completed
      // after a handoff. Its result can no longer authorize hydration.
      return written && pinned() !== null;
    } catch (error) {
      if (
        error instanceof LocalProjectSaveSupersededError ||
        error instanceof LocalProjectWriteFencedError
      )
        return false;
      throw error;
    }
  };
}

/**
 * Commit a pulled account document only while its local baseline is
 * unchanged. The pulled document is written only while `isActive` holds, to
 * the moment its transaction opens; a restoration of the user's own edit is
 * not held to it, since the halt that divergence calls for ends the pull.
 * `saveLocal` resolves false when the device write was refused
 * ({@link ownedRefreshWrite}); the pull is then stale, and a restoration
 * stops rather than writing over the copy that superseded it.
 */
export async function applyAccountProjectRefresh(options: {
  before: ProjectDocument;
  remote: ProjectDocument;
  current: () => ProjectDocument | null;
  isActive: () => boolean;
  hasPendingChanges: () => boolean;
  saveLocal: (
    document: ProjectDocument,
    authorized?: () => boolean
  ) => Promise<boolean>;
  apply: (document: ProjectDocument) => void;
  saveBaseline: (document: ProjectDocument) => Promise<void>;
  onDiverged: (document: ProjectDocument) => void;
}): Promise<'applied' | 'stale' | 'diverged'> {
  const { before, remote, current } = options;
  const unchanged = (document: ProjectDocument | null) =>
    document?.projectId === before.projectId &&
    document.version === before.version &&
    !options.hasPendingChanges();
  if (!options.isActive() || !unchanged(current())) return 'stale';

  // Refused: another tab holds the project, a newer save landed first, or
  // the pull was called off while the write waited.
  // What is stored is not this pull's to replace, so nothing is adopted.
  if (!(await options.saveLocal(remote, options.isActive))) return 'stale';
  let live = current();
  if (!options.isActive() || live?.projectId !== before.projectId)
    return 'stale';
  if (!unchanged(live)) {
    // The pulled copy is not a baseline for edits made against the old one.
    // Stop account writes before restoring the device copy; never acknowledge
    // the unseen remote version, which would let a retry overwrite its work.
    options.onDiverged(live);
    do {
      const restoring = live;
      // Refused once this tab let the project go, even if it has since
      // regained it (or once a later save of it committed): the stored
      // copy is the next owner's, and stays.
      if (!(await options.saveLocal(restoring))) break;
      live = current();
      if (
        live?.projectId !== before.projectId ||
        live.version === restoring.version
      )
        break;
    } while (live);
    return 'diverged';
  }

  // No await between the final check, swapping the model, and acknowledging it.
  // Any edits during baseline persistence now descend from this account copy.
  options.apply(remote);
  await options.saveBaseline(remote);
  return 'applied';
}
