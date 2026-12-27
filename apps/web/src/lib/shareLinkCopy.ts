import {
  duplicateProjectDocument,
  withoutSharedHistoryMark
} from '@openzcad/document-core';
import type { ProjectDocument, UserId } from '@openzcad/shared';
import {
  duplicateProjectName,
  MAX_PROJECT_NAME_LENGTH
} from '@openzcad/shared';
import { carryEncryptionRequirement } from './api';
import { holdCopySources } from './copySourceHold';
import { saveLocalProject } from './localProjectStore';

/**
 * What a share link's copy is called: the shared model's own name, as the
 * owner wrote it. Only when the visitor already has a project of that name
 * (case-insensitively, as the shelf compares) does it take the usual
 * "(copy)" suffix, so the two stay told apart.
 */
export function shareLinkCopyName(
  sharedName: string,
  existingNames: Iterable<string>
): string {
  const names = [...existingNames];
  const wanted = sharedName.trim().toLowerCase();
  const taken = names.some(
    (existing) => existing.trim().toLowerCase() === wanted
  );
  // Kept exactly as stored, never cut: slicing could split a surrogate pair.
  if (!wanted || taken || sharedName.length > MAX_PROJECT_NAME_LENGTH) {
    return duplicateProjectName(sharedName, names);
  }
  return sharedName;
}

/**
 * A shared link's document copied into a project of the visitor's own, under
 * a new id and saved on this device. When this device keeps the shared
 * project encrypted (a member who also opened its link, say), the copy keeps
 * that requirement, recorded before anything is written, or nothing is
 * copied. A source this device holds nothing for copies as any device
 * project does (PR #1418).
 *
 * The copy holds exactly what the link served. A link without history (L08)
 * served imported solids and nothing else, so its copy cannot carry the
 * owner's features, sketches, parameters or save states either.
 */
export async function saveShareLinkCopy(
  source: ProjectDocument,
  name: string,
  ownerUserId: UserId,
  save: (document: ProjectDocument) => Promise<void> = saveLocalProject
): Promise<ProjectDocument> {
  // L08: a model shared without history copies as what the link served,
  // imported solids only, and as an ordinary project (the mark stays behind).
  const copy = withoutSharedHistoryMark(
    duplicateProjectDocument(source, name, ownerUserId)
  );
  carryEncryptionRequirement(source.projectId, copy.projectId, {
    account: false
  });
  // The link's own hold ends when its session does, which can be mid-save, or
  // before this claim: another tab may then have swept its files already. So
  // each is claimed, then read back, and a copy missing one is not saved.
  const sources = holdCopySources(copy.projectId);
  try {
    await sources.cache(copy);
    await save(copy);
  } finally {
    await sources.release();
  }
  return copy;
}
