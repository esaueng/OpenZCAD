/**
 * What an import is doing, in the four words the progress card shows.
 *
 * An import is a sequence of phases, three of which can report real progress
 * and one of which cannot: the translator's `importStep` is a single synchronous call
 * into wasm, so its disposable worker can be terminated but cannot post a
 * percentage or heartbeat while it runs. The whole point of the shape below
 * is to carry that distinction — {@link ImportRunProgress.fraction} is `null`
 * for a phase with nothing to report, and {@link importOverallFraction} holds
 * the bar still rather than inventing a number for it.
 */

export type ImportPhase =
  | 'saving'
  | 'reading'
  | 'building'
  | 'archiving'
  | 'preparing'
  | 'loading-kernel'
  | 'writing';

/**
 * What a run is: the verb the pill conjugates around the file name. Every
 * kind shares the phases, the bar and the endings; only the words differ.
 */
export type JobKind = 'import' | 'export' | 'restore' | 'backup';

/** The verb in each of the forms the pill uses. */
export const JOB_WORDS: Record<
  JobKind,
  { running: string; done: string; refused: string; cancelled: string }
> = {
  import: {
    running: 'Importing',
    done: 'Imported',
    refused: 'Not imported',
    cancelled: 'Import cancelled'
  },
  export: {
    running: 'Exporting',
    done: 'Exported',
    refused: 'Not exported',
    cancelled: 'Export cancelled'
  },
  restore: {
    running: 'Restoring',
    done: 'Restored',
    refused: 'Not restored',
    cancelled: 'Restore cancelled'
  },
  backup: {
    running: 'Backing up',
    done: 'Backed up',
    refused: 'Not backed up',
    cancelled: 'Backup cancelled'
  }
};

/** Plain words, not internals. The user does not care which kernel it is. */
export const IMPORT_PHASE_LABEL: Record<ImportPhase, string> = {
  saving: 'Saving to this device',
  reading: 'Reading the file',
  building: 'Building geometry',
  archiving: 'Archiving a copy',
  preparing: 'Preparing',
  'loading-kernel': 'Loading the geometry kernel',
  writing: 'Writing the file'
};

/**
 * Relative cost per phase, in milliseconds per megabyte, used only to divide
 * the bar between them. No number derived from these is ever shown: being
 * wrong makes the bar move unevenly, it cannot make it lie.
 *
 * Measured on 250 MB, except where noted:
 *  - `saving` — streamed blob read ~0.12 s plus SHA-256 ~0.2 s, so ~2 ms/MB
 *    of work this process can see. The IndexedDB write that follows is
 *    disk-bound and was not measured; 8 assumes it dominates the phase.
 *  - `reading` — text decode plus the header regex scan, ~0.15 s total. It is
 *    kept as its own phase because it is the truthful label for that moment,
 *    and its weight is deliberately small enough to be invisible in the bar.
 *  - `building` — 283 MB in about 7 s, from `scripts/profile-step-import.mjs`.
 *  - `archiving` — network, so the least certain of the four by far. Anywhere
 *    from 20 (fast link) to 100 (slow link) would be defensible.
 *  - `preparing`, `loading-kernel`, `writing` — export-side phases, sized by
 *    feel rather than measurement: a kernel load is a one-off of a few
 *    seconds, the write is a save dialog the user drives.
 */
const PHASE_WEIGHT: Record<ImportPhase, number> = {
  saving: 8,
  reading: 1,
  building: 25,
  archiving: 40,
  preparing: 1,
  'loading-kernel': 6,
  writing: 3
};

export interface ImportRunProgress {
  phase: ImportPhase;
  /**
   * How far through the phase, 0–1 — or `null` when the phase cannot report,
   * which is a different statement from `0` and must survive as one.
   */
  fraction: number | null;
}

/**
 * `cancelled` is its own tone rather than a warning: the user asked for it, so
 * it is not a problem to flag, and like `ok` it takes itself off the screen
 * instead of waiting to be dismissed by someone who already knows.
 */
export type ImportOutcomeTone = 'ok' | 'cancelled' | 'warning' | 'error';

/** Endings the user does not need to acknowledge, so the card clears itself. */
export function importOutcomeIsQuiet(outcome: ImportRunOutcome): boolean {
  return outcome.tone === 'ok' || outcome.tone === 'cancelled';
}

export interface ImportRunOutcome {
  tone: ImportOutcomeTone;
  /**
   * The detail after the verb and the file name — "1 body", "saved on this
   * device only", "the file was refused". One clause; the activity log
   * carries the longer version.
   */
  message: string;
  /**
   * The file arrived — a body landed, a download was written — whatever else
   * went wrong around it. Decides the verb ("Imported" against "Not
   * imported") and whether the bar completes. Absent means it did not.
   */
  landed?: boolean;
  /**
   * The only action an ending ever offers: the body imported but its source
   * never reached the cloud, so the project is not portable yet.
   */
  action?: 'archive';
}

export interface ImportRunState {
  /** New per run, so a second import replaces the pill rather than merging. */
  id: string;
  kind: JobKind;
  fileName: string;
  /**
   * The project open when the run started, the one it brings content into.
   * A run outlives a switch to another project (it re-checks at commit and
   * refuses there), so only that project's empty surfaces may say it is
   * coming. Absent when no project was open.
   */
  projectId?: string | undefined;
  /** Whether the pill offers Cancel: a restore that is already writing the
   * project cannot stop halfway, so it offers none. */
  cancellable: boolean;
  /** The phases THIS run will pass through — a storage-denied session has no
   * `saving` phase at all, and the bar must divide over what will happen. */
  phases: readonly ImportPhase[];
  progress: ImportRunProgress;
  /**
   * The user has asked to stop, and the run has not finished unwinding yet.
   *
   * Not the same as an ending: terminating the disposable rebuild worker and
   * pruning any source bytes still take place before the run settles.
   */
  cancelRequested: boolean;
  /** Null while running. Set once, and the card stops moving. */
  outcome: ImportRunOutcome | null;
}

/**
 * How long a run must go on before the pill appears.
 *
 * Deliberately measured from the start of the run rather than projected from
 * the file size: a projection would be wrong for a slow disk or a cold kernel,
 * and the only thing this threshold is for is keeping a panel from flashing
 * on screen for a third of a second and reading as noise.
 */
export const IMPORT_CARD_DELAY_MS = 600;

/** How long a quiet ending stays up before the pill takes itself away. */
export const IMPORT_CARD_SUCCESS_LINGER_MS = 4000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/**
 * The single bar's width, 0–1.
 *
 * Phases already passed contribute their whole weight; the current phase
 * contributes its share of its own weight. A phase reporting `null` adds
 * nothing, which is what leaves the bar parked where the previous phase left
 * it while the kernel works — the card stripes it there to say so.
 */
export function importOverallFraction(
  phases: readonly ImportPhase[],
  progress: ImportRunProgress
): number {
  const index = phases.indexOf(progress.phase);
  if (index < 0) {
    return 0;
  }
  const total = phases.reduce((sum, phase) => sum + PHASE_WEIGHT[phase], 0);
  if (total <= 0) {
    return 0;
  }
  const behind = phases
    .slice(0, index)
    .reduce((sum, phase) => sum + PHASE_WEIGHT[phase], 0);
  const within =
    progress.fraction === null
      ? 0
      : clamp01(progress.fraction) * PHASE_WEIGHT[progress.phase];
  return clamp01((behind + within) / total);
}

export interface ImportPhaseSpan {
  phase: ImportPhase;
  /** Where the phase starts and ends on the bar, 0–1. */
  start: number;
  end: number;
}

/**
 * The stretch of the bar each phase owns, in the same weights as
 * {@link importOverallFraction}, so the pill can mark phase boundaries and
 * sweep the one phase that cannot report without inventing a position in it.
 */
export function importPhaseSpans(
  phases: readonly ImportPhase[]
): ImportPhaseSpan[] {
  const total = phases.reduce((sum, phase) => sum + PHASE_WEIGHT[phase], 0);
  if (total <= 0) {
    return [];
  }
  let behind = 0;
  return phases.map((phase) => {
    const start = behind / total;
    behind += PHASE_WEIGHT[phase];
    return { phase, start, end: clamp01(behind / total) };
  });
}

/**
 * Drops updates too small to see, so a chatty source cannot flood the host.
 *
 * The read that backs the `saving` phase arrives in chunks — roughly four
 * thousand of them for a 250 MB file — and each one publishing into React
 * state would re-render the workspace four thousand times during an import.
 * A phase change or a move to or from "cannot report" always survives; only
 * a fractional step smaller than `minFractionStep` inside one phase is
 * dropped, and 5% of a phase is well under one pixel of the bar.
 *
 * Deliberately a step filter rather than a timer: no handle to leak, no
 * trailing update to lose, and a test can drive it without a clock.
 */
export function coalesceImportProgress(
  publish: (progress: ImportRunProgress) => void,
  options: { minFractionStep?: number } = {}
): (progress: ImportRunProgress) => void {
  const minFractionStep = options.minFractionStep ?? 0.05;
  let last: ImportRunProgress | null = null;
  return (progress) => {
    const sameShape =
      last !== null &&
      last.phase === progress.phase &&
      last.fraction !== null &&
      progress.fraction !== null;
    if (
      sameShape &&
      Math.abs((progress.fraction as number) - (last?.fraction as number)) <
        minFractionStep &&
      // The end of a phase always lands: parking the bar a step short of a
      // boundary it actually reached is the one visible error here.
      progress.fraction !== 1
    ) {
      return;
    }
    last = progress;
    publish(progress);
  };
}

/**
 * What a run reports as it goes. Presentation only: every method here may
 * be dropped without changing what lands in the document or on the device,
 * which is why {@link StepImportRunDeps} takes it as optional.
 */
export interface ImportProgressSink {
  /** `kind` defaults to `import`, the one caller that predates the others. */
  start(input: {
    fileName: string;
    phases: readonly ImportPhase[];
    kind?: JobKind;
    /** Defaults to true. */
    cancellable?: boolean;
  }): void;
  update(progress: ImportRunProgress): void;
  /** Terminal. Nothing is emitted for this run afterwards. */
  finish(outcome: ImportRunOutcome): void;
}

/** A file on its way into the project: the pill's verb and the file's name. */
export interface IncomingJob {
  /** "Importing" or "Restoring": the pill's own word for the run. */
  verb: string;
  fileName: string;
}

/**
 * What a running job is bringing into the project, or null when nothing is.
 *
 * An import or a restore still under way is content on its way: the empty
 * stage and the empty Objects and History lists say so rather than invite
 * a first step the user has already taken. Export and backup only read the
 * project, and a run that has ended or is unwinding a cancel is no longer
 * bringing anything in. Nor is a run started in another project: it will
 * not land in this one.
 */
export function incomingJob(
  run: ImportRunState | null,
  projectId: string | null | undefined
): IncomingJob | null {
  if (
    !run ||
    !projectId ||
    run.projectId !== projectId ||
    run.outcome ||
    run.cancelRequested ||
    !run.fileName ||
    (run.kind !== 'import' && run.kind !== 'restore')
  ) {
    return null;
  }
  return { verb: JOB_WORDS[run.kind].running, fileName: run.fileName };
}
