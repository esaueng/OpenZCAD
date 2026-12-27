import {
  encodeImportedMeshPayload,
  MAX_MESH_SOLID_CONVERSION_TRIANGLES,
  type ProjectDocument
} from '@openzcad/shared';

import {
  meshPayloadArchive,
  settleImportSource,
  type ImportRunResult,
  type InFlightImportChecksums
} from './importArchival';
import {
  meshInDocumentUnits,
  type DocumentUnitTriangles,
  type ImportedMeshPayloadForm,
  type MillimetreMesh
} from './importedMeshCommand';
import {
  deleteSourceBlobIfUnreferenced,
  ensureLocalProjectStorage,
  putSourceBlobIfAbsent,
  releaseSourceBlobClaim,
  type LocalStorageReadiness,
  type StoredSourceBlob
} from './localProjectStore';
import type { ValidatedFeatureOutcome } from '../hooks/useValidatedFeatureCommit';
import { E2EE_LOCAL_ONLY_CODE } from './api';
import type { UnitSystem } from '@openzcad/shared';

// The workspace reaches the mesh command builders through this lazily loaded
// module, which keeps them out of the launcher chunk.
export {
  importedMeshCommand,
  meshInDocumentUnits
} from './importedMeshCommand';

/** What a mesh import needs from the device's local source-blob storage. */
export interface MeshPayloadStore {
  ensureLocalProjectStorage(): Promise<LocalStorageReadiness>;
  putSourceBlobIfAbsent(
    source: Uint8Array<ArrayBuffer>,
    options: { claimId: string; projectId?: string }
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

/** The production wiring; a test supplies a fake. */
export const localMeshPayloadStore: MeshPayloadStore = {
  ensureLocalProjectStorage,
  putSourceBlobIfAbsent,
  deleteSourceBlobIfUnreferenced,
  releaseSourceBlobClaim
};

/** One mesh import's hold on the payload it is about to commit against. */
export interface MeshPayloadHold {
  /** The triangles as the command stores them. */
  form: ImportedMeshPayloadForm;
  /**
   * The encoded payload, for the archive that lets other devices resolve the
   * reference; null when the triangles are embedded.
   */
  bytes: Uint8Array<ArrayBuffer> | null;
  /**
   * Ends the hold once the import knows its fate, exactly as a STEP import
   * settles its source: kept for a commit, deleted for a refusal or a cancel
   * only when this import is what wrote the bytes. Never throws — a storage
   * failure here leaves the bytes, which is the no-data-loss direction.
   */
  settle(
    result: ImportRunResult,
    document: ProjectDocument | null
  ): Promise<boolean>;
}

/**
 * Stores a mesh import's triangles as one content-addressed payload, so the
 * feature, its `import.mesh` command and its undo entry carry a reference
 * instead of three copies of the mesh.
 *
 * Embedding is the fallback, as it is for STEP: when this browser has no
 * usable blob storage the triangles go into the document as they always did,
 * and the import still lands. The caller holds the commit lock, if it has
 * one, before calling — a run turned away afterwards must not leave bytes
 * behind (`settle` cleans up after every outcome).
 */
export async function holdImportedMeshPayload(deps: {
  triangles: DocumentUnitTriangles;
  marks: { inFlight: InFlightImportChecksums; abandoned: Set<string> };
  /** Unique per call. `crypto.randomUUID` in the app. */
  newId(): string;
  /** The project the import is for. */
  projectId?: string;
  store?: MeshPayloadStore;
  requireReference?: boolean;
}): Promise<MeshPayloadHold> {
  const store = deps.store ?? localMeshPayloadStore;
  const embedded: MeshPayloadHold = {
    form: deps.triangles,
    bytes: null,
    settle: async () => false
  };
  let stored: StoredSourceBlob;
  let bytes: Uint8Array<ArrayBuffer>;
  const claimId = deps.newId();
  try {
    // A blocked schema upgrade or denied storage is not a refusal: the mesh
    // embeds, exactly as every mesh import did before references.
    if ((await store.ensureLocalProjectStorage()) !== 'ready') {
      if (deps.requireReference)
        throw new Error('Local project storage is unavailable.');
      return embedded;
    }
    bytes = encodeImportedMeshPayload(deps.triangles);
    stored = await store.putSourceBlobIfAbsent(bytes, {
      claimId,
      ...(deps.projectId ? { projectId: deps.projectId } : {})
    });
  } catch (cause) {
    if (deps.requireReference) {
      throw new Error(
        'Large STL imports require browser storage. The mesh could not be stored on this device.',
        { cause }
      );
    }
    return embedded;
  }
  const checksumSha256 = stored.ref.checksumSha256;
  // Marked in the same tick the bytes become reachable, so a concurrent
  // import of the same mesh never sees a blob it could prune.
  deps.marks.inFlight.acquire(checksumSha256);
  let settled = false;
  return {
    form: { meshPayloadRef: stored.ref },
    bytes,
    async settle(result, document) {
      if (settled) return false;
      settled = true;
      deps.marks.inFlight.release(checksumSha256);
      return settleImportSource({
        checksumSha256,
        result,
        createdByThisImport: stored.created,
        abandonedChecksums: deps.marks.abandoned,
        document,
        inFlightChecksums: deps.marks.inFlight,
        deleteSourceBlobIfUnreferenced: (checksum) =>
          store.deleteSourceBlobIfUnreferenced({
            checksumSha256: checksum,
            claimId
          }),
        releaseSourceBlobClaim: () =>
          store.releaseSourceBlobClaim(checksumSha256, claimId)
      }).catch(() => false);
    }
  };
}

/**
 * {@link holdImportedMeshPayload} for a millimetre mesh joining a document in
 * `units` — the one way both mesh import paths store their triangles.
 */
export function holdMeshImport(
  mesh: MillimetreMesh,
  units: UnitSystem,
  marks: { inFlight: InFlightImportChecksums; abandoned: Set<string> },
  reading: UnitSystem = 'mm',
  projectId?: string
): Promise<MeshPayloadHold> {
  return holdImportedMeshPayload({
    triangles: meshInDocumentUnits(mesh, units, reading),
    requireReference: mesh.triangleCount > MAX_MESH_SOLID_CONVERSION_TRIANGLES,
    marks,
    newId: () => crypto.randomUUID(),
    ...(projectId ? { projectId } : {})
  });
}

/** A failure that is the user withdrawing, not storage failing. */
function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export interface ImportedMeshArchive {
  /** What the feature names: the payload's artifact, or the original's. */
  artifactId: string;
  /**
   * Whether another device can now resolve the reference. Null for an
   * embedded mesh, which carries its triangles with the document.
   */
  payloadArchived: boolean | null;
  /** Whether the file the user picked was stored with the project. */
  originalArchived: boolean;
  /**
   * How the import's status line ends: a full stop, or the archive it is
   * missing.
   */
  note: string;
}

/**
 * Archives what a mesh import's feature will point at, best-effort.
 *
 * A referenced mesh points its `artifactId` at the uploaded payload — the
 * bytes matching its checksum, which is what lets every other device, a share
 * link and a backup resolve it, just as a STEP import's artifact is its
 * source. The original file is still stored alongside as an ordinary stored
 * file. An embedded mesh points at the original, as it always has.
 *
 * A failed upload leaves a local id and the import still lands: the payload
 * stays in this device's blob store and is listed for a later archive. A
 * cancelled one is rethrown, so the run ends cancelled and nothing commits.
 */
export async function archiveImportedMesh(deps: {
  hold: Pick<MeshPayloadHold, 'bytes'>;
  sourceName: string;
  original: {
    fileName: string;
    contentType: string;
    kind: 'stl-import' | 'mesh-import';
    body: Blob;
  };
  archive(input: {
    fileName: string;
    contentType: string;
    kind: 'stl-import' | 'mesh-import' | 'mesh-payload';
    body: Blob;
    metadata: Record<string, string>;
    signal?: AbortSignal;
    onCleanupFailure?(error: unknown): void;
  }): Promise<string>;
  discard(artifactId: string): Promise<{ deleted: boolean }>;
  /** Defaults to `crypto.randomUUID`. */
  newId?(): string;
  signal?: AbortSignal;
  onCleanupFailure?(error: unknown): void;
}): Promise<ImportedMeshArchive> {
  const { signal } = deps;
  // An end-to-end encrypted project stores the mesh the feature names, but
  // has no place for the original file (`contentBlobKindFor`): that is a
  // refusal by design, not an upload that failed and could be retried.
  let originalLocalOnly = false;
  const attempt = async (
    input: Parameters<typeof deps.archive>[0]
  ): Promise<string | null> => {
    signal?.throwIfAborted();
    try {
      return await deps.archive({
        ...input,
        ...(signal ? { signal } : {}),
        ...(deps.onCleanupFailure
          ? { onCleanupFailure: deps.onCleanupFailure }
          : {})
      });
    } catch (error) {
      if (isAbort(error, signal)) throw error;
      if (
        input.kind !== 'mesh-payload' &&
        (error as { code?: unknown } | null)?.code === E2EE_LOCAL_ONLY_CODE
      ) {
        originalLocalOnly = true;
      }
      return null;
    }
  };
  // Reserve quota for the referenced bytes before storing the optional
  // original. If cancellation follows finalization, withdraw the hidden
  // payload here: the caller has not received its id to clean up yet.
  let payloadArtifactId: string | null = null;
  let originalArtifactId: string | null;
  try {
    if (deps.hold.bytes) {
      const archive = meshPayloadArchive(deps.sourceName);
      payloadArtifactId = await attempt({
        ...archive,
        body: new Blob([deps.hold.bytes], { type: archive.contentType }),
        metadata: { source: 'direct-upload' }
      });
    }
    originalArtifactId = await attempt({
      ...deps.original,
      metadata: { source: 'direct-upload' }
    });
    signal?.throwIfAborted();
  } catch (error) {
    if (payloadArtifactId) {
      const failure = await cleanupUncommittedMeshArchive(
        { artifactId: payloadArtifactId, payloadArchived: true },
        false,
        deps.discard
      );
      if (failure) deps.onCleanupFailure?.(failure);
    }
    throw error;
  }
  const localArtifactId = `artifact_local_${(deps.newId ?? (() => crypto.randomUUID()))()}`;
  const payloadArchived = deps.hold.bytes ? payloadArtifactId !== null : null;
  const originalArchived = originalArtifactId !== null;
  return {
    artifactId:
      (deps.hold.bytes ? payloadArtifactId : originalArtifactId) ??
      localArtifactId,
    payloadArchived,
    originalArchived,
    // The reference is what other devices need; the original is a courtesy.
    note:
      payloadArchived === false
        ? ' (cloud archive unavailable; mesh saved locally).'
        : originalArchived
          ? '.'
          : originalLocalOnly
            ? ' (original file not stored: an encrypted project keeps the imported mesh, not the original file).'
            : ' (original file not archived: upload unavailable).'
  };
}

/** Dispose only the hidden payload created by an import that did not commit. */
export async function cleanupUncommittedMeshArchive(
  archive: Pick<ImportedMeshArchive, 'artifactId' | 'payloadArchived'> | null,
  committed: boolean,
  discard: (artifactId: string) => Promise<{ deleted: boolean }>
): Promise<Error | null> {
  if (committed || archive?.payloadArchived !== true) return null;
  try {
    const result = await discard(archive.artifactId);
    if (!result.deleted)
      throw new Error('Cloud mesh cleanup has not completed.');
    return null;
  } catch (error) {
    return error instanceof Error
      ? error
      : new Error('Cloud mesh cleanup failed.', { cause: error });
  }
}

/**
 * What a finished validated run means for its payload bytes — the same
 * mapping a STEP import applies to its source.
 */
export function meshImportRunResult(
  outcome: ValidatedFeatureOutcome | 'failed',
  cancelled: boolean
): ImportRunResult {
  if (outcome === 'committed') return 'committed';
  if (cancelled || outcome === 'cancelled') return 'cancelled';
  if (outcome === 'busy' || outcome === 'superseded') return 'no-verdict';
  return 'refused';
}
