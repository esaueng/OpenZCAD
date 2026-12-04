import { describe, expect, it } from 'vitest';
import {
  floorSequenceOf,
  isPqSwitchedAccount,
  localStoragePqFloorMarkers,
  PqDowngradeError,
  PqFloorMarkerErasedError,
  refuseClassicalAfterFloor,
  type StoredPqFloorMarker
} from './pqFloorMarker';

const HEX = 'cd'.repeat(32);
const marker = (userId: string, floorSequence = 4): StoredPqFloorMarker => ({
  userId,
  floorSequence,
  floorEntryHash: HEX,
  identityKeyHash: HEX,
  identityMlDsaKeyHash: HEX
});

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => void items.set(name, value),
    removeItem: (name: string) => void items.delete(name)
  };
}

describe('PQ floor markers', () => {
  it('keeps one marker per user, apart from any other store', () => {
    const storage = memoryStorage();
    const store = localStoragePqFloorMarkers(storage);
    store.save(marker('user_a'));
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toEqual(
      marker('user_a')
    );
    expect(store.load('user_b')).toBeNull();
    expect([...storage.items.keys()][0]).toContain(
      'openzcad:e2ee-pq-floor-marker:v1'
    );
  });

  it('holds the marker in page memory when storage is blocked', () => {
    const store = localStoragePqFloorMarkers({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    });
    store.save(marker('user_a'));
    expect(store.load('user_a')).toEqual(marker('user_a'));
    // An erasure still retires it, and still refuses it afterwards.
    store.forgetErasedIdentities('user_a', [HEX]);
    expect(store.load('user_a')).toBeNull();
    expect(() => store.save(marker('user_a'))).toThrow(
      PqFloorMarkerErasedError
    );
  });

  it('reads a damaged or foreign entry as absent and refuses to save one', () => {
    const storage = memoryStorage();
    const store = localStoragePqFloorMarkers(storage);
    store.save(marker('user_a'));
    const [name] = [...storage.items.keys()];
    storage.items.set(name!, JSON.stringify(marker('user_b')));
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toBeNull();
    expect(() =>
      store.save({ ...marker('user_a'), floorEntryHash: 'nope' })
    ).toThrow();
  });

  it('has no way to delete a marker but retiring an erased identity', () => {
    expect(Object.keys(localStoragePqFloorMarkers(null)).sort()).toEqual([
      'forgetErasedIdentities',
      'load',
      'save'
    ]);
  });

  // #2618: a confirmed erasure retires the erased identities' marker, so
  // the same browser can set the (stable) user id up again.
  it('retires only a marker of an erased identity, and keeps it retired', () => {
    const storage = memoryStorage();
    const store = localStoragePqFloorMarkers(storage);
    const erased = 'ab'.repeat(32);
    const newer = 'ef'.repeat(32);
    store.save({ ...marker('user_a'), identityKeyHash: erased });
    store.save({ ...marker('user_b'), identityKeyHash: erased });

    store.forgetErasedIdentities('user_a', [erased]);
    expect(store.load('user_a')).toBeNull();
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toBeNull();
    expect(
      [...storage.items.keys()].some((name) =>
        name.includes('openzcad:e2ee-pq-floor-marker:v1:user_a')
      )
    ).toBe(false);
    // Another account's marker is untouched, whatever identity it names.
    expect(store.load('user_b')?.identityKeyHash).toBe(erased);

    // An in-flight response of the erased account cannot restore it, from
    // this page or a later one.
    for (const page of [store, localStoragePqFloorMarkers(storage)]) {
      expect(() =>
        page.save({ ...marker('user_a', 9), identityKeyHash: erased })
      ).toThrow(PqFloorMarkerErasedError);
      expect(page.load('user_a')).toBeNull();
    }

    // The new account's own floor is recorded and kept.
    store.save({ ...marker('user_a', 2), identityKeyHash: newer });
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toMatchObject({
      floorSequence: 2,
      identityKeyHash: newer
    });
    expect(() =>
      refuseClassicalAfterFloor('user_a', 'a test', null, store)
    ).toThrow(PqDowngradeError);
  });

  it('keeps a newer identity’s marker an erasure did not capture', () => {
    const storage = memoryStorage();
    const store = localStoragePqFloorMarkers(storage);
    const newer = 'ef'.repeat(32);
    // Another session already set the account up again and switched it.
    store.save({ ...marker('user_a', 7), identityKeyHash: newer });
    store.forgetErasedIdentities('user_a', ['ab'.repeat(32), 'not hex']);
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toMatchObject({
      floorSequence: 7,
      identityKeyHash: newer
    });
    // Nothing to retire leaves storage as it was.
    const before = new Map(storage.items);
    store.forgetErasedIdentities('user_a', []);
    expect(storage.items).toEqual(before);
  });

  it('gives the floor from the list, or from the marker for a stale view', () => {
    const store = localStoragePqFloorMarkers(null);
    expect(floorSequenceOf('user_a', {}, store)).toBeNull();
    store.save(marker('user_a', 6));
    expect(floorSequenceOf('user_a', {}, store)).toBe(6);
    expect(floorSequenceOf('user_a', { floor: { sequence: 9 } }, store)).toBe(
      9
    );
  });

  it('refuses classical account-scoped writes once switched', () => {
    const store = localStoragePqFloorMarkers(null);
    expect(() =>
      refuseClassicalAfterFloor('user_a', 'a test', null, store)
    ).not.toThrow();
    expect(isPqSwitchedAccount('user_a', { floor: {} }, store)).toBe(true);
    store.save(marker('user_a'));
    expect(() =>
      refuseClassicalAfterFloor('user_a', 'a test', null, store)
    ).toThrow(PqDowngradeError);
  });
});
