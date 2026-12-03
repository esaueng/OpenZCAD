import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ContactPin,
  ContactPinStore,
  ContactsListPinRecord
} from './contactPins';

const H = (digit: string) => digit.repeat(64);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

async function stores(): Promise<[string, ContactPinStore][]> {
  const pins = await import('./contactPins');
  return [
    ['memory', pins.memoryContactPins()],
    ['IndexedDB', pins.indexedDbContactPins()]
  ];
}

const seen = (overrides: Partial<ContactPin> = {}): ContactPin => ({
  contactUserId: 'bob',
  identityKeyHash: H('a'),
  sequence: 2,
  entryHash: H('1'),
  keyChanged: false,
  seenAt: 100,
  verifiedHere: null,
  trustedHere: null,
  ...overrides
});

describe('contact pins', () => {
  it('does not confirm a nonempty pin from an empty approval', async () => {
    const { EMPTY_CONTACTS_SEQUENCE, EMPTY_CONTACTS_HASH } =
      await import('./contactPins');
    for (const [name, pins] of await stores()) {
      for (const sequence of [0, 3])
        for (const confirmed of [false, true]) {
          const user = `empty-${sequence}-${confirmed}`;
          const current = {
            identityKeyHash: H('a'),
            sequence,
            entryHash: H('3'),
            confirmed: false
          };
          await pins.advanceList(user, current);
          await pins.advanceList(
            user,
            { ...current, sequence: 5, entryHash: H('5'), confirmed: true },
            { fromApproval: true }
          );
          const before = await pins.readList(user);
          const empty = {
            ...current,
            sequence: EMPTY_CONTACTS_SEQUENCE,
            entryHash: EMPTY_CONTACTS_HASH,
            confirmed
          };
          expect(
            await pins.advanceList(user, empty, { fromApproval: true }),
            name
          ).toBe(false);
          expect(await pins.readList(user), name).toEqual(before);
        }
      const empty = {
        identityKeyHash: H('a'),
        sequence: EMPTY_CONTACTS_SEQUENCE,
        entryHash: EMPTY_CONTACTS_HASH,
        confirmed: true
      };
      expect(
        await pins.advanceList('fresh-empty', empty, { fromApproval: true }),
        name
      ).toBe(true);
      await pins.advanceList('matching-empty', { ...empty, confirmed: false });
      expect(
        await pins.advanceList('matching-empty', empty, { fromApproval: true }),
        name
      ).toBe(true);
      expect((await pins.readList('matching-empty'))?.confirmed, name).toBe(
        false
      );
      expect((await pins.readList('fresh-empty'))?.confirmed, name).toBe(false);
    }
  });

  it('fences contact identity replacements to the checked own-list snapshot', async () => {
    for (const [name, pins] of await stores()) {
      const anchor = {
        identityKeyHash: H('a'),
        sequence: 1,
        entryHash: H('1'),
        confirmed: true
      };
      const replacement = seen({
        identityKeyHash: H('c'),
        sequence: 0,
        entryHash: H('c'),
        keyChanged: true
      });
      const changes: ContactsListPinRecord[] = [
        { ...anchor, sequence: 2, entryHash: H('2') },
        {
          ...anchor,
          pendingApproval: { sequence: 2, entryHash: H('2'), confirmed: true }
        },
        { ...anchor, confirmed: false },
        { ...anchor, identityKeyHash: H('b') }
      ];
      for (const [index, changed] of changes.entries()) {
        const userId = `fence-${index}`;
        await pins.advanceList(userId, changed);
        if (changed.pendingApproval)
          await pins.advanceList(
            userId,
            { ...changed, ...changed.pendingApproval },
            { fromApproval: true }
          );
        await pins.advanceContact(userId, seen());
        expect(
          await pins.advanceContact(userId, replacement, {
            replaceIdentity: true,
            checkedList: anchor
          }),
          name
        ).toBe(false);
        expect(await pins.readContact(userId, 'bob'), name).toEqual(seen());
        expect(
          await pins.advanceContact(userId, replacement, {
            replaceIdentity: true,
            checkedList: changed
          }),
          name
        ).toBe(true);
      }
      await pins.advanceList('created', anchor);
      expect(
        await pins.advanceContact('created', seen(), { checkedList: null }),
        name
      ).toBe(false);
      expect(await pins.readContact('created', 'bob'), name).toBeNull();
      expect(
        await pins.advanceContact('absent', seen(), { checkedList: null }),
        name
      ).toBe(true);
    }
  });

  it('retains pending ancestry against prefixes, empty lists and incompatible later approvals', async () => {
    for (const [name, pins] of await stores()) {
      const pin = {
        identityKeyHash: H('a'),
        sequence: -1,
        entryHash: H('0'),
        confirmed: true
      };
      const head = { sequence: 2, entryHash: H('2'), confirmed: true };
      await pins.advanceList('me', pin);
      await pins.advanceList('me', { ...pin, ...head }, { fromApproval: true });
      const before = await pins.readList('me');
      for (const sequence of [-1, 0, 1]) {
        expect(
          await pins.advanceList(
            'me',
            { ...pin, sequence },
            {
              checkedAnchor: pin,
              checkedApproval: head
            }
          ),
          name
        ).toBe(false);
        expect(await pins.readList('me'), name).toEqual(before);
      }
      for (const other of [
        { sequence: 1, entryHash: H('1'), confirmed: false },
        { sequence: 2, entryHash: H('f'), confirmed: true },
        { sequence: 3, entryHash: H('3'), confirmed: true }
      ]) {
        expect(
          await pins.advanceList(
            'me',
            { ...pin, ...other },
            { fromApproval: true }
          ),
          name
        ).toBe(false);
        expect(await pins.readList('me'), name).toEqual(before);
      }
      expect(
        await pins.advanceList(
          'me',
          { ...pin, ...head, confirmed: false },
          { fromApproval: true }
        ),
        name
      ).toBe(true);
      expect(await pins.readList('me'), name).toEqual(before);
      expect(
        await pins.advanceList(
          'me',
          { ...pin, ...head },
          { checkedAnchor: pin, checkedApproval: head }
        ),
        name
      ).toBe(true);
      expect(await pins.readList('me'), name).toEqual({ ...pin, ...head });
    }
  });

  it('requires the checked main anchor before inheriting confirmation or replacing an identity', async () => {
    for (const [name, pins] of await stores()) {
      const anchor = {
        identityKeyHash: H('a'),
        sequence: 1,
        entryHash: H('1'),
        confirmed: false
      };
      const next = { ...anchor, sequence: 3, entryHash: H('3') };
      const changed = [
        { ...anchor, sequence: 2, entryHash: H('b'), confirmed: true },
        { ...anchor, identityKeyHash: H('b') },
        { ...anchor, sequence: 2 },
        { ...anchor, entryHash: H('b') },
        { ...anchor, confirmed: true }
      ];
      for (const [index, current] of changed.entries()) {
        const userId = `changed-${index}`;
        await pins.advanceList(userId, current);
        expect(
          await pins.advanceList(userId, next, { checkedAnchor: anchor }),
          name
        ).toBe(false);
        expect(await pins.readList(userId), name).toEqual(current);
      }
      await pins.advanceList('created', anchor);
      expect(
        await pins.advanceList('created', next, { checkedAnchor: null }),
        name
      ).toBe(false);
      expect(await pins.readList('created'), name).toEqual(anchor);
      expect(
        await pins.advanceList('absent', next, { checkedAnchor: anchor }),
        name
      ).toBe(false);
      expect(await pins.readList('absent'), name).toBeNull();
      expect(
        await pins.advanceList('fresh', anchor, { checkedAnchor: null }),
        name
      ).toBe(true);
      expect(
        await pins.advanceList('fresh', next, { checkedAnchor: anchor }),
        name
      ).toBe(true);
      expect(await pins.readList('fresh'), name).toEqual(next);
    }
  });

  it('refuses to consume an approval head the caller did not check', async () => {
    for (const [name, pins] of await stores()) {
      const pin = {
        identityKeyHash: H('a'),
        sequence: 1,
        entryHash: H('1'),
        confirmed: false
      };
      const approval = { sequence: 2, entryHash: H('2'), confirmed: true };
      await pins.advanceList('me', pin);
      await pins.advanceList(
        'me',
        { ...pin, ...approval },
        { fromApproval: true }
      );
      const before = await pins.readList('me');
      for (const sequence of [2, 3]) {
        expect(
          await pins.advanceList('me', { ...pin, sequence, entryHash: H('3') }),
          name
        ).toBe(false);
        expect(await pins.readList('me'), name).toEqual(before);
      }
    }
  });

  it('compares all checked approval fields before resolving and keeps future heads', async () => {
    for (const [name, pins] of await stores()) {
      const pin = {
        identityKeyHash: H('a'),
        sequence: 1,
        entryHash: H('1'),
        confirmed: false
      };
      const approval = { sequence: 2, entryHash: H('2'), confirmed: true };
      await pins.advanceList('me', pin);
      await pins.advanceList(
        'me',
        { ...pin, ...approval },
        { fromApproval: true }
      );
      const before = await pins.readList('me');
      const next = { ...pin, sequence: 3, entryHash: H('3'), confirmed: true };
      for (const checkedApproval of [
        { ...approval, sequence: 0 },
        { ...approval, entryHash: H('f') },
        { ...approval, confirmed: false }
      ]) {
        expect(
          await pins.advanceList('me', next, { checkedApproval }),
          name
        ).toBe(false);
        expect(await pins.readList('me'), name).toEqual(before);
      }
      expect(
        await pins.advanceList('me', next, { checkedApproval: approval }),
        name
      ).toBe(true);
      expect(await pins.readList('me'), name).toEqual(next);
      const future = { sequence: 5, entryHash: H('5'), confirmed: false };
      await pins.advanceList(
        'me',
        { ...next, ...future },
        { fromApproval: true }
      );
      expect(
        await pins.advanceList('me', {
          ...next,
          sequence: 4,
          entryHash: H('4')
        }),
        name
      ).toBe(false);
      expect((await pins.readList('me'))?.pendingApproval, name).toEqual(
        future
      );
    }
  });

  it('move the own list pin forward only, and restart for a new identity', async () => {
    for (const [name, pins] of await stores()) {
      const pin = {
        identityKeyHash: H('a'),
        sequence: 3,
        entryHash: H('3'),
        confirmed: false
      };
      expect(await pins.readList('me'), name).toBeNull();
      expect(await pins.advanceList('me', pin), name).toBe(true);
      // Older, or the same height with another entry: a rollback or fork.
      expect(await pins.advanceList('me', { ...pin, sequence: 2 }), name).toBe(
        false
      );
      expect(
        await pins.advanceList('me', { ...pin, entryHash: H('4') }),
        name
      ).toBe(false);
      expect(await pins.advanceList('me', pin), name).toBe(true);
      expect(
        await pins.advanceList('me', {
          ...pin,
          sequence: 4,
          entryHash: H('4')
        }),
        name
      ).toBe(true);
      // A replaced identity starts a fresh list.
      const fresh = {
        identityKeyHash: H('b'),
        sequence: 0,
        entryHash: H('0'),
        confirmed: false
      };
      expect(await pins.advanceList('me', fresh), name).toBe(true);
      expect(await pins.readList('me'), name).toEqual(fresh);
      expect(await pins.readList('someone-else'), name).toBeNull();
      expect(
        await pins.advanceList('me', { ...fresh, entryHash: 'not hex' }),
        name
      ).toBe(false);
    }
  });

  it('keep a contact pin from moving back, and replace an identity only when asked', async () => {
    for (const [name, pins] of await stores()) {
      expect(await pins.advanceContact('me', seen()), name).toBe(true);
      expect(await pins.advanceContact('me', seen({ sequence: 1 })), name).toBe(
        false
      );
      expect(
        await pins.advanceContact('me', seen({ entryHash: H('2') })),
        name
      ).toBe(false);
      expect(
        await pins.advanceContact(
          'me',
          seen({ sequence: 3, entryHash: H('3'), seenAt: 500 })
        ),
        name
      ).toBe(true);
      // The first sighting of an identity is kept.
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        sequence: 3,
        seenAt: 100
      });
      const changed = seen({
        identityKeyHash: H('c'),
        sequence: 0,
        entryHash: H('0'),
        keyChanged: true,
        seenAt: 900
      });
      expect(await pins.advanceContact('me', changed), name).toBe(false);
      expect(
        await pins.advanceContact('me', changed, { replaceIdentity: true }),
        name
      ).toBe(true);
      // The replaced identity's head stays on record.
      expect(await pins.readContact('me', 'bob'), name).toEqual({
        ...changed,
        priorHeads: [
          { identityKeyHash: H('a'), sequence: 3, entryHash: H('3') }
        ]
      });
      await pins.advanceContact('me', seen({ contactUserId: 'carol' }));
      await pins.advanceContact('other', seen({ contactUserId: 'dave' }));
      expect(
        (await pins.listContacts('me')).map((pin) => pin.contactUserId),
        name
      ).toEqual(['bob', 'carol']);
    }
  });

  it('keep a confirmed list pin confirmed, and let only an approval confirm one', async () => {
    for (const [name, pins] of await stores()) {
      const {
        EMPTY_CONTACTS_HASH: emptyHash,
        EMPTY_CONTACTS_SEQUENCE: emptySequence
      } = await import('./contactPins');
      // Setup: the list was empty when this browser created the identity.
      const empty = {
        identityKeyHash: H('a'),
        sequence: emptySequence,
        entryHash: emptyHash,
        confirmed: true
      };
      expect(await pins.advanceList('me', empty), name).toBe(true);
      expect(await pins.readList('me'), name).toEqual(empty);
      // What the server shows moves it forward and never unconfirms it.
      const shown = {
        identityKeyHash: H('a'),
        sequence: 0,
        entryHash: H('0'),
        confirmed: false
      };
      expect(await pins.advanceList('me', shown), name).toBe(true);
      expect(await pins.readList('me'), name).toEqual({
        ...shown,
        confirmed: true
      });
      // An empty list is not a valid move back.
      expect(await pins.advanceList('me', empty), name).toBe(false);

      // A passkey enrolment starts from the server's list, unconfirmed.
      const passkey = { ...shown, sequence: 5, entryHash: H('5') };
      expect(await pins.advanceList('pk', passkey), name).toBe(true);
      expect((await pins.readList('pk'))?.confirmed, name).toBe(false);
      // Claiming confirmation on the server's word does nothing special.
      const claimed = { ...passkey, sequence: 3, entryHash: H('3') };
      expect(
        await pins.advanceList('pk', { ...claimed, confirmed: true }),
        name
      ).toBe(false);
      // An approval head never moves the pin, older or newer: it waits
      // beside it until an accepted list shows it on the same chain.
      const approve = (head: object) =>
        pins.advanceList('pk', { ...passkey, ...head }, { fromApproval: true });
      expect(
        await approve({ sequence: 3, entryHash: H('3'), confirmed: true }),
        name
      ).toBe(true);
      expect(await pins.readList('pk'), name).toEqual({
        ...passkey,
        confirmed: false,
        pendingApproval: { sequence: 3, entryHash: H('3'), confirmed: true }
      });
      // A second approval cannot discard an unchecked ancestry obligation.
      expect(
        await approve({ sequence: 9, entryHash: H('9'), confirmed: true }),
        name
      ).toBe(false);
      expect(
        await pins.advanceList(
          'pk',
          { ...passkey, confirmed: true },
          {
            checkedApproval: { sequence: 3, entryHash: H('3'), confirmed: true }
          }
        ),
        name
      ).toBe(true);
      expect(
        await approve({ sequence: 9, entryHash: H('9'), confirmed: true }),
        name
      ).toBe(true);
      expect(await pins.readList('pk'), name).toEqual({
        ...passkey,
        confirmed: true,
        pendingApproval: { sequence: 9, entryHash: H('9'), confirmed: true }
      });
      // A list must reach the authenticated head before it is usable.
      const later = { ...passkey, sequence: 6, entryHash: H('6') };
      expect(await pins.advanceList('pk', later), name).toBe(false);
      expect((await pins.readList('pk'))?.pendingApproval?.sequence, name).toBe(
        9
      );
      const reached = { ...passkey, sequence: 9, entryHash: H('9') };
      expect(
        await pins.advanceList(
          'pk',
          { ...reached, confirmed: true },
          {
            checkedApproval: { sequence: 9, entryHash: H('9'), confirmed: true }
          }
        ),
        name
      ).toBe(true);
      expect(await pins.readList('pk'), name).toEqual({
        ...reached,
        confirmed: true
      });
      // The pin's own height with another hash is a fork: refused.
      expect(
        await approve({ ...reached, entryHash: H('7'), confirmed: true }),
        name
      ).toBe(false);
      // A confirmed pin is never replaced by a newer unconfirmed head: it
      // stays confirmed at its own head, the head only pending.
      expect(
        await approve({ sequence: 12, entryHash: H('c'), confirmed: false }),
        name
      ).toBe(true);
      expect(await pins.readList('pk'), name).toEqual({
        ...reached,
        confirmed: true,
        pendingApproval: { sequence: 12, entryHash: H('c'), confirmed: false }
      });
      // An approval equal to the pin, or one that saw the list only empty,
      // confirms in place.
      await pins.advanceList('pk2', passkey);
      expect(
        await pins.advanceList(
          'pk2',
          { ...passkey, confirmed: true },
          { fromApproval: true }
        ),
        name
      ).toBe(true);
      expect((await pins.readList('pk2'))?.confirmed, name).toBe(true);
      await pins.advanceList('pk3', passkey);
      expect(
        await pins.advanceList(
          'pk3',
          { ...empty, confirmed: true },
          { fromApproval: true }
        ),
        name
      ).toBe(false);
      expect(await pins.readList('pk3'), name).toEqual({
        ...passkey,
        confirmed: false
      });
      // A browser with no pin adopts the head; an unconfirmed approver's
      // head stays unconfirmed.
      expect(
        await pins.advanceList(
          'other',
          { ...passkey, confirmed: false },
          { fromApproval: true }
        ),
        name
      ).toBe(true);
      expect(await pins.readList('other'), name).toEqual({
        ...passkey,
        confirmed: false
      });
      // A malformed empty marker is refused.
      expect(
        await pins.advanceList('me', { ...empty, entryHash: H('1') }),
        name
      ).toBe(false);
    }
  });

  it('read a list pin stored before confirmation existed as confirmed', async () => {
    const legacy = { identityKeyHash: H('a'), sequence: 2, entryHash: H('2') };
    const { indexedDbContactPins, CONTACT_PIN_DATABASE } =
      await import('./contactPins');
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(CONTACT_PIN_DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('lists');
        request.result.createObjectStore('contacts');
      };
      request.onsuccess = () => {
        const tx = request.result.transaction('lists', 'readwrite');
        tx.objectStore('lists').put(legacy, 'me');
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error ?? new Error('put failed'));
      };
      request.onerror = () => reject(request.error ?? new Error('open failed'));
    });
    const pins = indexedDbContactPins();
    expect(await pins.readList('me')).toEqual({ ...legacy, confirmed: true });
  });

  it('keep a comparison made here until the contact’s identity changes', async () => {
    for (const [name, pins] of await stores()) {
      await pins.advanceContact('me', seen({ verifiedHere: H('a') }));
      // Inspecting again (no comparison) keeps it.
      await pins.advanceContact(
        'me',
        seen({ sequence: 3, entryHash: H('3'), verifiedHere: null })
      );
      expect((await pins.readContact('me', 'bob'))?.verifiedHere, name).toBe(
        H('a')
      );
      await pins.advanceContact(
        'me',
        seen({ identityKeyHash: H('c'), keyChanged: true }),
        { replaceIdentity: true }
      );
      expect(
        (await pins.readContact('me', 'bob'))?.verifiedHere,
        name
      ).toBeNull();
    }
  });

  it('write by compare-and-set and keep an alarm until an explicit Trust or Verify (PR 2057 review)', async () => {
    for (const [name, pins] of await stores()) {
      await pins.advanceContact('me', seen());
      const read = await pins.readContact('me', 'bob');
      // Another tab records an alarm for a replacement identity.
      expect(
        await pins.advanceContact(
          'me',
          seen({ identityKeyHash: H('c'), keyChanged: true }),
          { replaceIdentity: true, expected: read }
        ),
        name
      ).toBe(true);
      // A stale tab that read the old pin cannot overwrite it.
      expect(
        await pins.advanceContact(
          'me',
          seen({ sequence: 3, entryHash: H('3') }),
          { replaceIdentity: true, expected: read }
        ),
        name
      ).toBe(false);
      const alarmed = await pins.readContact('me', 'bob');
      expect(alarmed, name).toMatchObject({
        identityKeyHash: H('c'),
        keyChanged: true
      });
      // A later lookup of the same identity keeps the alarm.
      await pins.advanceContact(
        'me',
        seen({ identityKeyHash: H('c'), sequence: 3, entryHash: H('3') }),
        { replaceIdentity: true, expected: alarmed }
      );
      expect((await pins.readContact('me', 'bob'))?.keyChanged, name).toBe(
        true
      );
      // Only an explicit Trust or Verify clears it.
      await pins.advanceContact(
        'me',
        seen({ identityKeyHash: H('c'), sequence: 3, entryHash: H('3') }),
        { replaceIdentity: true, clearAlarm: true }
      );
      expect((await pins.readContact('me', 'bob'))?.keyChanged, name).toBe(
        false
      );
    }
  });

  it('keep a trust signed here until the identity changes', async () => {
    for (const [name, pins] of await stores()) {
      await pins.advanceContact(
        'me',
        seen({ keyChanged: false, trustedHere: H('a') })
      );
      // Inspecting again keeps the trust, under the same identity only.
      await pins.advanceContact(
        'me',
        seen({ sequence: 3, entryHash: H('3'), keyChanged: true })
      );
      expect((await pins.readContact('me', 'bob'))?.trustedHere, name).toBe(
        H('a')
      );
      await pins.advanceContact(
        'me',
        seen({ identityKeyHash: H('c'), keyChanged: true }),
        { replaceIdentity: true }
      );
      expect(
        (await pins.readContact('me', 'bob'))?.trustedHere,
        name
      ).toBeNull();
    }
  });

  it('keep every identity’s post-quantum floor, across identity changes (ADR-024 stage (b))', async () => {
    const floorA = {
      identityKeyHash: H('a'),
      floorSequence: 2,
      floorEntryHash: H('1')
    };
    for (const [name, pins] of await stores()) {
      expect(
        await pins.advanceContact('me', seen({ pqFloors: [floorA] })),
        name
      ).toBe(true);
      // Another identity replaces the pin; A's floor stays.
      const other = seen({
        identityKeyHash: H('c'),
        sequence: 0,
        entryHash: H('0'),
        keyChanged: true
      });
      expect(
        await pins.advanceContact('me', other, { replaceIdentity: true }),
        name
      ).toBe(true);
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        identityKeyHash: H('c'),
        pqFloors: [floorA]
      });
      // A second floor for A is a fork, and is refused.
      expect(
        await pins.advanceContact(
          'me',
          seen({
            sequence: 3,
            entryHash: H('3'),
            pqFloors: [{ ...floorA, floorEntryHash: H('9') }]
          }),
          { replaceIdentity: true }
        ),
        name
      ).toBe(false);
      // A classical contact's pin carries none.
      await pins.advanceContact('me', seen({ contactUserId: 'carol' }));
      expect(await pins.readContact('me', 'carol'), name).not.toHaveProperty(
        'pqFloors'
      );
    }
  });

  it('keep a replaced identity’s head, refusing that identity behind it', async () => {
    for (const [name, pins] of await stores()) {
      // A at sequence 5 (after a revocation, say).
      const a5 = seen({ sequence: 5, entryHash: H('5') });
      expect(await pins.advanceContact('me', a5), name).toBe(true);
      const c = seen({
        identityKeyHash: H('c'),
        sequence: 0,
        entryHash: H('0'),
        keyChanged: true
      });
      expect(
        await pins.advanceContact('me', c, { replaceIdentity: true }),
        name
      ).toBe(true);
      const head = { identityKeyHash: H('a'), sequence: 5, entryHash: H('5') };
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        identityKeyHash: H('c'),
        priorHeads: [head]
      });
      // C moving on keeps A's head.
      expect(
        await pins.advanceContact('me', {
          ...c,
          sequence: 1,
          entryHash: H('6')
        }),
        name
      ).toBe(true);
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        priorHeads: [head]
      });
      // A coming back behind its head, or forked at it, is refused.
      for (const back of [
        seen({ sequence: 4, entryHash: H('4') }),
        seen({ sequence: 5, entryHash: H('9') })
      ])
        expect(
          await pins.advanceContact('me', back, { replaceIdentity: true }),
          name
        ).toBe(false);
      // A caller cannot drop the record by proposing its own.
      expect(
        await pins.advanceContact(
          'me',
          { ...c, sequence: 2, entryHash: H('7'), priorHeads: [] },
          {}
        ),
        name
      ).toBe(true);
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        priorHeads: [head]
      });
      // A at or past its head comes back, and C's head is kept in turn.
      expect(
        await pins.advanceContact(
          'me',
          seen({ sequence: 6, entryHash: H('8') }),
          {
            replaceIdentity: true
          }
        ),
        name
      ).toBe(true);
      expect(await pins.readContact('me', 'bob'), name).toMatchObject({
        identityKeyHash: H('a'),
        sequence: 6,
        priorHeads: [
          { identityKeyHash: H('c'), sequence: 2, entryHash: H('7') }
        ]
      });
      // A pin never replaced carries none.
      await pins.advanceContact('me', seen({ contactUserId: 'carol' }));
      expect(await pins.readContact('me', 'carol'), name).not.toHaveProperty(
        'priorHeads'
      );
    }
  });
  it('evict the oldest replaced head past the cap, never locking a contact out', async () => {
    // Hex identity hashes for 20 identities served for one contact.
    const id = (n: number) => n.toString(16).padStart(64, '0');
    for (const [name, pins] of await stores()) {
      for (let n = 0; n < 20; n++)
        expect(
          await pins.advanceContact(
            'me',
            seen({
              identityKeyHash: id(n),
              sequence: 3,
              entryHash: H('3'),
              keyChanged: n > 0
            }),
            { replaceIdentity: true }
          ),
          `${name} ${n}`
        ).toBe(true);
      const pin = await pins.readContact('me', 'bob');
      // Identities 3 to 18 are kept; 0 to 2 were evicted, oldest first.
      expect(
        pin?.priorHeads?.map((head) => head.identityKeyHash),
        name
      ).toEqual(Array.from({ length: 16 }, (_, k) => id(k + 3)));
      // One still within the window cannot come back behind its head.
      expect(
        await pins.advanceContact(
          'me',
          seen({ identityKeyHash: id(5), sequence: 2, entryHash: H('2') }),
          { replaceIdentity: true }
        ),
        name
      ).toBe(false);
      // An evicted one has lost that protection, as on main.
      expect(
        await pins.advanceContact(
          'me',
          seen({ identityKeyHash: id(0), sequence: 2, entryHash: H('2') }),
          { replaceIdentity: true }
        ),
        name
      ).toBe(true);
    }
  });

  it('evict the oldest post-quantum floor past the cap, still refusing a second floor for one identity', async () => {
    const id = (n: number) => n.toString(16).padStart(64, '0');
    const floor = (n: number, hash = H('1')) => ({
      identityKeyHash: id(n),
      floorSequence: 2,
      floorEntryHash: hash
    });
    for (const [name, pins] of await stores()) {
      for (let n = 0; n < 20; n++)
        expect(
          await pins.advanceContact(
            'me',
            seen({
              identityKeyHash: id(n),
              sequence: 3,
              entryHash: H('3'),
              keyChanged: n > 0,
              pqFloors: [floor(n)]
            }),
            { replaceIdentity: true }
          ),
          `${name} ${n}`
        ).toBe(true);
      expect(
        (await pins.readContact('me', 'bob'))?.pqFloors?.map(
          (each) => each.identityKeyHash
        ),
        name
      ).toEqual(Array.from({ length: 16 }, (_, k) => id(k + 4)));
      // A second floor for an identity still kept is a fork.
      expect(
        await pins.advanceContact(
          'me',
          seen({
            identityKeyHash: id(19),
            sequence: 4,
            entryHash: H('4'),
            pqFloors: [floor(19, H('9'))]
          })
        ),
        name
      ).toBe(false);
    }
  });
});
