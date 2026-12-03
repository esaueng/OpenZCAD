/**
 * This browser's pins for contacts (ADR-024, Version integrity): per
 * account, the newest entry of the account's own identity-signed contacts
 * list it accepted (so an older or forked list is refused), and per contact
 * the newest identity and device-list head it has been shown. A seen pin is
 * only that: it is displayed with a warning and never used to wrap a key.
 * A verified pin comes from the signed contacts list; the seen pin of a
 * verified contact moves its accepted head forward between signatures.
 *
 * The list pin also records where this browser's trust in the list starts
 * (ADR-024, verified pins). It is confirmed when it descends from a trusted
 * start: this browser set up the identity (the list was empty), or another
 * of the user's devices handed it its newest contacts head inside the
 * authenticated approval exchange. A browser enrolled with only a passkey
 * or the recovery key starts from whatever list the server shows, so its
 * pin is unconfirmed, and it treats every verified pin as seen until
 * another device confirms the head or the user compares codes again here
 * (`verifiedHere`).
 *
 * Kept in their own small IndexedDB database, `openzcad-e2ee-contacts`, as
 * the version pins and the MLS session store keep theirs: upgrading
 * `openzcad-e2ee` (device keys and device-list pins) would block on every
 * tab still holding it at version 1.
 */

import { realmStorageName } from '../deploymentRealm';

const HASH = /^[0-9a-f]{64}$/;
const MAX_U32 = 0xffffffff;

/** `ContactsListPinRecord.sequence` of a list this browser saw empty. */
export const EMPTY_CONTACTS_SEQUENCE = -1;
/** `ContactsListPinRecord.entryHash` of a list this browser saw empty. */
export const EMPTY_CONTACTS_HASH = '0'.repeat(64);

/** The newest own contacts entry this browser accepted. */
export interface ContactsListPinRecord {
  /** Lowercase hex identity key hash of the list's owner. */
  readonly identityKeyHash: string;
  /** `EMPTY_CONTACTS_SEQUENCE` while the list was empty when trusted. */
  readonly sequence: number;
  /** Lowercase hex `contactsEntryHash`; `EMPTY_CONTACTS_HASH` when empty. */
  readonly entryHash: string;
  /**
   * The pin descends from a trusted start (setup, or an approving device's
   * grant) rather than only from the server's word. Records written before
   * this existed read as confirmed.
   */
  readonly confirmed: boolean;
  /**
   * The newest approval head this browser received for an existing pin,
   * not yet checked against it. A grant never replaces a pin: the next
   * list this browser accepts must extend the pin and, once it reaches
   * this sequence, hold exactly this entry there. Only then does the
   * grant's `confirmed` count, and the pin still moves only with that list.
   */
  readonly pendingApproval?: ApprovalHeadRecord;
}

/** An approving device's signed contacts head, waiting to be checked. */
export interface ApprovalHeadRecord {
  readonly sequence: number;
  /** Lowercase hex `contactsEntryHash`. */
  readonly entryHash: string;
  /** The approver's own pin was confirmed. */
  readonly confirmed: boolean;
}

export interface ListPinAdvanceOptions {
  readonly fromApproval?: boolean;
  /** The main pin against which the caller checked ancestry; null if absent. */
  readonly checkedAnchor?: Omit<
    ContactsListPinRecord,
    'pendingApproval'
  > | null;
  /** The exact pending head verified against the accepted list. */
  readonly checkedApproval?: ApprovalHeadRecord;
}

/** What this browser has been shown of one contact's keys. */
export interface ContactPin {
  readonly contactUserId: string;
  /** Lowercase hex `publicKeyHash` of the identity key last accepted. */
  readonly identityKeyHash: string;
  /** The newest device-list entry accepted under that identity. */
  readonly sequence: number;
  /** Its lowercase hex `deviceListEntryHash`. */
  readonly entryHash: string;
  /**
   * A verified identity was replaced by this one. Kept until a key change
   * is signed into the contacts list and the contact is verified again.
   */
  readonly keyChanged: boolean;
  /** Unix milliseconds this identity was first seen. */
  readonly seenAt: number;
  /**
   * The identity key hash the user verified on this browser by comparing
   * codes, or null. On a browser whose list pin is unconfirmed, only this
   * makes a verified contact count as verified.
   */
  readonly verifiedHere?: string | null;
  /**
   * The identity key hash this browser signed a trust-on-first-use entry
   * for in the contacts list (ADR-024 amendment 2026-11-25), or null. On a
   * browser whose list pin is unconfirmed, only this (or `verifiedHere`)
   * makes a trusted record count. It never makes a contact verified, and
   * is dropped when the identity changes.
   */
  readonly trustedHere?: string | null;
  /**
   * ADR-024 stage (b): the post-quantum floor of each of this contact's
   * identities this browser verified a list past. Kept apart from the
   * head above and never dropped, not even when another identity replaces
   * the pin, so a later list for that identity without its floor is a
   * downgrade.
   */
  readonly pqFloors?: readonly ContactPqFloor[];
  /**
   * The newest head this browser accepted for each identity another one
   * replaced in this pin. Kept like `pqFloors`, so the identity coming
   * back with an older list (one from before a revocation, say) is a
   * rollback. The current identity's head is `sequence`/`entryHash`.
   */
  readonly priorHeads?: readonly ContactPriorHead[];
}

/** A replaced identity's head, as this browser last accepted it. */
export interface ContactPriorHead {
  /** Lowercase hex identity key hash. */
  readonly identityKeyHash: string;
  readonly sequence: number;
  /** Lowercase hex `deviceListEntryHash` of that head. */
  readonly entryHash: string;
}

/** A contact identity's floor entry, as this browser verified it. */
export interface ContactPqFloor {
  /** Lowercase hex identity key hash. */
  readonly identityKeyHash: string;
  readonly floorSequence: number;
  /** Lowercase hex `deviceListEntryHash` of the floor entry. */
  readonly floorEntryHash: string;
}

/** Floors kept per contact: identities seen past a floor are few. */
const MAX_CONTACT_PQ_FLOORS = 16;

function readPqFloors(value: unknown): ContactPqFloor[] {
  if (!Array.isArray(value)) return [];
  const floors: ContactPqFloor[] = [];
  for (const item of value as unknown[]) {
    const floor = item as Partial<ContactPqFloor> | null;
    if (
      typeof floor === 'object' &&
      floor !== null &&
      typeof floor.identityKeyHash === 'string' &&
      HASH.test(floor.identityKeyHash) &&
      isSequence(floor.floorSequence) &&
      typeof floor.floorEntryHash === 'string' &&
      HASH.test(floor.floorEntryHash)
    )
      floors.push({
        identityKeyHash: floor.identityKeyHash,
        floorSequence: floor.floorSequence,
        floorEntryHash: floor.floorEntryHash
      });
  }
  return floors;
}

/**
 * Both pins' floors, or null when they name two floors for one identity
 * (a fork): a floor recorded once is never replaced. Past the cap the
 * oldest floor of another identity is evicted, never refused: refusing
 * would lock the contact out of this browser after enough identities (a
 * hostile server, or a contact who resets often). An evicted identity
 * loses its downgrade protection here, as before stage (b).
 */
function mergedPqFloors(
  current: readonly ContactPqFloor[] | undefined,
  next: readonly ContactPqFloor[] | undefined
): ContactPqFloor[] | null {
  const merged = [...(current ?? [])];
  for (const floor of next ?? []) {
    const known = merged.find(
      (each) => each.identityKeyHash === floor.identityKeyHash
    );
    if (!known) merged.push(floor);
    else if (
      known.floorSequence !== floor.floorSequence ||
      known.floorEntryHash !== floor.floorEntryHash
    )
      return null;
  }
  const adding = new Set((next ?? []).map((floor) => floor.identityKeyHash));
  while (merged.length > MAX_CONTACT_PQ_FLOORS) {
    const oldest = merged.findIndex(
      (floor) => !adding.has(floor.identityKeyHash)
    );
    merged.splice(oldest < 0 ? 0 : oldest, 1);
  }
  return merged;
}

/** `{ pqFloors }` when there are any: a classical contact's pin is unchanged. */
const withPqFloors = (
  floors: readonly ContactPqFloor[]
): { pqFloors?: readonly ContactPqFloor[] } =>
  floors.length > 0 ? { pqFloors: floors } : {};

/** Replaced identities kept per contact, as for floors. */
const MAX_CONTACT_PRIOR_HEADS = 16;

function readPriorHeads(value: unknown): ContactPriorHead[] {
  if (!Array.isArray(value)) return [];
  const heads: ContactPriorHead[] = [];
  for (const item of value as unknown[]) {
    const head = item as Partial<ContactPriorHead> | null;
    if (
      typeof head === 'object' &&
      head !== null &&
      typeof head.identityKeyHash === 'string' &&
      HASH.test(head.identityKeyHash) &&
      isSequence(head.sequence) &&
      typeof head.entryHash === 'string' &&
      HASH.test(head.entryHash)
    )
      heads.push({
        identityKeyHash: head.identityKeyHash,
        sequence: head.sequence,
        entryHash: head.entryHash
      });
  }
  return heads;
}

/**
 * The prior heads once `current` is replaced by `next`'s identity, or null
 * to refuse: `next` must follow any head kept for its identity, which it
 * then carries itself, and the replaced identity's head joins the rest.
 * Past the cap the oldest kept head is evicted, never refused (that would
 * lock the contact out of this browser after enough identities); an
 * evicted identity loses its rollback protection here, as on main.
 */
function replacedPriorHeads(
  current: ContactPin,
  next: { identityKeyHash: string; sequence: number; entryHash: string }
): ContactPriorHead[] | null {
  const kept = current.priorHeads ?? [];
  const returning = kept.find(
    (head) => head.identityKeyHash === next.identityKeyHash
  );
  if (returning && !follows(returning, next)) return null;
  const heads = [
    ...kept.filter(
      (head) =>
        head.identityKeyHash !== next.identityKeyHash &&
        head.identityKeyHash !== current.identityKeyHash
    ),
    {
      identityKeyHash: current.identityKeyHash,
      sequence: current.sequence,
      entryHash: current.entryHash
    }
  ];
  // The newest, just added, is last; the identity returned to is gone.
  return heads.slice(-MAX_CONTACT_PRIOR_HEADS);
}

/** `{ priorHeads }` when there are any: an unreplaced pin is unchanged. */
const withPriorHeads = (
  heads: readonly ContactPriorHead[] | undefined
): { priorHeads?: readonly ContactPriorHead[] } =>
  heads && heads.length > 0 ? { priorHeads: heads } : {};

const samePriorHeads = (
  a: readonly ContactPriorHead[] | undefined,
  b: readonly ContactPriorHead[] | undefined
) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

const samePqFloors = (
  a: readonly ContactPqFloor[] | undefined,
  b: readonly ContactPqFloor[] | undefined
) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

export interface ContactPinStore {
  readList(userId: string): Promise<ContactsListPinRecord | null>;
  /**
   * Moves the list pin forward: never to a lower sequence, nor to the same
   * sequence with another hash, under the same identity. Another identity
   * replaces it (the caller already accepted the account's new identity).
   * False, writing nothing, when the stored pin is newer. A confirmed pin
   * stays confirmed as it moves forward; `confirmed: true` on a move is the
   * caller's claim that it checked the list against `pendingApproval`.
   * With `fromApproval` (a head an approving device signed) a browser with
   * no pin under this identity adopts the head; otherwise the pin never
   * moves: the head is recorded as `pendingApproval` (or, when it equals
   * the pin, its confirmation applies at once). An empty head cannot
   * confirm a nonempty pin, and a
   * head at the pin's sequence with another hash is refused.
   */
  advanceList(
    userId: string,
    next: ContactsListPinRecord,
    options?: ListPinAdvanceOptions
  ): Promise<boolean>;
  readContact(
    userId: string,
    contactUserId: string
  ): Promise<ContactPin | null>;
  listContacts(userId: string): Promise<ContactPin[]>;
  /**
   * The same rule per contact. Another identity replaces the pin only with
   * `replaceIdentity`, which the caller sets after warning about it.
   */
  advanceContact(
    userId: string,
    next: ContactPin,
    options?: {
      readonly replaceIdentity?: boolean;
      /**
       * Compare-and-set: write only while the stored pin is still exactly
       * this one (null: none stored), as the caller read it, in the same
       * transaction. A tab that read an older pin cannot overwrite what
       * another tab recorded since.
       */
      readonly expected?: ContactPin | null;
      /**
       * The caller is an explicit Trust or Verify: it may clear `keyChanged`.
       * Any other write keeps an alarm already stored.
       */
      readonly clearAlarm?: boolean;
      /** Fence the write to the own-list authority checked by the caller. */
      readonly checkedList?: ContactsListPinRecord | null;
    }
  ): Promise<boolean>;
}

const isSequence = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= MAX_U32;

/**
 * A list pin as stored, or as a caller proposes it. A stored record from
 * before `confirmed` existed reads as confirmed (`legacyConfirmed`); a
 * proposed one is confirmed only when it says so.
 */
function readListPin(
  value: unknown,
  legacyConfirmed = true
): ContactsListPinRecord | null {
  const pin = value as Partial<ContactsListPinRecord> | null;
  if (
    typeof pin !== 'object' ||
    pin === null ||
    typeof pin.identityKeyHash !== 'string' ||
    !HASH.test(pin.identityKeyHash) ||
    typeof pin.entryHash !== 'string' ||
    !HASH.test(pin.entryHash)
  ) {
    return null;
  }
  const empty =
    pin.sequence === EMPTY_CONTACTS_SEQUENCE &&
    pin.entryHash === EMPTY_CONTACTS_HASH;
  if (!empty && !isSequence(pin.sequence)) return null;
  const at = pin.pendingApproval;
  const pendingApproval =
    typeof at === 'object' &&
    at !== null &&
    isSequence(at.sequence) &&
    at.sequence !== pin.sequence &&
    typeof at.entryHash === 'string' &&
    HASH.test(at.entryHash) &&
    typeof at.confirmed === 'boolean'
      ? {
          sequence: at.sequence,
          entryHash: at.entryHash,
          confirmed: at.confirmed
        }
      : null;
  const confirmed =
    pin.confirmed === undefined ? legacyConfirmed : pin.confirmed === true;
  return withPending(
    {
      identityKeyHash: pin.identityKeyHash,
      sequence: pin.sequence,
      entryHash: pin.entryHash,
      confirmed
    },
    confirmed,
    pendingApproval
  );
}

function readContactPin(value: unknown): ContactPin | null {
  const pin = value as Partial<ContactPin> | null;
  return typeof pin === 'object' &&
    pin !== null &&
    typeof pin.contactUserId === 'string' &&
    pin.contactUserId.length > 0 &&
    typeof pin.identityKeyHash === 'string' &&
    HASH.test(pin.identityKeyHash) &&
    typeof pin.entryHash === 'string' &&
    HASH.test(pin.entryHash) &&
    isSequence(pin.sequence) &&
    Number.isSafeInteger(pin.seenAt)
    ? {
        contactUserId: pin.contactUserId,
        identityKeyHash: pin.identityKeyHash,
        sequence: pin.sequence,
        entryHash: pin.entryHash,
        keyChanged: pin.keyChanged === true,
        seenAt: pin.seenAt!,
        verifiedHere:
          typeof pin.verifiedHere === 'string' && HASH.test(pin.verifiedHere)
            ? pin.verifiedHere
            : null,
        trustedHere:
          typeof pin.trustedHere === 'string' && HASH.test(pin.trustedHere)
            ? pin.trustedHere
            : null,
        ...withPqFloors(readPqFloors(pin.pqFloors)),
        ...withPriorHeads(readPriorHeads(pin.priorHeads))
      }
    : null;
}

/** Whether `next` may follow `current` under one identity. */
function follows(
  current: { sequence: number; entryHash: string },
  next: { sequence: number; entryHash: string }
): boolean {
  return (
    next.sequence > current.sequence ||
    (next.sequence === current.sequence && next.entryHash === current.entryHash)
  );
}

/** The list pin to store, or null to refuse. */
export function advancedListPin(
  current: ContactsListPinRecord | null,
  next: ContactsListPinRecord,
  options: ListPinAdvanceOptions = {}
): ContactsListPinRecord | null {
  const valid = readListPin(next, false);
  if (!valid) return null;
  // A sequence comparison cannot prove descent from a pin installed by a
  // concurrent tab. Compare the main anchor before replacing an identity or
  // inheriting confirmation; pending approvals have their own check below.
  if (options.checkedAnchor !== undefined) {
    const checked = options.checkedAnchor;
    if (
      checked === null
        ? current !== null
        : current === null ||
          current.identityKeyHash !== checked.identityKeyHash ||
          current.sequence !== checked.sequence ||
          current.entryHash !== checked.entryHash ||
          current.confirmed !== checked.confirmed
    )
      return null;
  }
  // Nothing to protect under this identity: a fresh browser pins the head.
  if (!current || current.identityKeyHash !== valid.identityKeyHash) {
    return withPending(
      valid,
      valid.confirmed &&
        !(options.fromApproval && valid.sequence === EMPTY_CONTACTS_SEQUENCE),
      null
    );
  }
  if (options.fromApproval) {
    // An empty approver supplies no authenticated entry in this browser's
    // nonempty chain. It cannot promote that chain's trust.
    if (valid.sequence === EMPTY_CONTACTS_SEQUENCE) {
      if (current.sequence !== EMPTY_CONTACTS_SEQUENCE) return null;
      // Device approval without a contacts entry transfers no trust to a
      // future server-selected chain. Local setup alone trusts an empty root.
      return withPending(
        current,
        current.confirmed,
        current.pendingApproval ?? null
      );
    }
    // A grant never discards this browser's pin, whichever side is newer:
    // a server can show an unconfirmed approver a longer fork, or a stale
    // one an older head. It confirms at once only what needs no list: the
    // nonempty pin itself.
    if (
      valid.sequence === current.sequence &&
      valid.entryHash === current.entryHash
    ) {
      const confirmed = current.confirmed || valid.confirmed;
      return withPending(current, confirmed, current.pendingApproval ?? null);
    }
    if (valid.sequence === current.sequence) return null;
    const pending = current.pendingApproval;
    if (
      pending &&
      (pending.sequence !== valid.sequence ||
        pending.entryHash !== valid.entryHash)
    )
      return null;
    return withPending(current, current.confirmed, {
      sequence: valid.sequence,
      entryHash: valid.entryHash,
      confirmed: valid.confirmed || pending?.confirmed === true
    });
  }
  if (!follows(current, valid)) return null;
  const pendingHead = current.pendingApproval ?? null;
  if (pendingHead && valid.sequence < pendingHead.sequence) return null;
  // Another tab may have changed the pending head after the caller read it.
  // Consume only the exact head the caller checked, inside this transaction.
  const resolved =
    pendingHead !== null && valid.sequence >= pendingHead.sequence;
  if (
    resolved &&
    (options.checkedApproval?.sequence !== pendingHead.sequence ||
      options.checkedApproval.entryHash !== pendingHead.entryHash ||
      options.checkedApproval.confirmed !== pendingHead.confirmed)
  )
    return null;
  const confirmed = current.confirmed || valid.confirmed;
  return withPending(valid, confirmed, resolved ? null : pendingHead);
}

/** `record` as `confirmed`, with `pending` only while it may still confirm. */
function withPending(
  record: ContactsListPinRecord,
  confirmed: boolean,
  pending: ApprovalHeadRecord | null
): ContactsListPinRecord {
  const base = {
    identityKeyHash: record.identityKeyHash,
    sequence: record.sequence,
    entryHash: record.entryHash,
    confirmed
  };
  return pending && pending.sequence !== record.sequence
    ? { ...base, pendingApproval: pending }
    : base;
}

/** The contact pin to store, or null to refuse. */
export function advancedContactPin(
  current: ContactPin | null,
  next: ContactPin,
  replaceIdentity = false,
  options: {
    readonly expected?: ContactPin | null;
    readonly clearAlarm?: boolean;
  } = {}
): ContactPin | null {
  const read = readContactPin(next);
  if (!read) return null;
  if (
    options.expected !== undefined &&
    !sameContactPin(current, options.expected)
  ) {
    return null;
  }
  // An alarm stays until an explicit Trust or Verify clears it.
  const alarmed =
    current?.keyChanged && !options.clearAlarm
      ? { ...read, keyChanged: true }
      : read;
  // Every floor seen for any of this contact's identities stays.
  const pqFloors = mergedPqFloors(current?.pqFloors, read.pqFloors);
  if (!pqFloors) return null;
  // Prior heads are the store's record of replaced identities, never the
  // caller's.
  const { pqFloors: _read, priorHeads: _heads, ...rest } = alarmed;
  const valid: ContactPin = { ...rest, ...withPqFloors(pqFloors) };
  if (!current) return valid;
  if (current.identityKeyHash !== valid.identityKeyHash) {
    if (!replaceIdentity) return null;
    const priorHeads = replacedPriorHeads(current, valid);
    return priorHeads ? { ...valid, ...withPriorHeads(priorHeads) } : null;
  }
  if (!follows(current, valid)) return null;
  // The first sighting of an identity stays its first sighting, and a
  // comparison made here, or keys trusted here, stay until the identity
  // changes.
  return {
    ...valid,
    ...withPriorHeads(current.priorHeads),
    seenAt: Math.min(current.seenAt, valid.seenAt),
    verifiedHere: valid.verifiedHere ?? current.verifiedHere ?? null,
    trustedHere: valid.trustedHere ?? current.trustedHere ?? null
  };
}

/** Whether two stored contact pins are the same record. */
export function sameContactPin(
  a: ContactPin | null | undefined,
  b: ContactPin | null | undefined
): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.contactUserId === b.contactUserId &&
    a.identityKeyHash === b.identityKeyHash &&
    a.sequence === b.sequence &&
    a.entryHash === b.entryHash &&
    a.keyChanged === b.keyChanged &&
    (a.verifiedHere ?? null) === (b.verifiedHere ?? null) &&
    (a.trustedHere ?? null) === (b.trustedHere ?? null) &&
    samePqFloors(a.pqFloors, b.pqFloors) &&
    samePriorHeads(a.priorHeads, b.priorHeads)
  );
}

function sameListPin(
  a: ContactsListPinRecord | null,
  b: ContactsListPinRecord | null
): boolean {
  if (!a || !b) return a === b;
  return (
    a.identityKeyHash === b.identityKeyHash &&
    a.sequence === b.sequence &&
    a.entryHash === b.entryHash &&
    a.confirmed === b.confirmed &&
    a.pendingApproval?.sequence === b.pendingApproval?.sequence &&
    a.pendingApproval?.entryHash === b.pendingApproval?.entryHash &&
    a.pendingApproval?.confirmed === b.pendingApproval?.confirmed
  );
}

export function memoryContactPins(): ContactPinStore {
  const lists = new Map<string, ContactsListPinRecord>();
  const contacts = new Map<string, ContactPin>();
  const id = (userId: string, contactUserId: string) =>
    JSON.stringify([userId, contactUserId]);
  return {
    readList: async (userId) => lists.get(userId) ?? null,
    advanceList: async (userId, next, options) => {
      const stored = advancedListPin(lists.get(userId) ?? null, next, options);
      if (stored) lists.set(userId, stored);
      return stored !== null;
    },
    readContact: async (userId, contactUserId) =>
      contacts.get(id(userId, contactUserId)) ?? null,
    listContacts: async (userId) =>
      [...contacts.entries()]
        .filter(([key]) => (JSON.parse(key) as string[])[0] === userId)
        .map(([, pin]) => pin)
        .sort((a, b) => (a.contactUserId < b.contactUserId ? -1 : 1)),
    advanceContact: async (userId, next, options = {}) => {
      if (
        options.checkedList !== undefined &&
        !sameListPin(lists.get(userId) ?? null, options.checkedList)
      )
        return false;
      const key = id(userId, next.contactUserId);
      const stored = advancedContactPin(
        contacts.get(key) ?? null,
        next,
        options.replaceIdentity,
        options
      );
      if (stored) contacts.set(key, stored);
      return stored !== null;
    }
  };
}

export const CONTACT_PIN_DATABASE = realmStorageName('openzcad-e2ee-contacts');
const LISTS = 'lists';
const CONTACTS = 'contacts';

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CONTACT_PIN_DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LISTS)) db.createObjectStore(LISTS);
      if (!db.objectStoreNames.contains(CONTACTS)) {
        db.createObjectStore(CONTACTS);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading must not be blocked by this one.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error('IndexedDB did not open'));
    };
  });
  return opening;
}

/** Read and maybe write one record in one transaction, so tabs cannot race. */
async function transact<T>(
  store: string,
  key: IDBValidKey,
  read: (value: unknown) => T | null,
  change: ((current: T | null) => T | null) | null,
  fence?: { userId: string; expected: ContactsListPinRecord | null }
): Promise<{ current: T | null; changed: boolean }> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      fence ? [store, LISTS] : store,
      change ? 'readwrite' : 'readonly'
    );
    const objects = tx.objectStore(store);
    let result = { current: null as T | null, changed: false };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () =>
      reject(tx.error ?? new Error('IndexedDB contact pin transaction failed'));
    const request = objects.get(key);
    request.onsuccess = () => {
      const current = read(request.result);
      const apply = () => {
        const next = change ? change(current) : null;
        if (next) objects.put(next, key);
        result = { current: next ?? current, changed: next !== null };
      };
      if (!fence) apply();
      else {
        const anchor = tx.objectStore(LISTS).get(fence.userId);
        anchor.onsuccess = () => {
          if (sameListPin(readListPin(anchor.result), fence.expected)) apply();
        };
      }
    };
  });
}

export function indexedDbContactPins(): ContactPinStore {
  return {
    readList: async (userId) =>
      (await transact(LISTS, userId, (value) => readListPin(value), null))
        .current,
    advanceList: async (userId, next, options) =>
      (
        await transact(
          LISTS,
          userId,
          (value) => readListPin(value),
          (current) => advancedListPin(current, next, options)
        )
      ).changed,
    readContact: async (userId, contactUserId) =>
      (await transact(CONTACTS, [userId, contactUserId], readContactPin, null))
        .current,
    listContacts: async (userId) => {
      const db = await openDatabase();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(CONTACTS, 'readonly');
        const request = tx.objectStore(CONTACTS).getAll(
          // Arrays sort after every string, so this spans every
          // contact id of `userId`.
          IDBKeyRange.bound([userId, ''], [userId, []])
        );
        request.onsuccess = () =>
          resolve(
            (request.result as unknown[])
              .map(readContactPin)
              .filter((pin): pin is ContactPin => pin !== null)
          );
        request.onerror = () =>
          reject(
            request.error ?? new Error('IndexedDB contact pin read failed')
          );
      });
    },
    advanceContact: async (userId, next, options = {}) =>
      (
        await transact(
          CONTACTS,
          [userId, next.contactUserId],
          readContactPin,
          (current) =>
            advancedContactPin(current, next, options.replaceIdentity, options),
          options.checkedList === undefined
            ? undefined
            : { userId, expected: options.checkedList }
        )
      ).changed
  };
}

let shared: ContactPinStore | null = null;

/** This browser's contact pins: IndexedDB, or memory where it is unavailable. */
export function contactPins(): ContactPinStore {
  shared ??=
    typeof indexedDB === 'undefined'
      ? memoryContactPins()
      : indexedDbContactPins();
  return shared;
}
