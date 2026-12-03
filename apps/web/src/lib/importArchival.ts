import {
  documentNodesWithHistory,
  importedSourceReferenceOf,
  importedStepSourceFormat,
  IMPORTED_MESH_PAYLOAD_CONTENT_TYPE,
  isImportedMeshSourceData,
  isImportedStepSourceData,
  isImportedSourceReference,
  referenceImagesWithHistory,
  REFERENCE_IMAGE_CONTENT_TYPES,
  type ReferenceImageContentType
} from '@openzcad/shared';
import type { FeatureId, ProjectDocument, ProjectId } from '@openzcad/shared';
import { importSourceChecksums } from './sourceBlobClaims';
import { sourceUploadFailureReason } from './sourceUploadFailure';
import type { ImportedSourceArchiveIdentity } from '@openzcad/document-core';

export {
  importSourceChecksums,
  SOURCE_BLOB_CLAIM_TTL_MS,
  sourceBlobClaimExpired,
  sourceBlobClaimHolds,
  type SourceBlobClaim
} from './sourceBlobClaims';

/**
 * Artifact ids minted when an import's cloud archival failed (or storage was
 * unavailable). The bytes exist only in this browser's blob store or embedded
 * in the document; nothing under this id was ever uploaded.
 */
export const LOCAL_ARTIFACT_ID_PREFIX = 'artifact_local_';

export interface LocalOnlyImportSource extends ImportedSourceArchiveIdentity {
  /**
   * The import feature that owns the bytes; null for an I05 reference image,
   * whose archive is found by content (`kind`, checksum and length) instead.
   */
  featureId: FeatureId | null;
  sourceName: string;
  /** Content-addressed reference; the bytes it names live only on this device. */
  checksumSha256: string;
  /**
   * What the bytes are: a STEP source, an imported mesh's payload, or a
   * reference image's picture.
   */
  kind: 'step-source' | 'mesh-payload' | 'reference-image';
  /** A reference image's picture type; absent for imports. */
  contentType?: ReferenceImageContentType;
}

/**
 * Imports this device alone can rebuild: reference-form STEP sources and mesh
 * payloads whose bytes were never archived, so no other device can resolve
 * the checksum.
 *
 * Embedded imports are excluded — a STEP import in the legacy `stepText`
 * form, and a mesh import carrying its `vertices`/`indices` — for the same
 * reason: the document itself carries what a rebuild needs, and it syncs.
 * (`prepareProjectStorageSnapshot` externalises both into project assets and
 * hydration restores them.) Reporting one of these as local-only would warn
 * about a project every device can already open; only the *original uploaded
 * file* is unarchived, which costs nobody a rebuild.
 */
export function listLocalOnlyImportSources(
  document: ProjectDocument
): LocalOnlyImportSource[] {
  const sources: LocalOnlyImportSource[] = [];
  for (const feature of documentNodesWithHistory(document)) {
    // Stored documents and undo snapshots can predate ingress validation.
    // Only well-formed reference imports can name bytes to archive.
    if (!feature || feature.kind !== 'feature' || !feature.data) continue;
    const kind = isImportedStepSourceData(feature.data)
      ? 'step-source'
      : isImportedMeshSourceData(feature.data)
        ? 'mesh-payload'
        : null;
    const ref = importedSourceReferenceOf(feature.data);
    if (
      kind === null ||
      ref === undefined ||
      !(feature.data as { artifactId: string }).artifactId.startsWith(
        LOCAL_ARTIFACT_ID_PREFIX
      )
    ) {
      continue;
    }
    sources.push({
      featureId: feature.featureId,
      sourceName: (feature.data as { sourceName: string }).sourceName,
      checksumSha256: ref.checksumSha256,
      logicalBytes: ref.logicalBytes,
      kind
    });
  }
  // I05 pictures placed in a local project, or whose upload failed: no other
  // device can draw them until they are archived.
  for (const image of referenceImagesWithHistory(document)) {
    if (
      typeof image.artifactId !== 'string' ||
      !image.artifactId.startsWith(LOCAL_ARTIFACT_ID_PREFIX) ||
      !isImportedSourceReference(image.source) ||
      !(REFERENCE_IMAGE_CONTENT_TYPES as readonly unknown[]).includes(
        image.contentType
      )
    )
      continue;
    sources.push({
      featureId: null,
      sourceName: image.name,
      checksumSha256: image.source.checksumSha256,
      logicalBytes: image.source.logicalBytes,
      kind: 'reference-image',
      contentType: image.contentType
    });
  }
  return [
    ...new Map(
      sources.map((source) => [
        `${source.kind}:${source.checksumSha256}:${source.logicalBytes}`,
        source
      ])
    ).values()
  ];
}

/**
 * How an imported mesh's payload is archived: named after the import so the
 * artifact reads as belonging to it, and suffixed so nobody mistakes the
 * payload for the original file.
 */
export function meshPayloadArchive(sourceName: string): {
  fileName: string;
  contentType: string;
  kind: 'mesh-payload';
} {
  // Upload sessions accept at most 255 characters, including this suffix.
  // The original filename is unchanged; this is only an internal payload.
  const suffix = '.ozmesh';
  return {
    fileName: `${sourceName.slice(0, 255 - suffix.length)}${suffix}`,
    contentType: IMPORTED_MESH_PAYLOAD_CONTENT_TYPE,
    kind: 'mesh-payload'
  };
}

/**
 * How an exact import's STEP source is archived. A STEP import keeps its own
 * name. An IGES import's bytes are the STEP it was restated as (I06), so the
 * archive says so: `plate.igs.step`, the way a mesh payload is
 * `plate.stl.ozmesh`. Archived as `plate.igs`, a download of it was STEP text
 * under an IGES name, which no CAD tool reading the extension would open
 * (#2380). The feature's `sourceName` keeps the file the user chose.
 */
export function stepSourceArchive(sourceName: string): {
  fileName: string;
  contentType: 'model/step';
  kind: 'step-import';
} {
  const suffix = '.step';
  return {
    fileName:
      importedStepSourceFormat(sourceName) === 'iges'
        ? `${sourceName.slice(0, 255 - suffix.length)}${suffix}`
        : sourceName,
    contentType: 'model/step',
    kind: 'step-import'
  };
}

/** How an import's referenced bytes are archived, by what they are. */
export function importSourceArchive(
  source: Pick<LocalOnlyImportSource, 'kind' | 'sourceName' | 'contentType'>
): {
  fileName: string;
  contentType: string;
  kind: 'step-import' | 'mesh-payload' | 'reference-image';
} {
  if (source.kind === 'reference-image') {
    const contentType = source.contentType ?? 'image/png';
    const extension = contentType === 'image/jpeg' ? '.jpg' : '.png';
    return {
      fileName: `${source.sourceName.slice(0, 255 - extension.length)}${extension}`,
      contentType,
      kind: 'reference-image'
    };
  }
  return source.kind === 'mesh-payload'
    ? meshPayloadArchive(source.sourceName)
    : stepSourceArchive(source.sourceName);
}

/** Answers whether any import is still working with a checksum's bytes. */
export interface ImportChecksumMarks {
  has(checksumSha256: string): boolean;
}

/**
 * Marks the checksums of imports that are between writing their source bytes
 * and learning the fate of the feature those bytes belong to.
 *
 * It counts rather than merely records, because content addressing puts every
 * import of one file on ONE key: with a set, two concurrent imports of the same
 * file produce a single mark, and whichever finishes first erases the
 * protection of the one still running — after which a refusal on either side
 * deletes bytes the survivor is about to commit against. The count is the
 * number of holders, so the mark outlives every release but the last.
 */
export interface InFlightImportChecksums extends ImportChecksumMarks {
  /** Marks the checksum for one holder. Pair with exactly one `release`. */
  acquire(checksumSha256: string): void;
  release(checksumSha256: string): void;
}

export function createInFlightImportChecksums(): InFlightImportChecksums {
  const holders = new Map<string, number>();
  return {
    has: (checksumSha256) => (holders.get(checksumSha256) ?? 0) > 0,
    acquire(checksumSha256) {
      holders.set(checksumSha256, (holders.get(checksumSha256) ?? 0) + 1);
    },
    release(checksumSha256) {
      const remaining = (holders.get(checksumSha256) ?? 0) - 1;
      if (remaining > 0) {
        holders.set(checksumSha256, remaining);
      } else {
        holders.delete(checksumSha256);
      }
    }
  };
}

/**
 * Drops the bytes of an import that was refused before it reached history.
 *
 * The guards here are the cheap tab-local ones. The final verdict belongs to
 * `deleteSourceBlobIfUnreferenced`, which checks every persisted document and
 * every live device-wide claim in the same transaction as the delete.
 *
 * `pruneUnreferencedSourceBlobs` cannot serve here either: it sweeps every key
 * outside the set it is handed, which for one document is every other
 * project's sources.
 *
 * A cloud archive of the same bytes is deliberately NOT a reason to keep them.
 * The rationale it used to carry — that the local copy spares a future
 * re-upload — is not true of any code path: nothing reads an unreferenced blob,
 * `archiveLocalOnlyImportSources` only ever loads bytes a *feature* still
 * points at, and the artifact minted for a refused import is itself
 * unreferenced. Keeping them was a pure local leak of up to 250 MB that also
 * disarmed this cleanup for every later import of the same file, since those
 * bytes then pre-existed and `createdByThisImport` came back false.
 *
 * Returns whether the blob was deleted.
 */
export async function discardUnreferencedImportSource(deps: {
  checksumSha256: string;
  /** False when the blob store already held these bytes; see above. */
  createdByThisImport: boolean;
  document: ProjectDocument | null;
  /**
   * Checksums of imports still validating. Content addressing means a second
   * import of the same file lands on the same key, and the first import is
   * about to commit against it.
   */
  inFlightChecksums: ImportChecksumMarks;
  deleteSourceBlobIfUnreferenced(checksumSha256: string): Promise<boolean>;
}): Promise<boolean> {
  if (
    !deps.createdByThisImport ||
    deps.inFlightChecksums.has(deps.checksumSha256)
  ) {
    return false;
  }
  if (
    deps.document &&
    importSourceChecksums(deps.document).has(deps.checksumSha256)
  ) {
    return false;
  }
  return deps.deleteSourceBlobIfUnreferenced(deps.checksumSha256);
}

/** What a finished import run means for the source bytes it wrote. */
export type ImportRunResult =
  /** A feature in document history points at the bytes. */
  | 'committed'
  /** The file was judged — by the kernel or by the commit — and refused. */
  | 'refused'
  /**
   * The user stopped it. Settled exactly like `refused`, and separate from it
   * only so the intent is legible here: nothing judged the file, but nobody is
   * waiting on these bytes either, and nothing sweeps unreferenced blobs. The
   * alternative — treating a cancel as `no-verdict` — leaves up to 250 MB on
   * the device permanently every time someone changes their mind, and the
   * retry it protects costs a re-read and re-hash measured in tenths of a
   * second.
   */
  | 'cancelled'
  /**
   * Nothing was decided about the file: the commit lock turned the run away,
   * or the document kept moving underneath its rebuild. The obvious next step
   * is the same import again, so the bytes are not garbage.
   */
  | 'no-verdict';

/**
 * Decides what becomes of the source bytes once an import run has ended, and
 * keeps both ownership notes in step with that decision: this tab's
 * `abandonedChecksums` set and this run's device-wide claim.
 *
 * The note is what keeps a retry able to clean up after itself. Content
 * addressing means a retry of the same file writes nothing (the key is already
 * there), so on its own it would conclude the bytes were not its to delete and
 * a genuine kernel refusal would keep the full source forever.
 *
 * Returns whether the bytes were deleted.
 */
export async function settleImportSource(deps: {
  checksumSha256: string;
  result: ImportRunResult;
  /** True when this import's own write is what put the bytes in the store. */
  createdByThisImport: boolean;
  /** Checksums this tab wrote for imports that never landed; updated in place. */
  abandonedChecksums: Set<string>;
  document: ProjectDocument | null;
  inFlightChecksums: ImportChecksumMarks;
  deleteSourceBlobIfUnreferenced(checksumSha256: string): Promise<boolean>;
  /** Gives up this run's device-wide hold on the bytes. */
  releaseSourceBlobClaim(): Promise<void>;
}): Promise<boolean> {
  const checksum = deps.checksumSha256;
  const abandoned = deps.abandonedChecksums;
  if (deps.result === 'committed') {
    // Keep the claim until it lapses. Between commit and autosave it is the only
    // device-wide evidence that a feature already rebuilds from these bytes.
    abandoned.delete(checksum);
    return false;
  }
  if (
    deps.document !== null &&
    importSourceChecksums(deps.document).has(checksum)
  ) {
    // An earlier import of the same file is already in this document. This
    // run's claim is redundant and must not become a stale hold.
    abandoned.delete(checksum);
    await deps.releaseSourceBlobClaim();
    return false;
  }
  if (!deps.createdByThisImport && !abandoned.has(checksum)) {
    // THE OWNERSHIP RULE, and the reason cleanup remains narrower than the
    // device-wide check behind it.
    //
    // A run only ever deletes a key its OWN TAB put there, in an import that is
    // still running or that ended without a verdict. Note what that makes
    // unreachable: a tab that did not write these bytes never asks, and it can
    // never start asking later — `abandoned` is only ever added to BELOW this
    // guard, so a tab that has not created the key cannot acquire a licence for
    // it.
    //
    // Undo/redo stacks remain tab-local. A tab that never created or remembered
    // abandonment of a key is not allowed to acquire a deletion licence merely
    // by encountering it later, even after another run's claim lapses.
    await deps.releaseSourceBlobClaim();
    return false;
  }
  if (deps.result === 'no-verdict') {
    abandoned.add(checksum);
    await deps.releaseSourceBlobClaim();
    return false;
  }
  const deleted = await discardUnreferencedImportSource({
    checksumSha256: checksum,
    createdByThisImport: true,
    document: deps.document,
    inFlightChecksums: deps.inFlightChecksums,
    deleteSourceBlobIfUnreferenced: deps.deleteSourceBlobIfUnreferenced
  });
  if (deleted) {
    abandoned.delete(checksum);
  } else {
    // Another import of the same file is still holding these bytes. The note
    // stays, so whoever is last out can still clean up after all of them.
    abandoned.add(checksum);
  }
  await deps.releaseSourceBlobClaim();
  return deleted;
}

export interface ArchiveLocalSourcesResult {
  /** Sources uploaded and rewired to their new cloud artifact id. */
  archived: string[];
  /** Sources whose bytes could not be found on this device. */
  missing: string[];
  /** Sources whose upload or document update failed; retry later. */
  failed: string[];
  /**
   * Why, one clause per distinct reason (`sourceUploadFailureReason`): "your
   * account storage is full …" asks for something other than a retry.
   */
  reasons?: string[];
}

/**
 * Uploads every local-only STEP source, mesh payload and reference-image
 * picture it can find bytes for, then rewires the owning feature (or every
 * image holding those bytes) to the finalized artifact id via the injected
 * document edit. The document keeps its content-addressed reference, so a
 * partial failure loses nothing — the untouched sources simply stay
 * local-only and the action can run again.
 */
export async function archiveLocalOnlyImportSources(deps: {
  document: ProjectDocument;
  /** The originating manager's latest model, including retained history. */
  currentDocument?(): ProjectDocument | null;
  loadSourceBytes(checksumSha256: string): Promise<Uint8Array | null>;
  archive(input: {
    fileName: string;
    contentType: string;
    kind: 'step-import' | 'mesh-payload' | 'reference-image';
    body: Blob;
    metadata: Record<string, string>;
  }): Promise<string>;
  /**
   * Applies the artifact id to the feature (or, with a null feature, to every
   * reference image holding these bytes); false when the edit refused.
   */
  applyArtifactId(
    featureId: FeatureId | null,
    artifactId: string,
    source: ImportedSourceArchiveIdentity
  ): boolean;
  discardMeshPayload?(
    projectId: ProjectId,
    artifactId: string
  ): Promise<{ deleted: boolean }>;
  /** Cleanup must not replace the edit failure or stop the other sources. */
  onCleanupFailure?(sourceName: string, error: unknown): void;
}): Promise<ArchiveLocalSourcesResult> {
  const projectId = deps.document.projectId;
  const result: ArchiveLocalSourcesResult = {
    archived: [],
    missing: [],
    failed: []
  };
  // Present only when a failure gave a reason, so a clean run keeps the
  // result's established shape.
  const noteReason = (reason: string) => {
    const reasons = (result.reasons ??= []);
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  for (const source of listLocalOnlyImportSources(deps.document)) {
    // A store that throws reads the same as a store that has nothing: this
    // device cannot produce the bytes, so the source stays local-only.
    const bytes = await deps
      .loadSourceBytes(source.checksumSha256)
      .catch(() => null);
    if (!bytes) {
      result.missing.push(source.sourceName);
      continue;
    }
    let meshArtifactId: string | null = null;
    let applied = false;
    try {
      const archive = importSourceArchive(source);
      const artifactId = await deps.archive({
        ...archive,
        body: new Blob([bytes as Uint8Array<ArrayBuffer>], {
          type: archive.contentType
        }),
        metadata: { source: 'retry-archive' }
      });
      if (source.kind === 'mesh-payload') meshArtifactId = artifactId;
      applied = deps.applyArtifactId(source.featureId, artifactId, source);
      if (applied) {
        result.archived.push(source.sourceName);
      } else {
        result.failed.push(source.sourceName);
      }
    } catch (error) {
      result.failed.push(source.sourceName);
      noteReason(sourceUploadFailureReason(error, source.logicalBytes));
    } finally {
      if (meshArtifactId && !applied && deps.discardMeshPayload) {
        let cleanupIncomplete = false;
        let cleanupFailure: unknown;
        try {
          // An edit can update the manager before a later UI step throws.
          // Preserve those bytes until the model and its history are saved.
          const references = (document: ProjectDocument | null) =>
            document &&
            [...documentNodesWithHistory(document)].some(
              (node) =>
                node.kind === 'feature' &&
                'artifactId' in node.data &&
                node.data.artifactId === meshArtifactId
            );
          if (
            !references(deps.document) &&
            !references(deps.currentDocument?.() ?? null)
          ) {
            const discarded = await deps.discardMeshPayload(
              projectId,
              meshArtifactId
            );
            if (!discarded.deleted) {
              cleanupIncomplete = true;
              cleanupFailure = new Error(
                'Cloud mesh cleanup has not completed.'
              );
            }
          }
        } catch (error) {
          cleanupIncomplete = true;
          cleanupFailure = error;
        }
        if (cleanupIncomplete) {
          try {
            deps.onCleanupFailure?.(source.sourceName, cleanupFailure);
          } catch {
            // Observer failures cannot replace the original archive result.
          }
        }
      }
    }
  }
  return result;
}
