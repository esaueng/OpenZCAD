/**
 * A Revoke of a live local agent's consent on this device (L21 slice B5),
 * apart from the assistant's Stop (`e2ee/assistantConsentGrants.ts`): the
 * two consents are separate records, so neither one's Revoke touches the
 * other's sessions.
 *
 * Every check and write of the agent's consent runs under one Web Lock per
 * account and project, shared by this browser's tabs (owner decision on
 * PR #2740's re-check, finding A):
 *
 * - A Revoke first, synchronously, marks the project *revoking* (a pending
 *   key) and says so to this tab's sessions (an event) and other tabs' (the
 *   `storage` event its write raises). Under the lock it then writes the
 *   stop mark, the gate the consent check reads, sends the revocation, and
 *   only once the account answered clears its pending key. The mark stays
 *   whether or not the revocation reached the account.
 * - An Allow takes the stop state when it starts. Under the lock it refuses
 *   while any tab's Revoke is still pending (turning it into a stop mark),
 *   stores the allowance only while that state is unchanged, and clears the
 *   mark only if it is still unchanged once the allowance is stored. A
 *   Revoke pending, made or failed in any tab before the Allow finishes
 *   therefore wins, and since the mark is written only under the lock, no
 *   Allow erases one written after its own check. An Allow asked for after
 *   a Revoke settled is a new choice and replaces it.
 * - The consent check runs under the lock and reads both keys.
 *
 * - Before an Allow or a check admits anything, it keeps room for a pending
 *   key (a key of its own); a Revoke frees it and writes its pending key
 *   there, so it never loses that space to an Allow's writes.
 *
 * Without Web Locks, or while storage refuses the reservation, nothing is
 * allowed (fail closed); a Revoke still runs.
 * Small and import-free: the Settings page and the connect UI both load it.
 */

export const LIVE_AGENT_STOP_PREFIX = 'openzcad:e2ee-live-agent-stop:v1:';
/** A Revoke under way: written at once, before it waits for the lock. */
const PENDING_PREFIX = `${LIVE_AGENT_STOP_PREFIX}revoking:`;
/**
 * Room for that pending key, kept by the Allow or check that admits
 * anything, before it writes anything else: a Revoke removes it and writes
 * its pending key in the space it freed, so it never needs space an Allow
 * could have taken (re-check 11). A key of its own, which only an Allow or
 * check (under the lock) creates and only a Revoke removes, so making room
 * never overwrites a Revoke; and no stop key, so it ends no session.
 *
 * Its value is a fresh token. An Allow or check notes it once, when it
 * starts, and never makes room again; finding it gone or changed when it
 * ends means a Revoke took it meanwhile (re-check 15), even one whose own
 * writes all failed, so it refuses and writes the stop mark in the space
 * that Revoke freed.
 */
export const LIVE_AGENT_ROOM_PREFIX = 'openzcad:e2ee-live-agent-room:v1:';
/** At least as long, with its key, as a pending key with its mark. */
export const LIVE_AGENT_ROOM_LENGTH =
  PENDING_PREFIX.length + 24 - LIVE_AGENT_ROOM_PREFIX.length + 8;
/** Dispatched on `window` with `{userId, projectId}`. */
export const LIVE_AGENT_CONSENT_STOPPED_EVENT =
  'openzcad:live-agent-consent-stopped';
/** Why nothing can be allowed in a browser without Web Locks. */
export const LIVE_AGENT_LOCKS_UNAVAILABLE =
  'This browser can’t coordinate your choice between its tabs, so a local agent can’t be allowed on an encrypted project here. Use a current browser.';

/** Why nothing is allowed while this page's storage refuses writes. */
export const LIVE_AGENT_STORAGE_UNAVAILABLE =
  'This browser can’t share your choice with its other tabs (its storage is full or blocked), so a local agent can’t connect to an encrypted project here. Free some space and try again.';

type StopStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Locks = Pick<LockManager, 'request'>;

export class LiveAgentLocksUnavailableError extends Error {
  constructor() {
    super(LIVE_AGENT_LOCKS_UNAVAILABLE);
    this.name = 'LiveAgentLocksUnavailableError';
  }
}

const scope = (userId: string, projectId: string) => `${userId}:${projectId}`;
const lockName = (userId: string, projectId: string) =>
  `openzcad:live-agent-consent:v1:${scope(userId, projectId)}`;

function newMark(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

export interface LiveAgentConsentStops {
  /** Revoked or revoking on this device, and not allowed here since. */
  stopped(userId: string, projectId: string): boolean;
  /**
   * A Revoke: marks the project revoking and ends its sessions at once,
   * then under the lock writes the stop mark and runs `send` (the
   * revocation). The mark stays when `send` fails.
   */
  revoke<T>(
    userId: string,
    projectId: string,
    send: () => Promise<T>
  ): Promise<T>;
  /**
   * An Allow: `store` writes and verifies the allowance; true only when it
   * did and no Revoke came since this call. Throws without Web Locks.
   */
  allow(
    userId: string,
    projectId: string,
    store: () => Promise<boolean>
  ): Promise<boolean>;
  /**
   * Keeps room for the project's pending key and answers its token; null
   * while storage refuses it, when a Revoke in another tab may be held only
   * there, so nothing is admitted. Once per check, at its start.
   */
  keep(userId: string, projectId: string): string | null;
  /**
   * Whether a Revoke took the room `keep` answered since; if so the stop
   * mark is written, and nothing may be admitted.
   */
  taken(userId: string, projectId: string, room: string): boolean;
  /** Runs a consent check under the lock. Throws without Web Locks. */
  check<T>(
    userId: string,
    projectId: string,
    read: () => Promise<T>
  ): Promise<T>;
}

/**
 * One tab's view of the stops: its own memory, the shared storage and
 * locks. The page uses the default instance; tests make one per tab.
 */
export function createLiveAgentConsentStops(
  options: {
    storage?: () => StopStorage | null;
    locks?: () => Locks | null;
    dispatch?: (userId: string, projectId: string) => void;
  } = {}
): LiveAgentConsentStops {
  const storage =
    options.storage ??
    (() => {
      try {
        return typeof window === 'undefined' ? null : window.localStorage;
      } catch {
        return null;
      }
    });
  const locks =
    options.locks ??
    (() =>
      (globalThis.navigator as { locks?: Locks } | undefined)?.locks ?? null);
  const dispatch =
    options.dispatch ??
    ((userId: string, projectId: string) => {
      if (typeof window !== 'undefined')
        window.dispatchEvent(
          new CustomEvent(LIVE_AGENT_CONSENT_STOPPED_EVENT, {
            detail: { userId, projectId }
          })
        );
    });
  /** Revokes this tab holds where storage refused a write. */
  const stoppedHere = new Set<string>();
  /** Revokes started in this tab, per project: part of the stop state. */
  const generations = new Map<string, number>();

  const read = (key: string): string | null => {
    try {
      return storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const writable = (): StopStorage => {
    const store = storage();
    if (!store) throw new Error('No storage on this page.');
    return store;
  };
  /** A Revoke under way, from any tab: its mark, or null. */
  const revoking = (key: string): string | null => read(PENDING_PREFIX + key);
  /**
   * Keeps room for the project's pending key, so a Revoke from any tab has
   * space this tab's writes never took, and answers its token. Never writes
   * the pending key. Null when storage refuses (full or blocked): nothing
   * may be admitted then, since a Revoke may be held only in its own tab.
   */
  const keep = (key: string): string | null => {
    try {
      const room = read(LIVE_AGENT_ROOM_PREFIX + key);
      if (room !== null) return room;
      // A Revoke's pending key sits in the room it took: no room to note,
      // and `taken` finds it so.
      if (revoking(key) !== null) return '';
      const made = newMark().padEnd(LIVE_AGENT_ROOM_LENGTH, '-');
      writable().setItem(LIVE_AGENT_ROOM_PREFIX + key, made);
      const now = read(LIVE_AGENT_ROOM_PREFIX + key);
      if (now === made) return made;
      // Only a Revoke removes the room: it took it the moment it was made,
      // even if its own pending write then failed.
      return now === null ? '' : null;
    } catch {
      return null;
    }
  };
  /**
   * Whether a Revoke took the room noted as `room` since: then the stop
   * mark is written in the space it freed (this tab holds it if even that
   * fails), whatever that Revoke managed to write itself.
   */
  const taken = (key: string, room: string): boolean => {
    if (room !== '' && read(LIVE_AGENT_ROOM_PREFIX + key) === room)
      return false;
    try {
      writable().setItem(LIVE_AGENT_STOP_PREFIX + key, newMark());
    } catch {
      stoppedHere.add(key);
    }
    return true;
  };
  /** The stop state an Allow must find unchanged. */
  const state = (userId: string, projectId: string) => {
    const key = scope(userId, projectId);
    return JSON.stringify([
      generations.get(key) ?? 0,
      read(LIVE_AGENT_STOP_PREFIX + key),
      revoking(key)
    ]);
  };
  const locked = <T>(
    userId: string,
    projectId: string,
    work: () => Promise<T>
  ): Promise<T> => {
    const manager = locks();
    if (!manager) return Promise.reject(new LiveAgentLocksUnavailableError());
    return manager.request(lockName(userId, projectId), work);
  };

  return {
    stopped(userId, projectId) {
      const key = scope(userId, projectId);
      return (
        stoppedHere.has(key) ||
        read(LIVE_AGENT_STOP_PREFIX + key) !== null ||
        revoking(key) !== null
      );
    },

    async revoke(userId, projectId, send) {
      const key = scope(userId, projectId);
      const pending = newMark();
      generations.set(key, (generations.get(key) ?? 0) + 1);
      // Into the room kept for it: its removal frees at least the space the
      // pending key takes. Tried twice, should an Allow elsewhere make room
      // again between the two steps.
      const markRevoking = () => {
        const shared = writable();
        shared.removeItem(LIVE_AGENT_ROOM_PREFIX + key);
        shared.setItem(PENDING_PREFIX + key, pending);
      };
      try {
        try {
          markRevoking();
        } catch {
          markRevoking();
        }
      } catch {
        stoppedHere.add(key);
      }
      dispatch(userId, projectId);
      const markAndSend = async () => {
        let marked = false;
        try {
          // A new value every time: other tabs see a change.
          writable().setItem(LIVE_AGENT_STOP_PREFIX + key, newMark());
          marked = true;
        } catch {
          // Storage refused the mark: the pending key, and this tab, hold it.
          stoppedHere.add(key);
        }
        try {
          return await send();
        } finally {
          // Revoking until the account answered, so an Allow begun meanwhile
          // in any tab finds the stop state changed and is refused; never
          // cleared without the mark.
          try {
            if (marked && read(PENDING_PREFIX + key) === pending)
              storage()?.removeItem(PENDING_PREFIX + key);
          } catch {
            // The stop mark holds it either way.
          }
        }
      };
      // A Revoke never waits on locks it cannot have: it only stops more.
      return locks() ? locked(userId, projectId, markAndSend) : markAndSend();
    },

    allow(userId, projectId, store) {
      // Taken before anything is awaited: a Revoke from here on wins.
      const before = state(userId, projectId);
      return locked(userId, projectId, async () => {
        const key = scope(userId, projectId);
        if (revoking(key) !== null) {
          // A Revoke still waiting for the lock (or one whose tab closed
          // before it took it) wins: it becomes a stop mark, so an Allow
          // asked for after this one is a choice made after that Revoke.
          try {
            writable().setItem(LIVE_AGENT_STOP_PREFIX + key, newMark());
            storage()?.removeItem(PENDING_PREFIX + key);
          } catch {
            // The pending key still holds it.
          }
          return false;
        }
        if (state(userId, projectId) !== before) return false;
        // Room for a pending key first, before this Allow writes anything: a
        // Revoke from any tab then has space this Allow never took. Storage
        // that refuses even that (full, or blocked) may hold a Revoke only
        // in its own tab: refused, closed. The room is made once; a Revoke
        // that took it meanwhile wins, whatever it could write.
        const room = keep(key);
        if (room === null) throw new Error(LIVE_AGENT_STORAGE_UNAVAILABLE);
        if (!(await store())) return false;
        if (taken(key, room)) return false;
        // A Revoke started while the allowance was stored (its pending key
        // is written outside the lock) wins too.
        if (state(userId, projectId) !== before) return false;
        stoppedHere.delete(key);
        try {
          // Only the mark: a pending key is a Revoke written outside the
          // lock after the check above, and it stays to win.
          storage()?.removeItem(LIVE_AGENT_STOP_PREFIX + key);
        } catch {
          // A mark left behind only asks again.
        }
        // A Revoke whose pending key landed since the read above wins here
        // too, before this tab starts anything.
        return revoking(key) === null;
      });
    },

    keep(userId, projectId) {
      return keep(scope(userId, projectId));
    },

    taken(userId, projectId, room) {
      return taken(scope(userId, projectId), room);
    },

    check(userId, projectId, work) {
      return locked(userId, projectId, work);
    }
  };
}

let page = createLiveAgentConsentStops();

/** This page's stops. */
export function liveAgentConsentStops(): LiveAgentConsentStops {
  return page;
}

/**
 * Whether a `storage` event is another tab's Revoke of `projectId`: a
 * revoking or stop mark written there (an Allow's removal has no new value
 * and is not one; the room key is no stop key).
 */
export function isLiveAgentStopFor(
  key: string | null,
  newValue: string | null,
  projectId: string
): boolean {
  return (
    key !== null &&
    newValue !== null &&
    key.startsWith(LIVE_AGENT_STOP_PREFIX) &&
    key.endsWith(`:${projectId}`)
  );
}

export function resetLiveAgentConsentStopsForTests(): void {
  page = createLiveAgentConsentStops();
}
