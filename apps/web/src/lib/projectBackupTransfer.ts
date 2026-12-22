import { avoidWindowsReservedName } from '@openzcad/shared';
import { shownProjectName } from './demoDefinitions';
import { saveFile, type SaveOutcome } from './saveFile';
import {
  durationBucket,
  trackDetail,
  trackSize,
  trackUsage
} from './analytics';
import type { ImportProgressSink } from './importProgress';
import {
  documentAssetsWithHistory,
  documentNodesWithHistory,
  importedSourceReferenceOf,
  importedStepSourceFormat,
  isImportedSourceReference
} from '@openzcad/shared';
import type { StoredMeasurementRecord } from './measurementRecord';
import { withoutDerivedProjection } from '@openzcad/document-core';
import {
  artifactLogicalBytes,
  compressStepSource,
  importArtifactIds,
  MAX_STEP_SOURCE_BYTES
} from '@openzcad/persistence';
import type { ArtifactRecord, ProjectDocument } from '@openzcad/shared';
import {
  api,
  ApiError,
  E2EE_CUTOVER_UNRESOLVED_CODE,
  E2EE_FORMAT_MISMATCH_CODE,
  encryptedPinProblem,
  encryptedProjectPinsUnavailable,
  isEncryptedProject,
  pinStorageUnavailable
} from './api';
import { desktopFetch } from './desktopBridge';
import { prepareProjectSources, type ProjectSource } from './projectSources';
import { encryptedBlobSource } from './e2ee/blobReferences';
import {
  loadLastSyncedVersion,
  listLocalSaveStateCheckpoints,
  loadLocalSaveState,
  loadProjectBackupFiles,
  loadProjectMeasurements,
  loadSourceBlob
} from './localProjectStore';
import {
  MAX_PROJECT_BACKUP_BYTES,
  backupBase64,
  backupFileBytes,
  checksum,
  packBackupFile,
  parseProjectBackup,
  type BackupSource,
  type ProjectBackup
} from './projectBackup';

function downloadSizeError(limit: number): Error {
  return new Error(
    limit === MAX_PROJECT_BACKUP_BYTES
      ? 'Project backup exceeds the 256 MB limit.'
      : 'Project backup exceeds the remaining download size limit.'
  );
}

export async function readBackupResponse(
  response: Response,
  limit = MAX_PROJECT_BACKUP_BYTES
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok)
    throw new Error(`Could not fetch project file (${response.status}).`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Project file response was empty.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw downloadSizeError(limit);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * An archived file's bytes: an encrypted project's blob is downloaded and
 * decrypted in the decode worker against the reference this page holds
 * (ADR-024 Phase 4); anything else is the plaintext download.
 */
async function archivedBytes(
  artifactId: string,
  limit?: number,
  /** The project the artifact is listed under, when the caller knows it. */
  projectId?: string
): Promise<Uint8Array<ArrayBuffer>> {
  const encrypted = encryptedBlobSource(artifactId, projectId);
  if (encrypted) {
    const bytes = await encrypted.read();
    if (limit !== undefined && bytes.byteLength > limit)
      throw downloadSizeError(limit);
    return new Uint8Array(bytes);
  }
  return readBackupResponse(
    await desktopFetch(
      `/api/artifacts/${encodeURIComponent(artifactId)}/download`
    ),
    limit
  );
}

export async function createProjectBackup(
  document: ProjectDocument,
  cloudProject: boolean,
  measurements?: StoredMeasurementRecord | null,
  options: {
    localOnly?: boolean;
    includeEncryptedFiles?: boolean;
    /** Original interchange files are optional; rebuild sources always travel. */
    includeOriginalImports?: boolean;
    /** Reuse one project-scoped catalog throughout a bulk download. */
    artifacts?: readonly ArtifactRecord[];
    /** Complete cloud retention catalog, when a bulk export already read it. */
    retainedRevisionIds?: ReadonlySet<string>;
    /** Avoid parsing the finished backup again just to discover its coverage. */
    onSaveState?(revisionId: string): void;
    /** A bulk export can impose a smaller remaining staging budget. */
    maxBytes?: number;
    /** The finished backup's sources, for a notice about what they hold. */
    onSources?(sources: readonly BackupSource[]): void;
  } = {}
): Promise<string> {
  const maxBytes = Math.min(
    MAX_PROJECT_BACKUP_BYTES,
    Math.max(0, options.maxBytes ?? MAX_PROJECT_BACKUP_BYTES)
  );
  const capacityError = () =>
    new Error(
      maxBytes < MAX_PROJECT_BACKUP_BYTES
        ? 'Project backup exceeds the remaining bulk-download memory budget. Download this project separately.'
        : 'Project backup exceeds the 256 MB limit.'
    );
  const snapshot = withoutDerivedProjection(document);
  const storedFiles = await loadProjectBackupFiles(snapshot.projectId);
  // Internal mesh payloads belong in sources, where their content key makes
  // one copy serve the current document, undo history and saved states.
  // Keep older backups' file bytes available as a source-resolution fallback.
  // Reference-image pictures (I05) are sources in the same way.
  const files: ProjectBackup['files'] = [];
  const backup: ProjectBackup = {
    format: 'openzcad-project',
    version: 1,
    document: snapshot,
    files,
    sources: [],
    saveStates: [],
    measurements:
      measurements === undefined
        ? await loadProjectMeasurements(snapshot.projectId)
        : measurements
  };
  const remote =
    !options.localOnly &&
    (cloudProject ||
      (await loadLastSyncedVersion(snapshot.projectId)) !== null);
  let bytesUsed = new Blob([JSON.stringify({ ...backup, document: null })])
    .size;
  const ensureSpace = (length: number) => {
    if (bytesUsed + length > maxBytes) throw capacityError();
  };
  const reserve = (length: number) => {
    ensureSpace(length);
    bytesUsed += length;
  };
  ensureSpace(0);
  // What a cloud project's backup includes depends on whether it is
  // encrypted. While this device cannot tell (its pins are unavailable and
  // it holds every project as encrypted), refuse rather than finish a
  // backup that silently leaves files out.
  if (remote && encryptedProjectPinsUnavailable()) {
    throw pinStorageUnavailable();
  }
  // Likewise while this device's pin disagrees with what it knows: a
  // switch to encryption it has not seen finish, or a listing that says
  // the project is not encrypted.
  if (remote && encryptedPinProblem(snapshot.projectId)) {
    throw backupUnresolved(snapshot.projectId);
  }
  const artifacts =
    remote &&
    (!isEncryptedProject(snapshot.projectId) || options.includeEncryptedFiles)
      ? (options.artifacts ??
        (await api.listArtifacts(snapshot.projectId)).artifacts)
      : [];
  // One payload per checksum. Every import that reads it still adds its
  // provenance: a native STEP import visited first must not hide that the
  // same bytes are also an IGES import's translation (#2430).
  const sourcesByChecksum = new Map<string, BackupSource>();
  let decodedSourceBytes = 0;
  async function archiveSource(source: ProjectSource): Promise<string> {
    const { ref, artifactId } = source;
    // The bytes are STEP whatever the import's name says; an IGES import's
    // original file is not stored, so the backup says it holds the
    // translation instead (#2380).
    const igesName =
      source.kind === 'step-import' &&
      importedStepSourceFormat(source.name) === 'iges'
        ? source.name
        : null;
    if (sourcesByChecksum.has(ref.checksumSha256)) {
      if (igesName) noteTranslation(ref.checksumSha256, igesName);
      return artifactId;
    }
    const mayCompress =
      source.kind === 'step-import' &&
      ref.logicalBytes <= MAX_STEP_SOURCE_BYTES;
    if (!mayCompress) ensureSpace(4 * Math.ceil(ref.logicalBytes / 3));
    decodedSourceBytes += ref.logicalBytes;
    if (decodedSourceBytes > MAX_PROJECT_BACKUP_BYTES)
      throw new Error('Decoded project sources exceed the 256 MB limit.');
    let bytes = source.bytes ?? (await loadSourceBlob(ref.checksumSha256));
    if (!bytes) {
      const archived = storedFiles.find(
        (file) => file.artifact.artifactId === artifactId
      );
      bytes = archived
        ? backupFileBytes(archived)
        : options.localOnly
          ? null
          : await archivedBytes(artifactId, ref.logicalBytes);
    }
    if (
      !bytes ||
      bytes.length !== ref.logicalBytes ||
      (await checksum(bytes)) !== ref.checksumSha256
    )
      throw new Error(
        `Missing or damaged ${source.kind === 'mesh-payload' ? 'mesh data' : source.kind === 'reference-image' ? 'image' : 'STEP source'}: ${source.name}`
      );
    const input = mayCompress ? new Blob([bytes]) : null;
    const stored = input && (await compressStepSource(input));
    const compressed = stored !== null && stored !== input;
    const storedBytes = compressed ? stored.size : bytes.length;
    ensureSpace(4 * Math.ceil(storedBytes / 3));
    const packed: BackupSource = {
      sha256: ref.checksumSha256,
      logicalBytes: bytes.length,
      base64: backupBase64(
        compressed ? new Uint8Array(await stored.arrayBuffer()) : bytes
      ),
      ...(compressed ? { encoding: 'gzip' as const } : {}),
      contentType: source.contentType,
      ...(igesName
        ? { translatedFrom: withTranslation(undefined, igesName) }
        : {})
    };
    reserve(new Blob([JSON.stringify(packed)]).size);
    if (compressed) backup.version = 2;
    backup.sources!.push(packed);
    sourcesByChecksum.set(ref.checksumSha256, packed);
    return artifactId;
  }
  /** Adds an IGES import's name to the STEP source its translation is. */
  function noteTranslation(sha256: string, sourceName: string) {
    const existing = sourcesByChecksum.get(sha256);
    if (existing?.contentType !== 'model/step') return;
    const translatedFrom = withTranslation(existing.translatedFrom, sourceName);
    if (translatedFrom === existing.translatedFrom) return;
    reserve(
      translationBytes(translatedFrom) -
        translationBytes(existing.translatedFrom)
    );
    existing.translatedFrom = translatedFrom;
  }
  /**
   * `prepareProjectSources` archives once per artifact, so an IGES import
   * sharing an archive with a STEP import met first (a duplicate maps equal
   * bytes to one archive) never reaches `archiveSource`. Every prepared
   * import names its source here instead (#2430).
   */
  function labelTranslations(prepared: ProjectDocument) {
    for (const node of documentNodesWithHistory(prepared)) {
      if (
        node.kind === 'feature' &&
        node.data.featureKind === 'imported-step' &&
        importedStepSourceFormat(node.data.sourceName) === 'iges'
      ) {
        const ref = importedSourceReferenceOf(node.data);
        if (isImportedSourceReference(ref))
          noteTranslation(ref.checksumSha256, node.data.sourceName);
      }
    }
  }
  backup.document = await prepareProjectSources(snapshot, archiveSource);
  labelTranslations(backup.document);
  reserve(new Blob([JSON.stringify(backup.document)]).size - 4);
  const canonicalIds = new Set(
    snapshot.checkpoints.map((checkpoint) => checkpoint.checkpointId)
  );
  const deviceOnly = (
    await listLocalSaveStateCheckpoints(snapshot.projectId)
  ).filter((checkpoint) => !canonicalIds.has(checkpoint.checkpointId));
  for (const checkpoint of [...snapshot.checkpoints, ...deviceOnly]) {
    const privatePoint = !canonicalIds.has(checkpoint.checkpointId);
    const local = await loadLocalSaveState(
      snapshot.projectId,
      checkpoint.checkpointId
    );
    // A migration can retain the checkpoint under a new signed version.
    // A cached plaintext snapshot still has its original version and files;
    // use the canonical remote snapshot rather than exporting that stale copy.
    const stale =
      remote &&
      !privatePoint &&
      local &&
      (local.version !== checkpoint.documentVersion ||
        (isEncryptedProject(snapshot.projectId) &&
          importArtifactIds(local).some((id) => id.startsWith('artifact_'))));
    const cached = stale ? null : local;
    let saved =
      cached ??
      (remote &&
      !privatePoint &&
      (options.retainedRevisionIds === undefined ||
        options.retainedRevisionIds.has(checkpoint.revisionId))
        ? await api.loadRevision(snapshot.projectId, checkpoint.revisionId)
        : null);
    if (
      saved &&
      !cached &&
      remote &&
      !privatePoint &&
      isEncryptedProject(snapshot.projectId)
    ) {
      const captured = saved.checkpoints.at(-1);
      // Older encrypted writers advanced the envelope/document version after
      // minting the point. The verified revision still contains the captured
      // model. Restore its logical snapshot version in this backup only;
      // leave the signed source and the current head unchanged.
      if (
        saved.projectId === snapshot.projectId &&
        captured?.checkpointId === checkpoint.checkpointId &&
        captured.revisionId === checkpoint.revisionId &&
        captured.documentVersion === checkpoint.documentVersion &&
        saved.revisions.at(-1)?.revisionId === checkpoint.revisionId &&
        saved.version === checkpoint.documentVersion + 1
      ) {
        saved = { ...saved, version: checkpoint.documentVersion };
      }
    }
    if (saved) {
      const state = {
        checkpointId: checkpoint.checkpointId,
        document: await prepareProjectSources(saved, archiveSource),
        ...(privatePoint ? { deviceOnly: true as const } : {})
      };
      labelTranslations(state.document);
      reserve(new Blob([JSON.stringify(state)]).size);
      backup.saveStates!.push(state);
      const revisionId = state.document.revisions.at(-1)?.revisionId;
      if (revisionId) options.onSaveState?.(revisionId);
    }
  }
  // Assets not satisfied by canonical sources still need their file contents.
  const requiredFiles = new Set<string>();
  for (const candidate of [
    backup.document,
    ...backup.saveStates!.map((state) => state.document)
  ]) {
    for (const asset of documentAssetsWithHistory(candidate)) {
      if (
        asset.artifactId &&
        (!asset.checksum || !sourcesByChecksum.has(asset.checksum))
      )
        requiredFiles.add(asset.artifactId);
    }
  }
  const originalImport = (kind: string) =>
    ['step-import', 'stl-import', 'mesh-import'].includes(kind);
  const wantFile = (artifact: ArtifactRecord) =>
    artifact.kind !== 'mesh-payload' &&
    artifact.kind !== 'reference-image' &&
    (!originalImport(artifact.kind) ||
      options.includeOriginalImports ||
      requiredFiles.has(artifact.artifactId));
  const addFile = (file: ProjectBackup['files'][number]) => {
    if (
      file.artifact.kind === 'step-import' &&
      sourcesByChecksum.has(file.sha256)
    ) {
      // Even an opt-in original under a different archive ID need not repeat
      // identical STEP bytes. Its metadata can resolve the canonical source.
      for (const candidate of [
        backup.document,
        ...backup.saveStates!.map((state) => state.document)
      ]) {
        for (const asset of documentAssetsWithHistory(candidate)) {
          if (asset.artifactId === file.artifact.artifactId)
            asset.checksum = file.sha256;
        }
      }
      return;
    }
    reserve(new Blob([JSON.stringify(file)]).size);
    files.push(file);
  };
  for (const file of storedFiles) {
    if (wantFile(file.artifact)) addFile(file);
  }
  // Bulk exports keep archived exports too, using the verified blob reader.
  if (
    remote &&
    (!isEncryptedProject(snapshot.projectId) || options.includeEncryptedFiles)
  ) {
    for (const artifact of artifacts) {
      if (
        !wantFile(artifact) ||
        files.some((file) => file.artifact.artifactId === artifact.artifactId)
      )
        continue;
      const logicalBytes = artifactLogicalBytes(artifact);
      // A requested STEP original can match a canonical source that already
      // fits. Only charge it if its verified bytes actually differ.
      const mayDeduplicate =
        artifact.kind === 'step-import' &&
        sourcesByChecksum.size > 0 &&
        logicalBytes !== undefined &&
        logicalBytes <= MAX_STEP_SOURCE_BYTES;
      if (!mayDeduplicate && logicalBytes !== undefined)
        ensureSpace(4 * Math.ceil(logicalBytes / 3));
      const body = await archivedBytes(
        artifact.artifactId,
        mayDeduplicate
          ? logicalBytes
          : Math.max(0, Math.floor(((maxBytes - bytesUsed) * 3) / 4))
      );
      addFile(await packBackupFile(artifact, body.buffer));
    }
  }
  const text = JSON.stringify(backup);
  if (new Blob([text]).size > maxBytes) throw capacityError();
  await parseProjectBackup(text);
  options.onSources?.(backup.sources!);
  return text;
}

/**
 * Adds an IGES import's name to the provenance of the STEP bytes it was
 * restated as. One import keeps the original `{ format, sourceName }`
 * shape; a second distinct name adds `sourceNames`, listing every one.
 */
function withTranslation(
  current: BackupSource['translatedFrom'],
  sourceName: string
): NonNullable<BackupSource['translatedFrom']> {
  if (!current) return { format: 'iges', sourceName };
  const names = current.sourceNames ?? [current.sourceName];
  return names.includes(sourceName)
    ? current
    : { ...current, sourceNames: [...names, sourceName] };
}

/** What a source's `translatedFrom` adds to the serialized backup. */
function translationBytes(
  translatedFrom: BackupSource['translatedFrom']
): number {
  return translatedFrom
    ? new Blob([JSON.stringify({ translatedFrom })]).size - 1
    : 0;
}

/**
 * What a backup does not hold, said when it is exported. An IGES import
 * keeps only the exact STEP it was restated as, so neither the device nor a
 * backup has the original IGES file (#2380). Read from the backup's own
 * sources, so an IGES import kept only in a save state is named too
 * (#2430). Empty when every import's backup holds the bytes that were
 * imported.
 */
export function backupRetentionNote(
  sources: readonly BackupSource[] | undefined
): string {
  const names = new Set<string>();
  for (const { translatedFrom } of sources ?? []) {
    if (translatedFrom?.format !== 'iges') continue;
    for (const name of translatedFrom.sourceNames ?? [
      translatedFrom.sourceName
    ])
      names.add(name);
  }
  if (names.size === 0) return '';
  const [first] = names;
  return names.size === 1
    ? ` ${first} is included as its exact STEP translation; the original IGES file is not stored.`
    : ` ${names.size} IGES imports are included as their exact STEP translations; the original IGES files are not stored.`;
}

/**
 * A complete backup refused because this device cannot tell whether the
 * project is stored encrypted. What it keeps of the project can still be
 * exported (`localOnly`).
 */
export function backupUnresolved(projectId: string): ApiError {
  const unresolved = encryptedPinProblem(projectId) === 'unresolved';
  return new ApiError(
    409,
    unresolved
      ? 'A complete backup isn’t possible yet: the switch to end-to-end encryption didn’t finish on this device, so it can’t tell which files your account stores. Retry encrypting it in Settings › Encryption, or choose “Treat as not encrypted on this device”. You can still export the copy on this device.'
      : 'A complete backup isn’t possible yet: this device keeps the project encrypted, but your account lists it as not encrypted, so it can’t tell which files your account stores. Choose “Treat as not encrypted on this device” if you stopped encrypting it elsewhere. You can still export the copy on this device.',
    unresolved ? E2EE_CUTOVER_UNRESOLVED_CODE : E2EE_FORMAT_MISMATCH_CODE,
    { projectId }
  );
}

export function downloadBackupFile(
  name: string,
  contents: Blob
): Promise<SaveOutcome> {
  return saveFile(name, contents);
}

/**
 * Saves a stored file. An encrypted project's archived export is decrypted
 * in the decode worker and saved from a blob URL (ADR-024 Phase 4, slice
 * 4-7); anything else is this device's backup or the plaintext download.
 */
export async function downloadProjectArtifact(
  artifact: ArtifactRecord
): Promise<void> {
  const local = (await loadProjectBackupFiles(artifact.projectId)).find(
    (file) => file.artifact.artifactId === artifact.artifactId
  );
  const bytes = local
    ? backupFileBytes(local)
    : await archivedBytes(artifact.artifactId, undefined, artifact.projectId);
  // #2508: a stored name such as an imported `NUL.step` is saved with a
  // `_` after the device name, as every export is.
  void downloadBackupFile(
    avoidWindowsReservedName(artifact.name),
    new Blob([bytes], { type: artifact.contentType })
  );
}

/*
 * File → Export project, as the workspace runs it. This lived inline in
 * `App.tsx`, whose first step was loading this module; it lives here so it
 * is cached exactly when the rest of this module is (Download all data also
 * loads it), and the entry chunk stays under its size budget
 * (scripts/report-bundle-sizes.mjs). The workspace keeps the guard, the
 * busy state, the progress card's start and the failure message.
 */

/** What an export reads from, and reports to, the workspace. */
export interface ProjectBackupHost {
  setStatus(message: string): void;
  /** The open project's measurements, when they are this project's. */
  measurementRecord(): StoredMeasurementRecord | undefined;
}

/**
 * Builds and downloads the backup, and settles `sink`. Throws for the
 * workspace to report as "Project export failed".
 */
export async function exportProjectBackup(
  host: ProjectBackupHost,
  input: {
    snapshot: ProjectDocument;
    /** The account holds this project. */
    inAccount: boolean;
    /** Only what this device holds. */
    localOnly: boolean;
    fileName: string;
    sink: ImportProgressSink;
    /** When the export began, if analytics are on. */
    analyticsStarted: number | null;
  }
): Promise<void> {
  const { snapshot, inAccount, localOnly, fileName, sink, analyticsStarted } =
    input;
  const name = shownProjectName(snapshot.name);
  let retentionNote = '';
  const text = await createProjectBackup(
    snapshot,
    inAccount,
    host.measurementRecord(),
    {
      ...(localOnly ? { localOnly: true } : {}),
      onSources: (sources) => {
        retentionNote = backupRetentionNote(sources);
      }
    }
  );
  sink.update({ phase: 'writing', fraction: null });
  const saved = await downloadBackupFile(
    fileName,
    new Blob([text], { type: 'application/json' })
  );
  if (saved === 'cancelled') {
    host.setStatus('Project export cancelled.');
    sink.finish({ tone: 'cancelled', message: 'nothing was written' });
    return;
  }
  trackUsage('export_completed');
  if (analyticsStarted !== null) {
    trackSize('project_size', new Blob([text]).size);
    const bucket = durationBucket(performance.now() - analyticsStarted);
    if (bucket) trackDetail('export_latency', bucket);
  }
  if (localOnly) {
    // Only what this device holds: files kept only in the account
    // (archived exports, save states never opened here) are not in it.
    host.setStatus(
      `Exported this device’s copy of ${name}. Files stored only in your account are not included.${retentionNote}`
    );
    sink.finish({
      tone: 'ok',
      message: 'this device’s copy',
      landed: true
    });
  } else {
    host.setStatus(`Exported complete project ${name}.${retentionNote}`);
    sink.finish({ tone: 'ok', message: 'complete project', landed: true });
  }
}
