import { assistantHeldUnsettled, isEncryptedProject } from '../api';
import { migrationLockedProjects } from '../migrationStatus';

/**
 * Whether an agent needs the user's consent to read `projectId` now, asked
 * at call time: every one of these changes before the next render does.
 * This device's pins hold it as encrypted, or this page learned that it is
 * moving to encrypted storage or was moved there. That last word comes from
 * the migration watch, a closed room or a refused save, none of which
 * writes a pin or a listing, while the workspace still holds the document
 * the encrypted copy replaces.
 */
export function liveAgentConsentRequired(projectId: string): boolean {
  return (
    isEncryptedProject(projectId) ||
    assistantHeldUnsettled(projectId) ||
    migrationLockedProjects().has(projectId)
  );
}
