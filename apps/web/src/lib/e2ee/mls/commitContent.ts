/**
 * The cleartext content of an MLS Commit and the leaves of a GroupInfo's
 * ratchet tree, as the Worker reads them to judge a viewer's Commit
 * (ADR-024, Amendment 2026-12-04: Commit authority by role).
 *
 * Every Commit this record's engine sends is a PublicMessage
 * (`policy.rs` `encryption_options`), so its proposals, its sender and the
 * leaf its UpdatePath installs are cleartext (RFC 9420 §6.2, §12.4). What
 * the Worker cannot read is the part that needs group secrets: the
 * confirmation and membership tags and the encrypted path secrets. Those
 * are the members' engines' to check.
 *
 * Only what a viewer's Commit may hold is decoded: Remove, PreSharedKey
 * and ExternalInit proposals by value. Anything else, a PrivateMessage, a
 * proposal by reference, a proposal of another type, or bytes that do not
 * decode exactly, makes the Commit unreadable here, which a viewer's
 * Commit must not be. Leaf identities are the `DeviceCredential` of
 * `packages/mls/crate/src/model.rs` (custom credential type 0xF0A2).
 */
import { EpochRecordError, Reader, fail, readGroupContext } from './epochRoles';

/** RFC 9420 §6: `mls_public_message`, `mls_private_message`, `mls_group_info`. */
const WIRE_FORMAT_PUBLIC_MESSAGE = 1;
const WIRE_FORMAT_PRIVATE_MESSAGE = 2;
const WIRE_FORMAT_GROUP_INFO = 4;
/** RFC 9420 §6.1 sender types. */
const SENDER_MEMBER = 1;
const SENDER_NEW_MEMBER_COMMIT = 4;
/** RFC 9420 §6: `commit`. */
const CONTENT_COMMIT = 3;
/** RFC 9420 §12.4: `ProposalOrRefType`. */
const PROPOSAL_BY_VALUE = 1;
const PROPOSAL_BY_REFERENCE = 2;
/** RFC 9420 §17.4 proposal types. */
const PROPOSAL_REMOVE = 3;
const PROPOSAL_PSK = 4;
const PROPOSAL_EXTERNAL_INIT = 6;
/** RFC 9420 §8.6: `PreSharedKeyID.psktype`. */
const PSK_EXTERNAL = 1;
const PSK_RESUMPTION = 2;
/** RFC 9420 §17.3: `ratchet_tree`. */
const RATCHET_TREE_EXTENSION = 2;
/** RFC 9420 §7.1: `LeafNodeSource`. */
const SOURCE_KEY_PACKAGE = 1;
const SOURCE_UPDATE = 2;
const SOURCE_COMMIT = 3;
/** RFC 9420 §7.8: `NodeType`. */
const NODE_LEAF = 1;
const NODE_PARENT = 2;
/** `DEVICE_CREDENTIAL` in `model.rs`. */
export const DEVICE_CREDENTIAL_TYPE = 0xf0a2;

/** Whose a leaf is: its `DeviceCredential`'s user and device. */
export interface LeafIdentity {
  readonly userId: string;
  readonly deviceId: string;
}

/** A Commit whose content is readable without group secrets. */
export interface ReadableCommit {
  readonly readable: true;
  readonly groupId: Uint8Array;
  readonly epoch: number;
  /** The committing member's leaf, or a new member's External Commit. */
  readonly sender:
    | { readonly kind: 'member'; readonly leaf: number }
    | { readonly kind: 'new-member-commit' };
  /** The leaves its Remove proposals name, in order. */
  readonly removes: readonly number[];
  readonly psks: number;
  readonly externalInits: number;
  /** The leaf its UpdatePath installs for the committer, if it has one. */
  readonly pathLeaf: LeafIdentity | null;
}

export type CommitContent =
  ReadableCommit | { readonly readable: false; readonly reason: string };

const text = new TextDecoder('utf-8', { fatal: true });

function utf8(bytes: Uint8Array, what: string): string {
  try {
    return text.decode(bytes);
  } catch {
    return fail(`${what} is not UTF-8.`);
  }
}

/** RFC 9420 §5.3 `Credential`, which must be a `DeviceCredential`. */
function readCredential(reader: Reader): LeafIdentity {
  if (reader.uint(2) !== DEVICE_CREDENTIAL_TYPE) {
    fail('A leaf credential is not a device credential.');
  }
  const credential = new Reader(reader.vector());
  const userId = utf8(credential.vector(), 'A credential user id');
  const deviceId = utf8(credential.vector(), 'A credential device id');
  credential.vector(); // certification
  if (!credential.done) fail('A device credential has trailing bytes.');
  return { userId, deviceId };
}

/** RFC 9420 §7.2 `LeafNode`: its identity; everything else is skipped. */
function readLeafNode(reader: Reader): LeafIdentity {
  reader.vector(); // encryption_key
  reader.vector(); // signature_key
  const identity = readCredential(reader);
  // Capabilities: versions, cipher suites, extensions, proposals, credentials.
  for (let index = 0; index < 5; index++) reader.vector();
  const source = reader.uint(1);
  if (source === SOURCE_KEY_PACKAGE) {
    reader.uint(8); // not_before
    reader.uint(8); // not_after
  } else if (source === SOURCE_COMMIT) {
    reader.vector(); // parent_hash
  } else if (source !== SOURCE_UPDATE) {
    fail('A leaf node has an unknown source.');
  }
  reader.vector(); // extensions
  reader.vector(); // signature
  return identity;
}

/** RFC 9420 §8.6 `PreSharedKeyID`. */
function skipPreSharedKeyId(reader: Reader): void {
  const type = reader.uint(1);
  if (type === PSK_EXTERNAL) {
    reader.vector(); // psk_id
  } else if (type === PSK_RESUMPTION) {
    reader.uint(1); // usage
    reader.vector(); // psk_group_id
    reader.uint(8); // psk_epoch
  } else {
    fail('A PSK has an unknown type.');
  }
  reader.vector(); // psk_nonce
}

class Unreadable extends Error {}

const unreadable = (reason: string): never => {
  throw new Unreadable(reason);
};

/**
 * Reads a Commit's cleartext content, as far as a viewer's Commit may go.
 * Never throws: a Commit that is not readable here says why.
 */
export function parseCommitContent(message: Uint8Array): CommitContent {
  try {
    return readCommit(new Reader(message));
  } catch (error) {
    if (error instanceof Unreadable) {
      return { readable: false, reason: error.message };
    }
    if (error instanceof EpochRecordError) {
      return {
        readable: false,
        reason: `It does not decode: ${error.message}`
      };
    }
    throw error;
  }
}

function readCommit(reader: Reader): ReadableCommit {
  if (reader.uint(2) !== 1) fail('Not an MLS 1.0 message.');
  const wireFormat = reader.uint(2);
  if (wireFormat === WIRE_FORMAT_PRIVATE_MESSAGE) {
    unreadable('It is a PrivateMessage, whose content is encrypted.');
  }
  if (wireFormat !== WIRE_FORMAT_PUBLIC_MESSAGE) fail('Not a PublicMessage.');
  const groupId = new Uint8Array(reader.vector());
  const epoch = reader.uint(8);
  const senderType = reader.uint(1);
  let sender: ReadableCommit['sender'];
  if (senderType === SENDER_MEMBER) {
    sender = { kind: 'member', leaf: reader.uint(4) };
  } else if (senderType === SENDER_NEW_MEMBER_COMMIT) {
    sender = { kind: 'new-member-commit' };
  } else {
    return unreadable('It is not sent by a member or a new member.');
  }
  reader.vector(); // authenticated_data
  if (reader.uint(1) !== CONTENT_COMMIT) fail('Not a Commit.');
  const proposals = new Reader(reader.vector());
  const removes: number[] = [];
  let psks = 0;
  let externalInits = 0;
  while (!proposals.done) {
    const kind = proposals.uint(1);
    if (kind === PROPOSAL_BY_REFERENCE) {
      unreadable('It commits a proposal by reference.');
    }
    if (kind !== PROPOSAL_BY_VALUE)
      fail('A proposal is neither by value nor by reference.');
    const type = proposals.uint(2);
    if (type === PROPOSAL_REMOVE) {
      removes.push(proposals.uint(4));
    } else if (type === PROPOSAL_PSK) {
      skipPreSharedKeyId(proposals);
      psks++;
    } else if (type === PROPOSAL_EXTERNAL_INIT) {
      proposals.vector(); // kem_output
      externalInits++;
    } else {
      unreadable(
        `It carries a proposal of type 0x${type.toString(16).padStart(4, '0')}.`
      );
    }
  }
  let pathLeaf: LeafIdentity | null = null;
  const hasPath = reader.uint(1);
  if (hasPath === 1) {
    pathLeaf = readLeafNode(reader);
    reader.vector(); // UpdatePathNode list
  } else if (hasPath !== 0) {
    fail('The path presence flag is invalid.');
  }
  reader.vector(); // signature
  reader.vector(); // confirmation_tag
  if (sender.kind === 'member') reader.vector(); // membership_tag
  if (!reader.done) fail('The Commit has trailing bytes.');
  return {
    readable: true,
    groupId,
    epoch,
    sender,
    removes,
    psks,
    externalInits,
    pathLeaf
  };
}

/**
 * The leaves of an MLSMessage-framed GroupInfo's ratchet-tree extension,
 * by leaf index (null for a blank leaf), or null when it carries no tree.
 * Throws `EpochRecordError` when it does not decode exactly.
 */
export function parseGroupInfoLeaves(
  groupInfo: Uint8Array
): (LeafIdentity | null)[] | null {
  const reader = new Reader(groupInfo);
  if (reader.uint(2) !== 1) fail('Not an MLS 1.0 message.');
  if (reader.uint(2) !== WIRE_FORMAT_GROUP_INFO) fail('Not a GroupInfo.');
  readGroupContext(reader);
  const extensions = new Reader(reader.vector());
  let leaves: (LeafIdentity | null)[] | null = null;
  while (!extensions.done) {
    const type = extensions.uint(2);
    const data = extensions.vector();
    if (type !== RATCHET_TREE_EXTENSION) continue;
    if (leaves) fail('The GroupInfo carries two ratchet trees.');
    leaves = readTreeLeaves(data);
  }
  reader.vector(); // confirmation_tag
  reader.uint(4); // signer
  reader.vector(); // signature
  if (!reader.done) fail('The GroupInfo has trailing bytes.');
  return leaves;
}

function readTreeLeaves(data: Uint8Array): (LeafIdentity | null)[] {
  const outer = new Reader(data);
  const nodes = new Reader(outer.vector());
  if (!outer.done) fail('The ratchet tree has trailing bytes.');
  const leaves: (LeafIdentity | null)[] = [];
  for (let index = 0; !nodes.done; index++) {
    const present = nodes.uint(1);
    if (present > 1) fail('A node presence flag is invalid.');
    const leafSlot = index % 2 === 0;
    if (present === 0) {
      if (leafSlot) leaves.push(null);
      continue;
    }
    const type = nodes.uint(1);
    if (type === NODE_LEAF && leafSlot) {
      leaves.push(readLeafNode(nodes));
    } else if (type === NODE_PARENT && !leafSlot) {
      nodes.vector(); // encryption_key
      nodes.vector(); // parent_hash
      nodes.vector(); // unmerged_leaves
    } else {
      fail('A ratchet tree node is of the wrong type for its position.');
    }
  }
  return leaves;
}
