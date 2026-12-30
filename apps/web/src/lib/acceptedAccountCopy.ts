import type { ProjectDocument } from '@openzcad/shared';
import { saveLastSyncedVersion, saveLocalProject } from './localProjectStore';
import {
  writeOwnedProjectStorage,
  type ProjectStorageOwnership
} from './projectTabOwnership';

/**
 * Stores `document` on this device as what the account holds at
 * `accountVersion`: the document first, then its baseline. With `claim`,
 * only while this tab still holds the project under it, checked where each
 * write commits: another tab can take the project between the two. False
 * once it has.
 */
export async function saveAcceptedAccountCopy(
  document: ProjectDocument,
  accountVersion: number,
  claim: (() => ProjectStorageOwnership | null) | null
): Promise<boolean> {
  const { projectId } = document;
  if (!claim) {
    await saveLocalProject(document);
    await saveLastSyncedVersion(projectId, accountVersion);
    return true;
  }
  const written = await writeOwnedProjectStorage(
    claim,
    projectId,
    async (held) => {
      await saveLocalProject(document, { fence: held });
      await saveLastSyncedVersion(projectId, accountVersion, { fence: held });
    }
  );
  return written && claim() !== null;
}
