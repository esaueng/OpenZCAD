/**
 * Commit authority by role (ADR-024, Amendment 2026-12-04: Commit
 * authority by role; audit finding `csf_4113490f`, issue #2667 item 1).
 *
 * Only the owner and editors make canonical MLS Commits of an encrypted
 * project. A viewer's Commit is sequenced only when it is one of three
 * kinds, all about the viewer's own leaves:
 *
 * - an External Commit that joins or rejoins one of the viewer's devices,
 *   removing at most leaves of the viewer's own identity;
 * - a member Commit that refreshes the committer's own leaf and removes
 *   only other leaves of the viewer's own identity (a device removal's
 *   rotation, or the Commit that precedes leaving);
 * - leaving itself, which is a SelfRemove proposal (`e2eeProposals.ts`),
 *   preceded by the Commit above. Committing it is the owner's or an
 *   editor's.
 *
 * The Worker reads this from the bytes the members' engines process, never
 * from a label the request states: the Commit's cleartext proposals and
 * sender (`commitContent.ts`), and leaf identities from the ratchet tree of
 * the GroupInfo stored for the epoch. That GroupInfo came from the
 * previous Commit. An owner's or editor's is trusted, as their Commits
 * are; a viewer's must leave every other leaf byte for byte as it was, so
 * a viewer cannot relabel or re-key another member's leaf, for a later
 * Remove or for a joiner who trusts the stored GroupInfo.
 */
import {
  parseCommitContent,
  parseGroupInfoLeaves,
  type LeafNodeInfo
} from '../src/lib/e2ee/mls/commitContent';

export type ViewerCommitJudgement =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export interface ViewerCommitInput {
  /** The submitting account and the device that signed the submission. */
  readonly userId: string;
  readonly deviceId: string;
  readonly kind: 'commit' | 'external';
  readonly message: Uint8Array;
  /** The GroupInfo of the epoch the Commit is for, as stored. */
  readonly storedGroupInfo: Uint8Array;
  /** The GroupInfo of the epoch the Commit makes, as submitted. */
  readonly groupInfo: Uint8Array;
}

const refused = (reason: string): ViewerCommitJudgement => ({
  allowed: false,
  reason
});

type Leaves = (LeafNodeInfo | null)[];

function leavesOf(groupInfo: Uint8Array, which: string): Leaves | string {
  let leaves: Leaves | null;
  try {
    leaves = parseGroupInfoLeaves(groupInfo);
  } catch (error) {
    return `The ${which} GroupInfo does not decode: ${error instanceof Error ? error.message : String(error)}`;
  }
  // A group without the ratchet-tree extension (stage (c) 0xF002 groups,
  // whose tree travels outside the GroupInfo) gives nothing to judge a
  // viewer's leaves by, so its viewers' Commits wait for the tree store.
  if (!leaves) return `The ${which} GroupInfo carries no ratchet tree.`;
  return leaves;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

const sameLeaf = (a: LeafNodeInfo | null, b: LeafNodeInfo | null) =>
  a === null || b === null ? a === b : sameBytes(a.bytes, b.bytes);

/**
 * Whether a Commit is one a viewer may make. Run for every Commit: an
 * owner's or editor's that a viewer could not make is fenced on the
 * submitter still being the owner or an editor when it lands.
 */
export function judgeViewerCommit(
  input: ViewerCommitInput
): ViewerCommitJudgement {
  const content = parseCommitContent(input.message);
  if (!content.readable) return refused(content.reason);
  const before = leavesOf(input.storedGroupInfo, 'current');
  if (typeof before === 'string') return refused(before);
  const after = leavesOf(input.groupInfo, 'new');
  if (typeof after === 'string') return refused(after);
  const own = (leaf: number) => before[leaf]?.userId === input.userId;

  // The new tree must be the current one, byte for byte, but for what this
  // Commit itself changes: its Removes blanked, and the committer's own
  // leaf replaced by the leaf its path installs (ADR-024, Amendment
  // 2026-12-04). Every other member's leaf, keys and credential included,
  // stays exactly as it was.
  const expected: Leaves = [...before];
  for (const leaf of content.removes) {
    if (!own(leaf)) {
      return refused(`It removes leaf ${leaf}, which is not the viewer’s.`);
    }
    expected[leaf] = null;
  }
  if (new Set(content.removes).size !== content.removes.length) {
    return refused('It removes a leaf twice.');
  }

  const path = content.pathLeaf;
  if (input.kind === 'external') {
    if (content.sender.kind !== 'new-member-commit') {
      return refused('An External Commit is not sent by a new member.');
    }
    if (content.externalInits !== 1) {
      return refused('An External Commit carries one ExternalInit.');
    }
    if (
      !path ||
      path.userId !== input.userId ||
      path.deviceId !== input.deviceId
    ) {
      return refused('It joins a leaf that is not the submitting device’s.');
    }
    // The joiner takes the leftmost blank leaf once the Removes are applied
    // (RFC 9420 §12.4.3.2; mls-rs `insert_external_leaf`).
    let slot = expected.indexOf(null);
    if (slot < 0) slot = expected.length;
    expected[slot] = path;
  } else {
    if (content.sender.kind !== 'member') {
      return refused('A member Commit is not sent by a member.');
    }
    if (content.externalInits !== 0 || content.psks !== 0) {
      return refused('A member Commit carries an ExternalInit or a PSK.');
    }
    const sender = content.sender.leaf;
    if (!own(sender)) {
      return refused('It is sent from a leaf that is not the viewer’s.');
    }
    if (content.removes.includes(sender)) {
      return refused('It removes its own sender.');
    }
    if (path) {
      if (path.userId !== input.userId) {
        return refused('Its path installs a leaf that is not the viewer’s.');
      }
      expected[sender] = path;
    }
  }
  const length = Math.max(expected.length, after.length);
  for (let index = 0; index < length; index++) {
    if (!sameLeaf(expected[index] ?? null, after[index] ?? null)) {
      return refused(
        `The new GroupInfo’s ratchet tree changes leaf ${index}, which this Commit does not.`
      );
    }
  }
  return { allowed: true };
}
