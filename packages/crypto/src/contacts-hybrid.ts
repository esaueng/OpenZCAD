/**
 * Hybrid contacts lists (ADR-024, Hybrid signatures and Per-account switch
 * and the PQ floor; README, Contacts lists). After an account's post-quantum
 * floor, every new contacts entry and sealed contacts record is signed by
 * the identity pair with a hybrid signature, and a reader that knows the
 * floor refuses a version 1 signature on anything after the contacts head
 * the floor names. The entries themselves, their hashes, the sealed records
 * and every pin are unchanged: only the signature beside each one moves to
 * version 2. Its own module, so code that only reads version 1 lists never
 * reaches the ML-DSA implementation.
 */

import { copyBytes, isUint, type Bytes } from './bytes';
import {
  MAX_CONTACTS_ENTRIES,
  captureChain,
  checkPin,
  checkSignaturesFrom,
  encodeContactsEntry,
  readSealedContactsHeader,
  sealContactsEntriesUnder,
  verifyContactsListUnder,
  verifySealedContactsChainUnder,
  verifySealedContactsListUnder,
  type ContactsEntry,
  type ContactsFloor,
  type ContactsListPin,
  type ContactsSignatureCheck,
  type ContactsStatementKind,
  type SealContactsEntriesInput,
  type SignedContactsEntry,
  type VerifiedContactsList,
  type VerifiedSealedContactsChain,
  type VerifySealedContactsListOptions
} from './contacts';
import { statementValid, verifyingKey } from './devices';
import { E2eeError } from './errors';
import { HASH_BYTES } from './header';
import {
  HYBRID_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_VERSION,
  signHybrid,
  verifyHybrid,
  type HybridSigningKey,
  type HybridVerifyingKeys
} from './hybrid-signature';
import { snapshotMlDsaPublicKey, snapshotMlDsaSeed } from './ml-dsa';

/** The version byte of a statement signature from before the floor. */
const VERSION_1_SIGNATURE = 1;
/** `u8 1 | 64-byte r ‖ s`. */
const VERSION_1_SIGNATURE_BYTES = 65;

/** A copy of a floor binding, checked before the first await. */
function snapshotFloor(floor: ContactsFloor): ContactsFloor {
  if (floor === null || typeof floor !== 'object' || !('head' in floor)) {
    throw new E2eeError(
      'invalid-argument',
      'A contacts floor names its head, or null for an empty list'
    );
  }
  const head = floor.head;
  if (head === null) return { head: null };
  if (
    typeof head !== 'object' ||
    !isUint(head.sequence, MAX_CONTACTS_ENTRIES - 1) ||
    !(head.innerEntryHash instanceof Uint8Array) ||
    head.innerEntryHash.byteLength !== HASH_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      'A contacts floor head is an entry sequence and its 32-byte hash'
    );
  }
  return {
    head: {
      sequence: head.sequence,
      innerEntryHash: copyBytes(head.innerEntryHash)
    }
  };
}

/**
 * The floor's rule for the chain's entry or record at `index`: version 1
 * or hybrid up to and including the floor's head, hybrid only after it.
 */
function admitUnderFloor(
  floor: ContactsFloor,
  kind: ContactsStatementKind,
  index: number,
  signature: Bytes
): void {
  if (signature.byteLength === 0) {
    throw new E2eeError('malformed', `${kind} signature is empty`);
  }
  const last = floor.head === null ? -1 : floor.head.sequence;
  if (signature[0] === VERSION_1_SIGNATURE && index > last) {
    // What a forger of ECDSA alone could produce: refused after the floor.
    throw new E2eeError(
      'authentication-failed',
      `${kind} entry ${index} follows the post-quantum floor but has a version 1 signature`
    );
  }
  const length =
    signature[0] === VERSION_1_SIGNATURE
      ? VERSION_1_SIGNATURE_BYTES
      : signature[0] === HYBRID_SIGNATURE_VERSION
        ? HYBRID_SIGNATURE_BYTES
        : undefined;
  if (length === undefined) {
    throw new E2eeError(
      'unsupported-version',
      `${kind} signature version ${signature[0]} is not supported`
    );
  }
  // Every index, including a prefix whose signatures a store skips, so a
  // list a store accepts is one a full read accepts too.
  if (signature.byteLength !== length) {
    throw new E2eeError('malformed', `${kind} signature has the wrong length`);
  }
}

/**
 * Checks signatures by the floor: hybrid by the identity pair wherever a
 * hybrid signature is given, version 1 by the identity key only up to the
 * floor's head. Both identity keys are read before the first await.
 */
async function floorCheck(
  identity: HybridVerifyingKeys,
  floor: ContactsFloor
): Promise<ContactsSignatureCheck> {
  const ecdsaPublicKey = identity?.ecdsaPublicKey;
  const mlDsaPublicKey = snapshotMlDsaPublicKey(identity?.mlDsaPublicKey);
  const { key, raw } = await verifyingKey(ecdsaPublicKey);
  return {
    identityKey: raw,
    admit: (kind, index, signature) =>
      admitUnderFloor(floor, kind, index, signature),
    verify: (kind, _index, statement, signature) =>
      signature[0] === HYBRID_SIGNATURE_VERSION
        ? verifyHybrid(kind, statement, signature, {
            ecdsaPublicKey: key,
            mlDsaPublicKey
          })
        : statementValid(key, kind, statement, signature)
  };
}

/**
 * The floor binding for a contacts list a switching client has verified:
 * its current inner head, or `{ head: null }` when the account has no
 * contacts list yet. This is what the floor entry names.
 */
export function contactsFloorOf(
  list: VerifiedContactsList | null
): ContactsFloor {
  if (list === null) return { head: null };
  return snapshotFloor({
    head: { sequence: list.head.sequence, innerEntryHash: list.headHash }
  });
}

/**
 * How many contacts entries (and sealed records) the account holds at the
 * floor: the head's sequence + 1, or 0 for an empty list. The floor append
 * is fenced on the stored row count being exactly this.
 */
export function contactsFloorEntryCount(floor: ContactsFloor): number {
  const { head } = snapshotFloor(floor);
  return head === null ? 0 : head.sequence + 1;
}

/** The identity pair signs a contacts entry with a hybrid signature. */
export async function signContactsEntryHybrid(
  identity: HybridSigningKey,
  entry: ContactsEntry
): Promise<SignedContactsEntry> {
  const bytes = encodeContactsEntry(entry);
  return {
    entry: bytes,
    signature: await signHybrid('contacts list', bytes, identity)
  };
}

/** The identity pair signs a sealed contacts record with a hybrid signature. */
export async function signSealedContactsRecordHybrid(
  identity: HybridSigningKey,
  record: Uint8Array
): Promise<SignedContactsEntry> {
  readSealedContactsHeader(record);
  const bytes = copyBytes(record);
  return {
    entry: bytes,
    signature: await signHybrid('sealed contacts list', bytes, identity)
  };
}

/** One guard that runs both, either, or none (undefined). */
function combinedGuard(
  ...guards: readonly unknown[]
): (() => void) | undefined {
  const set: (() => void)[] = [];
  for (const guard of guards) {
    if (guard === undefined) continue;
    if (typeof guard !== 'function') {
      throw new E2eeError('invalid-argument', 'A sealing guard is a function');
    }
    if (!set.includes(guard as () => void)) set.push(guard as () => void);
  }
  if (set.length === 0) return undefined;
  if (set.length === 1) return set[0];
  return () => {
    for (const guard of set) guard();
  };
}

/**
 * `sealContactsEntries` with hybrid signatures: seals and signs `entries`
 * as the records after `previous`, each under `accountKey`. A reseal of a
 * whole list after the floor passes `previous: null` and every entry, the
 * pre-floor ones included; their inner bytes and hashes do not change.
 */
export async function sealContactsEntriesHybrid(
  identity: HybridSigningKey,
  accountKey: Uint8Array,
  input: SealContactsEntriesInput
): Promise<SignedContactsEntry[]> {
  // One copy of the seed and the account key for every record. An
  // account identity's ML-DSA key is always a seed, never a device's
  // external key, so `snapshotMlDsaSeed` refuses anything else.
  const assertActive = combinedGuard(
    input.assertActive,
    identity?.assertActive
  );
  const seed = snapshotMlDsaSeed(identity?.mlDsaSeed);
  // The operation guard rides along: checked around each seal and inside
  // each signature (`signHybrid`), between its halves too.
  const signer: HybridSigningKey = {
    ecdsaPrivateKey: identity?.ecdsaPrivateKey,
    mlDsaSeed: seed,
    ...(assertActive === undefined ? {} : { assertActive })
  };
  const key =
    accountKey instanceof Uint8Array ? copyBytes(accountKey) : accountKey;
  try {
    return await sealContactsEntriesUnder(
      (record) => signSealedContactsRecordHybrid(signer, record),
      key,
      {
        userId: input.userId,
        accountKeySequence: input.accountKeySequence,
        previous: input.previous,
        entries: [...input.entries],
        ...(assertActive === undefined ? {} : { assertActive })
      }
    );
  } finally {
    seed.fill(0);
    if (key instanceof Uint8Array) key.fill(0);
  }
}

export interface VerifyContactsListHybridOptions {
  /** The contacts head the account's PQ floor entry names. */
  readonly floor: ContactsFloor;
  /** The newest entry this browser accepted: the list must contain it. */
  readonly pin?: ContactsListPin;
  /** As for `verifyContactsList`: only for a store that checked the prefix. */
  readonly signaturesFrom?: number;
}

/**
 * `verifyContactsList` for an account past its PQ floor, against both
 * halves of its identity (the ML-DSA key the floor entry certifies). Entries
 * up to and including the floor's head verify as version 1 or hybrid;
 * every later entry must be hybrid, and a version 1 signature there fails
 * with `authentication-failed`. The list must contain the floor's head
 * (`chain-broken` for a list that ends before it or forks from it). With a
 * `{ head: null }` floor every entry must be hybrid.
 */
export async function verifyContactsListHybrid(
  identity: HybridVerifyingKeys,
  chain: readonly SignedContactsEntry[],
  options: VerifyContactsListHybridOptions
): Promise<VerifiedContactsList> {
  const captured = captureChain(chain);
  const floor = snapshotFloor(options?.floor);
  const signaturesFrom = checkSignaturesFrom(options.signaturesFrom);
  const pin = options.pin;
  if (pin !== undefined) checkPin(pin);
  const check = await floorCheck(identity, floor);
  return verifyContactsListUnder(check, captured, signaturesFrom, pin, floor);
}

/**
 * `verifySealedContactsChain` for an account past its PQ floor: what the
 * Worker can check without the account key. A record's sequence is its
 * entry's, so records after the floor's head must be hybrid signed, and
 * the chain must reach the head's sequence. The head's inner entry hash
 * needs the account key, so the Worker's fence checks the stored head
 * record instead.
 */
export async function verifySealedContactsChainHybrid(
  identity: HybridVerifyingKeys,
  chain: readonly SignedContactsEntry[],
  options: Omit<VerifyContactsListHybridOptions, 'pin'>
): Promise<VerifiedSealedContactsChain> {
  const captured = captureChain(chain);
  const floor = snapshotFloor(options?.floor);
  const signaturesFrom = checkSignaturesFrom(options.signaturesFrom);
  const check = await floorCheck(identity, floor);
  return verifySealedContactsChainUnder(check, captured, signaturesFrom, floor);
}

export interface VerifySealedContactsListHybridOptions extends VerifySealedContactsListOptions {
  /** The contacts head the account's PQ floor entry names. */
  readonly floor: ContactsFloor;
}

/**
 * `verifySealedContactsList` for an account past its PQ floor: the record
 * chain under the floor's signature rule, and the entries inside under
 * every rule of a list, including the floor's inner head. A reseal replaces
 * every record, so its records are hybrid signed throughout, and it keeps
 * verifying because the floor names inner entries, not records.
 */
export async function verifySealedContactsListHybrid(
  identity: HybridVerifyingKeys,
  chain: readonly SignedContactsEntry[],
  options: VerifySealedContactsListHybridOptions
): Promise<VerifiedContactsList> {
  const floor = snapshotFloor(options?.floor);
  const pin = options.pin;
  if (pin !== undefined) checkPin(pin);
  const captured = captureChain(chain);
  const check = await floorCheck(identity, floor);
  return verifySealedContactsListUnder(check, captured, options, pin, floor);
}
