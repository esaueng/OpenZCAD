/**
 * Importing a DXF, an STL, or a 3MF, OBJ, glTF binary or PLY mesh into the
 * open project: the reading, the unit question, the validated commit and
 * the archive of the original file. STEP and IGES go through
 * `stepImportRun.ts`.
 *
 * This lived inline in `App.tsx`. Only importing one of these files reaches
 * it, and each of those imports already loaded a module of its own before
 * doing anything (`dxfImport`, `meshImportWorkerClient`), so it loads at that
 * same point instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out.
 * The workspace keeps the entry guard, the refusals that come before any
 * read, the STL import's abort and progress card, and each arm's failure
 * message, so a module that cannot load reads exactly as the module it
 * replaces did.
 */
import type { Dispatch, SetStateAction } from 'react';
import { commandFactories } from '@openzcad/command-system';
import {
  MAX_MESH_SOLID_CONVERSION_TRIANGLES,
  type ShaprImportId,
  type ArtifactKind,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import type { AnyCommand, CommandManager } from '@openzcad/command-system';
import type { ShaprImportDialogPhase } from '../components/ShaprImportDialog';
import { api } from './api';
import { trackDetail } from './analytics';
import type { ArchiveArtifactInput } from './archiveArtifact';
import { errorMessage } from './errors';
import type { ImportProgressSink } from './importProgress';
export { watchImportNaming } from './importProjectName';
import type { holdMeshImport } from './importedMeshPayload';
import {
  describeShaprImportFailure,
  describeStlImportFailure,
  unsupportedImportMessage
} from './importFailureText';
import type * as ShaprMigration from './shaprMigration';
import type { ShaprPairInspection } from './shaprImportWorkerClient';
import { settleOwnShaprPreview } from './shaprPreviewSettle';
import type { StepImportStatusSink } from './stepImportRun';
import type { useValidatedFeatureCommit } from '../hooks/useValidatedFeatureCommit';

/** The workspace state an import reads and the actions it takes. */
export interface FileImportHost {
  /** The open project's document when the import began. */
  readonly document: ProjectDocument;
  /** The open project's manager now; compared by identity. */
  manager(): CommandManager | null;
  setStatus: StepImportStatusSink['setStatus'];
  setFeatureFormError(message: string): void;
  /** The unit to read a file that states none in, or null when cancelled. */
  readUnitlessImportAs(input: {
    fileName: string;
    kind: 'mesh' | 'dxf';
    extent: number[] | null;
    documentUnits: UnitSystem;
  }): Promise<UnitSystem | null>;
  requestCommand(command: AnyCommand): boolean;
  newFeatureName(featureName: string): string;
  refuseImportOnCard(fileName: string, message: string): void;
  readonly validatedFeature: ReturnType<typeof useValidatedFeatureCommit>;
  /**
   * A first STEP import into the empty open project has begun: start the
   * worker its validation will run in now (`StepImportRunDeps.prewarmValidation`).
   */
  prewarmFirstStepImport?(signal: AbortSignal): (() => void) | undefined;
  importMarks(): Parameters<typeof holdMeshImport>[2];
  archiveArtifact(input: ArchiveArtifactInput): Promise<string>;
  editDisabledReason(): string | null;
  reportMeshCleanupFailure(error: unknown): void;
  /** False, and says so, once another project is on screen. */
  importStillBelongs(
    projectId: string | null,
    files: ReadonlyArray<File>
  ): boolean;
  startImportAbort(): AbortController;
  finishImportAbort(abort: AbortController): void;
  /** A new import card, for `projectId`'s project (default: the open one). */
  createImportProgressSink(projectId?: string): ImportProgressSink;
  setPendingShaprImport: Dispatch<SetStateAction<PendingShaprImport | null>>;
  /** A Shapr3D apply whose modules would not load: the card says so. */
  shaprApplyCouldNotStart(error: unknown): void;
  /** The Shapr3D preview still reading, if any. */
  readonly shaprPreviewAbort: { current: AbortController | null };
}

/** A `.shapr` + STEP pair on the Shapr3D import card. */
export interface PendingShaprImport {
  shaprFile: File;
  sourceStepFile: File;
  phase: ShaprImportDialogPhase;
  progress: string;
  error: string | null;
  /** The reader's raw words behind `error`, for its Details disclosure. */
  errorDetail?: string | undefined;
  inspection: ShaprPairInspection | null;
}

/**
 * A DXF becomes a sketch. Throws for the workspace to report as "Could not
 * import <file>".
 */
export async function importDxfFile(
  host: FileImportHost,
  file: File,
  importManager: CommandManager
): Promise<void> {
  const { dxfSketchImportPlan, inspectDxfUnits, refuseOversizedDxf } =
    await import('./dxfImport');
  // By bytes, before the file is read into memory at all.
  refuseOversizedDxf(file.size);
  const text = await file.text();
  if (host.manager() !== importManager) return;
  // The unit first, from the header alone; the geometry is then built
  // and checked once, at the reading that will actually be stored.
  const inspection = inspectDxfUnits(text);
  let reading: UnitSystem = importManager.document.units;
  if (!inspection.declaresUnits) {
    const chosen = await host.readUnitlessImportAs({
      fileName: file.name,
      kind: 'dxf',
      extent: inspection.extent,
      documentUnits: importManager.document.units
    });
    if (!chosen) {
      host.setStatus(`${file.name} was not imported: you cancelled it.`);
      return;
    }
    if (host.manager() !== importManager) return;
    reading = chosen;
  }
  const plan = dxfSketchImportPlan(
    importManager.document,
    file.name,
    text,
    host.newFeatureName,
    reading
  );
  if (host.requestCommand(plan.command)) host.setStatus(plan.status);
}

/**
 * An STL, read in a disposable worker and committed through the validated
 * feature run. The workspace has started `abort` and `progress` and reports
 * what this throws; a mesh-archive cleanup failure is left in `cleanup`.
 */
export async function importStlFile(
  host: FileImportHost,
  input: {
    file: File;
    contentType: string;
    importManager: CommandManager;
    abort: AbortController;
    progress: ImportProgressSink;
    cleanup: { failure: unknown };
  }
): Promise<void> {
  const { file, contentType, importManager, abort, progress, cleanup } = input;
  const doc = host.document;
  const { importStlInDisposableWorker } =
    await import('./meshImportWorkerClient');
  let parsed: Awaited<ReturnType<typeof importStlInDisposableWorker>>;
  try {
    parsed = await importStlInDisposableWorker(file, abort.signal);
  } catch (error) {
    if (abort.signal.aborted) throw error;
    const plain = describeStlImportFailure(error);
    progress.finish({ tone: 'error', message: plain.message });
    host.setStatus(plain.message, plain.detail ? { detail: plain.detail } : {});
    return;
  }
  // STL states no unit: the file's numbers are read the way the user
  // says (millimetres, as they always were, is the preselected answer).
  const importUnits = await import('./importUnits');
  abort.signal.throwIfAborted();
  if (host.manager() !== importManager) {
    throw new Error('The project changed while the import was reading.');
  }
  const reading = await host.readUnitlessImportAs({
    fileName: file.name,
    kind: 'mesh',
    extent: parsed.extent,
    documentUnits: doc.units
  });
  if (!reading || abort.signal.aborted) {
    progress.finish({ tone: 'cancelled', message: 'nothing was added' });
    host.setStatus(`${file.name} was not imported: you cancelled it.`);
    return;
  }
  if (host.manager() !== importManager) {
    const message = 'The project changed while the import was waiting.';
    progress.finish({ tone: 'warning', message });
    host.setStatus(message);
    return;
  }
  const readingNote =
    reading === 'mm'
      ? ''
      : `, read as ${importUnits.IMPORT_UNIT_LABELS[reading].toLowerCase()}`;
  const referenceNote =
    parsed.triangleCount > MAX_MESH_SOLID_CONVERSION_TRIANGLES
      ? ' as a mesh reference'
      : '';
  // Taken only around the validated run itself — never across the read.
  // The run's own busy check still refuses a concurrent second drop,
  // and the shelf stays navigable for the switch the run then refuses
  // or cancels at commit.
  const reservation = host.validatedFeature.reserve();
  if (!reservation) {
    const message =
      'Another exact operation is still finishing. Try again once it completes.';
    progress.finish({ tone: 'warning', message });
    host.setStatus(message);
    host.setFeatureFormError(message);
    return;
  }
  try {
    progress.update({ phase: 'building', fraction: null });
    const [{ createBodyFeatureIds }, meshImport] = await Promise.all([
      import('@openzcad/document-core'),
      import('./importedMeshPayload')
    ]);
    const previewIds = createBodyFeatureIds();
    // One payload for the preview and the commit, adopted into this
    // document's units and stored under the lock: the feature names it
    // by reference, so neither the node, its command nor its undo entry
    // repeats the mesh.
    const hold = await meshImport.holdMeshImport(
      parsed,
      doc.units,
      host.importMarks(),
      reading,
      doc.projectId
    );
    let outcome:
      Awaited<ReturnType<typeof host.validatedFeature.run>> | 'failed' =
      'failed';
    let note = '.';
    let rejection: string | null = null;
    let meshArchive: Awaited<
      ReturnType<typeof meshImport.archiveImportedMesh>
    > | null = null;
    const discardMeshPayload = (artifactId: string) =>
      api.discardMeshPayload(doc.projectId, artifactId);
    try {
      outcome = await host.validatedFeature.run(
        meshImport.importedMeshCommand(
          { ...parsed, assumedUnits: reading },
          hold.form,
          `artifact_local_${crypto.randomUUID()}`,
          previewIds
        ),
        {
          featureName: parsed.name,
          resultBodyId: previewIds.bodyId,
          reservation,
          cancelled: () => abort.signal.aborted,
          signal: abort.signal,
          validatingMessage: `Checking ${file.name} against exact geometry…`,
          successMessage: () =>
            `Imported ${parsed.triangleCount} triangles from ${file.name}${referenceNote}${readingNote}${note}`,
          // No revalidation: an import appends a feature to a project,
          // and a project switch mid-rebuild must refuse (or cancel), not
          // rebuild the candidate against a document it was never meant
          // for. The hook still re-checks the project at commit, and
          // drops a stale derived rather than blanking whatever else
          // landed meanwhile.
          revalidateOnDocumentMove: false,
          // Imports own their refusal card; do not leave the diagnostic
          // in whichever unrelated feature form happens to be open.
          onFailure: (message) => {
            rejection = message;
          },
          finalize: async () => {
            const blockedReason = host.editDisabledReason();
            if (blockedReason) {
              throw new Error(`Cannot import geometry: ${blockedReason}.`);
            }
            progress.update({ phase: 'archiving', fraction: 0 });
            // Best-effort; a cancelled upload rethrows so the run ends
            // cancelled and nothing commits.
            const archived = (meshArchive =
              await meshImport.archiveImportedMesh({
                hold,
                sourceName: parsed.name,
                original: {
                  fileName: file.name,
                  contentType,
                  kind: 'stl-import',
                  body: file
                },
                archive: host.archiveArtifact,
                discard: discardMeshPayload,
                signal: abort.signal,
                onCleanupFailure: (error) => {
                  cleanup.failure = error;
                }
              }));
            note = archived.note;
            if (abort.signal.aborted) {
              throw new DOMException('The import was cancelled.', 'AbortError');
            }
            return meshImport.importedMeshCommand(
              { ...parsed, assumedUnits: reading },
              hold.form,
              archived.artifactId,
              previewIds
            );
          }
        }
      );
    } finally {
      cleanup.failure =
        (await meshImport.cleanupUncommittedMeshArchive(
          meshArchive,
          outcome === 'committed',
          discardMeshPayload
        )) ?? cleanup.failure;
      // Kept for a commit, removed for a refusal or a cancel — and
      // never left behind by a run that threw on the way.
      await hold.settle(
        meshImport.meshImportRunResult(outcome, abort.signal.aborted),
        host.manager()?.document ?? null
      );
    }
    // Every terminal result settles the card before its abort handle is
    // retired. A committed mesh previously left "Archiving a copy"
    // running forever; Cancel then had no live operation to withdraw.
    if (outcome === 'committed') {
      // Settles like any completed import, archived or not (EDGE-05): a
      // payload that did not upload is a local-only source, which the
      // save-state indicator and the File menu already offer to archive.
      progress.finish({
        tone: 'ok',
        message: `${parsed.triangleCount} triangles${referenceNote}`,
        landed: true
      });
    } else if (outcome === 'cancelled') {
      progress.finish({
        tone: 'cancelled',
        message: 'nothing was added'
      });
      host.setStatus(`${file.name} was not imported: you cancelled it.`);
    } else if (outcome === 'busy') {
      progress.finish({
        tone: 'warning',
        message: 'another exact operation was still running'
      });
    } else {
      progress.finish({
        tone: outcome === 'superseded' ? 'warning' : 'error',
        message: rejection ?? 'the file was refused'
      });
    }
  } finally {
    reservation.release();
  }
}

/**
 * 3MF, OBJ, glTF binary and PLY: read by the kernel's translators in a
 * disposable worker into the triangles an STL import produces, then stored
 * and committed as the same `imported-mesh` feature.
 */
export async function importMeshFile(
  host: FileImportHost,
  file: File,
  contentType: string,
  importManager: CommandManager
): Promise<void> {
  const doc = host.document;
  let mesh;
  // OBJ and PLY state no unit (3MF and glTF do, and arrive converted).
  // The unit is settled before the import runs, from the file's raw
  // extent, because the import's translator, tessellation and rebuild
  // check all depend on the numbers they read: reading an inch file as
  // millimetres and enlarging the result could change its triangles
  // (#2096).
  let reading: UnitSystem | null = null;
  try {
    const {
      importMeshFileInDisposableWorker,
      inspectUnitlessMeshInDisposableWorker,
      meshImportFormatForFileName
    } = await import('./meshImportWorkerClient');
    const format = meshImportFormatForFileName(file.name);
    if (!format) {
      host.refuseImportOnCard(file.name, unsupportedImportMessage(file.name));
      return;
    }
    if (format === 'obj' || format === 'ply') {
      reading = await host.readUnitlessImportAs({
        fileName: file.name,
        kind: 'mesh',
        extent: await inspectUnitlessMeshInDisposableWorker(file, format),
        documentUnits: doc.units
      });
      if (!reading) {
        host.setStatus(`${file.name} was not imported: you cancelled it.`);
        return;
      }
    }
    // The open document's units, not millimetres: the import runs the
    // rebuild this document will run, and it has to run it on the numbers
    // this document will store.
    mesh = await importMeshFileInDisposableWorker(
      file,
      format,
      doc.units,
      undefined,
      reading ?? undefined
    );
  } catch (error) {
    trackDetail('error_import');
    host.setStatus(errorMessage(error, `${file.name} import failed.`));
    return;
  }
  if (reading) {
    const { IMPORT_UNIT_LABELS } = await import('./importUnits');
    mesh = {
      ...mesh,
      assumedUnits: reading,
      ...(reading === 'mm'
        ? {}
        : { sourceUnit: IMPORT_UNIT_LABELS[reading].toLowerCase() })
    };
  }
  await commitImportedMesh(host, {
    file,
    contentType,
    artifactKind: 'mesh-import',
    importManager,
    mesh: { name: file.name, ...mesh }
  });
}

/**
 * The kernel-read formats' half of a mesh import: store the payload, archive
 * it and the original upload, and commit one `imported-mesh` feature in
 * document units.
 *
 * STL commits through the validated-feature run instead, but builds the
 * same command with the same `importedMeshCommand` — that shared builder,
 * units included, is what keeps them the same feature: a mesh body from a
 * 3MF is indistinguishable downstream from one out of an STL, including in
 * autosave, reopen and export.
 */
async function commitImportedMesh(
  host: FileImportHost,
  input: {
    file: File;
    contentType: string;
    artifactKind: Extract<ArtifactKind, 'stl-import' | 'mesh-import'>;
    /**
     * The manager this import belongs to, captured before the file was read.
     */
    importManager: CommandManager;
    mesh: {
      name: string;
      triangleCount: number;
      /** Millimetres, whatever the file declared. */
      vertices: number[];
      indices: number[];
      /** Set when the file declared a unit that was converted to millimetres. */
      sourceUnit?: string;
      /** The unit a file that stated none was read in. */
      assumedUnits?: UnitSystem;
    };
  }
): Promise<void> {
  const { file, contentType, artifactKind, importManager, mesh } = input;
  // The same render's document the workspace's entry guard checked.
  const doc = host.document;
  const meshImport = await import('./importedMeshPayload');
  // The payload by reference, in the units of the document that was open
  // when the file was read (the rebuild check ran in them too).
  const hold = await meshImport.holdMeshImport(
    mesh,
    doc.units,
    host.importMarks(),
    undefined,
    doc.projectId
  );
  let created = false;
  let meshArchive: Awaited<
    ReturnType<typeof meshImport.archiveImportedMesh>
  > | null = null;
  let meshCleanupFailure: unknown = null;
  const discardMeshPayload = (artifactId: string) =>
    api.discardMeshPayload(doc.projectId, artifactId);
  try {
    // Best-effort: a storage failure must not block the import.
    const archived = (meshArchive = await meshImport.archiveImportedMesh({
      hold,
      sourceName: mesh.name,
      original: {
        fileName: file.name,
        contentType,
        kind: artifactKind,
        body: file
      },
      archive: host.archiveArtifact,
      discard: discardMeshPayload,
      onCleanupFailure: (error) => {
        meshCleanupFailure = error;
      }
    }));

    // Between the entry check and here are several awaits, among them an
    // upload of up to 128 MB. This path shows no busy state and no import
    // card, so Home and the project shelf stay live throughout — and the
    // import's rebuild check ran in the units of the document that was open
    // when the file was read, which also scaled the vertices above, so
    // landing them anywhere else is both the wrong project and the wrong
    // size. The STEP path is guarded by `useValidatedFeatureCommit`; this
    // one had nothing.
    if (host.manager() !== importManager) {
      host.setStatus('The project changed while the import finished.');
      return;
    }
    created = host.requestCommand(
      meshImport.importedMeshCommand(mesh, hold.form, archived.artifactId)
    );
    if (created) {
      // A converted file says so: the numbers in the document are not the
      // numbers in the file, and nothing else on screen would reveal it.
      const converted =
        mesh.sourceUnit && mesh.sourceUnit !== 'millimeter'
          ? `, converted from ${mesh.sourceUnit}`
          : '';
      host.setStatus(
        `Imported ${mesh.triangleCount} triangles from ${file.name}${converted}${archived.note}`
      );
    }
  } finally {
    meshCleanupFailure =
      (await meshImport.cleanupUncommittedMeshArchive(
        meshArchive,
        created,
        discardMeshPayload
      )) ?? meshCleanupFailure;
    await hold.settle(
      created ? 'committed' : 'refused',
      host.manager()?.document ?? null
    );
    host.reportMeshCleanupFailure(meshCleanupFailure);
  }
}

/**
 * Applies a previewed Shapr3D pair: the recovered history as non-operative
 * evidence, and the companion STEP rebuilt and checked as the exact body.
 * The workspace has already put the card in its applying state.
 */
export async function applyShaprImport(
  host: FileImportHost,
  input: {
    pending: PendingShaprImport & { inspection: ShaprPairInspection };
    applyProjectId: string;
    shaprFiles: File[];
    importId: ShaprImportId;
  }
): Promise<void> {
  const { pending, applyProjectId, shaprFiles, importId } = input;
  // Loaded here, after the card says it is applying, so a second click
  // during the load finds the apply already under way.
  let shaprMigrationDraft: typeof ShaprMigration.shaprMigrationDraft;
  try {
    ({ shaprMigrationDraft } = await import('./shaprMigration'));
  } catch (error) {
    host.shaprApplyCouldNotStart(error);
    return;
  }
  const migration = shaprMigrationDraft({
    ir: pending.inspection.ir,
    shaprFileName: pending.shaprFile.name,
    stepFileName: pending.sourceStepFile.name,
    stepChecksumSha256: pending.inspection.stepChecksumSha256
  });
  if (!host.importStillBelongs(applyProjectId, shaprFiles)) return;
  const shaprAbort = host.startImportAbort();
  const { runStepImport } = await import('./stepImportRun');
  if (!host.importStillBelongs(applyProjectId, shaprFiles)) {
    host.finishImportAbort(shaprAbort);
    return;
  }
  const result = await runStepImport({
    file: pending.inspection.sanitizedStepFile,
    contentType:
      pending.inspection.sanitizedStepFile.type || 'application/step',
    archive: host.archiveArtifact,
    validatedFeature: host.validatedFeature,
    signal: shaprAbort.signal,
    status: {
      setStatus: host.setStatus,
      setFeatureFormError: host.setFeatureFormError
    },
    progress: host.createImportProgressSink(),
    marks: host.importMarks(),
    currentDocument: () => host.manager()?.document ?? null,
    editDisabledReason: () => host.editDisabledReason(),
    stillCurrent: () => host.manager()?.document.projectId === applyProjectId,
    newId: () => crypto.randomUUID(),
    commandFactory: (step) =>
      commandFactories.importShaprGuided({ step, migration, importId }),
    validatingMessage:
      'Rebuilding the companion STEP and checking exact geometry…',
    successMessage: ({ archived }) =>
      `Imported ${pending.shaprFile.name}: exact STEP body rebuilt; recovered history saved as non-operative evidence` +
      (archived
        ? '; sanitized STEP source archived.'
        : '; sanitized STEP source saved locally.')
  });
  host.finishImportAbort(shaprAbort);
  // A newer preview (another pair, perhaps in another project) is not this
  // apply's to close or mark failed.
  if (result.outcome === 'committed') {
    host.setPendingShaprImport((current) =>
      settleOwnShaprPreview(current, pending.shaprFile, () => null)
    );
    return;
  }
  host.setPendingShaprImport((current) =>
    settleOwnShaprPreview(current, pending.shaprFile, (own) => ({
      ...own,
      phase: 'preview',
      progress: 'Preview ready.',
      error:
        'The exact STEP body was not committed. Review the status message, then retry or cancel.'
    }))
  );
}

/**
 * Reads a `.shapr` + STEP pair in the isolated parser worker and shows its
 * preview on the Shapr3D import card, replacing any preview still reading.
 */
export async function previewShaprPair(
  host: FileImportHost,
  shaprFile: File,
  sourceStepFile: File
): Promise<void> {
  host.shaprPreviewAbort.current?.abort();
  const controller = new AbortController();
  host.shaprPreviewAbort.current = controller;
  host.setPendingShaprImport({
    shaprFile,
    sourceStepFile,
    phase: 'parsing',
    progress: 'Starting the isolated parser worker…',
    error: null,
    inspection: null
  });
  try {
    const { inspectShaprPair } = await import('./shaprImportWorkerClient');
    const inspection = await inspectShaprPair(shaprFile, sourceStepFile, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (host.shaprPreviewAbort.current === controller) {
          host.setPendingShaprImport((current) =>
            current ? { ...current, progress } : null
          );
        }
      }
    });
    if (host.shaprPreviewAbort.current !== controller) {
      return;
    }
    host.setPendingShaprImport((current) =>
      current
        ? {
            ...current,
            phase: 'preview',
            progress: 'Preview ready.',
            inspection
          }
        : null
    );
  } catch (error) {
    if (controller.signal.aborted) {
      return;
    }
    const plain = describeShaprImportFailure(error);
    host.setStatus(plain.message, plain.detail ? { detail: plain.detail } : {});
    host.setPendingShaprImport((current) =>
      current
        ? {
            ...current,
            phase: 'preview',
            progress: '',
            error: plain.message,
            errorDetail: plain.detail
          }
        : null
    );
  } finally {
    if (host.shaprPreviewAbort.current === controller) {
      host.shaprPreviewAbort.current = null;
    }
  }
}
