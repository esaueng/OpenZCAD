import type { ProjectDocument } from '@openzcad/shared';

// Keep provenance off the wire and out of saved documents. The room codec
// passes the verified document object through unchanged. A copy or a local
// merge has no single verified author and therefore gets neutral wording.
const origins = new WeakMap<
  ProjectDocument,
  { signer: string; ownSave: boolean }
>();

export function rememberLiveOrigin(
  document: ProjectDocument,
  signer: string,
  ownSave: boolean
) {
  origins.set(document, { signer, ownSave });
}

export function liveRevisionStatus(
  document: ProjectDocument,
  userId?: string
): string | null {
  const origin = origins.get(document);
  if (!origin || !userId) return `Applied live revision ${document.version}.`;
  if (origin.signer !== userId)
    return `Applied live revision ${document.version} from a collaborator.`;
  return origin.ownSave
    ? null
    : `Applied revision ${document.version} from another of your devices.`;
}
