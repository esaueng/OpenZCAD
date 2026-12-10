import {
  appendRevision,
  createCheckpoint,
  estimateUnitsConvertUndo,
  runUnitsConversion,
  unitsConvertCheckpointName,
  unitsConvertUndoRefusal,
  type UnitsConvertRefusal
} from '@openzcad/document-core';
import {
  commandFactories,
  type CommandManager
} from '@openzcad/command-system';
import type { UnitsConversionPreparation } from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import { saveLocalProject, saveLocalSaveStates } from './localProjectStore';
import {
  projectStorageWriteAccess,
  type ProjectStorageOwnership,
  type ProjectStorageWriteAccess
} from './projectTabOwnership';

/**
 * I03 stored-unit conversion, phase 5 (plan §5.1–§5.3): applying a prepared
 * `units.convert` in the workspace. The kernel checks run first, off the
 * main thread (`prepareUnitsConversionInWorker`); this module then refuses
 * while other people could be editing, writes and persists the safety
 * checkpoint exactly as a save-state restore does
 * (`prepareSaveStateRestore`), and submits the command as one undo step.
 *
 * The review dialog (phase 6, `ConvertUnitsDialog`) calls these through
 * the workspace.
 */

import {
  unitsConversionCollaborationRefusal,
  type UnitsConversionCollaborationState
} from './unitsConversionRefusal';

// The render-time half (`unitsConversionRefusal.ts`), re-exported so a
// caller of the commit path reads one module.
export {
  CONVERT_UNIT_WORDS,
  unitsConvertCopyBranchReason,
  unitsConversionCollaborationRefusal,
  type UnitsConversionCollaborationState
} from './unitsConversionRefusal';

export type PreparedUnitsConversion = Extract<
  UnitsConversionPreparation,
  { ok: true }
>;

export type { ProjectStorageOwnership };

/**
 * Write access to a project's device storage, confirmed for one conversion
 * ({@link ProjectStorageWriteAccess}): the claim's lock stays held until
 * `release`, so another tab cannot take the project while the checkpoint
 * write is in flight.
 */
export interface UnitsConversionWriteAccess extends ProjectStorageWriteAccess {
  readonly kind: 'write-access';
}

function isWriteAccess(
  value: UnitsConvertRefusal | UnitsConversionWriteAccess
): value is UnitsConversionWriteAccess {
  return (value as UnitsConversionWriteAccess).kind === 'write-access';
}

/**
 * {@link projectStorageWriteAccess} for the conversion's checkpoint write,
 * refusing (`second-tab`, with `message`) when this tab does not hold the
 * project: the same claim, wait and lock hold autosave writes under.
 */
export async function unitsConversionWriteAccess(
  read: () => ProjectStorageOwnership | null | undefined,
  projectId: string,
  message: string
): Promise<UnitsConvertRefusal | UnitsConversionWriteAccess> {
  const access = await projectStorageWriteAccess(read, projectId);
  if (!access)
    return {
      stage: 'collaboration',
      code: 'second-tab',
      subject: 'document',
      message
    };
  return { kind: 'write-access', held: access.held, release: access.release };
}

/** Where the safety checkpoint is written; the device store by default. */
export interface UnitsConversionPersistence {
  /**
   * `fence` is checked where the write commits; false refuses it (see
   * `saveLocalProject`).
   */
  saveProject(
    document: ProjectDocument,
    options?: { fence?: () => boolean }
  ): Promise<void>;
  saveSaveStates(documents: readonly ProjectDocument[]): Promise<void>;
}

const DEVICE_STORE: UnitsConversionPersistence = {
  saveProject: saveLocalProject,
  saveSaveStates: saveLocalSaveStates
};

/**
 * Whether `current` is `prepared`, or `prepared` with only its derived state
 * re-attached (`attachDerivedState`, which a rebuild commits without a
 * version bump): every other top-level field is the very same object. A
 * hydrated, echoed or edited document fails even when it is equal.
 */
export function isPreparedDocument(
  current: ProjectDocument,
  prepared: ProjectDocument
): boolean {
  if (current === prepared) return true;
  const keys = Object.keys(current) as (keyof ProjectDocument)[];
  if (keys.length !== Object.keys(prepared).length) return false;
  return keys.every(
    (key) =>
      key === 'derived' ||
      (Object.hasOwn(prepared, key) && current[key] === prepared[key])
  );
}

export interface CommitUnitsConversionOptions {
  /**
   * The project's save points live on this device only (a member editing
   * through the room), as for a restore: the checkpoint is kept as a local
   * save state and never advertised in the shared document.
   */
  deviceOnlyHistory?: boolean;
  /**
   * The live room, or a function that reads it. Pass the function (reading
   * the workspace's latest state): eligibility is checked again after the
   * checkpoint is persisted, and a snapshot taken before that write cannot
   * see a tab that joined, or a lease that expired, meanwhile.
   */
  collaboration?:
    | UnitsConversionCollaborationState
    | null
    | (() => UnitsConversionCollaborationState | null | undefined);
  persistence?: UnitsConversionPersistence;
  /** The clock eligibility is judged by; `Date.now` by default. */
  now?: number | (() => number);
  /**
   * The project the conversion was prepared for. When the active manager
   * holds another project, the conversion is refused (`stale`) before
   * anything is written: a project switch while the worker ran must not
   * convert, or checkpoint, the project that happens to be open now.
   */
  expectedProjectId?: string;
  /**
   * The document the conversion was prepared from. Unless the active
   * manager holds that document, or it with only its derived state
   * re-attached by a rebuild ({@link isPreparedDocument}), the conversion is
   * refused (`stale`) before anything is written: an edit, a hydrated or
   * echoed revision, or another project with the same version.
   */
  expectedDocument?: ProjectDocument;
  /**
   * State outside the document the check also read (in the app, the kept
   * measurement list): the stale refusal's message when it changed since,
   * or null. Checked with the document, before anything is written and
   * again just before the conversion executes.
   */
  unchangedSince?: () => string | null;
  /**
   * Confirms this tab may write the project's storage, awaited after the
   * first checks and before the checkpoint is written (in the app, the
   * device-storage ownership autosave waits for). A refusal writes nothing.
   * Everything checked before it is checked again once it settles. Granted
   * {@link UnitsConversionWriteAccess} is held across the write, released
   * once it settles, and must still be held (checked synchronously with
   * the rest) before the conversion executes; `null` grants access with
   * nothing to hold.
   */
  confirmWriteAccess?: (
    document: ProjectDocument
  ) => Promise<UnitsConvertRefusal | UnitsConversionWriteAccess | null>;
  /**
   * The refusal's message when confirmed write access is no longer held
   * once the commit continues (in the app, the second-tab notice).
   */
  writeAccessLostMessage?: string;
}

export type CommitUnitsConversionResult =
  | {
      ok: true;
      /** The manager's document: converted, with its one undo entry. */
      document: ProjectDocument;
      /** The persisted pre-conversion document the checkpoint names. */
      checkpoint: ProjectDocument;
    }
  | {
      ok: false;
      refusals: UnitsConvertRefusal[];
      /**
       * Set when the refusal came after the safety checkpoint was persisted
       * (eligibility changed while it was written). The checkpoint stays
       * where it was saved: it names the current, unconverted document, so
       * keeping it is harmless and restoring it changes nothing.
       */
      checkpoint?: ProjectDocument;
    };

/**
 * Applies a prepared conversion to the workspace's active document (plan
 * §5.2, §5.3):
 *
 * 1. refuses while others could edit ({@link unitsConversionCollaborationRefusal}),
 *    when the document moved since it was prepared, when the payload does
 *    not apply (checked without changing anything), or when the active
 *    manager's undo history could not keep the conversion's step
 *    (`undo-too-large`, measured for the manager's own actor and current
 *    history, not the actor preparation assumed);
 * 2. writes the checkpoint "Before unit conversion (mm → in)" on a fresh
 *    revision and persists it *before* applying, as a restore does, so the
 *    state being left is reachable past any undo depth;
 * 3. checks step 1 again once the checkpoint is persisted, synchronously
 *    and immediately before executing, with no await in between: the
 *    manager must still be the active one and still hold the document it
 *    was checked on, this tab must still hold the storage claim it
 *    confirmed, and a tab that joined, a lease that expired or an undo
 *    entry that no longer fits refuses the conversion (the result then
 *    names the checkpoint, which stays);
 * 4. executes `units.convert` through that manager: one undo step, one more
 *    revision, the version still monotonic.
 *
 * Caller contract (phase 6): pass `expectedProjectId` and `expectedDocument`
 * (what preparation read) so a project switch refuses before the
 * checkpoint is written, and `confirmWriteAccess` so the write waits for
 * the same storage ownership autosave does and holds its lock while the
 * write is in flight (a tab giving the project up mid-write hands it on
 * only after the write lands, so the next owner's save is never
 * overwritten by it). Pass `activeManager` as a live getter that
 * returns the manager the workspace edits *now* (in the app, read
 * `managerRef.current`), never a manager captured earlier. Remote
 * hydration and project switches replace that manager; a conversion whose
 * manager was replaced during the write is refused (`stale`) and nothing
 * is applied, so the caller re-runs preparation on the new document. Pass
 * `collaboration` and `now` as functions for the same reason. Apply the
 * returned document (persist, sync, rebuild) only when `ok` is true.
 *
 * A refusal at step 1 writes nothing. A failure persisting the checkpoint
 * throws before the command exists. The room's edit lease renews on its own
 * timer while connected; there is no room lock to hold across the write, so
 * the second check is what closes that window.
 */
export async function commitUnitsConversion(
  activeManager: () => CommandManager | null | undefined,
  prepared: PreparedUnitsConversion,
  options: CommitUnitsConversionOptions = {}
): Promise<CommitUnitsConversionResult> {
  const stale = (message: string): UnitsConvertRefusal => ({
    stage: 'payload',
    code: 'stale',
    subject: 'document',
    message
  });
  const eligibility = () =>
    unitsConversionCollaborationRefusal(
      typeof options.collaboration === 'function'
        ? options.collaboration()
        : options.collaboration,
      typeof options.now === 'function'
        ? options.now()
        : (options.now ?? Date.now())
    );
  const manager = activeManager();
  if (!manager)
    return {
      ok: false,
      refusals: [
        stale(
          'No project is open to convert. Open it and check the conversion again.'
        )
      ]
    };
  const current = manager.document;
  // The project and the document it was prepared from come first: nothing
  // else about another project (its room, its version) is worth judging.
  if (
    (options.expectedProjectId !== undefined &&
      current.projectId !== options.expectedProjectId) ||
    (options.expectedDocument !== undefined &&
      !isPreparedDocument(current, options.expectedDocument))
  )
    return {
      ok: false,
      refusals: [
        stale(
          'A different project or version is open now than the one checked. Check the conversion again.'
        )
      ]
    };
  const outside = options.unchangedSince?.();
  if (outside) return { ok: false, refusals: [stale(outside)] };
  const collaboration = eligibility();
  if (collaboration) return { ok: false, refusals: [collaboration] };
  if (current.version !== prepared.sourceVersion)
    return {
      ok: false,
      refusals: [
        stale(
          'The project changed after the conversion was checked. Check it again.'
        )
      ]
    };
  const dryRun = runUnitsConversion(current, prepared.payload);
  if (!dryRun.ok) return { ok: false, refusals: dryRun.refusals };

  const persistence = options.persistence ?? DEVICE_STORE;
  const name = unitsConvertCheckpointName(
    prepared.payload.from,
    prepared.payload.to
  );
  const guarded = createCheckpoint(appendRevision(current, name), name);
  // Device-only history keeps the shared document's save points as they
  // are; the checkpoint lives in this device's save states. `base` is the
  // document the command will execute on.
  const base = options.deviceOnlyHistory ? current : guarded;
  const converted = runUnitsConversion(base, prepared.payload);
  if (!converted.ok) return { ok: false, refusals: converted.refusals };
  // The undo entry as this manager will record it: its actor and its
  // history, which need not be what preparation measured.
  const undoRefusal = () => {
    const undo = estimateUnitsConvertUndo(
      base,
      prepared.payload,
      manager.actorUserId,
      converted.document
    );
    return undo.exceedsLimit ? unitsConvertUndoRefusal(undo) : null;
  };
  const tooLarge = undoRefusal();
  if (tooLarge) return { ok: false, refusals: [tooLarge] };

  let access: UnitsConversionWriteAccess | null = null;
  const lostAccess = (): UnitsConvertRefusal | null =>
    access && !access.held()
      ? {
          stage: 'collaboration',
          code: 'second-tab',
          subject: 'document',
          message:
            options.writeAccessLostMessage ??
            'This tab no longer holds the project, so it may not save it. Nothing was converted.'
        }
      : null;
  if (options.confirmWriteAccess) {
    const answer = await options.confirmWriteAccess(current);
    if (answer && !isWriteAccess(answer))
      return { ok: false, refusals: [answer] };
    access = answer;
    // The wait could span a project switch or an edit, or the claim could
    // have been given up since it was confirmed; nothing has been written
    // yet, so a change refuses with nothing to keep.
    const before = (): UnitsConvertRefusal | null => {
      if (activeManager() !== manager || manager.document !== current)
        return stale(
          'The project changed while this tab confirmed it may save it. Check the conversion again.'
        );
      return lostAccess() ?? eligibility();
    };
    const refused = before();
    if (refused) {
      access?.release();
      return { ok: false, refusals: [refused] };
    }
  }
  try {
    if (options.deviceOnlyHistory) await persistence.saveSaveStates([guarded]);
    else
      await persistence.saveProject(
        guarded,
        access ? { fence: access.held } : {}
      );
  } catch (error) {
    // Taken by another tab while the checkpoint waited to commit: nothing
    // was written, and nothing is converted.
    const lost = lostAccess();
    if (lost) return { ok: false, refusals: [lost] };
    throw error;
  } finally {
    // The write has landed (or failed): another tab may take the project
    // from here on, and the check below sees that it did.
    access?.release();
  }
  // Everything step 1 checked, again, now that the write has finished.
  // Nothing below awaits, so nothing can change before the command runs.
  if (activeManager() !== manager || manager.document !== current)
    return {
      ok: false,
      checkpoint: guarded,
      refusals: [
        stale(
          'The project changed while the safety checkpoint was being saved. Check the conversion again.'
        )
      ]
    };
  const outsideChanged = options.unchangedSince?.();
  if (outsideChanged)
    return {
      ok: false,
      checkpoint: guarded,
      refusals: [stale(outsideChanged)]
    };
  const lost = lostAccess();
  if (lost) return { ok: false, checkpoint: guarded, refusals: [lost] };
  const changed = eligibility();
  if (changed) return { ok: false, checkpoint: guarded, refusals: [changed] };
  const undoChanged = undoRefusal();
  if (undoChanged)
    return { ok: false, checkpoint: guarded, refusals: [undoChanged] };
  if (!options.deviceOnlyHistory) manager.document = guarded;
  const document = manager.execute(
    commandFactories.convertUnits(prepared.payload)
  );
  return { ok: true, document, checkpoint: guarded };
}
