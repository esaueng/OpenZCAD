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
 * and ExternalInit proposals by value, and proposals by reference (a
 * departing member's SelfRemove, matched against the stored proposal by
 * its `ProposalRef`, `verifySelfRemove`). Anything else, a PrivateMessage,
 * a proposal of another type, or bytes that do not decode exactly, makes
 * the Commit unreadable here, which a viewer's Commit must not be. Leaf
 * identities are the `DeviceCredential` of
 * `packages/mls/crate/src/model.rs` (custom credential type 0xF0A2).
 */
import {
  EpochRecordError,
  Reader,
  SELF_REMOVE_PROPOSAL_TYPE,
  fail,
  readGroupContext
} from './epochRoles';

/** RFC 9420 §6: `mls_public_message`, `mls_private_message`, `mls_group_info`. */
const WIRE_FORMAT_PUBLIC_MESSAGE = 1;
const WIRE_FORMAT_PRIVATE_MESSAGE = 2;
const WIRE_FORMAT_GROUP_INFO = 4;
/** RFC 9420 §6.1 sender types. */
const SENDER_MEMBER = 1;
const SENDER_NEW_MEMBER_COMMIT = 4;
/** RFC 9420 §6: `proposal`, `commit`. */
const CONTENT_PROPOSAL = 2;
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

/** A leaf node: whose it is, its signature key, and its exact encoding. */
export interface LeafNodeInfo extends LeafIdentity {
  readonly signatureKey: Uint8Array;
  /** The whole TLS-encoded `LeafNode`, for byte-exact comparison. */
  readonly bytes: Uint8Array;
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
  /** Its proposals by reference (`ProposalRef`s), in order. */
  readonly references: readonly Uint8Array[];
  readonly psks: number;
  readonly externalInits: number;
  /** The leaf its UpdatePath installs for the committer, if it has one. */
  readonly pathLeaf: LeafNodeInfo | null;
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

/**
 * RFC 9420 §7.2 `LeafNode`: its identity, signature key and encoding;
 * everything else is skipped.
 */
function readLeafNode(reader: Reader): LeafNodeInfo {
  const start = reader.position;
  reader.vector(); // encryption_key
  const signatureKey = new Uint8Array(reader.vector());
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
  return {
    ...identity,
    signatureKey,
    bytes: new Uint8Array(reader.since(start))
  };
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
  const references: Uint8Array[] = [];
  let psks = 0;
  let externalInits = 0;
  while (!proposals.done) {
    const kind = proposals.uint(1);
    if (kind === PROPOSAL_BY_REFERENCE) {
      references.push(new Uint8Array(proposals.vector()));
      continue;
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
  let pathLeaf: LeafNodeInfo | null = null;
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
    references,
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
): (LeafNodeInfo | null)[] | null {
  const reader = new Reader(groupInfo);
  if (reader.uint(2) !== 1) fail('Not an MLS 1.0 message.');
  if (reader.uint(2) !== WIRE_FORMAT_GROUP_INFO) fail('Not a GroupInfo.');
  readGroupContext(reader);
  const extensions = new Reader(reader.vector());
  let leaves: (LeafNodeInfo | null)[] | null = null;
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

function readTreeLeaves(data: Uint8Array): (LeafNodeInfo | null)[] {
  const outer = new Reader(data);
  const nodes = new Reader(outer.vector());
  if (!outer.done) fail('The ratchet tree has trailing bytes.');
  const leaves: (LeafNodeInfo | null)[] = [];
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

// --- A departing member's SelfRemove ----------------------------------------

const TBS_LABEL = new TextEncoder().encode('MLS 1.0 FramedContentTBS');
const REFERENCE_LABEL = new TextEncoder().encode('MLS 1.0 Proposal Reference');
/**
 * RFC 9420 §17.1 `MLS_128_DHKEMP256_AES128GCM_SHA256_P256`, the classical
 * groups' suite: ECDSA P-256 signatures and SHA-256 references.
 */
const CIPHER_SUITE_P256 = 0x0002;

/** An RFC 9420 §2.1.2 variable-length vector of `bytes`. */
function vector(bytes: Uint8Array): Uint8Array {
  const length = bytes.length;
  const prefix =
    length < 0x40
      ? [length]
      : length < 0x4000
        ? [0x40 | (length >> 8), length & 0xff]
        : [
            0x80 | (length >>> 24),
            (length >>> 16) & 0xff,
            (length >>> 8) & 0xff,
            length & 0xff
          ];
  const out = new Uint8Array(prefix.length + length);
  out.set(prefix);
  out.set(bytes, prefix.length);
  return out;
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A DER ECDSA P-256 signature (mls-rs-crypto-rustcrypto) as r ‖ s. */
function rawEcdsaSignature(der: Uint8Array): Uint8Array {
  const reader = new Reader(der);
  if (reader.uint(1) !== 0x30) fail('Not a DER signature.');
  const length = reader.uint(1);
  if (length >= 0x80 || length !== der.length - 2) fail('Bad DER length.');
  const out = new Uint8Array(64);
  for (const offset of [0, 32]) {
    if (reader.uint(1) !== 0x02) fail('Not a DER integer.');
    let value = reader.take(reader.uint(1));
    while (value.length > 32 && value[0] === 0) value = value.subarray(1);
    if (value.length > 32) fail('A DER integer is too long.');
    out.set(value, offset + 32 - value.length);
  }
  if (!reader.done) fail('The DER signature has trailing bytes.');
  return out;
}

/** A SelfRemove whose signature verifies: who sent it, and its reference. */
export interface VerifiedSelfRemove extends LeafIdentity {
  /** The sender's leaf index, which a Commit applying it blanks. */
  readonly leaf: number;
  /**
   * Its RFC 9420 §5.2 `ProposalRef`: how a Commit names it by reference.
   */
  readonly reference: Uint8Array;
}

/**
 * A SelfRemove proposal of the epoch `groupInfo` describes, when its MLS
 * signature verifies: the sender leaf's key in that GroupInfo's ratchet
 * tree, over the proposal's `FramedContentTBS` with that epoch's
 * GroupContext (RFC 9420 §6.1), and its `ProposalRef` (RFC 9420 §5.2:
 * `RefHash("MLS 1.0 Proposal Reference", AuthenticatedContent)`). Null for
 * anything else, and for a group of another cipher suite. The Worker uses
 * it to let a viewer commit a departure only as the departing member
 * signed it (ADR-024, Amendment 2026-12-04).
 */
export async function verifySelfRemove(
  groupInfo: Uint8Array,
  message: Uint8Array
): Promise<VerifiedSelfRemove | null> {
  try {
    const reader = new Reader(groupInfo);
    reader.uint(2); // version
    reader.uint(2); // wire format
    const contextStart = reader.position;
    reader.uint(2); // GroupContext version
    if (reader.uint(2) !== CIPHER_SUITE_P256) return null;
    const contextReader = new Reader(groupInfo.subarray(contextStart));
    const context = readGroupContext(contextReader);
    const contextBytes = new Uint8Array(contextReader.since(0));
    const leaves = parseGroupInfoLeaves(groupInfo);
    if (!leaves) return null;
    const proposal = new Reader(message);
    if (proposal.uint(2) !== 1) return null;
    if (proposal.uint(2) !== WIRE_FORMAT_PUBLIC_MESSAGE) return null;
    const groupId = proposal.vector();
    if (
      groupId.length !== context.groupId.length ||
      !groupId.every((byte, index) => byte === context.groupId[index])
    ) {
      return null;
    }
    if (proposal.uint(8) !== context.epoch) return null;
    if (proposal.uint(1) !== SENDER_MEMBER) return null;
    const senderLeaf = proposal.uint(4);
    proposal.vector(); // authenticated data
    if (proposal.uint(1) !== CONTENT_PROPOSAL) return null;
    if (proposal.uint(2) !== SELF_REMOVE_PROPOSAL_TYPE) return null;
    const contentEnd = proposal.position;
    const signature = proposal.vector();
    const authEnd = proposal.position;
    proposal.vector(); // membership tag
    if (!proposal.done) return null;
    const sender = leaves[senderLeaf];
    if (!sender) return null;
    const signed = concat(
      vector(TBS_LABEL),
      vector(concat(message.subarray(0, contentEnd), contextBytes))
    );
    const key = await crypto.subtle.importKey(
      'raw',
      sender.signatureKey as Uint8Array<ArrayBuffer>,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      rawEcdsaSignature(signature) as Uint8Array<ArrayBuffer>,
      signed
    );
    if (!valid) return null;
    // AuthenticatedContent: wire_format ‖ FramedContent ‖ signature.
    const reference = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        concat(vector(REFERENCE_LABEL), vector(message.subarray(2, authEnd)))
      )
    );
    return {
      userId: sender.userId,
      deviceId: sender.deviceId,
      leaf: senderLeaf,
      reference
    };
  } catch {
    return null;
  }
}
