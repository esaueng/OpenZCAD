import {
  boundedName,
  importedStepSourceFormat,
  MAX_NODE_NAME_LENGTH,
  MAX_SOURCE_IMPORT_BYTES,
  assertStepImportBodyBudget
} from '@openzcad/shared';
/**
 * One STEP import, from the file the user chose to the fate of its source bytes.
 *
 * This lived inline in `App.tsx` and could only be tested by reading its source
 * text, which is not a test: independent mutations of it — dropping the lock
 * release that keeps a stranded lock from disabling the tab, reordering the
 * storage check behind the lock, deleting the source bytes unconditionally —
 * each left every suite green. It is a plain function taking its collaborators
 * so that a test can run the real thing and watch what it does.
 *
 * The order below is the whole of the design, and each step is here because of
 * a specific way the previous shape failed:
 *
 * 1. Size cap, before anything is read.
 * 2. Settle the storage schema, which is an `indexedDB.open`. Done before the
 *    lock, so no lock is ever held across it.
 * 3. Reserve the commit lock, and hold it across the write. Asking whether it
 *    was free would not do: the write takes seconds to minutes.
 * 4. Read and sanitize the source, then write only the sanitized bytes.
 * 5. Validate against the exact kernel, archiving only once it has accepted.
 * 6. Settle the bytes: kept for a commit, discarded for a refusal, kept for
 *    anything that reached no verdict at all.
 */

import {
  commandFactories,
  composeCommands,
  type AnyCommand,
  type CommandManager
} from '@openzcad/command-system';
import {
  createBodyFeatureIds,
  numberedFeatureName,
  type BodyFeatureIds,
  type ImportedStepInput
} from '@openzcad/document-core';
import {
  firstStepProductName,
  sanitizeStepHeaderPrivacy,
  stepSemanticPmiNotice
} from '@openzcad/io-step';
import type {
  ImportedSourceReference,
  ProjectDocument
} from '@openzcad/shared';

import { errorMessage } from './errors';
import type { FileImportHost } from './fileImportRun';
import { stepImportRefusal } from './refusalLanguage';
import {
  inspectStepInWorker,
  inspectStepSolidsInWorker,
  startStepInspectionWorker,
  stepInspectionWritesSettled,
  type StepInspection
} from './stepImportWorkerClient';
import { stepStructureLayout } from './stepStructureLayout';
import { freeNames } from './projectInsert';
import {
  settleImportSource,
  stepSourceArchive,
  type InFlightImportChecksums
} from './importArchival';
import { accountUploadFailureReason } from './sourceUploadFailure';
import type {
  ImportPhase,
  ImportProgressSink,
  ImportRunOutcome
} from './importProgress';
import {
  deleteSourceBlobIfUnreferenced,
  ensureLocalProjectStorage,
  LOCAL_STORAGE_BLOCKED_MESSAGE,
  putSourceBlobIfAbsent,
  releaseSourceBlobClaim,
  type LocalStorageReadiness,
  type StoredSourceBlob
} from './localProjectStore';
import {
  VALIDATED_FEATURE_BUSY_STATUS,
  type ValidatedFeatureOutcome,
  type ValidatedFeatureReservation,
  type ValidatedFeatureRunOptions
} from '../hooks/useValidatedFeatureCommit';

/**
 * Fallback ceiling when the source blob store cannot be written (private
 * browsing, or storage denied) and the STEP text must be embedded in the
 * document itself, as every import was before content-addressed references.
 */
export const MAX_EMBEDDED_STEP_BYTES = 12 * 1024 * 1024;

/**
 * Reference-form ceiling. It matches the exact kernel's hostile-input byte
 * budget so shared or restored sources cannot opt into a larger parse budget.
 */
export { MAX_SOURCE_IMPORT_BYTES } from '@openzcad/shared';

function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/**
 * The import ceiling as the user is told it, derived rather than written out.
 *
 * The refusal message said 250 MB while `MAX_SOURCE_IMPORT_BYTES` refused at
 * 128, so a 200 MB file was rejected by a sentence saying it was allowed. The
 * number had drifted into README.md, architecture.md and a test name too.
 */
export const MAX_SOURCE_IMPORT_MB = megabytes(MAX_SOURCE_IMPORT_BYTES);

function storageUnavailableMessage(maxEmbeddedBytes: number): string {
  return `STEP import over ${megabytes(maxEmbeddedBytes)} MB needs browser storage, which is unavailable in this session.`;
}

/** What this run needs from the device's local source-blob storage. */
export interface StepImportSourceStore {
  ensureLocalProjectStorage(): Promise<LocalStorageReadiness>;
  putSourceBlobIfAbsent(
    source: Blob,
    options?: {
      claimId?: string;
      projectId?: string;
      onBytesRead?(read: number, total: number): void;
      signal?: AbortSignal;
    }
  ): Promise<StoredSourceBlob>;
  deleteSourceBlobIfUnreferenced(input: {
    checksumSha256: string;
    claimId: string;
  }): Promise<boolean>;
  releaseSourceBlobClaim(
    checksumSha256: string,
    claimId: string
  ): Promise<void>;
}

/**
 * The production wiring, in one place and defaulted below, so that `App.tsx`
 * passes no store at all.
 *
 * The alternative — the app naming each of these at the call site — is a class
 * of mutation nothing can catch: swapping `deleteSourceBlob` for `async () => {}`
 * there leaves both suites green while a refused import silently leaks its
 * bytes, because no test renders `App.tsx`. Here it is a value a test can
 * compare against the real module exports.
 */
export const localStepImportSourceStore: StepImportSourceStore = {
  ensureLocalProjectStorage,
  putSourceBlobIfAbsent,
  deleteSourceBlobIfUnreferenced,
  releaseSourceBlobClaim
};

/** Where a refusal goes. Both surfaces, because either alone has been wrong. */
export interface StepImportStatusSink {
  /** The status bar: one clipped line, always present. */
  setStatus(
    message: string,
    options?: { detail?: string; refusal?: boolean }
  ): void;
  /**
   * Inline on whichever surface the user is looking at. A refusal that reached
   * only the status bar read as the import having silently done nothing.
   */
  setFeatureFormError(message: string): void;
}

/** This tab's notes about source bytes, shared by every import in the window. */
export interface StepImportMarks {
  /** Checksums of imports between writing their bytes and learning their fate. */
  inFlight: InFlightImportChecksums;
  /** Checksums this tab wrote for imports that never landed; updated in place. */
  abandoned: Set<string>;
}

/**
 * The commit hook, whole.
 *
 * Taken as one object rather than as two callbacks, so a reservation and the run
 * that adopts it cannot come from different hook instances — a mismatch that
 * would degrade silently, since a foreign reservation is simply not recognised
 * and the run competes for the lock as if it had never reserved.
 */
export interface StepImportCommitHook {
  /** Takes the commit lock now, or null when another run already holds it. */
  reserve(): ValidatedFeatureReservation | null;
  run(
    command: AnyCommand,
    options: ValidatedFeatureRunOptions
  ): Promise<ValidatedFeatureOutcome>;
}

/**
 * How a caller that knows the file's structure lays its solids out as bodies,
 * replacing the default of one body per readable solid.
 */
export interface StepImportLayout {
  /** The undo step's name. */
  label: string;
  /** Bodies in creation order, each from its own declared solid indices. */
  bodies: { name: string; solidIndices: number[] }[];
  /**
   * Commands that land with the bodies in the same undo step — appearance,
   * a folder — given each body's ids in the order of {@link bodies}.
   */
  extras?(ids: readonly BodyFeatureIds[]): AnyCommand[];
}

export interface StepImportRunDeps {
  file: File;
  /** Kernel discovery for ordinary STEP imports; guided imports retain their compound contract. */
  inspectSolids?(file: File, signal?: AbortSignal): Promise<number[]>;
  /**
   * I02: discovery with the product structure, for an ordinary import (no
   * `layout`, no `commandFactory`). Defaults to the import worker.
   */
  inspectStructure?(file: File, signal?: AbortSignal): Promise<StepInspection>;
  /** MIME type for the archived copy; the caller infers it from the name. */
  contentType: string;
  /** Defaults to {@link localStepImportSourceStore}; a test supplies a fake. */
  store?: StepImportSourceStore;
  /** Uploads the original bytes and resolves with the finalized artifact id. */
  archive(input: {
    fileName: string;
    contentType: string;
    kind: 'step-import';
    body: Blob;
    metadata: Record<string, string>;
    onUploadProgress?(uploaded: number, total: number): void;
    signal?: AbortSignal;
    /** Other projects whose content the body carries (`projectRequest`). */
    sources?: readonly string[];
  }): Promise<string>;
  validatedFeature: StepImportCommitHook;
  /**
   * Starts the worker a first import into an empty project validates in,
   * under this run's signal, so it and its exact kernel load while the file
   * is read, hashed, stored and inspected (the workspace geometry hook's
   * `prewarmFirstStepImport`). Returns the release the run calls when it
   * ends, a no-op once validation took the worker; undefined when nothing
   * started. Without it validation starts its worker when it needs it.
   */
  prewarmValidation?(signal: AbortSignal): (() => void) | undefined;
  status: StepImportStatusSink;
  /**
   * Where the progress card reads this run, if one is listening.
   *
   * Optional, and deliberately so: unlike {@link status}, nothing here reaches
   * the document, the device, or the user's data, so a host that drops it
   * loses a panel and nothing else. Every other collaborator on this interface
   * is required for exactly the opposite reason.
   */
  progress?: ImportProgressSink;
  /**
   * Stops the current phase. Exact validation runs in a disposable browser
   * worker, so this signal terminates even a synchronous wasm rebuild; the
   * remaining guards decline the upload and atomic commit if cancellation
   * races a phase boundary.
   */
  signal?: AbortSignal;
  marks: StepImportMarks;
  /** The document as it stands now — it moves while the rebuild runs. */
  currentDocument(): ProjectDocument | null;
  /** Non-null while editing is blocked: View mode, or another tab's lease. */
  editDisabledReason(): string | null;
  /**
   * False once the project this import was started for is no longer the one
   * open. Checked just before the commit hook takes the run over: the hook
   * binds to whichever project is open when it starts, so a switch during
   * the storage write or solid discovery would otherwise land the bodies in
   * the project switched to.
   */
  stillCurrent?(): boolean;
  /**
   * Called synchronously immediately before the commit lands, after every
   * await; throws to refuse it (`ValidatedFeatureRunOptions.beforeCommit`).
   */
  beforeCommit?(): void;
  /** Unique per call. `crypto.randomUUID` in the app. */
  newId(): string;
  /** Alternate atomic command for imports that carry additional evidence. */
  commandFactory?(payload: ImportedStepInput): AnyCommand;
  /**
   * Groups the readable solids (declared indices, in file order) into named
   * bodies. Not combined with {@link commandFactory}.
   */
  layout?(input: {
    solidIndices: readonly number[];
    document: ProjectDocument | null;
  }): StepImportLayout;
  validatingMessage?: string;
  successMessage?(input: {
    fileName: string;
    archived: boolean;
    bodies: number;
    /** Why the cloud archive failed, when it did and the reason is known. */
    archiveFailure?: string;
  }): string;
  /** The tone of {@link successMessage}'s status; `ready` unless given. */
  successTone?(): 'ready' | 'warning';
  /** Overridable so a test need not build a 128 MB file. */
  limits?: { maxSourceBytes?: number; maxEmbeddedBytes?: number };
}

export type StepImportOutcome =
  | ValidatedFeatureOutcome
  /** Turned away before anything was written: too large, no storage, or busy. */
  | 'declined'
  /** Threw on the way to or during the run. */
  | 'failed';

export interface StepImportResult {
  outcome: StepImportOutcome;
  /** The key the bytes were stored under, or null when none were stored. */
  checksumSha256: string | null;
  /** True when this run's own write is what put the bytes on the device. */
  sourceBlobCreated: boolean;
  /** Whether the bytes were deleted again as the run wound down. */
  sourceDeleted: boolean;
}

/**
 * How the run ended, in the one line the progress card has room for.
 *
 * Kept apart from the status-bar copy on purpose. The status bar narrates a
 * session and is overwritten by whatever happens next; this is the card's
 * final state and may sit on screen until it is dismissed, so it says the
 * shortest true thing and offers an action only where one exists.
 */
/**
 * Thrown to unwind a cancelled run. A sentinel rather than a message, so the
 * top-level catch can tell "the user stopped this" from "this broke" without
 * matching on error text — and so an abort raised deep inside the blob read
 * cannot be mistaken for a storage failure and quietly fall back to embedding
 * the file, which is what the pre-existing catch around the write does.
 */
class ImportCancelledError extends Error {
  constructor() {
    super('The import was cancelled.');
    this.name = 'ImportCancelledError';
  }
}

/** True for our own sentinel and for the DOMException an abort raises. */
function isCancellation(error: unknown, signal?: AbortSignal): boolean {
  return (
    error instanceof ImportCancelledError ||
    signal?.aborted === true ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function importRunOutcome(input: {
  outcome: ValidatedFeatureOutcome | 'failed';
  archived: boolean;
  archiveFailure?: string | null;
  bodies: number;
  rejection: string | null;
  thrown: string | null;
}): ImportRunOutcome {
  // Each message is the clause the pill prints after the verb and the file
  // name: "Imported bracket.step · 1 body", "Not imported bracket.step · the
  // file was refused". The verb itself comes from the tone.
  switch (input.outcome) {
    case 'cancelled':
      return { tone: 'cancelled', message: 'nothing was added' };
    case 'committed':
      // Two different endings, and the difference matters: an import whose
      // source never reached the cloud is a project no other device can
      // rebuild. That is worth an amber pill and a button, not a tick.
      return input.archived
        ? {
            tone: 'ok',
            message: input.bodies === 1 ? '1 body' : `${input.bodies} bodies`,
            landed: true
          }
        : {
            tone: 'warning',
            message: input.archiveFailure
              ? `saved on this device only: ${input.archiveFailure}`
              : 'saved on this device only',
            landed: true,
            action: 'archive'
          };
    case 'rejected':
      return {
        tone: 'error',
        message: input.rejection ?? 'the file was refused'
      };
    case 'superseded':
      // Says nothing against the file, so it is amber rather than red.
      return {
        tone: 'warning',
        message: 'the model kept changing while it rebuilt'
      };
    case 'busy':
      return {
        tone: 'warning',
        message: 'another exact operation was still running'
      };
    default:
      return { tone: 'error', message: input.thrown ?? 'the import failed' };
  }
}

/**
 * The status line for a landed import. It names the format of the file the
 * user chose: an IGES import read "Imported editable STEP solid from
 * plate.igs" (#2103). An IGES import also says what was kept, because it is
 * not the file that was chosen: its source is the exact STEP the IGES was
 * restated as, and the IGES bytes themselves are not stored (#2380).
 */
export function importSuccessMessage(input: {
  fileName: string;
  archived: boolean;
  bodies: number;
  archiveFailure?: string | null;
}): string {
  const iges = importedStepSourceFormat(input.fileName) === 'iges';
  const format = iges ? 'IGES' : 'STEP';
  const one = input.bodies === 1;
  const bodies = one ? 'body' : 'bodies';
  const source = iges ? 'STEP translation' : 'source';
  return (
    (one
      ? `Imported editable ${format} solid from ${input.fileName}: `
      : `Imported ${input.bodies} editable ${format} bodies from ${input.fileName}: `) +
    (input.archived
      ? `exact ${bodies} rebuilt, ${source} archived.`
      : input.archiveFailure
        ? `exact ${bodies} rebuilt, ${source} saved locally only (cloud archive failed: ${input.archiveFailure}).`
        : `exact ${bodies} rebuilt (cloud archive unavailable; ${source} saved locally).`) +
    (iges
      ? ' The original IGES file is not stored; its STEP translation is what saves, backs up and rebuilds.'
      : '')
  );
}

/** Turned away before anything was written, so there is nothing to report. */
function declined(): StepImportResult {
  return {
    outcome: 'declined',
    checksumSha256: null,
    sourceBlobCreated: false,
    sourceDeleted: false
  };
}

/**
 * I06: Import CAD files' exact path for STEP and IGES. An IGES B-rep is
 * restated as the exact STEP the Remus translator reads it as, and that STEP
 * is imported under the IGES file's name; a file the translator refuses (a
 * surface model, an entity outside the qualified subset) goes to `refuse`
 * before anything is stored.
 */
export async function runCadFileImport(
  deps: StepImportRunDeps & { refuse(message: string): void }
): Promise<void> {
  const original = deps.file;
  if (!/\.(?:igs|iges)$/i.test(original.name)) {
    await runStepImport(deps);
    return;
  }
  const maxSourceBytes = Math.min(
    deps.limits?.maxSourceBytes ?? MAX_SOURCE_IMPORT_BYTES,
    MAX_SOURCE_IMPORT_BYTES
  );
  if (original.size > maxSourceBytes) {
    deps.refuse(`IGES import is limited to ${megabytes(maxSourceBytes)} MB.`);
    return;
  }
  // The STEP import binds its commit to the open project only once it starts,
  // after the conversion: an import started in one project must not land in
  // another the user switched to meanwhile.
  const startedIn = deps.currentDocument()?.projectId ?? null;
  const stillCurrent = () =>
    (deps.currentDocument()?.projectId ?? null) === startedIn &&
    (deps.stillCurrent?.() ?? true);
  // The conversion can take a while on a large file: the card shows it, and
  // its Cancel aborts the conversion worker through the same signal.
  deps.progress?.start({ fileName: original.name, phases: ['preparing'] });
  let file: File;
  try {
    const { igesAsStepFile } = await import('./igesImport');
    file = await igesAsStepFile(original, deps.signal, maxSourceBytes);
  } catch (error) {
    if (deps.signal?.aborted) {
      deps.status.setStatus(
        `${original.name} was not imported: you cancelled it.`
      );
      deps.progress?.finish({ tone: 'cancelled', message: 'cancelled' });
    } else {
      // Replaces the conversion's card with the refusal.
      deps.refuse(errorMessage(error, `Could not import ${original.name}.`));
    }
    return;
  }
  if (!stillCurrent()) {
    const message = `${original.name} was not imported: the project changed before it could land.`;
    deps.status.setStatus(message);
    deps.progress?.finish({ tone: 'error', message });
    return;
  }
  // runStepImport opens its own card only once the run is certainly going
  // ahead. A refusal before that (storage blocked, too large, the commit lock
  // held) reports through the status bar alone, so the conversion card would
  // otherwise stay on "preparing" with a Cancel that can no longer end it.
  const progress = deps.progress;
  let cardTaken = false;
  let lastStatus: string | null = null;
  await runStepImport({
    ...deps,
    file,
    contentType: 'model/step',
    stillCurrent,
    status: {
      setStatus: (message, options) => {
        lastStatus = message;
        if (options) deps.status.setStatus(message, options);
        else deps.status.setStatus(message);
      },
      setFeatureFormError: (message) => deps.status.setFeatureFormError(message)
    },
    ...(progress
      ? {
          progress: {
            start: (run) => {
              cardTaken = true;
              progress.start(run);
            },
            update: (run) => progress.update(run),
            finish: (outcome) => progress.finish(outcome)
          }
        }
      : {})
  });
  if (!cardTaken) {
    progress?.finish({
      tone: 'error',
      message: lastStatus ?? `${original.name} was not imported.`
    });
  }
}

/**
 * Import CAD files' STEP or IGES arm, from the workspace's import host once
 * this module has loaded (moved out of `App.tsx`, which loads this module
 * before anything else on that arm): the file still belongs to the project
 * it was picked in, and lands in no other.
 */
export async function importCadFileFromHost(
  host: FileImportHost,
  file: File,
  contentType: string,
  importManager: CommandManager
): Promise<void> {
  if (!host.importStillBelongs(importManager.document.projectId, [file]))
    return;
  const abort = host.startImportAbort();
  // I06: an IGES B-rep is imported as the exact STEP it restates to.
  await runCadFileImport({
    file,
    contentType,
    refuse: (message) => host.refuseImportOnCard(file.name, message),
    archive: host.archiveArtifact,
    validatedFeature: host.validatedFeature,
    ...(host.prewarmFirstStepImport
      ? { prewarmValidation: host.prewarmFirstStepImport }
      : {}),
    signal: abort.signal,
    status: {
      setStatus: host.setStatus,
      setFeatureFormError: host.setFeatureFormError
    },
    progress: host.createImportProgressSink(),
    marks: host.importMarks(),
    currentDocument: () => host.manager()?.document ?? null,
    editDisabledReason: host.editDisabledReason,
    // Checked before the commit hook binds to the open project: a switch
    // during inspection must not land this file in the project opened.
    stillCurrent: () =>
      host.manager()?.document.projectId === importManager.document.projectId,
    newId: () => crypto.randomUUID()
  });
  host.finishImportAbort(abort);
}

/**
 * Waits for `settled`, or until `signal` aborts, whichever comes first.
 * Never rejects; the caller checks the signal afterwards.
 */
export function settledOrAborted(
  settled: Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (!signal) return settled.catch(() => undefined);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
    settled.then(done, done);
  });
}

export async function runStepImport(
  deps: StepImportRunDeps
): Promise<StepImportResult> {
  const { status } = deps;
  let { file } = deps;
  const store = deps.store ?? localStepImportSourceStore;
  const maxSourceBytes = deps.limits?.maxSourceBytes ?? MAX_SOURCE_IMPORT_BYTES;
  const maxEmbeddedBytes =
    deps.limits?.maxEmbeddedBytes ?? MAX_EMBEDDED_STEP_BYTES;
  const commandFactory = deps.commandFactory ?? commandFactories.importStep;

  if (file.size > maxSourceBytes) {
    status.setStatus(
      `STEP import is limited to ${megabytes(maxSourceBytes)} MB.`,
      { refusal: true }
    );
    return declined();
  }

  // Mint before the lock so no failure between reserving and entering the
  // guarded import body can strand the validated-feature lock. This identity is
  // written atomically beside the blob and lets other tabs see the hold.
  const sourceClaimId = deps.newId();

  // The `indexedDB.open`, asked for BEFORE the lock rather than under it.
  //
  // Version-7 tabs close their live connections on `versionchange`, allowing
  // the version-8 claim-store upgrade to proceed. Older builds may still block;
  // the shared schema gate turns that into a settled result before a commit
  // lock exists.
  const readiness = await store.ensureLocalProjectStorage();
  if (readiness === 'blocked') {
    status.setStatus(LOCAL_STORAGE_BLOCKED_MESSAGE, { refusal: true });
    status.setFeatureFormError(LOCAL_STORAGE_BLOCKED_MESSAGE);
    return declined();
  }
  // No storage at all is not a refusal on its own — a file small enough to
  // embed in the document needs no blob store, which is exactly how a
  // storage-denied session has always imported. Past that cap there is nowhere
  // for the bytes to go, and there is no point taking the lock to find out.
  if (readiness === 'unavailable' && file.size > maxEmbeddedBytes) {
    status.setStatus(storageUnavailableMessage(maxEmbeddedBytes), {
      refusal: true
    });
    status.setFeatureFormError(storageUnavailableMessage(maxEmbeddedBytes));
    return declined();
  }

  // Taken BEFORE anything is written, and HELD across the write: a run that
  // cannot proceed must not leave up to 128 MB of source bytes behind it.
  // Nothing sweeps unreferenced blobs, so those bytes would be permanent — and
  // their mere presence would then disarm the cleanup of every later refused
  // import of the same file, which sees a key it did not create.
  //
  // Merely asking whether the lock was free would not be enough. Hashing and
  // storing the file, reading its text and parsing its header take seconds to
  // minutes for a large assembly, and any other validated operation could take
  // the lock inside that window — leaving the bytes written and the run turned
  // away, which is exactly the outcome this is here to prevent.
  const commitLock = deps.validatedFeature.reserve();
  if (!commitLock) {
    status.setStatus(VALIDATED_FEATURE_BUSY_STATUS, { refusal: true });
    status.setFeatureFormError(VALIDATED_FEATURE_BUSY_STATUS);
    return declined();
  }

  // Announced only once the run is certainly going ahead. Everything above
  // this point is settled in well under a second and reports through the
  // status bar; a card that appeared for those would be a panel flashing at
  // someone who has not finished letting go of the mouse.
  //
  // A storage-denied session never writes bytes, so `saving` is not one of
  // its phases and the bar divides over the three that remain.
  const progress = deps.progress;
  const phases: ImportPhase[] = [
    ...(readiness === 'unavailable' ? [] : (['saving'] as const)),
    'reading',
    'building',
    'archiving'
  ];
  progress?.start({ fileName: file.name, phases });
  /** The kernel's own words, kept for the pill's one failure line. */
  let rejection: string | null = null;
  const signal = deps.signal;
  // A first import into an empty project validates in a fresh geometry worker
  // that then becomes the workspace's (`prepareFirstStepImport`). Booting it
  // and its exact kernel used to follow the inspection; started now, under
  // this run's signal, it loads while the file is hashed, stored and
  // inspected. A guided import's own command validates elsewhere.
  let releasePrewarm: (() => void) | undefined;
  if (signal && !deps.commandFactory) {
    try {
      releasePrewarm = deps.prewarmValidation?.(signal);
    } catch {
      // An optimization only: validation still starts its own worker.
    }
  }
  // I02: an ordinary import reads the product structure, so an assembly's
  // parts land where it places them, named and coloured as the file says.
  // A caller with its own layout or command keeps the flat reader's
  // numbering, which its layout was written for.
  const readsStructure =
    !deps.commandFactory && !deps.layout && !deps.inspectSolids;
  // The inspection worker, likewise started now: its adapter and kernel
  // load while the file is read, hashed and stored, not after.
  const pendingInspection =
    !deps.commandFactory &&
    !(readsStructure ? deps.inspectStructure : deps.inspectSolids)
      ? startStepInspectionWorker(signal)
      : undefined;
  const stopIfCancelled = (): void => {
    if (signal?.aborted) {
      throw new ImportCancelledError();
    }
  };

  // Content-addressed storage first: the document carries a checksum reference
  // and the bytes live in the browser's blob store (and the artifact archive,
  // once uploaded). Embedding the text in the document is the fallback.
  let sourceRef: ImportedSourceReference | null = null;
  // Only what this import created may be deleted again: the store is
  // device-global, so the same key can already be backing another project.
  // Bytes an earlier run of this tab wrote and abandoned count as this import's
  // own — nothing else can be pointing at them.
  let sourceBlobCreated = false;
  let archived = false;
  /** Why the cloud archive failed, for the card and the status line. */
  let archiveFailure: string | null = null;
  // `failed` is the import going wrong before it ever reached the kernel; its
  // bytes are as abandoned as a refusal's.
  let outcome: ValidatedFeatureOutcome | 'failed' = 'failed';
  /** What went wrong on the way, when nothing ever reached a verdict. */
  let thrown: string | null = null;
  /** How many bodies the run makes, for the card's last line. */
  let bodyCount = 1;
  try {
    stopIfCancelled();
    // Hash, store, inspect and archive exactly the same sanitized source.
    // Never persist the original path-bearing bytes, even for a local-only
    // import whose archive is retried later. DATA records remain unchanged.
    const originalText = await file.text();
    stopIfCancelled();
    const stepText = sanitizeStepHeaderPrivacy(originalText, file.name);
    if (stepText !== originalText) {
      file = new File([stepText], file.name, {
        type: file.type,
        lastModified: file.lastModified
      });
    }
    // A longer replacement name can push a source across either byte fence.
    if (
      file.size > maxSourceBytes ||
      (readiness === 'unavailable' && file.size > maxEmbeddedBytes)
    ) {
      throw new Error('Sanitized STEP source exceeds the import size limit.');
    }
    // A store that could not be opened a moment ago will not open now, and
    // asking anyway only spends a second failed open to learn the same thing.
    if (readiness !== 'unavailable') {
      try {
        progress?.update({ phase: 'saving', fraction: 0 });
        const projectId = deps.currentDocument()?.projectId;
        const stored = await store.putSourceBlobIfAbsent(file, {
          claimId: sourceClaimId,
          ...(projectId ? { projectId } : {}),
          ...(signal ? { signal } : {}),
          // Covers the read and hash. The IndexedDB write that follows
          // reports nothing, so the bar parks at the end of this phase for
          // the length of that write rather than pretending to advance.
          onBytesRead: (read, total) =>
            progress?.update({
              phase: 'saving',
              fraction: total > 0 ? read / total : null
            })
        });
        sourceRef = stored.ref;
        sourceBlobCreated = stored.created;
        // Marked in-flight in the same tick the bytes become reachable, so no
        // window exists in which a concurrent import of the same file sees a
        // blob it could prune.
        deps.marks.inFlight.acquire(sourceRef.checksumSha256);
      } catch (error) {
        // A cancelled read is not a storage failure. Without this the abort
        // would be swallowed here and the run would carry on to embed the
        // file — completing, in full, the import the user just stopped.
        if (isCancellation(error, signal)) {
          throw error;
        }
        if (file.size > maxEmbeddedBytes) {
          status.setStatus(storageUnavailableMessage(maxEmbeddedBytes), {
            refusal: true
          });
          progress?.finish({
            tone: 'error',
            message: storageUnavailableMessage(maxEmbeddedBytes)
          });
          return declined();
        }
      }
    }
    stopIfCancelled();
    // The identifier can occur anywhere. Stop at the first usable one.
    progress?.update({ phase: 'reading', fraction: null });
    const productName = firstStepProductName(stepText)?.trim();
    // Last boundary before the disposable exact-rebuild worker is created.
    stopIfCancelled();
    const fileStem = file.name.replace(/\.(step|stp|igs|iges)$/i, '');
    const importName = productName || fileStem;
    // Numbered like every other new feature: importing the same file twice
    // listed two bodies and two History rows with one name ("root", the
    // product a CAD exporter wrote), which could not be told apart. The name
    // is stored in the command, so replay keeps it.
    const current = deps.currentDocument();
    const name = current
      ? numberedFeatureName(current, importName)
      : importName;
    progress?.update({ phase: 'building', fraction: null });
    let solidIndices: number[] = [];
    let structureInspection: StepInspection | null = null;
    // W01: naming the stored source lets the inspection keep its
    // translation on this device, so the validation and geometry rebuilds
    // below adopt it instead of translating the same bytes again. An
    // embedded (storage-denied) import has no reference and keeps nothing.
    const inspected = sourceRef
      ? {
          checksumSha256: sourceRef.checksumSha256,
          logicalBytes: sourceRef.logicalBytes
        }
      : undefined;
    if (readsStructure) {
      structureInspection = await (
        deps.inspectStructure ??
        ((source: File, abort?: AbortSignal) =>
          inspectStepInWorker(
            source,
            { structure: true, ...(inspected ? { source: inspected } : {}) },
            abort,
            pendingInspection
          ))
      )(file, signal);
      solidIndices = structureInspection.solidIndices;
    } else if (!deps.commandFactory) {
      solidIndices = await (
        deps.inspectSolids ??
        ((source: File, abort?: AbortSignal) =>
          inspectStepSolidsInWorker(
            source,
            abort,
            inspected,
            pendingInspection
          ))
      )(file, signal);
    }
    assertStepImportBodyBudget(solidIndices.length);
    const structure = structureInspection?.structure;
    const structureRefusal = structureInspection?.structureRefusal;
    // #2264: the reader carries no PMI; say what the file had, not nothing.
    const pmiNotice = stepSemanticPmiNotice(
      structureInspection?.semanticPmi ?? null
    );
    stopIfCancelled();
    // Empty discovery still runs the ordinary validator so its precise refusal
    // and source-cleanup behavior are preserved. Never infer solid count/order
    // from STEP text: assembly instances and rejected shells change both.
    const layout =
      deps.layout?.({ solidIndices, document: current }) ??
      (structure
        ? (stepStructureLayout({
            structure,
            solidIndices,
            fileStem: file.name.replace(/\.(step|stp)$/i, ''),
            document: current
          }) ?? undefined)
        : undefined);
    if (layout) assertStepImportBodyBudget(layout.bodies.length);
    if (layout && layout.bodies.length === 0) {
      throw new Error(`No body in ${file.name} could be read back.`);
    }
    const selections = solidIndices.length > 1 ? solidIndices : [undefined];
    // A single body without a product keeps the name it had before S7 (the
    // file's first product, numbered like any new feature).
    const flatNames =
      structureRefusal !== undefined &&
      solidIndices.length > 0 &&
      (solidIndices.length > 1 ||
        Boolean(structureInspection?.flatProductNames?.[0]))
        ? freeNames(
            current,
            solidIndices.map((_, index) => {
              const product = structureInspection?.flatProductNames?.[index];
              if (product) return product;
              const suffix = ` — Body ${index + 1}`;
              const stem = fileStem
                .slice(0, MAX_NODE_NAME_LENGTH - suffix.length)
                .replace(/[\uD800-\uDBFF]$/, '');
              return stem + suffix;
            }),
            MAX_NODE_NAME_LENGTH,
            'parenthesized'
          )
        : undefined;
    const plans: { name: string; solidIndices?: number[] }[] = layout
      ? layout.bodies
      : selections.map((solidIndex, index) => ({
          name:
            flatNames?.[index] ??
            (selections.length > 1 ? `${name} — Body ${index + 1}` : name),
          ...(solidIndex === undefined ? {} : { solidIndices: [solidIndex] })
        }));
    // Preassign every id so validation and the finalized command name the
    // same bodies, including when the source is archived after validation.
    const payloads = plans.map((plan) => ({
      name: boundedName(plan.name),
      ids: createBodyFeatureIds(),
      sourceName: file.name,
      ...(sourceRef ? { stepSourceRef: sourceRef } : { stepText }),
      ...(structure ? { stepReader: 'structure' as const } : {}),
      ...(plan.solidIndices === undefined
        ? {}
        : { solidIndices: [...plan.solidIndices] })
    }));
    bodyCount = payloads.length;
    const extras = layout?.extras?.(payloads.map((payload) => payload.ids));
    // The preassigned first feature id identifies this run even after that
    // feature is deleted. Repeated imports can share content and artifact ids.
    const structureFallback =
      structureRefusal === undefined
        ? undefined
        : {
            importId: payloads[0]!.ids.featureNodeId,
            reason: boundedName(structureRefusal)
          };
    const makeImport = (artifactId: string): AnyCommand => {
      const commands = [
        ...payloads.map((payload) =>
          commandFactory({
            ...payload,
            artifactId,
            ...(structureFallback ? { structureFallback } : {})
          })
        ),
        ...(extras ?? [])
      ];
      return commands.length === 1 && !structureFallback
        ? commands[0]!
        : composeCommands(
            layout?.label ??
              (payloads.length === 1
                ? `Import ${payloads[0]!.name}`
                : 'Import STEP bodies'),
            commands
          );
    };
    // The artifact id is geometry-inert: the worker resolves source bytes by
    // checksum from the local blob store and reaches for the archive only as a
    // fallback. So a candidate validated against a provisional local id
    // rebuilds identically once the finalized id replaces it.
    const localArtifactId = `artifact_local_${deps.newId()}`;
    // W01: the inspection answered without waiting for the translation it
    // is keeping. The validation below reads it, so give that write its own
    // bounded budget (`STEP_INSPECTION_WRITE_BUDGET_MS`) here, outside the
    // inspection's time limit. Never rejects: a lost write only means the
    // validation translates. A cancel stops the wait at once rather than
    // holding the commit lock through the rest of that budget.
    if (inspected) {
      await settledOrAborted(stepInspectionWritesSettled(), signal);
      stopIfCancelled();
    }
    if (deps.stillCurrent && !deps.stillCurrent()) {
      throw new Error(
        `${file.name} was not imported: the project changed before it could land.`
      );
    }
    outcome = await deps.validatedFeature.run(makeImport(localArtifactId), {
      featureName: layout?.label ?? name,
      resultBodyId: payloads[0]!.ids.bodyId,
      targets: payloads.map((payload) => ({
        featureName: payload.name,
        featureId: payload.ids.featureId,
        resultBodyId: payload.ids.bodyId
      })),
      // The lock this run has been holding since before it wrote a byte. The
      // run adopts it instead of competing for it.
      reservation: commitLock,
      ...(deps.beforeCommit ? { beforeCommit: deps.beforeCommit } : {}),
      // The hook terminates the disposable rebuild worker through this same
      // signal, then re-checks it at the upload and commit boundaries.
      cancelled: () => signal?.aborted === true,
      ...(signal ? { signal } : {}),
      validatingMessage:
        deps.validatingMessage ??
        `Checking ${file.name} against exact geometry…`,
      // The workspace stays live while this rebuilds, and rebuilding a large
      // assembly takes minutes: renaming a feature or nudging a body in that
      // time must not destroy the import. The candidate is simply rebuilt
      // against the moved document instead — an import appends a feature that
      // reads nothing but its own source bytes, so the second pass can only
      // reach the same verdict, and the parsed source is cached by checksum
      // so it costs no re-parse.
      revalidateOnDocumentMove: true,
      // Archiving ahead of the rebuild spends a transfer of up to 128 MB on a
      // file the kernel may be about to refuse, and leaves an artifact
      // nothing references. Best-effort: the source stays in the local blob
      // store (or embedded) and rebuilds remain deterministic and offline
      // either way.
      finalize: async () => {
        // Edit permission can flip during a rebuild that takes minutes (View
        // mode, or the project opened in a second tab). Refusing here costs
        // nothing and keeps the upload from producing an artifact the commit
        // is then not allowed to reference. The window it leaves is the
        // upload itself, which is why the local bytes survive an archive that
        // outran its permission.
        const blockedReason = deps.editDisabledReason();
        if (blockedReason) {
          throw new Error(`Cannot import geometry: ${blockedReason}.`);
        }
        let artifactId = localArtifactId;
        try {
          progress?.update({ phase: 'archiving', fraction: 0 });
          artifactId = await deps.archive({
            // An IGES import's bytes are its STEP translation, and the
            // archive is named for what it holds (#2380).
            fileName: stepSourceArchive(file.name).fileName,
            contentType: deps.contentType,
            kind: 'step-import',
            body: file,
            metadata: { source: 'direct-upload' },
            ...(signal ? { signal } : {}),
            onUploadProgress: (uploaded, total) =>
              progress?.update({
                phase: 'archiving',
                fraction: total > 0 ? uploaded / total : null
              })
          });
          archived = true;
        } catch (error) {
          archiveFailure = accountUploadFailureReason(error, file.size);
          // Local-only, and listed in the File menu for a later retry.
          //
          // A cancelled upload lands here too, and must NOT be rethrown: a
          // throw out of `finalize` is caught by the commit hook and reported
          // as a rejection, which would blame the file for something the user
          // did. The hook re-checks `cancelled` immediately after finalize
          // returns, so the run still ends as cancelled and nothing commits.
        }
        return makeImport(artifactId);
      },
      // Two separate facts: the source is stored, and the exact kernel
      // rebuilt a body from it. Claiming the second before the rebuild ran is
      // what left a success toast next to an empty viewport.
      successMessage: () =>
        deps.successMessage?.({
          fileName: file.name,
          archived,
          bodies: payloads.length,
          ...(archiveFailure ? { archiveFailure } : {})
        }) ??
        importSuccessMessage({
          fileName: file.name,
          archived,
          bodies: payloads.length,
          archiveFailure
        }) +
          (structureRefusal !== undefined
            ? ' Its assembly structure could not be read. Imported flat solids. See Diagnostics for details.'
            : '') +
          pmiNotice,
      // Imported, but without the structure the file declared: news to read.
      successTone: () =>
        deps.successTone?.() ??
        (deps.successMessage === undefined &&
        (structureRefusal !== undefined || pmiNotice !== '')
          ? 'warning'
          : 'ready'),
      onFailure: (message) => {
        // The kernel's verdict is already in the status bar. The host sink
        // renders inline in whichever feature form is open, and an import has
        // none of its own — routing it there would show a STEP parse error as
        // the refusal of an unrelated operation.
        //
        // Kept here, though, because the progress card is this import's own
        // surface: it can say why the file was refused instead of leaving
        // the reason in a status line that the next message overwrites.
        const refusal = stepImportRefusal(message);
        rejection = refusal.message;
        if (refusal.detail) {
          status.setStatus(refusal.message, {
            detail: refusal.detail,
            refusal: true
          });
        }
      }
    });
  } catch (error) {
    if (isCancellation(error, signal)) {
      outcome = 'cancelled';
    } else {
      const refusal = stepImportRefusal(
        errorMessage(error, 'STEP import failed.')
      );
      thrown = refusal.message;
      if (refusal.detail) {
        status.setStatus(thrown, { detail: refusal.detail, refusal: true });
      } else {
        status.setStatus(thrown, { refusal: true });
      }
    }
  } finally {
    // `run` released the lock itself; this covers every path that never reached
    // it, and releasing twice is a no-op.
    commitLock.release();
    // Each a no-op once its worker was taken; otherwise it is never used.
    releasePrewarm?.();
    pendingInspection?.dispose();
    if (sourceRef) {
      deps.marks.inFlight.release(sourceRef.checksumSha256);
    }
  }
  // Said HERE rather than in the catch above, because a cancel reaches this
  // point two different ways: thrown while reading, or returned by the commit
  // hook after it terminates a disposable exact-rebuild worker. Only the first
  // path passes through the catch, so the shared ending owns the status text.
  if (outcome === 'cancelled') {
    status.setStatus(`${file.name} was not imported: you cancelled it.`);
  }
  progress?.finish(
    importRunOutcome({
      outcome,
      archived,
      archiveFailure,
      bodies: bodyCount,
      rejection,
      thrown
    })
  );
  if (!sourceRef) {
    return {
      outcome,
      checksumSha256: null,
      sourceBlobCreated: false,
      sourceDeleted: false
    };
  }
  if (outcome === 'superseded') {
    // The kernel never disagreed with the file; the user's own concurrent edits
    // are why this stopped. Say so, and say what it costs to try again: the
    // bytes are still stored, so the retry re-runs the rebuild and nothing else.
    status.setStatus(
      `${file.name} was not imported: the model kept changing while it rebuilt. ` +
        'Its source is still stored, so importing it again costs only the rebuild.'
    );
  }
  const settledChecksum = sourceRef.checksumSha256;
  const sourceDeleted = await settleImportSource({
    checksumSha256: settledChecksum,
    result:
      outcome === 'committed'
        ? 'committed'
        : outcome === 'cancelled'
          ? // Pruned, not kept. Nobody is waiting on the bytes of an import
            // the user withdrew, the sweep takes a week to notice, and the
            // re-read a retry costs is measured in tenths of a second.
            'cancelled'
          : outcome === 'busy' || outcome === 'superseded'
            ? 'no-verdict'
            : 'refused',
    createdByThisImport: sourceBlobCreated,
    abandonedChecksums: deps.marks.abandoned,
    document: deps.currentDocument(),
    inFlightChecksums: deps.marks.inFlight,
    deleteSourceBlobIfUnreferenced: (checksumSha256) =>
      store.deleteSourceBlobIfUnreferenced({
        checksumSha256,
        claimId: sourceClaimId
      }),
    releaseSourceBlobClaim: () =>
      store.releaseSourceBlobClaim(settledChecksum, sourceClaimId)
  }).catch(() => {
    // DELIBERATELY SWALLOWED. Storage failing here leaves the bytes and claim in
    // place, which is the no-data-loss direction. The import itself has already
    // reached its user-visible verdict, so a cleanup error must not contradict
    // it or widen deletion.
    return false;
  });
  return {
    outcome,
    checksumSha256: settledChecksum,
    sourceBlobCreated,
    sourceDeleted
  };
}
