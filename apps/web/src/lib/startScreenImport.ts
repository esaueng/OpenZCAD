import { MAX_PROJECT_NAME_LENGTH, type AuthSession } from '@openzcad/shared';
import type { ImportStorage } from '../components/ImportStorageDialog';
import { countLabel } from './toasts';
import { unsupportedImportMessage } from './plainFailure';

/** The formats Import CAD files takes, by extension. */
const CAD_FILE = /\.(?:step|stp|igs|iges|stl|3mf|obj|glb|ply|dxf|shapr)$/i;
const BACKUP_FILE = /\.openzcad$/i;

/**
 * What the start screen does with files dropped on it or picked through its
 * Import: a backup restores as its own project, and CAD files start a new
 * project named after them and are imported into it, exactly as Import CAD
 * files would. Anything else is refused before a project is made, so a
 * wrong file never leaves an empty "Untitled" behind.
 */
export type StartScreenImportPlan =
  | { kind: 'backup'; file: File }
  | { kind: 'cad'; name: string; files: File[] }
  | { kind: 'refuse'; message: string };

export function planStartScreenImport(files: File[]): StartScreenImportPlan {
  if (files.length === 0) {
    return { kind: 'refuse', message: 'No files to import.' };
  }
  const backups = files.filter((file) => BACKUP_FILE.test(file.name));
  if (backups.length > 0) {
    return files.length === 1
      ? { kind: 'backup', file: backups[0]! }
      : {
          kind: 'refuse',
          message: `${countLabel(files.length, 'file', 'files')} dropped. Drop one .openzcad backup on its own.`
        };
  }
  const unsupported = files.find((file) => !CAD_FILE.test(file.name));
  if (unsupported) {
    return {
      kind: 'refuse',
      message: unsupportedImportMessage(unsupported.name)
    };
  }
  // A .shapr pair is named for the Shapr3D project, not its STEP companion.
  const named = files.find((file) => /\.shapr$/i.test(file.name)) ?? files[0]!;
  return { kind: 'cad', name: projectNameForFile(named.name), files };
}

/** "bracket_v2.step" → "bracket_v2": the file's name without its extension. */
export function projectNameForFile(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').trim();
  return (stem || 'Imported part').slice(0, MAX_PROJECT_NAME_LENGTH).trim();
}

/** Files waiting for the project made for them. */
export interface PendingStartImport {
  files: File[];
  projectId: string | null;
  /**
   * The id the account was sent the project under when its answer never came
   * and the project was made on this device, under another id, instead. The
   * account may have stored it all the same.
   */
  unansweredId?: string;
}

/** The workspace state a start-screen import reads and the actions it takes. */
export interface StartScreenImportHost {
  /** False once the Library the files were dropped on is gone. */
  stillHosted(): boolean;
  /** The session when the files were dropped. */
  readonly session: AuthSession | null;
  /** The session now. */
  sessionNow(): AuthSession | null;
  setStatus(text: string, options: { refusal: true }): void;
  /** A warning toast. */
  warn(message: string): void;
  /** Restores a backup as File → Import project does. */
  importBackup(file: File): Promise<void>;
  /** Asks where the project goes; null when canceled. */
  chooseImportStorage(projectName: string): Promise<ImportStorage | null>;
  /** The files waiting for the project made for them. */
  readonly pending: {
    current: PendingStartImport | null;
  };
  /** Makes the project; false when none was made. */
  createProject(
    name: string,
    onDevice: boolean,
    onCreated: (projectId: string, unansweredId?: string) => void
  ): Promise<boolean>;
}

/**
 * Files dropped on the start screen, or picked through its Import, once
 * this module has loaded: moved out of `App.tsx`, which loaded it first.
 */
export async function importStartScreenFiles(
  host: StartScreenImportHost,
  files: File[]
): Promise<void> {
  // The Library may have been left, and even come back, while the
  // planner loaded: the files were dropped on a Library that is gone.
  if (!host.stillHosted()) return;
  const plan = planStartScreenImport(files);
  if (plan.kind === 'refuse') {
    host.setStatus(plan.message, { refusal: true });
    host.warn(plan.message);
    return;
  }
  if (plan.kind === 'backup') {
    await host.importBackup(plan.file);
    return;
  }
  // Signed in, the project would be made in the account. Ask first, so a
  // file can be inspected or drafted privately without signing out (#2099).
  const session = host.session;
  let onDevice = false;
  if (session) {
    const storage = await host.chooseImportStorage(plan.name);
    if (storage === null) return;
    if (host.sessionNow()?.userId !== session.userId) {
      host.setStatus(
        'The account changed before the import began. Import again.',
        { refusal: true }
      );
      return;
    }
    onDevice = storage === 'device';
  }
  const pending: PendingStartImport = { files: plan.files, projectId: null };
  host.pending.current = pending;
  // Bound to the project made for the files, never to whichever project
  // happens to open first while the account is still creating it.
  const created = await host.createProject(
    plan.name,
    onDevice,
    (projectId, unansweredId) => {
      pending.projectId = projectId;
      if (unansweredId) pending.unansweredId = unansweredId;
    }
  );
  if (!created && host.pending.current === pending) {
    host.pending.current = null;
  }
}

/** What a finished Library import is checked against (#2246). */
export interface StartScreenImportCleanupHost {
  /** The document open now; null on the Library. */
  current(): { projectId: string; version: number } | null;
  /** True while another import run holds the workspace. */
  importRunning(): boolean;
  /** The version of the project's saved device copy, once Home closed it. */
  savedVersion(): Promise<number | undefined>;
  /** The last status line written, and when. */
  lastStatus(): { text: string; at: number };
  /** Closes the project for the Library, as Home does. */
  goHome(): Promise<void>;
  /** Moves a project to the trash, as its tile's "Move to trash" does. */
  moveToTrash(projectId: string): Promise<unknown>;
  setStatus(text: string, options: { refusal: true }): void;
  /** A warning toast. */
  warn(message: string): void;
}

/**
 * After the files made a project from the Library have been imported into
 * it: when nothing landed — the file had no geometry the importer takes,
 * failed to read, or the import was cancelled — the project is only the
 * empty shell made to receive them. It is closed and moved to the trash, and
 * the Library restates why, rather than listing a "No geometry" project named
 * after a file that never imported (#2246). Anything committed to it, by the
 * import or the user, keeps it. Only the project made for the files is ever
 * a candidate, never one that existed before the import.
 *
 * It is not deleted: another tab or device can save into it at any moment,
 * and what it saved then comes back with the project from the trash.
 */
export async function trashEmptyStartScreenImport(
  host: StartScreenImportCleanupHost,
  made: { projectId: string; version: number },
  { files, unansweredId }: PendingStartImport,
  statusAtStart: number
): Promise<boolean> {
  // A Shapr3D pair stops at its preview card and applies later; a lone
  // .shapr or a wrong set is refused before any preview, like a bad file.
  if (
    files.length === 2 &&
    files.some((file) => /\.shapr$/i.test(file.name)) &&
    files.some((file) => /\.(?:step|stp)$/i.test(file.name))
  )
    return false;
  const open = host.current();
  if (
    open?.projectId !== made.projectId ||
    open.version !== made.version ||
    host.importRunning()
  )
    return false;
  const status = host.lastStatus();
  const reason =
    status.at !== statusAtStart && status.text
      ? status.text
      : files.length === 1
        ? `${files[0]!.name} was not imported.`
        : `${countLabel(files.length, 'file', 'files')} were not imported.`;
  await host.goHome();
  // Home stops when the save failed or another navigation took over: the
  // project is then still open, or another one is, and either way kept.
  if (host.current() !== null) return false;
  // Home saved whatever was edited while it closed the project: kept then.
  if ((await host.savedVersion()) !== made.version) return false;
  let said: string;
  try {
    // The account may hold the project it never answered for under the id it
    // was sent with. First, so a failure leaves the listed one where it is.
    if (unansweredId) await host.moveToTrash(unansweredId);
    await host.moveToTrash(made.projectId);
    said = `${reason} Its empty project is in the trash.`;
  } catch {
    // Still listed: the Library shows the empty project it could not move.
    said = `${reason} Its empty project could not be moved to the trash.`;
  }
  host.setStatus(said, { refusal: true });
  host.warn(said);
  return true;
}
