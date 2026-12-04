import type { UnitsConvertRefusal } from '@openzcad/document-core';
import type {
  CollaborationMember,
  ProjectAccessRole,
  ProjectEditLease,
  UnitSystem
} from '@openzcad/shared';
import type { CollaborationStatus } from './useCollaboration';

/**
 * I03 stored-unit conversion: the words and the room check the workspace
 * reads while it renders (the Convert units dialog's refusal, the status
 * sentences). Kept apart from `unitsConversion.ts`, which applies a
 * conversion and loads only when one is committed, so the launcher chunk
 * does not carry the commit path for a gesture most sessions never make.
 */

/** "inches": how the conversion's sentences name a unit. */
export const CONVERT_UNIT_WORDS: Readonly<Record<UnitSystem, string>> = {
  mm: 'millimeters',
  cm: 'centimeters',
  m: 'meters',
  inch: 'inches'
};

/**
 * The reason a "Convert a copy" copy records in `branchedFrom`: what the
 * copy was made for, shown as "Branched from Bracket · Copied to convert
 * to inches".
 */
export function unitsConvertCopyBranchReason(to: UnitSystem): string {
  return `Copied to convert to ${CONVERT_UNIT_WORDS[to]}`;
}

/** What the workspace knows about the live room, if the project has one. */
export interface UnitsConversionCollaborationState {
  /** Whether the project syncs through a collaboration room at all. */
  enabled: boolean;
  status: CollaborationStatus;
  role: ProjectAccessRole | null;
  /** The edit lease this browser holds, if any. */
  lease: ProjectEditLease | null;
  members: readonly CollaborationMember[];
  /** This browser's collaboration client id. */
  clientId: string;
}

/**
 * Why a stored-unit conversion must wait for the room, or null when it may
 * run (plan §5.5, an inferred requirement checked against ADR-007/ADR-019).
 *
 * A conversion rewrites nearly every stored value in one edit, so an edit
 * another person makes meanwhile would be written in the old unit into a
 * converted document, or conflict wholesale. The room has no exclusive
 * project lock to take: a per-browser edit lease (ADR-007), enforced by a
 * rollout flag the client cannot read, and presence. So the conversion
 * requires:
 *
 * - an editing role (never a viewer);
 * - a live room (offline or reconnecting, presence cannot be trusted);
 * - the edit lease, when one was granted, still unexpired, and not refused
 *   (`lease-denied` means another browser holds it);
 * - no other live member, idle or active, including this account in
 *   another tab: presence is the only way to know nobody else will write.
 *
 * A project without a room (local, or an account project not shared) has
 * no one else to wait for.
 */
export function unitsConversionCollaborationRefusal(
  state: UnitsConversionCollaborationState | null | undefined,
  now = Date.now()
): UnitsConvertRefusal | null {
  if (!state?.enabled) return null;
  const refuse = (code: string, message: string): UnitsConvertRefusal => ({
    stage: 'collaboration',
    code,
    subject: 'document',
    message
  });
  if (state.role === 'viewer')
    return refuse(
      'viewer',
      'You can view this project but not edit it, so you cannot convert its stored units.'
    );
  if (state.status === 'lease-denied')
    return refuse(
      'editor-lock',
      'Someone else is editing this project. Convert stored units once you hold the edit lock.'
    );
  if (state.status !== 'live')
    return refuse(
      'not-live',
      'Converting stored units needs the live session, so it can check nobody else is editing. Reconnect and try again.'
    );
  if (
    state.lease &&
    (state.lease.clientId !== state.clientId || state.lease.expiresAt <= now)
  )
    return refuse(
      'editor-lock',
      'This browser’s edit lock has expired. Wait for it to renew and try again.'
    );
  const others = state.members.filter(
    (member) => member.clientId !== state.clientId
  );
  if (others.length > 0) {
    const names = [...new Set(others.map((member) => member.displayName))];
    return refuse(
      'other-editors',
      `${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} this project open. Converting stored units rewrites nearly every value at once, so ask ${names.length === 1 ? 'them' : 'everyone else'} to close it (other tabs of yours count too) and try again.`
    );
  }
  return null;
}

/**
 * The Convert units dialog's refusal for something outside the conversion
 * (no project open, the copy could not be made, a chunk that did not load).
 */
export function unitsConversionRefusalOf(message: string): {
  ok: false;
  refusals: UnitsConvertRefusal[];
} {
  return {
    ok: false,
    refusals: [
      { stage: 'payload', code: 'unavailable', subject: 'document', message }
    ]
  };
}
