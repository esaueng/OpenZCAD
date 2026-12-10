import {
  JsonComplexityGuard,
  ownEntry,
  documentNodesWithHistory,
  documentAssetsWithHistory,
  referenceImagesWithHistory,
  importedSourceReferenceOf,
  hasValidImportedMeshSources,
  assertDocumentHistory,
  documentStructureError
} from '@openzcad/shared';
import {
  assertSafeDocumentIdentifiers,
  normalizeDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import type { StoredMeasurementRecord } from './measurementRecord';
import { gunzipStepSource } from '@openzcad/persistence';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toProjectId,
  toArtifactId,
  isImportedSourceReference,
  isProjectCheckpoint,
  isRevisionRecord,
  withUnverifiedHistoryKinds,
  type ArtifactRecord,
  type ProjectDocument,
  type UserId
} from '@openzcad/shared';

export const MAX_PROJECT_BACKUP_BYTES = 256 * 1024 * 1024;
export interface BackupFile {
  artifact: ArtifactRecord;
  base64: string;
  sha256: string;
}
/** One content-addressed source blob: an import's rebuild data or a picture. */
export interface BackupSource {
  sha256: string;
  base64: string;
  logicalBytes: number;
  /** Version 2: base64 holds one gzip stream. Omitted for raw bytes. */
  encoding?: 'gzip';
  /**
   * What the bytes are, for whoever reads the backup. Informational: a
   * restore resolves sources by checksum alone, and older backups omit it.
   */
  contentType?: string;
  /**
   * Set when the bytes are the exact STEP an IGES import was restated as.
   * The original IGES file is not stored anywhere, so it is not in the
   * backup either; this says so rather than leaving STEP bytes behind an
   * IGES file name (#2380). Informational, like {@link contentType}.
   *
   * One payload serves every import with its checksum. When more than one
   * IGES import's translation is these bytes, `sourceNames` lists each of
   * them, `sourceName` first; with one, it is omitted, as it was before
   * (#2430). A native STEP import of the same bytes leaves the label: they
   * are that translation either way.
   */
  translatedFrom?: {
    format: 'iges';
    sourceName: string;
    sourceNames?: string[];
  };
}

export interface ProjectBackup {
  format: 'openzcad-project';
  version: 1 | 2;
  document: ProjectDocument;
  files: BackupFile[];
  sources?: BackupSource[];
  saveStates?: {
    checkpointId: string;
    document: ProjectDocument;
    /** A retained device checkpoint absent from the collaborative timeline. */
    deviceOnly?: true;
  }[];
  measurements?: StoredMeasurementRecord | null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid project backup structure.');
  }
  return value as Record<string, unknown>;
}

function validateDocument(value: unknown): asserts value is ProjectDocument {
  const complexity = documentStructureError(value);
  if (complexity) throw new Error(complexity);
  // Before anything indexes a map by one of its names: a reserved name such
  // as "__proto__" as a key, id or selector would reach inherited members.
  assertSafeDocumentIdentifiers(value);
  const doc = record(value);
  assertDocumentHistory(value as ProjectDocument);
  if (
    !Number.isInteger(doc.schemaVersion) ||
    Number(doc.schemaVersion) < 4 ||
    Number(doc.schemaVersion) > PROJECT_DOCUMENT_SCHEMA_VERSION
  ) {
    throw new Error(
      'Unsupported project schema. Update OpenZCAD to open this backup.'
    );
  }
  for (const key of [
    'projectId',
    'ownerUserId',
    'rootNodeId',
    'rootAssemblyId',
    'activePartId',
    'name'
  ]) {
    if (typeof doc[key] !== 'string' || !doc[key])
      throw new Error(`Invalid project ${key}.`);
  }
  if (
    !['mm', 'cm', 'm', 'inch'].includes(String(doc.units)) ||
    !Number.isSafeInteger(doc.version) ||
    Number(doc.version) < 1
  ) {
    throw new Error('Invalid project units or version.');
  }
  const nodes = record(doc.nodes);
  for (const [id, value] of Object.entries(nodes)) {
    const node = record(value);
    if (
      node.id !== id ||
      ![
        'project',
        'assembly',
        'part',
        'parameter',
        'sketch',
        'sketch-object',
        'feature',
        'body'
      ].includes(String(node.kind)) ||
      typeof node.name !== 'string'
    )
      throw new Error('Invalid project node.');
    if (
      node.kind === 'assembly' ||
      node.kind === 'part' ||
      node.kind === 'sketch'
    ) {
      const children = node.kind === 'sketch' ? node.objectIds : node.childIds;
      if (
        !Array.isArray(children) ||
        !children.every(
          (child) => typeof child === 'string' && Object.hasOwn(nodes, child)
        )
      )
        throw new Error('Invalid project children.');
    }
    if (node.kind === 'parameter' && node.toggle !== undefined) {
      const toggle = record(node.toggle);
      if (
        !Array.isArray(toggle.bodyIds) ||
        !toggle.bodyIds.every((id) => typeof id === 'string') ||
        typeof node.expression !== 'string' ||
        !['0', '1'].includes(node.expression.trim())
      ) {
        throw new Error('Invalid on/off parameter.');
      }
    }
    if (node.kind === 'feature') record(node.data);
    if (node.kind === 'sketch') record(node.planeRef);
  }
  for (const [key, kind] of [
    ['rootNodeId', 'project'],
    ['rootAssemblyId', 'assembly'],
    ['activePartId', 'part']
  ] as const) {
    if (record(nodes[String(doc[key])]).kind !== kind)
      throw new Error('Invalid project root.');
  }
  const nodeValues = Object.values(nodes).map(record);
  for (const key of [
    'featureOrder',
    'bodyOrder',
    'sketchOrder',
    'parameterOrder'
  ]) {
    const ids = new Set(
      nodeValues.map((node) => node[key.replace('Order', 'Id')])
    );
    if (
      !Array.isArray(doc[key]) ||
      !(doc[key] as unknown[]).every(
        (id) => typeof id === 'string' && ids.has(id)
      )
    )
      throw new Error(`Invalid project ${key}.`);
  }
  for (const key of ['revisions', 'checkpoints', 'commandLog']) {
    if (!Array.isArray(doc[key])) throw new Error(`Invalid project ${key}.`);
    for (const item of doc[key]) record(item);
    if (key === 'revisions' && !doc[key].every(isRevisionRecord))
      throw new Error('Invalid project revisions.');
    if (key === 'checkpoints' && !doc[key].every(isProjectCheckpoint))
      throw new Error('Invalid project checkpoints.');
  }
  record(doc.assets);
  const derived = record(doc.derived);
  record(derived.bodyRepresentations);
  if (
    !Array.isArray(derived.exportableBodyIds) ||
    !Array.isArray(derived.warnings) ||
    typeof derived.updatedAt !== 'string'
  )
    throw new Error('Invalid project derived state.');
}

export function backupFileBytes(file: {
  base64: string;
}): Uint8Array<ArrayBuffer> {
  const encoded = file.base64;
  if (
    // Base64 is ASCII and part of the 256 MiB archive budget. A decoded
    // entry can exceed 128 MiB while its complete backup still fits.
    encoded.length > MAX_PROJECT_BACKUP_BYTES ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
  ) {
    throw new Error(
      'Archived file exceeds its byte limit or has invalid base64.'
    );
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((encoded.length / 4) * 3 - padding);
  let offset = 0;
  for (let start = 0; start < encoded.length; start += 32_768) {
    const chunk = atob(encoded.slice(start, start + 32_768));
    for (let index = 0; index < chunk.length; index += 1)
      out[offset++] = chunk.charCodeAt(index);
  }
  return out;
}

/**
 * The decoded bytes, or null for base64 that does not decode. The decoder's
 * own error named neither the file nor the import reading it, so a restore
 * reports the entry as damaged, by name, instead (#2430).
 */
function decodedOrNull(
  decode: () => Uint8Array<ArrayBuffer>
): Uint8Array<ArrayBuffer> | null {
  try {
    return decode();
  } catch {
    return null;
  }
}

export async function backupSourceBytes(
  source: BackupSource
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = backupFileBytes(source);
  if (source.encoding === undefined) return bytes;
  return new Uint8Array(
    await new Response(
      gunzipStepSource(bytes.buffer, source.logicalBytes)
    ).arrayBuffer()
  );
}

export function backupBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 32768) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return btoa(binary);
}

export async function checksum(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export async function packBackupFile(
  artifact: ArtifactRecord,
  body: ArrayBuffer
): Promise<BackupFile> {
  const bytes = new Uint8Array(body);
  // Downloads supply logical bytes. A backup file entry stores these raw.
  const metadata = { ...artifact.metadata };
  if (artifact.kind === 'step-import') delete metadata.stepSourceEncoding;
  return {
    artifact: { ...artifact, metadata, bytes: bytes.length },
    base64: backupBase64(bytes),
    sha256: await checksum(bytes)
  };
}

/**
 * A backup file's text, streamed under the size cap and a nesting/size guard
 * so a hostile file is refused before it is ever handed to `JSON.parse`.
 */
export async function readProjectBackupText(file: Blob): Promise<string> {
  if (file.size > MAX_PROJECT_BACKUP_BYTES)
    throw new Error('Project backup exceeds the 256 MB limit.');
  const reader = file.stream().getReader();
  async function* chunks(): AsyncGenerator<Uint8Array> {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        yield chunk.value;
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
  return readProjectBackupChunks(chunks());
}

const backupStructureGuard = () => new JsonComplexityGuard(72, 2_000_000);

/** Shared by browser and native file readers. Guard each chunk before retaining it. */
export async function readProjectBackupChunks(
  chunks: AsyncIterable<Uint8Array>
): Promise<string> {
  const decoder = new TextDecoder();
  const structure = backupStructureGuard();
  const parts: string[] = [];
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > MAX_PROJECT_BACKUP_BYTES)
      throw new Error('Project backup exceeds the 256 MB limit.');
    const text = decoder.decode(chunk, { stream: true });
    structure.consume(text);
    parts.push(text);
  }
  parts.push(decoder.decode());
  return parts.join('');
}

const BACKUP_KEYS = new Set([
  'format',
  'version',
  'document',
  'files',
  'sources',
  'saveStates',
  'measurements'
]);

export interface ParseProjectBackupOptions {
  /**
   * Receives each source's verified bytes by checksum. The restore worker
   * keeps them, so the page stores them without decoding the backup's base64
   * and gzip again on its own thread.
   */
  decodedSources?: Map<string, Uint8Array<ArrayBuffer>>;
}

export async function parseProjectBackup(
  text: string,
  options: ParseProjectBackupOptions = {}
): Promise<ProjectBackup> {
  if (text.length > MAX_PROJECT_BACKUP_BYTES)
    throw new Error('Project backup exceeds the 256 MB limit.');
  backupStructureGuard().consume(text);
  // Count in bounded slices to avoid a second backup-sized byte allocation.
  // Text can end a slice in a surrogate pair, so keep those pairs together.
  let bytes = 0;
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 65536, text.length);
    const next = text.charCodeAt(end);
    const previous = text.charCodeAt(end - 1);
    if (
      previous >= 0xd800 &&
      previous <= 0xdbff &&
      next >= 0xdc00 &&
      next <= 0xdfff
    )
      end += 1;
    bytes += new Blob([text.slice(start, end)]).size;
    if (bytes > MAX_PROJECT_BACKUP_BYTES)
      throw new Error('Project backup exceeds the 256 MB limit.');
    start = end;
  }
  const parsed = record(JSON.parse(text));
  if (
    parsed.format !== 'openzcad-project' ||
    (parsed.version !== 1 && parsed.version !== 2)
  )
    throw new Error('Not a supported OpenZCAD project backup.');
  if (Object.keys(parsed).some((key) => !BACKUP_KEYS.has(key)))
    throw new Error('Project backup contains an unknown field.');
  validateDocument(parsed.document);
  if (!Array.isArray(parsed.files) || parsed.files.length > 1_000)
    throw new Error('Project backup is missing its files.');
  const ids = new Set<string>();
  for (const value of parsed.files) {
    const file = record(value);
    const artifact = record(file.artifact);
    if (
      typeof artifact.artifactId !== 'string' ||
      ids.has(artifact.artifactId) ||
      artifact.projectId !== parsed.document.projectId ||
      typeof artifact.name !== 'string' ||
      typeof artifact.contentType !== 'string' ||
      typeof file.base64 !== 'string' ||
      typeof file.sha256 !== 'string'
    )
      throw new Error('Invalid archived file.');
    ids.add(artifact.artifactId);
    // Base64 that does not decode is a damaged file like any other, named
    // rather than reported as the decoder's error (#2430).
    const bytes = decodedOrNull(() => backupFileBytes(value as BackupFile));
    if (
      !bytes ||
      bytes.length !== artifact.bytes ||
      (await checksum(bytes)) !== file.sha256
    )
      throw new Error(`Archived file is damaged: ${artifact.name}`);
  }
  const sourceIds = new Set<string>();
  if (
    parsed.sources !== undefined &&
    (!Array.isArray(parsed.sources) || parsed.sources.length > 1_000)
  )
    throw new Error('Invalid source collection.');
  // A damaged entry is named only once the documents are validated: what
  // the user can act on is the import that reads it, not its position (#2098).
  const damagedSources: { sha256: string; index: number }[] = [];
  // Raw archived files are bounded by the serialized backup size. Gzip
  // sources can expand beyond it, so also cap their cumulative logical size.
  let decodedSourceBytes = 0;
  for (const [index, value] of (
    (parsed.sources ?? []) as unknown[]
  ).entries()) {
    const source = record(value);
    if (
      typeof source.sha256 !== 'string' ||
      typeof source.base64 !== 'string' ||
      (source.encoding !== undefined &&
        (parsed.version !== 2 || source.encoding !== 'gzip')) ||
      sourceIds.has(source.sha256)
    )
      throw new Error('Invalid source blob.');
    if (parsed.version === 2) {
      if (
        typeof source.logicalBytes !== 'number' ||
        !Number.isSafeInteger(source.logicalBytes) ||
        source.logicalBytes < 0
      )
        throw new Error('Invalid source blob length.');
      decodedSourceBytes += source.logicalBytes;
      if (decodedSourceBytes > MAX_PROJECT_BACKUP_BYTES)
        throw new Error('Decoded project sources exceed the 256 MB limit.');
    }
    const bytes =
      source.encoding === 'gzip'
        ? await backupSourceBytes(source as unknown as BackupSource).catch(
            () => null
          )
        : decodedOrNull(() => backupFileBytes(source as { base64: string }));
    if (
      !bytes ||
      bytes.length !== source.logicalBytes ||
      (await checksum(bytes)) !== source.sha256
    )
      damagedSources.push({ sha256: source.sha256, index });
    else options.decodedSources?.set(source.sha256, bytes);
    sourceIds.add(source.sha256);
  }
  const documents = [parsed.document];
  if (
    parsed.saveStates !== undefined &&
    (!Array.isArray(parsed.saveStates) || parsed.saveStates.length > 100)
  )
    throw new Error('Invalid save states.');
  const checkpoints = new Set<string>();
  for (const value of (parsed.saveStates ?? []) as unknown[]) {
    const state = record(value);
    validateDocument(state.document);
    const canonical = parsed.document.checkpoints.find(
      (entry) => entry.checkpointId === state.checkpointId
    );
    const checkpoint = state.deviceOnly
      ? state.document.checkpoints.at(-1)
      : canonical;
    // Account transfers retain the captured owner in historical snapshots.
    // Import assigns every snapshot to the new project's owner below.
    if (
      (state.deviceOnly !== undefined && state.deviceOnly !== true) ||
      !checkpoint ||
      checkpoint.checkpointId !== state.checkpointId ||
      (state.deviceOnly === true &&
        (canonical !== undefined ||
          state.document.revisions.at(-1)?.revisionId !==
            checkpoint.revisionId)) ||
      checkpoints.has(checkpoint.checkpointId) ||
      state.document.projectId !== parsed.document.projectId ||
      checkpoint.documentVersion !== state.document.version
    )
      throw new Error('Invalid save state identity.');
    checkpoints.add(checkpoint.checkpointId);
    documents.push(state.document);
  }
  const damaged = damagedSources[0];
  if (damaged)
    throw new Error(
      damagedSourceMessage(
        damaged,
        (parsed.sources as unknown[]).length,
        documents
      )
    );
  for (const document of documents) {
    for (const node of documentNodesWithHistory(document)) {
      if (node.kind !== 'feature') continue;
      const sourceRef = importedSourceReferenceOf(node.data);
      if (sourceRef === undefined) continue;
      // STEP sources and mesh payloads alike: a reference the backup cannot
      // satisfy is a project that would restore without its geometry.
      const what =
        node.data.featureKind === 'imported-mesh' ? 'mesh data' : 'STEP source';
      if (
        !isImportedSourceReference(sourceRef) ||
        !sourceIds.has(sourceRef.checksumSha256)
      )
        throw new Error(`Missing ${what}: ${node.name}`);
      const source = (
        parsed.sources as NonNullable<ProjectBackup['sources']>
      ).find((entry) => entry.sha256 === sourceRef.checksumSha256);
      if (source?.logicalBytes !== sourceRef.logicalBytes)
        throw new Error(`Invalid ${what} length.`);
    }
    // A reference image's picture travels as a source too (I05).
    for (const image of referenceImagesWithHistory(document)) {
      const sources = (parsed.sources ?? []) as NonNullable<
        ProjectBackup['sources']
      >;
      const source = sources.find(
        (entry) => entry.sha256 === image.source?.checksumSha256
      );
      if (!source) throw new Error(`Missing image: ${image.name}`);
      if (source.logicalBytes !== image.source.logicalBytes)
        throw new Error('Invalid image length.');
    }
    for (const asset of documentAssetsWithHistory(document)) {
      if (
        (!asset.artifactId || !ids.has(asset.artifactId)) &&
        (!asset.checksum || !sourceIds.has(asset.checksum))
      )
        throw new Error(`Project backup is missing asset: ${asset.name}`);
    }
  }
  if (parsed.measurements !== undefined && parsed.measurements !== null) {
    const { parseStoredMeasurements } = await import('./measurementStore');
    const measurements = parseStoredMeasurements(parsed.measurements);
    if (!measurements || measurements.projectId !== parsed.document.projectId)
      throw new Error('Invalid measurements.');
    const original = record(parsed.measurements);
    if (
      !Array.isArray(original.measurements) ||
      measurements.measurements.length !== original.measurements.length
    )
      throw new Error('Invalid measurements.');
  }
  return parsed as unknown as ProjectBackup;
}

const REEXPORT_HINT =
  'Export a new backup from the original project if you still have it.';

/**
 * Names a damaged source by what reads it, as a missing source already is:
 * "Damaged source blob" alone was the same for every import in the backup,
 * so it could not say which one to recover (#2098). The documents have been
 * validated by now; the checksum is the one the entry claims, which is the
 * one its users reference.
 */
function damagedSourceMessage(
  damaged: { sha256: string; index: number },
  total: number,
  documents: readonly ProjectDocument[]
): string {
  for (const document of documents) {
    for (const node of documentNodesWithHistory(document)) {
      if (node.kind !== 'feature') continue;
      const ref = importedSourceReferenceOf(node.data);
      if (
        isImportedSourceReference(ref) &&
        ref.checksumSha256 === damaged.sha256
      )
        return `Damaged ${
          node.data.featureKind === 'imported-mesh'
            ? 'mesh data'
            : 'STEP source'
        }: ${node.name}. ${REEXPORT_HINT}`;
    }
  }
  for (const document of documents) {
    for (const image of referenceImagesWithHistory(document)) {
      if (image.source?.checksumSha256 === damaged.sha256)
        return `Damaged image: ${image.name}. ${REEXPORT_HINT}`;
    }
    for (const asset of documentAssetsWithHistory(document)) {
      if (asset.checksum === damaged.sha256)
        return `Damaged source data: ${asset.name}. ${REEXPORT_HINT}`;
    }
  }
  return `Damaged source blob ${damaged.index + 1} of ${total} (SHA-256 ${damaged.sha256.slice(0, 12)}…), which no import, image or asset in the backup names. ${REEXPORT_HINT}`;
}

export function importProjectCopy(
  backup: ProjectBackup,
  ownerUserId: UserId
): ProjectBackup {
  const copy = structuredClone(backup);
  const projectId = toProjectId(`proj_${crypto.randomUUID()}`);
  for (const document of [
    copy.document,
    ...(copy.saveStates ?? []).map((state) => state.document)
  ]) {
    // Also checked here, as this is where the copy is normalized and
    // published; `parseProjectBackup` normally refused it already.
    assertSafeDocumentIdentifiers(document);
    const normalized = withoutDerivedProjection(normalizeDocument(document));
    // The mesh check storage runs on this same normalized document, so a
    // backup it would refuse (payload units beside embedded triangles, I03)
    // is refused here rather than restored as a project that cannot save.
    if (!hasValidImportedMeshSources(normalized))
      throw new Error('Project backup has invalid imported mesh data.');
    Object.assign(document, normalized, { projectId, ownerUserId });
    if (document.editHistory) {
      // The importer's own from here on, so nothing in it may claim more
      // than its commands show (F06).
      document.editHistory = withUnverifiedHistoryKinds(document.editHistory);
      document.editHistory.projectId = projectId;
      document.editHistory.actorUserId = ownerUserId;
      for (const historical of documentNodesWithHistory(document)) {
        if (historical.kind === 'project') historical.projectId = projectId;
      }
    }
    const root = ownEntry(document.nodes, document.rootNodeId);
    if (root?.kind === 'project') root.projectId = projectId;
    for (const asset of documentAssetsWithHistory(document))
      asset.storage = 'local';
  }
  for (const file of copy.files) {
    file.artifact.projectId = projectId;
    file.artifact.objectKey = '';
  }
  // A copy must archive its own sources when saved to another account. Keeping
  // the old remote IDs would make that path mistake foreign files for its own.
  const artifactIds = new Map<string, string>();
  const pending: unknown[] = [copy];
  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      if (
        key === 'artifactId' &&
        typeof child === 'string' &&
        !child.startsWith('artifact_local_')
      ) {
        let id = artifactIds.get(child);
        if (!id) {
          id = toArtifactId(`artifact_local_${crypto.randomUUID()}`);
          artifactIds.set(child, id);
        }
        (value as Record<string, unknown>)[key] = id;
      } else if (child && typeof child === 'object') pending.push(child);
    }
  }
  if (copy.measurements) copy.measurements.projectId = projectId;
  return copy;
}
