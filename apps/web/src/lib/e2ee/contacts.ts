import {
  E2eeError,
  accountKeySequence,
  contactDeviceListPin,
  contactVerificationCode,
  contactsEntryHash,
  encodeContactsEntry,
  fromBase64Url,
  fromHex,
  identityFingerprint,
  isE2eeError,
  isSealedContactsRecord,
  nextContactsEntry,
  sealContactsEntries,
  toBase64Url,
  toHex,
  verifyContactsList,
  verifyDeviceList,
  verifySealedContactsList,
  type Bytes,
  type ContactsChange,
  type DeviceListPin,
  type SignedContactsEntry,
  type SignedDeviceListEntry,
  type VerifiedContactsList,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type {
  E2eeAppendContactsRequest,
  E2eeContactDeviceListResponse,
  E2eeContactPerson,
  E2eeContactsEntryRecord,
  E2eeContactsResponse,
  E2eePqPublicKeyRecord,
  E2eeResealContactsRequest
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import { inDeviceListRealm } from '../deploymentRealm';
import {
  EncryptionFlowError,
  awaitingApprovalGrant,
  openAccountKeyChain,
  operationContext,
  withHybridIdentityKey,
  withIdentityKey,
  writeRequest,
  type AccountView,
  type E2eeContext,
  type UnlockAuthorization
} from './accountKeys';
import { callE2eeRoute, type E2eeFetch } from './e2eeApi';
import { unlockedAccount } from './unlockedKeys';
import {
  EMPTY_CONTACTS_SEQUENCE,
  contactPins,
  type ContactPin,
  type ContactPqFloor,
  type ContactsListPinRecord,
  type ContactPinStore
} from './contactPins';
import {
  PqDowngradeError,
  isPqSwitchedAccount,
  refuseClassicalAfterFloor
} from './pqFloorMarker';
import type { VerifiedPqDeviceList } from '@openzcad/crypto/post-quantum';

/**
 * Contacts and verified pins in the browser (ADR-024 Phase 5, slice 5-1).
 *
 * Two kinds of pin for other people's keys:
 *
 * - **Seen**: what this browser was shown, kept locally (`contactPins.ts`).
 *   Displayed with a warning; never a key to wrap a project key to.
 * - **Verified**: the user compared the contact's code (their identity key
 *   with their current device-list head) outside OpenZCAD, by digit groups
 *   or QR, and signed it into their contacts list with the identity key
 *   (a passkey or the recovery key). The list is identity-signed and
 *   hash-chained; every browser pins its newest entry, so the server cannot
 *   roll a verification back to a key that was since replaced.
 *
 * A contact's device list must extend both the head the signed list pinned
 * for them and the newest head this browser accepted, or it is refused as a
 * rollback or fork. A verified contact whose identity key changed drops back
 * to seen at once (`keyChanged`); the browser keeps that downgrade until the
 * user signs the key change, and only a verified contact yields a key to
 * wrap to (`verifiedEncryptionKey`).
 *
 * A browser whose list pin is unconfirmed (enrolled with only a passkey or
 * the recovery key, or approved by an older build) started from the newest
 * list the server showed it, which a server hiding the latest entry could
 * have rolled back. It treats every verified pin as seen until another of
 * the user's devices confirms the head (the approval exchange, which also
 * re-confirms an already certified device) or the user compares codes with
 * that contact again on this browser (ADR-024, verified pins).
 *
 * The list travels sealed under the account key (ADR-024 amendment
 * 2026-11-14), so reading it needs this device unlocked. Records sealed
 * before an account-key rotation open through the account-key history. A
 * plaintext list from before sealing is still read, and is resealed, with
 * the same entries, at the next signature (or `sealContactsList`).
 */

export interface ContactsApi {
  contacts(): Promise<E2eeContactsResponse>;
  appendContacts(
    request: E2eeAppendContactsRequest
  ): Promise<E2eeContactsResponse>;
  resealContacts(
    request: E2eeResealContactsRequest
  ): Promise<E2eeContactsResponse>;
  deviceList(userId: string): Promise<E2eeContactDeviceListResponse>;
}

export function createContactsApi(
  fetcher: E2eeFetch = desktopFetch
): ContactsApi {
  return {
    contacts: () => callE2eeRoute(fetcher, '/api/e2ee/contacts'),
    appendContacts: (request) =>
      callE2eeRoute(fetcher, '/api/e2ee/contacts', 'POST', request),
    resealContacts: (request) =>
      callE2eeRoute(fetcher, '/api/e2ee/contacts', 'PUT', request),
    deviceList: (userId) =>
      callE2eeRoute(
        fetcher,
        `/api/e2ee/users/${encodeURIComponent(userId)}/device-list`
      )
  };
}

export type ContactsErrorCode =
  /** The server showed an older or forked list than this browser accepted. */
  | 'fork'
  /** What the server returned does not verify. */
  | 'invalid'
  /** The account's keys changed meanwhile; reload. */
  | 'stale'
  /** The contact has no keys, or no verified key to act on. */
  | 'not-verifiable'
  /** The list is sealed under the account key, and this device is locked. */
  | 'locked';

export class ContactsError extends Error {
  constructor(
    readonly code: ContactsErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ContactsError';
  }
}

export interface ContactsContext {
  /** The account's key context: user, passkeys, session checks. */
  readonly keys: E2eeContext;
  readonly api: ContactsApi;
  readonly pins: ContactPinStore;
  readonly now?: () => number;
}

export function contactsContext(
  keys: E2eeContext,
  api: ContactsApi = createContactsApi(),
  pins: ContactPinStore = keys.contactPins ?? contactPins()
): ContactsContext {
  return { keys, api, pins };
}

/**
 * `trusted`: pinned on first use in the signed list (ADR-024 amendment
 * 2026-11-25), not verified.
 */
export type ContactStanding =
  'verified' | 'trusted' | 'key-changed' | 'untrusted' | 'seen' | 'not-checked';

/** One row of the Contacts list, from the signed list and local pins. */
export interface ContactSummary {
  readonly userId: string;
  readonly email: string | null;
  readonly standing: ContactStanding;
}

/** The account's verified contacts list and the people it may look up. */
export interface ContactsBook {
  readonly userId: string;
  readonly generation: number | null;
  /** Null until the first entry is signed. */
  readonly list: VerifiedContactsList | null;
  /**
   * This browser's list pin descends from a trusted start (setup, or an
   * approving device's grant). When false, verified entries count as seen
   * unless the user compared codes with that contact on this browser.
   */
  readonly listConfirmed: boolean;
  readonly people: readonly E2eeContactPerson[];
  readonly contacts: readonly ContactSummary[];
}

/** One contact as checked now against the server's copy of their keys. */
export interface ContactView {
  readonly userId: string;
  readonly email: string | null;
  /** `verified` only under the identity and head the signed list pinned. */
  readonly status: 'verified' | 'seen' | 'no-keys';
  /**
   * A verified identity was replaced (or a seen one changed): the contact
   * is unverified, and no key is wrapped to them until verified again.
   */
  readonly keyChanged: boolean;
  /** The signed list still verifies the replaced key: sign the change. */
  readonly keyChangeUnsigned: boolean;
  /**
   * Whether the signed list pins exactly this identity (and it counts on
   * this browser): `verified` (codes compared), `trusted` (on first use or
   * by Trust new keys, not verified), or null (a new person to this
   * account, or a key change).
   */
  readonly pinned: 'verified' | 'trusted' | null;
  readonly list: VerifiedDeviceList | null;
  /** What the contact reads out: 40 digits over identity and head. */
  readonly code: string | null;
  /** The same as a 32-byte QR payload. */
  readonly codeHash: Bytes | null;
  /** Their identity fingerprint, which survives device changes. */
  readonly fingerprint: string | null;
}

const now = (ctx: ContactsContext) => (ctx.now ?? Date.now)();

function requireActive(ctx: ContactsContext): void {
  ctx.keys.assertActive?.();
  if (ctx.keys.isCurrent && !ctx.keys.isCurrent()) {
    throw new ContactsError('stale', 'The account session ended.');
  }
}

function signedOf(record: E2eeContactsEntryRecord): SignedContactsEntry {
  return {
    entry: fromBase64Url(record.entry),
    signature: fromBase64Url(record.signature)
  };
}

/** An answer older than what this browser (another tab included) accepted. */
function staleAnswer(what: string): never {
  throw new ContactsError(
    'fork',
    `The server showed an older or different ${what} than this browser already accepted. Nothing was changed.`
  );
}

/**
 * The identity's ML-DSA-65 key for a contact's list past its PQ floor
 * (ADR-024 stage (b)), from the keys the server served beside it and
 * checked against the hash the floor entry certifies; undefined for a
 * classical list. The server serves keys, the list certifies them.
 */
async function contactMlDsaKey(
  chain: readonly SignedDeviceListEntry[],
  pqKeys: readonly E2eePqPublicKeyRecord[] | undefined
): Promise<Bytes | undefined> {
  const floor = chain.find(({ entry }) => entry[3] === 4);
  if (!floor) return undefined;
  const pq = await import('@openzcad/crypto/post-quantum');
  const keyHash = pq.decodePqDeviceListEntry(floor.entry).identityMlDsaKeyHash;
  const record = pqKeys?.find((key) => key.keyHash === toHex(keyHash));
  if (!record) {
    throw new ContactsError(
      'invalid',
      'The server did not serve the post-quantum identity key this device list certifies.'
    );
  }
  return pq.verifyPqPublicKeyRecord(fromBase64Url(record.record), {
    algorithm: 'ML-DSA-65',
    keyHash
  });
}

/** A contact's list: classical, or hybrid from its PQ floor on. */
async function verifyContactList(
  identityKey: Bytes,
  chain: readonly SignedDeviceListEntry[],
  identityMlDsaPublicKey: Bytes | undefined,
  pin?: DeviceListPin
): Promise<VerifiedDeviceList> {
  if (!identityMlDsaPublicKey) {
    return verifyDeviceList(
      identityKey,
      chain,
      inDeviceListRealm(pin ? { pin } : {})
    );
  }
  const { verifyPqDeviceList } = await import('@openzcad/crypto/post-quantum');
  return verifyPqDeviceList(
    identityKey,
    chain,
    inDeviceListRealm({ ...(pin ? { pin } : {}), identityMlDsaPublicKey })
  );
}

function refused(error: unknown, what: string): never {
  if (isE2eeError(error, 'chain-broken')) {
    throw new ContactsError(
      'fork',
      `The server showed an older or different ${what} than this browser already accepted. Nothing was changed.`
    );
  }
  if (isE2eeError(error)) {
    throw new ContactsError(
      'invalid',
      `The ${what} did not verify: ${error.message}`
    );
  }
  throw error;
}

/**
 * The account key a sealed record names by its `accountKeySequence`: the
 * current one, or an older one through the account-key history. Returns a
 * copy the caller zeroes.
 */
async function openListKey(
  ctx: ContactsContext,
  account: AccountView,
  keySequence: number
): Promise<Uint8Array> {
  try {
    return await openAccountKeyChain(ctx.keys, account, keySequence);
  } catch (error) {
    if (error instanceof EncryptionFlowError) {
      if (error.code === 'not-unlocked') {
        // Unlocked, but under another account key: a rotation meanwhile.
        if (unlockedAccount(ctx.keys.userId)) {
          throw new ContactsError(
            'stale',
            'Your encryption keys changed meanwhile. Reload and try again.'
          );
        }
        throw new ContactsError(
          'locked',
          'Unlock this device to read or change your contacts list: it is sealed under your account key.'
        );
      }
      throw new ContactsError(
        'invalid',
        `The contacts list did not open: ${error.message}`
      );
    }
    throw error;
  }
}

/** The contacts head an account's PQ floor names, as the verifiers take it. */
interface ContactsFloorView {
  readonly head: {
    readonly sequence: number;
    readonly innerEntryHash: Uint8Array;
  } | null;
}

/**
 * The floor rule for this account's contacts list (ADR-024, Per-account
 * switch and the PQ floor): null for an account this browser has not seen
 * switch, else the head its floor entry names. A marked account whose view
 * carries no floor is a stale or downgraded view, refused.
 */
function contactsFloorOfAccount(
  userId: string,
  account: AccountView
): ContactsFloorView | null {
  if (!isPqSwitchedAccount(userId, account.list)) return null;
  const list = account.list as Partial<VerifiedPqDeviceList>;
  if (!list.floor || !list.identityMlDsaKey) {
    throw new PqDowngradeError(
      'The contacts list was read with a device list that does not reach this account’s post-quantum floor.'
    );
  }
  const head = list.floor.contactsHead;
  return {
    head: head
      ? { sequence: head.sequence, innerEntryHash: head.entryHash }
      : null
  };
}

/**
 * Verifies a switched account's contacts list (plain or sealed) under both
 * identity halves: entries up to the floor's head may be version 1, every
 * later entry or record must be hybrid, and the list must contain the
 * floor's head (`verifyContactsListHybrid`,
 * `verifySealedContactsListHybrid`).
 */
async function verifyContactsUnderFloor(
  ctx: ContactsContext,
  account: AccountView,
  chain: readonly SignedContactsEntry[],
  floor: ContactsFloorView,
  pin:
    | { identityKeyHash: Uint8Array; sequence: number; entryHash: Uint8Array }
    | undefined
): Promise<VerifiedContactsList> {
  const pq = await import('@openzcad/crypto/post-quantum');
  const list = account.list as VerifiedPqDeviceList;
  const identity = {
    ecdsaPublicKey: list.identityKey,
    mlDsaPublicKey: list.identityMlDsaKey!
  };
  return isSealedContactsRecord(chain[0]!.entry)
    ? pq.verifySealedContactsListHybrid(identity, chain, {
        userId: ctx.keys.userId,
        openKey: (sequence) => openListKey(ctx, account, sequence),
        floor,
        ...(pin ? { pin } : {})
      })
    : pq.verifyContactsListHybrid(identity, chain, {
        floor,
        ...(pin ? { pin } : {})
      });
}

/**
 * Verifies the server's copy of this account's contacts list against the
 * account's identity and this browser's pin, then moves the pin forward.
 * With no pin (a browser enrolled with only a passkey or the recovery key)
 * the newest validly signed list is accepted, but unconfirmed.
 */
async function acceptList(
  ctx: ContactsContext,
  account: AccountView,
  response: E2eeContactsResponse
): Promise<{ list: VerifiedContactsList | null; confirmed: boolean }> {
  const userId = ctx.keys.userId;
  // A device whose approval has not finished pins no contacts head of the
  // server's choosing before the approver's arrives (#2618).
  if (awaitingApprovalGrant(account)) {
    throw new ContactsError(
      'locked',
      'Finish approving this device before reading your contacts list.'
    );
  }
  if (response.generation !== account.generation) {
    throw new ContactsError(
      'stale',
      'Your encryption keys changed meanwhile. Reload and try again.'
    );
  }
  const identityHash = toHex(account.list.identityKeyHash);
  const stored = await ctx.pins.readList(userId);
  const anchor =
    stored && stored.identityKeyHash === identityHash ? stored : null;
  // A list this browser trusted while it was still empty pins no entry.
  const pin =
    anchor && anchor.sequence !== EMPTY_CONTACTS_SEQUENCE
      ? {
          identityKeyHash: account.list.identityKeyHash,
          sequence: anchor.sequence,
          entryHash: fromHex(anchor.entryHash)
        }
      : undefined;
  const confirmed = anchor?.confirmed ?? false;
  let floor: ContactsFloorView | null;
  try {
    floor = contactsFloorOfAccount(userId, account);
  } catch (error) {
    refused(
      new E2eeError('chain-broken', (error as Error).message),
      'contacts list'
    );
  }
  if (response.entries.length === 0) {
    // An empty list under the pinned identity hides every entry, and so
    // does one under a floor that names a head.
    if (pin || anchor?.pendingApproval || floor?.head)
      refused(new E2eeError('chain-broken', 'empty'), 'contacts list');
    return { list: null, confirmed };
  }
  const chain = response.entries.map(signedOf);
  let list: VerifiedContactsList;
  try {
    list = floor
      ? await verifyContactsUnderFloor(ctx, account, chain, floor, pin)
      : isSealedContactsRecord(chain[0]!.entry)
        ? await verifySealedContactsList(account.list.identityKey, chain, {
            userId,
            openKey: (sequence) => openListKey(ctx, account, sequence),
            ...(pin ? { pin } : {})
          })
        : await verifyContactsList(
            account.list.identityKey,
            chain,
            pin ? { pin } : {}
          );
  } catch (error) {
    if (error instanceof ContactsError) throw error;
    if (error instanceof PqDowngradeError) {
      refused(new E2eeError('chain-broken', error.message), 'contacts list');
    }
    refused(error, 'contacts list');
  }
  if (list.userId !== userId) {
    throw new ContactsError('invalid', 'The contacts list names another user.');
  }
  // An approving device's head waits beside the pin. This list extends
  // the pin; once it reaches the head it must hold exactly that entry, or
  // the approver and this browser were shown different chains: refuse it
  // as a fork, keeping both. Only a matching head lends its confirmation.
  let confirmedNow = confirmed;
  const pendingHead = anchor?.pendingApproval;
  if (pendingHead && list.pin.sequence < pendingHead.sequence)
    staleAnswer('contacts list');
  if (pendingHead && pendingHead.sequence <= list.pin.sequence) {
    const entry = list.entries[pendingHead.sequence];
    if (!entry || toHex(entry.hash) !== pendingHead.entryHash) {
      refused(new E2eeError('chain-broken', 'approval head'), 'contacts list');
    }
    confirmedNow = confirmed || pendingHead.confirmed;
  }
  requireActive(ctx);
  // The store keeps a confirmed pin confirmed as it moves forward; what
  // the server shows on its own never confirms one.
  const advanced = await ctx.pins.advanceList(
    userId,
    {
      identityKeyHash: identityHash,
      sequence: list.pin.sequence,
      entryHash: toHex(list.pin.entryHash),
      confirmed: confirmedNow
    },
    {
      checkedAnchor: stored,
      ...(pendingHead && pendingHead.sequence <= list.pin.sequence
        ? { checkedApproval: pendingHead }
        : {})
    }
  );
  // Another tab pinned a newer list meanwhile: this one is stale.
  if (!advanced) staleAnswer('contacts list');
  return { list, confirmed: confirmedNow };
}

/** A retained book must still contain every head learned since it was loaded. */
async function requireCurrentBook(
  ctx: ContactsContext,
  book: ContactsBook
): Promise<ContactsListPinRecord | null> {
  if (book.userId !== ctx.keys.userId) staleAnswer('contacts list');
  const pin = await ctx.pins.readList(ctx.keys.userId);
  if (!pin) {
    requireActive(ctx);
    return null;
  }
  const list = book.list;
  if (list && toHex(list.pin.identityKeyHash) !== pin.identityKeyHash)
    staleAnswer('contacts list');
  for (const head of [pin, pin.pendingApproval]) {
    if (!head || head.sequence === EMPTY_CONTACTS_SEQUENCE) continue;
    const entry = list?.entries[head.sequence];
    if (!entry || toHex(entry.hash) !== head.entryHash)
      staleAnswer('contacts list');
  }
  requireActive(ctx);
  return pin;
}

/**
 * Whether a verified contacts record counts as verified on this browser:
 * always when its list pin is confirmed, otherwise only when the user
 * compared codes for that identity here.
 */
function trustedHere(
  confirmed: boolean,
  pin: ContactPin | null | undefined,
  identityKeyHash: string
): boolean {
  return confirmed || pin?.verifiedHere === identityKeyHash;
}

/**
 * Whether a trusted (first-use) record counts on this browser: as a
 * verification does, or once this browser signed a trust of that identity.
 */
function pinnedHere(
  confirmed: boolean,
  pin: ContactPin | null | undefined,
  identityKeyHash: string
): boolean {
  return (
    trustedHere(confirmed, pin, identityKeyHash) ||
    pin?.trustedHere === identityKeyHash
  );
}

/** The signed list pins an identity for this record: verified or trusted. */
const pinsIdentity = (status: string | undefined) =>
  status === 'verified' || status === 'trusted';

function standingOf(
  list: VerifiedContactsList | null,
  confirmed: boolean,
  pin: ContactPin | undefined,
  contactUserId: string
): ContactStanding {
  const record = list?.contacts.get(contactUserId);
  if (record?.status === 'verified' || record?.status === 'trusted') {
    const identity = toHex(record.identityKeyHash);
    if (pin?.keyChanged && pin.identityKeyHash !== identity) {
      return 'key-changed';
    }
    if (record.status === 'trusted') {
      return pinnedHere(confirmed, pin, identity) ? 'trusted' : 'seen';
    }
    return trustedHere(confirmed, pin, identity) ? 'verified' : 'seen';
  }
  if (record?.status === 'key-changed' || pin?.keyChanged) return 'key-changed';
  if (record?.status === 'untrusted') return 'untrusted';
  return pin ? 'seen' : 'not-checked';
}

/**
 * The account's contacts: its signed list (verified against the pin),
 * everyone it may look up, and the contacts this browser has seen.
 */
export async function loadContacts(
  ctx: ContactsContext,
  account: AccountView
): Promise<ContactsBook> {
  requireActive(ctx);
  const response = await ctx.api.contacts();
  requireActive(ctx);
  const { list, confirmed } = await acceptList(ctx, account, response);
  const seen = new Map(
    (await ctx.pins.listContacts(ctx.keys.userId)).map((pin) => [
      pin.contactUserId,
      pin
    ])
  );
  const emails = new Map(response.people.map((p) => [p.userId, p.email]));
  const ids = new Set<string>([
    ...response.people.map((p) => p.userId),
    ...(list?.contacts.keys() ?? []),
    ...seen.keys()
  ]);
  ids.delete(ctx.keys.userId);
  const book: ContactsBook = {
    userId: ctx.keys.userId,
    generation: response.generation,
    list,
    listConfirmed: confirmed,
    people: response.people,
    contacts: [...ids].sort().map((id) => ({
      userId: id,
      email: emails.get(id) ?? null,
      standing: standingOf(list, confirmed, seen.get(id), id)
    }))
  };
  await requireCurrentBook(ctx, book);
  return book;
}

/** What this account's contacts compare about it: its identity and head. */
export async function ownVerificationCode(
  account: AccountView
): Promise<{ hash: Bytes; code: string }> {
  return contactVerificationCode(
    account.list.identityKey,
    account.list.headHash
  );
}

const CONTACT_SCAN_PREFIX = 'OZC1:';

/** The QR text for a contact verification hash. */
export function contactScanText(hash: Uint8Array): string {
  return `${CONTACT_SCAN_PREFIX}${toHex(hash)}`;
}

/** The 32-byte hash in a scanned or pasted contact code, or null. */
export function parseContactScan(text: string): Bytes | null {
  const compact = text.trim();
  const body = compact.toUpperCase().startsWith(CONTACT_SCAN_PREFIX)
    ? compact.slice(CONTACT_SCAN_PREFIX.length)
    : compact;
  return /^[0-9a-fA-F]{64}$/.test(body) ? fromHex(body.toLowerCase()) : null;
}

/**
 * Fetches a contact's identity and device list and checks it against the
 * signed contacts list and this browser's seen pin. A list that rolls back
 * or forks behind either is refused (`fork`) and no pin moves; otherwise the
 * seen pin moves to the new head. A verified identity that was replaced
 * comes back `seen` with `keyChanged`, and that downgrade is kept locally.
 */
export async function inspectContact(
  ctx: ContactsContext,
  book: ContactsBook,
  contactUserId: string
): Promise<ContactView> {
  // The pin is written by compare-and-set against the one this inspection
  // read: another tab that moved it meanwhile (an alarm it recorded, say)
  // is read again, never overwritten.
  for (let attempt = 0; ; attempt++) {
    try {
      return await inspectContactOnce(ctx, book, contactUserId);
    } catch (error) {
      if (!(error instanceof PinMoved) || attempt >= 2) {
        if (error instanceof PinMoved) staleAnswer('device list');
        throw error;
      }
    }
  }
}

/** The contact pin moved since this inspection read it. */
class PinMoved extends Error {}

/** A contact's served list, verified (classical, or hybrid past its floor). */
async function verifiedContactList(
  identity: NonNullable<E2eeContactDeviceListResponse['identity']>,
  contactUserId: string
): Promise<{
  identityKey: Bytes;
  chain: SignedDeviceListEntry[];
  list: VerifiedDeviceList;
  mlDsaKey: Bytes | undefined;
}> {
  let identityKey: Bytes;
  let chain: SignedDeviceListEntry[];
  try {
    identityKey = fromBase64Url(identity.identityKey);
    chain = identity.entries.map((entry) => ({
      entry: fromBase64Url(entry.entry),
      signature: fromBase64Url(entry.signature)
    }));
  } catch (error) {
    throw new ContactsError(
      'invalid',
      `The contact's keys are malformed: ${String(error)}`
    );
  }
  let list: VerifiedDeviceList;
  let mlDsaKey: Bytes | undefined;
  try {
    mlDsaKey = await contactMlDsaKey(chain, identity.pqKeys);
    list = await verifyContactList(identityKey, chain, mlDsaKey);
  } catch (error) {
    refused(error, 'device list');
  }
  if (list.userId !== contactUserId) {
    throw new ContactsError('invalid', 'The device list names another user.');
  }
  return { identityKey, chain, list, mlDsaKey };
}

/**
 * What this browser accepted for an identity stays, whatever the pin moved
 * to since (another identity replaces a seen pin): an identity seen past
 * its post-quantum floor never comes back without that floor (ADR-024
 * stage (b)), and one another identity replaced never comes back behind
 * the head accepted for it (before a revocation, say). The current
 * identity's own head is checked against the pin by the caller.
 */
function requireSeenHistory(pin: ContactPin | null, list: VerifiedDeviceList) {
  const identityHash = toHex(list.identityKeyHash);
  const entryHash = (sequence: number) =>
    toHex(list.entries[sequence]?.hash ?? new Uint8Array());
  const seenFloor = pin?.pqFloors?.find(
    (floor) => floor.identityKeyHash === identityHash
  );
  if (
    seenFloor &&
    entryHash(seenFloor.floorSequence) !== seenFloor.floorEntryHash
  )
    staleAnswer('device list');
  const priorHead = pin?.priorHeads?.find(
    (head) => head.identityKeyHash === identityHash
  );
  if (priorHead && entryHash(priorHead.sequence) !== priorHead.entryHash)
    staleAnswer('device list');
}

/** The floor record a switched list gives its identity, if any. */
function pqFloorsOf(list: VerifiedDeviceList): ContactPqFloor[] {
  const floor = (list as { readonly floor?: { readonly sequence: number } })
    .floor;
  return floor
    ? [
        {
          identityKeyHash: toHex(list.identityKeyHash),
          floorSequence: floor.sequence,
          floorEntryHash: toHex(list.entries[floor.sequence]!.hash)
        }
      ]
    : [];
}

/**
 * A co-member's list for a read-only historical unlock (ADR-024 stage (b)).
 * It holds K₁ only, so it cannot open the account's sealed contacts list:
 * the list is checked as a seen contact's, against this browser's pin for
 * that identity and every floor it recorded. Like a seen contact's, the
 * head and floor it verified are then pinned in this browser (monotonic,
 * local, never the account's), so no later read accepts a rollback below
 * them. The verified standing a signed contacts entry gives is not
 * consulted, which a read-only view never shows. Null for someone with no
 * keys.
 */
export async function inspectContactReadOnly(
  ctx: ContactsContext,
  contactUserId: string
): Promise<VerifiedDeviceList | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await inspectContactReadOnlyOnce(ctx, contactUserId);
    } catch (error) {
      if (!(error instanceof PinMoved) || attempt >= 2) {
        if (error instanceof PinMoved) staleAnswer('device list');
        throw error;
      }
    }
  }
}

async function inspectContactReadOnlyOnce(
  ctx: ContactsContext,
  contactUserId: string
): Promise<VerifiedDeviceList | null> {
  requireActive(ctx);
  const userId = ctx.keys.userId;
  const response = await ctx.api.deviceList(contactUserId);
  requireActive(ctx);
  if (response.userId !== contactUserId) {
    throw new ContactsError('invalid', 'The server answered for another user.');
  }
  if (!response.identity) return null;
  const { identityKey, chain, list, mlDsaKey } = await verifiedContactList(
    response.identity,
    contactUserId
  );
  const pin = await ctx.pins.readContact(userId, contactUserId);
  requireActive(ctx);
  requireSeenHistory(pin, list);
  const identityHash = toHex(list.identityKeyHash);
  // A read-only view cannot surface or accept a key change, so it never
  // replaces the identity this browser pinned: the read is refused, and
  // the pinned identity's head (a revocation, say) stays.
  if (pin && pin.identityKeyHash !== identityHash) {
    throw new ContactsError(
      'not-verifiable',
      'This person’s keys changed since this browser last saw them. Unlock encryption fully to review the change.'
    );
  }
  if (pin) {
    try {
      await verifyContactList(identityKey, chain, mlDsaKey, {
        identityKeyHash: list.identityKeyHash,
        sequence: pin.sequence,
        entryHash: fromHex(pin.entryHash)
      });
    } catch (error) {
      refused(error, 'device list');
    }
  }
  requireActive(ctx);
  const advanced = await ctx.pins.advanceContact(
    userId,
    {
      contactUserId,
      identityKeyHash: identityHash,
      sequence: list.pin.sequence,
      entryHash: toHex(list.headHash),
      keyChanged: Boolean(pin?.keyChanged),
      seenAt: now(ctx),
      pqFloors: pqFloorsOf(list)
    },
    { expected: pin }
  );
  if (!advanced) throw new PinMoved();
  requireActive(ctx);
  // The chain does not carry its identity generation; the lookup does, as
  // for `inspectContact` (MLS reset verification reads it).
  return { ...list, generation: response.identity.generation };
}

async function inspectContactOnce(
  ctx: ContactsContext,
  book: ContactsBook,
  contactUserId: string
): Promise<ContactView> {
  requireActive(ctx);
  const userId = ctx.keys.userId;
  const email =
    book.people.find((p) => p.userId === contactUserId)?.email ?? null;
  const response = await ctx.api.deviceList(contactUserId);
  requireActive(ctx);
  const record = book.list?.contacts.get(contactUserId);
  const pin = await ctx.pins.readContact(userId, contactUserId);
  if (response.userId !== contactUserId) {
    throw new ContactsError('invalid', 'The server answered for another user.');
  }
  if (!response.identity) {
    return {
      userId: contactUserId,
      email,
      status: 'no-keys',
      keyChanged: record?.status === 'key-changed' || Boolean(pin?.keyChanged),
      keyChangeUnsigned: false,
      pinned: null,
      list: null,
      code: null,
      codeHash: null,
      fingerprint: null
    };
  }
  const { identityKey, chain, list, mlDsaKey } = await verifiedContactList(
    response.identity,
    contactUserId
  );
  const identityHash = toHex(list.identityKeyHash);
  const verifiedSame =
    record?.status === 'verified' &&
    toHex(record.identityKeyHash) === identityHash;
  // The signed list pins this very identity: verified, or trusted on first
  // use (ADR-024 amendment 2026-11-25).
  const pinnedSame =
    pinsIdentity(record?.status) &&
    toHex(record.identityKeyHash) === identityHash;
  // A different identity was already seen for this contact: the pinned
  // one coming back is a rollback, not a reason to trust it again. Only a
  // signed key change, a new verification or a signed trust moves on.
  if (pinnedSame && pin?.keyChanged && pin.identityKeyHash !== identityHash) {
    staleAnswer('device list');
  }
  requireSeenHistory(pin, list);
  const pqFloors = pqFloorsOf(list);
  // Fork consistency: the list must extend the signed verification or
  // trust and whatever newer head this browser accepted for the identity.
  const pins: DeviceListPin[] = [];
  if (pinnedSame) pins.push(contactDeviceListPin(record));
  if (pin && pin.identityKeyHash === identityHash) {
    pins.push({
      identityKeyHash: list.identityKeyHash,
      sequence: pin.sequence,
      entryHash: fromHex(pin.entryHash)
    });
  }
  for (const each of pins) {
    try {
      await verifyContactList(identityKey, chain, mlDsaKey, each);
    } catch (error) {
      refused(error, 'device list');
    }
  }
  const replacedVerified = record?.status === 'verified' && !verifiedSame;
  const replacedPinned = pinsIdentity(record?.status) && !pinnedSame;
  const keyChanged =
    !pinnedSame &&
    (replacedPinned ||
      record?.status === 'key-changed' ||
      Boolean(pin?.keyChanged) ||
      (pin !== null && pin.identityKeyHash !== identityHash));
  const checkedList = await requireCurrentBook(ctx, book);
  requireActive(ctx);
  const advanced = await ctx.pins.advanceContact(
    userId,
    {
      contactUserId,
      identityKeyHash: identityHash,
      sequence: list.pin.sequence,
      entryHash: toHex(list.headHash),
      keyChanged,
      seenAt: now(ctx),
      pqFloors
    },
    // A replaced identity is surfaced as `keyChanged` before it is pinned.
    { replaceIdentity: true, checkedList, expected: pin }
  );
  if (!advanced) throw new PinMoved();
  const { hash, code } = await contactVerificationCode(
    identityKey,
    list.headHash
  );
  // An unconfirmed list's verification counts only once compared here,
  // and its first-use trust only once signed or compared here.
  const trusted =
    verifiedSame && trustedHere(book.listConfirmed, pin, identityHash);
  // A verification this browser confirmed only by signing (an unconfirmed
  // list pin) pins the identity for sharing without showing it verified.
  const pinned: ContactView['pinned'] = trusted
    ? 'verified'
    : pinnedSame && pinnedHere(book.listConfirmed, pin, identityHash)
      ? 'trusted'
      : null;
  const fingerprint = (await identityFingerprint(identityKey)).code;
  await requireCurrentBook(ctx, book);
  return {
    userId: contactUserId,
    email,
    status: trusted ? 'verified' : 'seen',
    keyChanged,
    keyChangeUnsigned: replacedVerified,
    pinned,
    // The chain does not carry its identity generation; the lookup does,
    // unsigned, so the server could relabel it. Checks that read it
    // (`verifyMlsAuthorityReset`) still need the identity key's signature
    // naming that generation, so a relabel cannot forge a reset, but the
    // generation itself is only as good as the server's answer.
    // Follow-up: authenticate the key-to-generation binding.
    list: { ...list, generation: response.identity.generation },
    code,
    codeHash: hash,
    fingerprint
  };
}

/**
 * The encryption key a project key may be wrapped to for this contact:
 * only a verified contact's, from the device list checked against the
 * verified pin. Null for anyone seen, changed or without keys.
 */
export function verifiedEncryptionKey(view: ContactView): Uint8Array | null {
  return view.status === 'verified' && !view.keyChanged && view.list
    ? view.list.head.encryptionKey
    : null;
}

/**
 * Signs `changes` into the contacts list one entry at a time, each sealed
 * under the current account key and checked against the list the server
 * returns: it must extend the pin this browser held and hold the exact
 * entry just signed. A plaintext list from before sealing is resealed
 * first, in the same identity unlock. Returns the updated book.
 */
async function signEntries(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  changes: readonly Omit<ContactsChange, 'issuedAt'>[],
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  // After the floor contacts entries are hybrid signed (ADR-024).
  if (isPqSwitchedAccount(ctx.keys.userId, account.list)) {
    return signEntriesHybrid(ctx, account, book, changes, authorization);
  }
  refuseClassicalAfterFloor(ctx.keys.userId, 'a contacts change', account.list);
  if (
    book.generation !== account.generation ||
    book.userId !== ctx.keys.userId
  ) {
    throw new ContactsError('stale', 'Reload your contacts and try again.');
  }
  const userId = ctx.keys.userId;
  // Every record is sealed under the current key, so a device removed
  // before this write cannot read it. Opened before the identity prompt,
  // so a locked device is told before the passkey or recovery key is asked.
  const keySequence = accountKeySequence(account.list);
  const accountKey = await openListKey(ctx, account, keySequence);
  try {
    await withIdentityKey(
      ctx.keys,
      account,
      authorization,
      async (identity) => {
        let list = book.list;
        if (list && !list.sealed) {
          list = await reseal(ctx, account, list, identity, {
            accountKey,
            keySequence
          });
        }
        for (const change of changes) {
          const entry = nextContactsEntry(list, userId, {
            issuedAt: now(ctx),
            ...change
          });
          const [signed] = await sealContactsEntries(identity, accountKey, {
            userId,
            accountKeySequence: keySequence,
            previous: list?.sealed ?? null,
            entries: [entry]
          });
          requireActive(ctx);
          const response = await ctx.api.appendContacts({
            generation: account.generation,
            entry: toBase64Url(signed!.entry),
            signature: toBase64Url(signed!.signature)
          });
          requireActive(ctx);
          const accepted = (await acceptList(ctx, account, response)).list;
          const written = accepted?.entries[entry.sequence];
          if (
            !accepted?.sealed ||
            !written ||
            toHex(written.hash) !==
              toHex(await contactsEntryHash(encodeContactsEntry(entry)))
          ) {
            throw new ContactsError(
              'invalid',
              'The server answered without the contacts entry just signed.'
            );
          }
          list = accepted;
        }
      }
    );
  } finally {
    accountKey.fill(0);
  }
  return loadContacts(ctx, account);
}

/**
 * `signEntries` for a switched account: each entry sealed under the
 * current account key and hybrid signed by both identity halves
 * (`sealContactsEntriesHybrid`), opened through a migrated credential, and
 * checked under the floor rule as it comes back. A plaintext list cannot
 * reach here: the floor names a sealed list's inner head.
 */
async function signEntriesHybrid(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  changes: readonly Omit<ContactsChange, 'issuedAt'>[],
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  // One key operation from its first statement, before any await (the
  // import included): a lock meanwhile, even one an unlock follows, stops
  // the change before the list key is copied, the identity is asked for or
  // anything is signed. `withHybridIdentityKey` chains this guard, and the
  // seal and the send check it.
  const keyOperation = operationContext(ctx.keys);
  const pq = await import('@openzcad/crypto/post-quantum');
  if (
    book.generation !== account.generation ||
    book.userId !== ctx.keys.userId
  ) {
    throw new ContactsError('stale', 'Reload your contacts and try again.');
  }
  if (book.list && !book.list.sealed) {
    throw new ContactsError(
      'invalid',
      'Your contacts list is not sealed. Reload and try again.'
    );
  }
  const userId = ctx.keys.userId;
  const keySequence = accountKeySequence(account.list);
  const accountKey = await openListKey(
    { ...ctx, keys: keyOperation },
    account,
    keySequence
  );
  try {
    await withHybridIdentityKey(
      keyOperation,
      account,
      authorization,
      async (identity, operation) => {
        let list = book.list;
        for (const change of changes) {
          const entry = nextContactsEntry(list, userId, {
            issuedAt: now(ctx),
            ...change
          });
          // Right before the seal: a lock meanwhile seals nothing. The
          // seal checks the same guard after its encryption and inside the
          // signature, between both halves, so a lock during either await
          // starts no signature.
          const guard = () => operation.assertActive?.();
          guard();
          const [signed] = await pq.sealContactsEntriesHybrid(
            identity,
            accountKey,
            {
              userId,
              accountKeySequence: keySequence,
              previous: list?.sealed ?? null,
              entries: [entry],
              assertActive: guard
            }
          );
          requireActive(ctx);
          // The operation's lock guard too, at the send: a lock while the
          // entry was sealed starts no write.
          const response = await writeRequest(operation, () =>
            ctx.api.appendContacts({
              generation: account.generation,
              entry: toBase64Url(signed!.entry),
              signature: toBase64Url(signed!.signature)
            })
          );
          requireActive(ctx);
          const accepted = (await acceptList(ctx, account, response)).list;
          const written = accepted?.entries[entry.sequence];
          if (
            !accepted?.sealed ||
            !written ||
            toHex(written.hash) !==
              toHex(await contactsEntryHash(encodeContactsEntry(entry)))
          ) {
            throw new ContactsError(
              'invalid',
              'The server answered without the contacts entry just signed.'
            );
          }
          list = accepted;
        }
      }
    );
  } finally {
    accountKey.fill(0);
  }
  return loadContacts(ctx, account);
}

/**
 * Replaces a plaintext list with the same entries sealed (ADR-024
 * amendment 2026-11-14). The entries, and so every pin and approval head,
 * stay exactly as they were; what comes back must still be this browser's
 * pinned list, now sealed, or nothing is trusted from it.
 */
async function reseal(
  ctx: ContactsContext,
  account: AccountView,
  list: VerifiedContactsList,
  identity: CryptoKey,
  key: { readonly accountKey: Uint8Array; readonly keySequence: number }
): Promise<VerifiedContactsList> {
  const records = await sealContactsEntries(identity, key.accountKey, {
    userId: ctx.keys.userId,
    accountKeySequence: key.keySequence,
    previous: null,
    entries: list.entries.map(({ entry }) => entry)
  });
  requireActive(ctx);
  const response = await ctx.api.resealContacts({
    generation: account.generation,
    replaces: toHex(list.headHash),
    entries: records.map((record) => ({
      entry: toBase64Url(record.entry),
      signature: toBase64Url(record.signature)
    }))
  });
  requireActive(ctx);
  const accepted = (await acceptList(ctx, account, response)).list;
  if (
    !accepted?.sealed ||
    accepted.pin.sequence !== list.pin.sequence ||
    toHex(accepted.headHash) !== toHex(list.headHash)
  ) {
    throw new ContactsError(
      'invalid',
      'The server answered without the contacts list just sealed.'
    );
  }
  return accepted;
}

/**
 * Seals a plaintext contacts list from before sealing, without changing
 * it: the same entries, under the account key, so the server no longer
 * reads who this account verified. Asks for a passkey or the recovery key.
 */
export async function sealContactsList(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  if (!book.list || book.list.sealed) return loadContacts(ctx, account);
  return signEntries(ctx, account, book, [], authorization);
}

/**
 * Records a verification after the user compared the contact's code (digit
 * groups or QR) outside OpenZCAD. Under a verified identity this moves the
 * pinned head forward; a replaced identity first gets its key change
 * signed. Asks for a passkey or the recovery key.
 */
export async function verifyContact(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  view: ContactView,
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  if (!view.list || view.userId === ctx.keys.userId) {
    throw new ContactsError(
      'not-verifiable',
      'This contact has no keys to verify.'
    );
  }
  const record = book.list?.contacts.get(view.userId);
  const identityKeyHash = view.list.identityKeyHash;
  const head = {
    sequence: view.list.pin.sequence,
    entryHash: view.list.headHash
  };
  const changes: Omit<ContactsChange, 'issuedAt'>[] = [];
  if (record?.status === 'verified') {
    if (toHex(record.identityKeyHash) === toHex(identityKeyHash)) {
      if (head.sequence > record.deviceListHead.sequence) {
        changes.push({
          action: 'advance',
          contactUserId: view.userId,
          identityKeyHash,
          deviceListHead: head
        });
      }
    } else {
      changes.push(
        {
          action: 'key-changed',
          contactUserId: view.userId,
          identityKeyHash: record.identityKeyHash
        },
        {
          action: 'verify',
          contactUserId: view.userId,
          identityKeyHash,
          deviceListHead: head
        }
      );
    }
  } else {
    changes.push({
      action: 'verify',
      contactUserId: view.userId,
      identityKeyHash,
      deviceListHead: head
    });
  }
  if (changes.length > 0) {
    await signEntries(ctx, account, book, changes, authorization);
  }
  // The comparison covered this identity and head: clear the downgrade,
  // and remember it was made here, where it counts even while this
  // browser's list pin is unconfirmed.
  const recorded = await ctx.pins.advanceContact(
    ctx.keys.userId,
    {
      contactUserId: view.userId,
      identityKeyHash: toHex(identityKeyHash),
      sequence: head.sequence,
      entryHash: toHex(head.entryHash),
      keyChanged: false,
      seenAt: now(ctx),
      verifiedHere: toHex(identityKeyHash)
    },
    { replaceIdentity: true, clearAlarm: true }
  );
  if (!recorded) staleAnswer('device list');
  // Read again after the pin: the comparison made here counts now.
  return loadContacts(ctx, account);
}

/**
 * Signs that this account trusts `view`'s identity, with its device-list
 * head, on first use, without comparing codes (ADR-024 amendment
 * 2026-11-25): a `trust` entry in the contacts list, which pins it on every
 * device of the account. It is also "Trust new keys" for someone whose
 * identity changed: a verified identity's key change is signed first. Asks
 * for a passkey or the recovery key (one touch). The contact stays
 * unverified.
 */
export async function trustContact(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  view: ContactView,
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  if (!view.list || view.userId === ctx.keys.userId) {
    throw new ContactsError('not-verifiable', 'This contact has no keys.');
  }
  const record = book.list?.contacts.get(view.userId);
  const identityKeyHash = view.list.identityKeyHash;
  const identity = toHex(identityKeyHash);
  const head = {
    sequence: view.list.pin.sequence,
    entryHash: view.list.headHash
  };
  if (
    record?.status === 'verified' &&
    toHex(record.identityKeyHash) === identity
  ) {
    // The signed list already verifies this identity, but this browser's
    // list pin is unconfirmed, so it did not count here. The user's own
    // authorization (it opens the identity key) is this device's
    // confirmation: the pin records it for this identity and head, and the
    // list needs no new entry (PR 2057 review).
    // What this confirmation reviewed, captured before the prompt: a key
    // change another tab records meanwhile is never overwritten.
    const reviewed = await ctx.pins.readContact(ctx.keys.userId, view.userId);
    if (
      !reviewed ||
      reviewed.identityKeyHash !== identity ||
      reviewed.keyChanged
    ) {
      staleAnswer('device list');
    }
    const checkedList = await requireCurrentBook(ctx, book);
    await withIdentityKey(ctx.keys, account, authorization, async () => {});
    const confirmed = await ctx.pins.advanceContact(
      ctx.keys.userId,
      {
        contactUserId: view.userId,
        identityKeyHash: identity,
        sequence: head.sequence,
        entryHash: toHex(head.entryHash),
        keyChanged: false,
        seenAt: now(ctx),
        trustedHere: identity
      },
      { clearAlarm: true, expected: reviewed, checkedList }
    );
    if (!confirmed) staleAnswer('device list');
    return loadContacts(ctx, account);
  }
  const changes: Omit<ContactsChange, 'issuedAt'>[] = [];
  if (record?.status === 'verified') {
    changes.push({
      action: 'key-changed',
      contactUserId: view.userId,
      identityKeyHash: record.identityKeyHash
    });
  }
  changes.push({
    action: 'trust',
    contactUserId: view.userId,
    identityKeyHash,
    deviceListHead: head
  });
  await signEntries(ctx, account, book, changes, authorization);
  // Signed here: it counts here even while this browser's list pin is
  // unconfirmed, and the downgrade it answers is cleared.
  const recorded = await ctx.pins.advanceContact(
    ctx.keys.userId,
    {
      contactUserId: view.userId,
      identityKeyHash: identity,
      sequence: head.sequence,
      entryHash: toHex(head.entryHash),
      keyChanged: false,
      seenAt: now(ctx),
      trustedHere: identity
    },
    { replaceIdentity: true, clearAlarm: true }
  );
  if (!recorded) staleAnswer('device list');
  return loadContacts(ctx, account);
}

/** Signs that a verified contact's key was replaced; they become unverified. */
export async function recordKeyChange(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  contactUserId: string,
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  return withdraw(
    ctx,
    account,
    book,
    contactUserId,
    'key-changed',
    authorization
  );
}

/** Withdraws a verification; the contact is unverified until verified again. */
export async function untrustContact(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  contactUserId: string,
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  return withdraw(ctx, account, book, contactUserId, 'untrust', authorization);
}

async function withdraw(
  ctx: ContactsContext,
  account: AccountView,
  book: ContactsBook,
  contactUserId: string,
  action: 'key-changed' | 'untrust',
  authorization: UnlockAuthorization
): Promise<ContactsBook> {
  const record = book.list?.contacts.get(contactUserId);
  if (record?.status !== 'verified') {
    throw new ContactsError('not-verifiable', 'This contact is not verified.');
  }
  return signEntries(
    ctx,
    account,
    book,
    [{ action, contactUserId, identityKeyHash: record.identityKeyHash }],
    authorization
  );
}
