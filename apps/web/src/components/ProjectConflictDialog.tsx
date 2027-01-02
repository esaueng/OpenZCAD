import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDocument } from '@openzcad/shared';
import { ChevronRight, Cloud, Copy, Monitor, Pause } from 'lucide-react';
import type {
  ConflictResolution,
  ConflictSource,
  ProjectConflict
} from '../lib/conflictRecovery';
import { useModalFocus } from '../lib/useModalFocus';
import { errorMessage } from '../lib/errors';
import {
  projectWorkDifferences,
  type ProjectWorkDifference
} from '../lib/localProjectStore';

export interface ProjectConflictDialogProps {
  conflict: ProjectConflict;
  busy: boolean;
  /** A viewer or a room without the required edit lease cannot replace remote. */
  keepMineDisabledReason?: string | null;
  onResolve(resolution: ConflictResolution): void | Promise<void>;
  onClose(): void;
}

/** Display only: device clocks never choose a winner or bypass a version fence. */
function modifiedTime(value: string): number | null {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Rebuild projections can retain an old time after a canonical edit (e.g. rename). */
function lastModified(document: ProjectDocument): string {
  const editTime = document.revisions.at(-1)?.createdAt;
  return editTime && modifiedTime(editTime) !== null
    ? editTime
    : document.derived.updatedAt;
}

const DIFFERENCE_LABELS: Record<ProjectWorkDifference, string> = {
  model: 'the model',
  name: 'the project name',
  units: 'the units',
  drawings: 'the drawings',
  referenceImages: 'the reference images',
  objectFolders: 'the object folders',
  assembly: 'the assembly',
  pmi: 'the model’s tolerancing (PMI)',
  bodyMaterials: 'the body materials',
  simulation: 'the simulation studies',
  edits: 'the edit history',
  savePoints: 'the save points',
  undoHistory: 'the undo history',
  fileFormat: 'the file format version'
};

function listLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

/** Rows that match in every shown detail still differ somewhere; say where. */
function differenceSummary(
  local: ProjectDocument,
  remote: ProjectDocument
): string | null {
  const differences = projectWorkDifferences(local, remote);
  if (differences.length === 0) return null;
  return `They differ in ${listLabels(
    differences.map((difference) => DIFFERENCE_LABELS[difference])
  )}.`;
}

const RELATIVE_UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1]
];

/** "2 minutes ago": what a person compares first (design review I74). */
export function relativeModified(time: number, now: number): string {
  const seconds = Math.round((time - now) / 1000);
  if (Math.abs(seconds) < 5) return 'just now';
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size || unit === 'second') {
      return format.format(Math.trunc(seconds / size), unit);
    }
  }
  return 'just now';
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Rows show whole seconds, so two saves in one second read the same. The
 * later one is still newer; say by how little rather than contradict the
 * times on screen (design review I74).
 */
function newerLabel(newer: number, older: number): string {
  return Math.floor(newer / 1000) === Math.floor(older / 1000)
    ? 'Newer · under 1 s'
    : 'Newer';
}

function ModifiedAt({ value, now }: { value: string; now: number }) {
  const time = modifiedTime(value);
  return time === null ? (
    <span className="conflict-choice-detail">Modified time unavailable</span>
  ) : (
    <time className="conflict-choice-detail" dateTime={value}>
      {relativeModified(time, now)} ·{' '}
      {new Date(time).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short'
      })}
    </time>
  );
}

/** The two choices that replace a version, and so ask once more. */
type Replacing = Exclude<ConflictResolution, 'save-local-copy'>;

/**
 * How long the confirm waits before it takes a press. It can stand where the
 * version was, and a touch screen may report a double-tap as two separate
 * clicks, so the count alone does not tell the second tap from an answer.
 */
const CONFIRM_WAIT_MS = 500;

/** The versions a question is about: a newer one is a new question. */
function versionsOf(conflict: ProjectConflict): string {
  const { projectId, source, localDocument, expectedRemoteVersion } = conflict;
  return [projectId, source, localDocument.version, expectedRemoteVersion].join(
    ':'
  );
}

/**
 * The second step's words: what is replaced, where, and what stays.
 *
 * Taking the other version overwrites only this browser's current copy. Its
 * save points are stored apart (`saveLocalProject`), and Revisions lists them
 * whatever the adopted version names; the store keeps the newest of them
 * (`MAX_LOCAL_CHECKPOINT_DOCUMENTS`), so only recent ones are promised.
 * Keeping this one overwrites the other version, whose own save points leave
 * the project's list with it.
 */
function replacing(
  choice: Replacing,
  source: ConflictSource
): { question: string; consequence: string; confirm: string } {
  if (choice === 'keep-mine') {
    return {
      question: 'Use this browser’s version?',
      consequence: `It replaces ${
        source === 'account'
          ? 'the Cloud version on every device'
          : 'the live session’s version for everyone in it'
      }. Edits and save points made only there can’t be restored here.`,
      confirm: 'Use this browser’s version'
    };
  }
  const other = source === 'account' ? 'Cloud' : 'Live session';
  return {
    question: `Use the ${other} version?`,
    consequence:
      'It replaces the version in this browser. Edits made here since the last save point are lost; recent save points made here stay in Revisions.',
    confirm: `Use ${other} version`
  };
}

/** One choice dialog for account and live-session conflicts; close defers it. */
export function ProjectConflictDialog({
  conflict,
  busy,
  keepMineDisabledReason = null,
  onResolve,
  onClose
}: ProjectConflictDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Not a version row: the first enabled row depends on lease timing, so the
  // highlight moved between choices and Enter meant different things. The
  // non-destructive action is the same target in every dialog.
  const decideLaterRef = useRef<HTMLButtonElement>(null);
  const localRowRef = useRef<HTMLButtonElement>(null);
  const remoteRowRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = busy || resolving;
  // The choice being confirmed: replacing a version takes a second step. It
  // is about the versions that were compared. Should another one arrive (a
  // live session's), the question goes back to the choices rather than
  // answer for a version nobody has seen.
  const versions = versionsOf(conflict);
  const [asked, setAsked] = useState<{
    choice: Replacing;
    versions: string;
  } | null>(null);
  const outdated = asked !== null && asked.versions !== versions && !working;
  const asking = outdated ? null : (asked?.choice ?? null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setArmed(true), CONFIRM_WAIT_MS);
    return () => {
      window.clearTimeout(timer);
      setArmed(false);
    };
  }, [asking]);
  useModalFocus(dialogRef, {
    autoFocus: true,
    initialFocusRef: decideLaterRef
  });
  // Each step swaps the control that had focus for the next one's: the way
  // back first, then the choice it came from.
  const askedRef = useRef<Replacing | null>(null);
  useLayoutEffect(() => {
    const asked = askedRef.current;
    askedRef.current = asking;
    if (asking) {
      backRef.current?.focus();
    } else if (asked) {
      const row = asked === 'keep-mine' ? localRowRef : remoteRowRef;
      // Its lease can end while the question is open.
      (row.current?.disabled ? decideLaterRef : row).current?.focus();
    }
  }, [asking]);
  const { localDocument, remoteDocument } = conflict;
  const difference = useMemo(
    () => differenceSummary(localDocument, remoteDocument),
    [localDocument, remoteDocument]
  );
  const other = conflict.source === 'account' ? 'Cloud' : 'Live session';
  const localModified = lastModified(conflict.localDocument);
  const remoteModified = lastModified(conflict.remoteDocument);
  const localTime = modifiedTime(localModified);
  const remoteTime = modifiedTime(remoteModified);
  const localNewer =
    localTime !== null && remoteTime !== null && localTime > remoteTime
      ? newerLabel(localTime, remoteTime)
      : null;
  const remoteNewer =
    localTime !== null && remoteTime !== null && remoteTime > localTime
      ? newerLabel(remoteTime, localTime)
      : null;
  // Each row names its own copy when the names differ; the header names only
  // this browser's (design review I74).
  const namesDiffer = localDocument.name !== remoteDocument.name;
  const [now] = useState(() => Date.now());

  function ask(choice: Replacing | null) {
    if (working) return;
    setError(null);
    setAsked(choice && { choice, versions });
  }

  async function resolve(resolution: ConflictResolution) {
    if (working) return;
    setError(null);
    setResolving(true);
    try {
      await onResolve(resolution);
    } catch (failure) {
      setError(
        errorMessage(failure, 'Could not resolve the conflict. Please retry.')
      );
    } finally {
      setResolving(false);
    }
  }

  const outcome = (
    <>
      {working && (
        <p className="conflict-dialog-note" role="status">
          Waiting for confirmation…
        </p>
      )}
      {error && (
        <p className="conflict-dialog-error" role="alert">
          {error}
        </p>
      )}
    </>
  );

  function confirmation(choice: Replacing) {
    const { question, consequence, confirm } = replacing(
      choice,
      conflict.source
    );
    const blocked = choice === 'keep-mine' ? keepMineDisabledReason : null;
    return (
      <>
        <h2 id="project-conflict-title">{question}</h2>
        <p id="project-conflict-consequence">{consequence}</p>
        {outcome}
        {blocked !== null && (
          <p
            id="project-conflict-keep-mine-note"
            className="conflict-dialog-note"
          >
            {blocked}
          </p>
        )}
        <div className="oz-dialog-footer">
          <button
            ref={backRef}
            type="button"
            className="secondary"
            aria-disabled={working || undefined}
            // The dialog was already open, so its new question is not read
            // out: the button focus lands on says it.
            aria-describedby="project-conflict-title project-conflict-consequence"
            onClick={() => ask(null)}
          >
            Back
          </button>
          <button
            type="button"
            className="primary"
            aria-disabled={working || blocked !== null || !armed || undefined}
            // Only a moment: it does not dim for it.
            data-waiting={(!armed && !working && blocked === null) || undefined}
            aria-describedby={
              blocked !== null ? 'project-conflict-keep-mine-note' : undefined
            }
            onClick={(event) => {
              // The second click of a slow double-click is not an answer
              // either, however long it took.
              if (event.detail > 1 || !armed || blocked !== null) return;
              void resolve(choice);
            }}
          >
            {confirm}
          </button>
        </div>
      </>
    );
  }

  function choices() {
    return (
      <>
        <div className="conflict-dialog-header">
          <span className="conflict-project-name">
            {conflict.localDocument.name}
          </span>
          <span className="conflict-sync-paused">
            <Pause size={12} aria-hidden="true" />
            Sync paused
          </span>
        </div>
        <h2 id="project-conflict-title">Choose a version to keep</h2>
        <p id="project-conflict-consequence">
          Using one version replaces the other.
          {difference && ` ${difference}`}
        </p>
        <div
          className="conflict-dialog-actions"
          role="group"
          aria-label="Last modified"
        >
          {/* aria-disabled keeps focus on the row during async confirmation,
              so errors and Escape remain reachable after a failed resolution. */}
          <button
            type="button"
            ref={localRowRef}
            className="conflict-choice"
            disabled={keepMineDisabledReason !== null}
            aria-disabled={working || undefined}
            aria-describedby={
              keepMineDisabledReason !== null
                ? 'project-conflict-keep-mine-note'
                : undefined
            }
            onClick={() => ask('keep-mine')}
          >
            <Monitor size={18} aria-hidden="true" />
            <span className="conflict-choice-content">
              <span className="conflict-choice-label">
                This browser
                {localNewer && (
                  <span className="conflict-newer">{localNewer}</span>
                )}
              </span>
              {namesDiffer && (
                <span className="conflict-choice-detail conflict-choice-name">
                  “{localDocument.name}”
                </span>
              )}
              <ModifiedAt value={localModified} now={now} />
              <span className="conflict-choice-detail">
                {plural(localDocument.revisions.length, 'edit', 'edits')} ·{' '}
                {plural(
                  localDocument.checkpoints.length,
                  'save point',
                  'save points'
                )}
              </span>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            ref={remoteRowRef}
            className="conflict-choice"
            aria-disabled={working || undefined}
            onClick={() => ask('use-remote')}
          >
            <Cloud size={18} aria-hidden="true" />
            <span className="conflict-choice-content">
              <span className="conflict-choice-label">
                {other}
                {remoteNewer && (
                  <span className="conflict-newer">{remoteNewer}</span>
                )}
              </span>
              {namesDiffer && (
                <span className="conflict-choice-detail conflict-choice-name">
                  “{remoteDocument.name}”
                </span>
              )}
              <ModifiedAt value={remoteModified} now={now} />
              <span className="conflict-choice-detail">
                {plural(remoteDocument.revisions.length, 'edit', 'edits')} ·{' '}
                {plural(
                  remoteDocument.checkpoints.length,
                  'save point',
                  'save points'
                )}
              </span>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="conflict-choice"
            aria-disabled={working || undefined}
            onClick={() => void resolve('save-local-copy')}
          >
            <Copy size={18} aria-hidden="true" />
            <span className="conflict-choice-content">
              <span className="conflict-choice-label">Keep both</span>
              <span className="conflict-choice-detail">
                {other} stays original; yours is saved as a copy on this device.
              </span>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        {outcome}
        {outdated && error === null && (
          <p className="conflict-dialog-note" role="status">
            A newer version arrived. Compare them again.
          </p>
        )}
        {keepMineDisabledReason !== null && (
          <p
            id="project-conflict-keep-mine-note"
            className="conflict-dialog-note"
          >
            {keepMineDisabledReason}
          </p>
        )}
        <div className="oz-dialog-footer">
          <button
            ref={decideLaterRef}
            type="button"
            className="secondary"
            aria-disabled={working || undefined}
            onClick={() => {
              if (!working) onClose();
            }}
          >
            Decide later
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="conflict-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-conflict-title"
        aria-describedby="project-conflict-consequence"
        aria-busy={working}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            if (asking) ask(null);
            else if (!working) onClose();
          } else if (event.key === 'Enter' && event.repeat) {
            // Held on a version, it would press Back and the version in turn.
            event.preventDefault();
          }
        }}
      >
        {asking ? confirmation(asking) : choices()}
      </div>
    </div>
  );
}
