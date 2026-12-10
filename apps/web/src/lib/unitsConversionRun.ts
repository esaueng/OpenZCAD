/**
 * I03 stored-unit conversion in the workspace (plan §5.2, §5.3): the
 * Convert units dialog's check, its in-place conversion and "Convert a
 * copy", from the moment this module loads to the converted document.
 *
 * These lived inline in `App.tsx`. Only the Convert units dialog reaches
 * them, so they load with its first check instead of with the app: the
 * entry chunk stays under its size budget (scripts/report-bundle-sizes.mjs)
 * by moving gesture-only code out, not by raising the budget again. Each
 * step already awaited a worker or a storage write, so the fetch adds
 * nothing a user can see; a chunk that cannot load is reported by the
 * workspace's `errorMessage` as the stale-chunk or offline notice.
 */
import type { CommandManager } from '@openzcad/command-system';
import {
  unitsConvertCheckpointName,
  type ConvertibleUnit
} from '@openzcad/document-core';
import {
  DEFAULT_PROJECT_ORGANIZATION,
  type ProjectDocument,
  type DerivedBodyRepresentation,
  type ProjectSummary,
  type UnitSystem
} from '@openzcad/shared';
import type {
  ConvertCopyStep,
  ConvertUnitsOutcome,
  PreparedConversion
} from '../components/ConvertUnitsDialog';
import { copyLineageNote } from './copyBranchPoint';
import {
  applyKeptMeasurementCheck,
  keptMeasurementsChecked,
  lostKeptMeasurementsSentence,
  uncheckedKeptMeasurementsSentence
} from './measurementConversionCheck';
import type { Measurement } from './measurements';
import { summarizeLocalDocument } from './projectShelf';
import {
  commitUnitsConversion,
  unitsConversionWriteAccess,
  type CommitUnitsConversionResult,
  type ProjectStorageOwnership
} from './unitsConversion';
import {
  CONVERT_UNIT_WORDS,
  unitsConversionRefusalOf,
  unitsConvertCopyBranchReason,
  type UnitsConversionCollaborationState
} from './unitsConversionRefusal';
import type { UnitsConversionPreparationWithMeasurements } from './unitsConversionWorkerClient';

/** What a conversion reads from the workspace, each when it is needed. */
export interface UnitsConversionHost {
  /** The workspace's active manager now. */
  manager(): CommandManager | null;
  /**
   * Each passing check, keyed by the result the dialog holds, to the exact
   * document it was prepared from.
   */
  readonly sources: WeakMap<PreparedConversion, ProjectDocument>;
  /** Why the workspace cannot edit now, as the dialog says it, or null. */
  editRefusal(): string | null;
  /** This tab's claim on the project's storage, or null in a share session. */
  ownership(): ProjectStorageOwnership | null | undefined;
  /** What a conversion refused for a second tab says. */
  readonly openElsewhereNotice: string;
  /** The project's save points live on this device only. */
  deviceOnlyHistory(): boolean;
  collaboration(): UnitsConversionCollaborationState | null | undefined;
  /**
   * The kept Measure rows of `projectId` now, or undefined until its list
   * has loaded: the check re-attaches them across the conversion (#2361).
   */
  keptMeasurements(projectId: string): readonly Measurement[] | undefined;
  /**
   * Calls `listener` whenever a project's kept list finishes loading, until
   * the returned function is called.
   */
  onMeasurementsLoaded(listener: () => void): () => void;
  /** Puts an applied conversion on screen. */
  showConverted(
    result: Extract<CommitUnitsConversionResult, { ok: true }>
  ): void;
  /**
   * Applies `apply` to `projectId`'s kept rows on each refresh against its
   * own bodies, stored in `unit` at `revision`, while the project stays
   * open: it installs the rows the check re-attached, in whichever of the
   * conversion's two units the document is stored.
   */
  keepCheckedMeasurements(
    projectId: string,
    apply: (
      current: Measurement[],
      unit: UnitSystem,
      revision: number,
      bodies: readonly DerivedBodyRepresentation[]
    ) => Measurement[]
  ): void;
  setStatus(message: string): void;
}

/**
 * How long a check waits for the open project's kept list to load before
 * going ahead without it (and saying so): reading it is one local read.
 */
export const KEPT_MEASUREMENTS_WAIT_MS = 5_000;

/**
 * The kept rows of `projectId`, once its list has loaded; undefined when it
 * has not within {@link KEPT_MEASUREMENTS_WAIT_MS} (storage unavailable, a
 * record from a newer build) or `signal` aborts first. A check started
 * just as a project opens (Convert a copy opens the copy and checks it at
 * once) would otherwise read the empty list from before the load (#2361).
 */
function loadedKeptMeasurements(
  host: UnitsConversionHost,
  projectId: string,
  signal: AbortSignal | undefined
): Promise<readonly Measurement[] | undefined> {
  const now = host.keptMeasurements(projectId);
  if (now || signal?.aborted) return Promise.resolve(now);
  return new Promise((resolve) => {
    const finish = (rows: readonly Measurement[] | undefined) => {
      window.clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener('abort', onAbort);
      resolve(rows);
    };
    const onAbort = () => finish(undefined);
    const timer = window.setTimeout(
      () => finish(undefined),
      KEPT_MEASUREMENTS_WAIT_MS
    );
    const unsubscribe = host.onMeasurementsLoaded(() => {
      const rows = host.keptMeasurements(projectId);
      if (rows) finish(rows);
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * I03 phase 6: checks converting the open project to `to` in a disposable
 * worker, for the manager that will commit it (its actor's undo history).
 * With `expectedProjectId`, refuses (`stale`) unless that project is open.
 * A passing check is bound to the exact document it read
 * ({@link UnitsConversionHost.sources}); only that document can commit it.
 */
export async function prepareStoredUnitsConversion(
  host: UnitsConversionHost,
  to: ConvertibleUnit,
  signal?: AbortSignal,
  expectedProjectId?: string
): Promise<UnitsConversionPreparationWithMeasurements> {
  const manager = host.manager();
  if (!manager) throw new Error('No project is open to convert.');
  const source = manager.document;
  if (expectedProjectId !== undefined && source.projectId !== expectedProjectId)
    return {
      ok: false,
      sourceVersion: source.version,
      warnings: [],
      refusals: [
        {
          stage: 'payload',
          code: 'stale',
          subject: 'document',
          message:
            'A different project is open now than the one to convert. Nothing was converted.'
        }
      ]
    };
  const { prepareUnitsConversionInWorker } =
    await import('./unitsConversionWorkerClient');
  const measurements = await loadedKeptMeasurements(
    host,
    source.projectId,
    signal
  );
  const checked = await prepareUnitsConversionInWorker(source, to, {
    actorUserId: manager.actorUserId,
    ...(signal ? { signal } : {}),
    ...(measurements ? { measurements } : {})
  });
  // Kept rows that never loaded, or whose check could not run in the
  // worker, were not checked: the review says so rather than implying none
  // would be affected.
  const unchecked =
    measurements === undefined ||
    (measurements.length > 0 && checked.ok && !checked.measurements);
  // A checked preparation names the rows it read, so the commit can refuse
  // a list that gained a row since (#2999).
  const preparation = !checked.ok
    ? checked
    : unchecked
      ? { ...checked, measurementsUnchecked: true as const }
      : { ...checked, measurementsRead: measurements };
  if (preparation.ok) host.sources.set(preparation, source);
  return preparation;
}

/**
 * I03 phase 6: converts the open project's stored units in place, after
 * the safety checkpoint (plan §5.2, §5.3). `commitUnitsConversion` reads
 * the manager, the room and the clock when it commits, not when the
 * workspace's render was made. It refuses as `stale`, before writing
 * anything, unless the active manager still holds the exact project and
 * document the check read, and writes the checkpoint only once this tab's
 * claim on that project's storage is confirmed (the wait autosave makes, so
 * a second tab's newer save is never overwritten). Only an applied
 * conversion is put on screen.
 */
export async function convertStoredUnitsInPlace(
  host: UnitsConversionHost,
  prepared: PreparedConversion
): Promise<ConvertUnitsOutcome> {
  const source = host.sources.get(prepared);
  if (!source)
    return {
      ok: false,
      refusals: [
        {
          stage: 'payload',
          code: 'stale',
          subject: 'document',
          message:
            'This check is not for the project open now. Check the conversion again.'
        }
      ]
    };
  const refusal = host.editRefusal();
  if (refusal) return unitsConversionRefusalOf(refusal);
  const read = prepared.measurementsRead;
  const checked =
    prepared.measurements?.projectId === source.projectId
      ? prepared.measurements
      : undefined;
  const result = await commitUnitsConversion(() => host.manager(), prepared, {
    expectedProjectId: source.projectId,
    expectedDocument: source,
    // The kept list can change without the document (a newer cloud record
    // of it): a row the check never read would not be re-attached (#2999).
    ...(read
      ? {
          unchangedSince: () => {
            const now = host.keptMeasurements(source.projectId);
            return now && !keptMeasurementsChecked(read, checked, now)
              ? 'The kept measurements changed after the conversion was checked. Check it again.'
              : null;
          }
        }
      : {}),
    confirmWriteAccess: (document) =>
      unitsConversionWriteAccess(
        () => host.ownership(),
        document.projectId,
        host.openElsewhereNotice
      ),
    writeAccessLostMessage: host.openElsewhereNotice,
    deviceOnlyHistory: host.deviceOnlyHistory(),
    collaboration: () => host.collaboration(),
    now: () => Date.now()
  });
  if (!result.ok) return { ok: false, refusals: result.refusals };
  host.showConverted(result);
  const check = checked;
  // Each row the check re-attached keeps the identity it has in the unit
  // the document is stored in, so it does not depend on the workbench still
  // holding the bodies it was kept on (#2361, #2999).
  if (check)
    host.keepCheckedMeasurements(
      check.projectId,
      (current, unit, revision, bodies) =>
        applyKeptMeasurementCheck(current, check, unit, revision, bodies)
    );
  const { from, to } = prepared.payload;
  const message = `Converted stored units to ${CONVERT_UNIT_WORDS[to]}. “${unitsConvertCheckpointName(from, to)}” was saved first: restore it from Revisions to go back.${lostKeptMeasurementsSentence(check)}${uncheckedKeptMeasurementsSentence(prepared.measurementsUnchecked === true)}`;
  host.setStatus(message);
  return { ok: true, message };
}

/** What "Convert a copy" needs beyond a conversion. */
export interface UnitsConversionCopyHost {
  /** The document open in the workspace now, if any. */
  openDocument(): ProjectDocument | undefined;
  /** The shelf's row for a project, if the shelf lists it. */
  listed(projectId: string): ProjectSummary | undefined;
  /** The workspace's Duplicate; resolves the copy's id, or null. */
  duplicate(
    project: ProjectSummary,
    branchReason: string,
    onMeasurementWarning: (warning: string) => void
  ): Promise<string | null>;
  openProject(projectId: string): Promise<unknown>;
  /** The check and the commit as the workspace renders them now. */
  prepare(
    to: ConvertibleUnit,
    expectedProjectId: string
  ): Promise<UnitsConversionPreparationWithMeasurements>;
  convert(prepared: PreparedConversion): Promise<ConvertUnitsOutcome>;
  setStatus(message: string): void;
}

/**
 * I03 phase 6, "Convert a copy" (plan §5.3): duplicates the project the
 * usual way, recording the original in the copy's `branchedFrom`, opens
 * the copy, checks the conversion again on the copy and converts it in
 * place there. The original is never changed. Each step after the copy
 * opens runs through the host's latest render, so it acts for the copy's
 * manager and room, not the original's, and both the check and the commit
 * are bound to the copy's id: a project opened meanwhile (an accepted
 * invitation, say) refuses instead of being converted.
 */
export async function convertStoredUnitsCopy(
  host: UnitsConversionCopyHost,
  to: ConvertibleUnit,
  onStep: (step: ConvertCopyStep) => void
): Promise<ConvertUnitsOutcome> {
  const current = host.openDocument();
  if (!current)
    return unitsConversionRefusalOf('No project is open to convert.');
  const project =
    host.listed(current.projectId) ??
    summarizeLocalDocument(current, DEFAULT_PROJECT_ORGANIZATION);
  onStep('copying');
  // The copy's status line is replaced by this run's outcome, so a
  // measurement-copy warning rides along in it (#2433).
  let measurementWarning = '';
  const copyId = await host.duplicate(
    project,
    unitsConvertCopyBranchReason(to),
    (warning) => {
      measurementWarning = ` ${warning}`;
    }
  );
  if (!copyId)
    return unitsConversionRefusalOf(
      `${project.name} could not be copied, so nothing was converted.`
    );
  await host.openProject(copyId);
  const opened = host.openDocument();
  if (opened?.projectId !== copyId)
    return {
      ...unitsConversionRefusalOf(
        `The copy was made but did not open. Open it from the project list and convert it there.${measurementWarning}`
      )
    };
  const notConverted = `The copy “${opened.name}” is open, still stored in ${CONVERT_UNIT_WORDS[opened.units]}. ${project.name} is unchanged.${measurementWarning}`;
  onStep('checking');
  const preparation = await host.prepare(to, copyId);
  if (!preparation.ok)
    return {
      ok: false,
      context: notConverted,
      refusals: preparation.refusals
    };
  onStep('converting');
  const outcome = await host.convert(preparation);
  if (!outcome.ok) return { ...outcome, context: notConverted };
  const message = `Made “${opened.name}” and converted it to ${CONVERT_UNIT_WORDS[to]}. ${project.name} is unchanged. “${unitsConvertCheckpointName(preparation.payload.from, to)}” was saved in the copy first.${copyLineageNote(opened, project.name)}${measurementWarning}${lostKeptMeasurementsSentence(preparation.measurements)}${uncheckedKeptMeasurementsSentence(preparation.measurementsUnchecked === true)}`;
  host.setStatus(message);
  return { ok: true, message };
}
