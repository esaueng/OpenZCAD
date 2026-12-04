import { describe, expect, it } from 'vitest';
import {
  floorSequenceOf,
  isPqSwitchedAccount,
  localStoragePqFloorMarkers,
  PqDowngradeError,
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

  it('has no way to delete a marker but the user’s compare-and-clear reset', () => {
    expect(Object.keys(localStoragePqFloorMarkers(null)).sort()).toEqual([
      'forgetIfCurrent',
      'load',
      'save'
    ]);
  });

  // #2618: the user's explicit reset after an erasure.
  it('forgets only the exact marker the reset was offered for', () => {
    const storage = memoryStorage();
    const store = localStoragePqFloorMarkers(storage);
    const offered = { ...marker('user_a'), identityKeyHash: 'ab'.repeat(32) };
    store.save(offered);
    store.save(marker('user_b'));
    // Another tab recorded a different floor since: nothing goes.
    const newer = { ...marker('user_a', 9), identityKeyHash: 'ef'.repeat(32) };
    localStoragePqFloorMarkers(storage).save(newer);
    expect(store.forgetIfCurrent('user_a', offered)).toBe(false);
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toEqual(newer);
    // The offered one goes, from storage and this page; others stay.
    expect(store.forgetIfCurrent('user_a', newer)).toBe(true);
    expect(store.load('user_a')).toBeNull();
    expect(localStoragePqFloorMarkers(storage).load('user_a')).toBeNull();
    expect(store.load('user_b')).toEqual(marker('user_b'));
    // Afterwards a marker is recorded as on first sight.
    store.save(offered);
    expect(store.load('user_a')).toEqual(offered);
  });

  it('forgets this page’s copy when storage is blocked', () => {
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
    expect(store.forgetIfCurrent('user_a', marker('user_a', 5))).toBe(false);
    expect(store.forgetIfCurrent('user_a', marker('user_a'))).toBe(true);
    expect(store.load('user_a')).toBeNull();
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
