/**
 * Imports whose file is embedded in the document, turned into references to
 * the same bytes in this device's source store.
 *
 * A document may carry a STEP import's text (`stepText`) or a mesh's
 * triangles: imports from before content-addressed references, imports made
 * while the browser refused blob storage, and the models the public library
 * builds. A plaintext account splits those out as it stores the document; an
 * encrypted project has no such form and refuses them. Referenced imports
 * travel to it as encrypted blobs, so a document is converted where it is
 * about to become part of an encrypted project: a device project saved to
 * the account, and a save state restored into one.
 */
import {
  normalizeDocument,
  normalizeDocumentHistory
} from '@openzcad/document-core';
import { hasEmbeddedImportPayloads } from '@openzcad/persistence';
import type { ProjectDocument } from '@openzcad/shared';
import { isEncryptedProject } from './api';
import { LOCAL_ARTIFACT_ID_PREFIX } from './importArchival';
import { putSourceBlobIfAbsent } from './localProjectStore';
import { prepareProjectSources } from './projectSources';

/** One attempt to save a device project to the account. */
export interface AccountSaveAttempt {
  readonly projectId: string;
}

/**
 * The attempts that are saving to an encrypted account now. Their projects are
 * not known as encrypted under the device id, and after a failed attempt they
 * are device projects like any other.
 */
export const encryptedSaveAttempts = new Set<AccountSaveAttempt>();

/** Whether the project must not take an embedded import back. */
export function importsStayReferenced(projectId: string): boolean {
  return (
    isEncryptedProject(projectId) ||
    [...encryptedSaveAttempts].some(
      (attempt) => attempt.projectId === projectId
    )
  );
}

/**
 * `document` with every embedded import payload referenced instead, its bytes
 * stored on this device first. Returns the same object when nothing is
 * embedded.
 *
 * The result depends on the input alone, version and revisions included: a
 * save whose answer was lost converts the device copy again, and must then
 * match what the account already stored rather than read as a second edit.
 */
export async function referenceEmbeddedImports(
  document: ProjectDocument
): Promise<ProjectDocument> {
  if (!(await hasEmbeddedImportPayloads(document))) return document;
  // The conversion stamps the current schema, so older content has to be
  // migrated first, undo and redo endpoints with it.
  const normalized = normalizeDocument(document);
  const current = normalized.editHistory
    ? normalizeDocumentHistory(document, normalized)
    : normalized;
  // Held by a claim until a saved document names the bytes. It lapses by
  // itself: a refused save leaves nothing to clean up here.
  const claim = {
    claimId: crypto.randomUUID(),
    projectId: document.projectId
  };
  const stored = new Set<string>();
  const converted = await prepareProjectSources(
    current,
    async ({ artifactId, bytes, ref }) => {
      if (bytes) {
        await putSourceBlobIfAbsent(bytes, claim);
        stored.add(ref.checksumSha256);
      }
      // Bytes arrive once per file; a second import of it names the same id.
      return stored.has(ref.checksumSha256)
        ? `${LOCAL_ARTIFACT_ID_PREFIX}${ref.checksumSha256}`
        : artifactId;
    },
    { obsoleteCommands: true }
  );
  return { ...converted, derived: document.derived };
}
