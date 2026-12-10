/**
 * File → Archive local sources (and an account save that finds import
 * sources still only on this device): upload each one and point the
 * features, or the reference images, that hold its bytes at the finalized
 * artifact, then say what happened.
 *
 * This lived inline in `App.tsx`. The action is account-only (the menu says
 * "Sign in to archive imports" without a session, and the save that runs it
 * is an account save), and every upload needs the network, so it loads with
 * the action instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out.
 * The workspace keeps the guard, the one-run-per-project dedupe and the
 * "Archiving …" status, and says so when this module cannot load.
 */
import type { CommandManager } from '@openzcad/command-system';
import {
  documentNodesWithHistory,
  referenceImagesWithHistory,
  type ProjectDocument
} from '@openzcad/shared';
import { uploadFailureClause } from './accountImportSources';
import { api } from './api';
import type { ArchiveArtifactInput } from './archiveArtifact';
import {
  archiveLocalOnlyImportSources,
  type ArchiveLocalSourcesResult
} from './importArchival';
import { loadSourceBlob } from './localProjectStore';

/** The workspace state an archive run reads and the actions it takes. */
export interface ImportSourceArchiveHost {
  /** The open project's manager now; compared by identity. */
  manager(): CommandManager | null;
  ensureCanEdit(action: string): boolean;
  setDoc(document: ProjectDocument): void;
  setStatus(text: string): void;
  archiveArtifact(input: ArchiveArtifactInput): Promise<string>;
}

/**
 * Archives `document`'s local-only sources for the project
 * `originatingManager` holds, once the workspace's guard has let it run.
 */
export async function archiveLocalSources(
  host: ImportSourceArchiveHost,
  document: ProjectDocument,
  originatingManager: CommandManager | null
): Promise<ArchiveLocalSourcesResult> {
  const cleanupFailures: string[] = [];
  const result = await archiveLocalOnlyImportSources({
    document,
    currentDocument: () => originatingManager?.document ?? null,
    loadSourceBytes: loadSourceBlob,
    archive: (input) => host.archiveArtifact(input),
    discardMeshPayload: api.discardMeshPayload,
    onCleanupFailure: (sourceName) => cleanupFailures.push(sourceName),
    applyArtifactId: (featureId, artifactId, source) => {
      if (
        !originatingManager ||
        host.manager() !== originatingManager ||
        !host.ensureCanEdit('archive import sources')
      )
        return false;
      const next = originatingManager.archiveSource(
        featureId,
        artifactId,
        source
      );
      host.setDoc(next);
      if (source.kind === 'reference-image') {
        return [...referenceImagesWithHistory(next)].some(
          (image) =>
            image.artifactId === artifactId &&
            image.source.checksumSha256 === source.checksumSha256 &&
            image.source.logicalBytes === source.logicalBytes
        );
      }
      return [...documentNodesWithHistory(next)].some((node) => {
        if (
          node.kind !== 'feature' ||
          !('artifactId' in node.data) ||
          node.data.artifactId !== artifactId
        )
          return false;
        const ref =
          node.data.featureKind === 'imported-mesh'
            ? node.data.meshPayloadRef
            : node.data.featureKind === 'imported-step'
              ? node.data.stepSourceRef
              : undefined;
        return (
          ref?.checksumSha256 === source.checksumSha256 &&
          ref.logicalBytes === source.logicalBytes &&
          (node.data.featureKind === 'imported-mesh'
            ? 'mesh-payload'
            : 'step-source') === source.kind
        );
      });
    }
  });
  if (host.manager() !== originatingManager) return result;
  const notes: string[] = [];
  if (result.archived.length > 0) {
    notes.push(`archived ${result.archived.join(', ')}`);
  }
  if (result.missing.length > 0) {
    notes.push(
      `source bytes for ${result.missing.join(', ')} are not on this device`
    );
  }
  if (result.failed.length > 0) {
    notes.push(
      result.reasons?.length
        ? `upload failed for ${result.failed.join(', ')}${uploadFailureClause(result)}`
        : `upload failed for ${result.failed.join(', ')} — try again`
    );
  }
  if (cleanupFailures.length > 0) {
    notes.push(
      `cloud cleanup incomplete for ${cleanupFailures.join(', ')} — try again`
    );
  }
  host.setStatus(
    notes.length > 0
      ? `Archive local sources: ${notes.join('; ')}.`
      : 'No local import sources needed archiving.'
  );
  return result;
}
