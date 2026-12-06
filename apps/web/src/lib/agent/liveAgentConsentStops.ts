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
 * - A Revoke first, synchronously, marks the project *revoking* (its flag
 *   in the room key, or a pending key where no room was kept yet) and says
 *   so to this tab's sessions (an event) and other tabs' (the `storage`
 *   event its write raises). Under the lock it then writes the stop mark,
 *   the gate the consent check reads, sends the revocation, and only once
 *   the account answered records, in that same key, the Revokes the mark
 *   covers as settled. No tab ever overwrites or removes a Revoke's own
 *   writes. The mark stays whether or not the revocation reached the
 *   account.
 * - An Allow takes the stop state when it starts. Under the lock it refuses
 *   while any tab's Revoke is still pending (turning it into a stop mark),
 *   stores the allowance only while that state is unchanged, and clears the
 *   mark (replacing it with an allowed value that keeps the settled marks)
 *   only if it is still unchanged once the allowance is stored. A
 *   Revoke pending, made or failed in any tab before the Allow finishes
 *   therefore wins, and since the mark is written only under the lock, no
 *   Allow erases one written after its own check. An Allow asked for after
 *   a Revoke settled is a new choice and replaces it.
 * - The consent check runs under the lock and reads both keys.
 *
 * - Before an Allow or a check admits anything, it keeps a room key of its
 *   own. A Revoke's first act overwrites that key's value in place with
 *   its revoking flag: one write that needs no new space, so no Allow's
 *   writes can take it from the Revoke, and no tab ever sees the Revoke
 *   half done.
 *
 * Without Web Locks, or while storage refuses the reservation, nothing is
 * allowed (fail closed); a Revoke still runs.
 * Small and import-free: the Settings page and the connect UI both load it.
 */

export const LIVE_AGENT_STOP_PREFIX = 'openzcad:e2ee-live-agent-stop:v1:';
/** A Revoke under way where no room was kept: written before the lock. */
const PENDING_PREFIX = `${LIVE_AGENT_STOP_PREFIX}revoking:`;
/**
 * Room for a Revoke, kept by the Allow or check that admits anything,
 * before it writes anything else (re-check 11). A key of its own, which
 * only an Allow or check (under the lock) creates and nothing removes, so
 * making room never overwrites a Revoke.
 *
 * Its value is a fresh token. A Revoke's first act replaces it, in place,
 * with its revoking flag of the same length: replacing a value needs no new
 * space, so storage that is full still takes it, and as one write it is
 * never seen half done (re-check 15's second round). The flag counts as a
 * pending key wherever one is read. An Allow or check notes the token once,
 * when it starts, and never makes room again; finding it changed when it
 * ends means a Revoke came meanwhile, so it refuses and writes the stop
 * mark (this tab holds it if storage refuses even that).
 */
export const LIVE_AGENT_ROOM_PREFIX = 'openzcad:e2ee-live-agent-room:v1:';
/** At least as long, with its key, as a pending key with its mark. */
export const LIVE_AGENT_ROOM_LENGTH =
  PENDING_PREFIX.length + 24 - LIVE_AGENT_ROOM_PREFIX.length + 8;
/** Starts a room value a Revoke wrote: its flag. */
const REVOKING_ROOM = 'revoking:';
/**
 * The stop key's value, at a fixed length: its head (a stop mark, or
 * `allowed` once an Allow replaced it), then the Revokes dealt with: the
 * pending mark and room flag mark a stop mark already covers, as read
 * before that mark was written. Only lock holders write the key, and they
 * only ever replace it (re-check 15's third round), so nothing ever
 * overwrites or removes a Revoke's own writes: a Revoke whose marks differ
 * from these is still under way. As one key, a stop mark that landed
 * always settles too, with no second key needing space (the re-check of
 * 2fe26db).
 */
export const LIVE_AGENT_STOP_LENGTH = 24 + 1 + 24 * 2 + 1;
/** The stop key's head once an Allow replaced a stop: no stop. */
const ALLOWED = 'allowed';
type Settled = [pending: string, flag: string];
const stopValue = (head: string, [pending, flag]: Settled) =>
  `${head}|${pending}.${flag}`.padEnd(LIVE_AGENT_STOP_LENGTH, '-');
/** A stop key's value: whether it stops, and the Revokes it settled. */
function parseStop(value: string | null): { stop: boolean; settled: Settled } {
  if (value === null) return { stop: false, settled: ['', ''] };
  const [head = '', rest = ''] = value.replace(/-+$/, '').split('|');
  const [pending = '', flag = ''] = rest.split('.');
  // Anything but an Allow's value stops (a bare mark included).
  return { stop: head !== ALLOWED, settled: [pending, flag] };
}
const roomValue = (prefix: string) =>
  (prefix + newMark()).padEnd(LIVE_AGENT_ROOM_LENGTH, '-');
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
  /** Reads that throw where storage cannot be read, instead of `null`. */
  const strict = (key: string): string | null => writable().getItem(key);
  /** The room's value: a token, or a Revoke's flag. */
  const room = (key: string, get = read): string | null =>
    get(LIVE_AGENT_ROOM_PREFIX + key);
  /** The Revoke marks storage holds now: its pending key's and flag's. */
  const seen = (key: string, get = read): Settled => {
    const flag = room(key, get);
    return [
      get(PENDING_PREFIX + key) ?? '',
      flag?.startsWith(REVOKING_ROOM)
        ? flag.slice(REVOKING_ROOM.length).replace(/-+$/, '')
        : ''
    ];
  };
  const stop = (key: string, get = read) =>
    parseStop(get(LIVE_AGENT_STOP_PREFIX + key));
  /** A Revoke under way, from any tab: its mark, or null. */
  const revoking = (key: string, get = read): string | null => {
    const [pending, flag] = seen(key, get);
    const [donePending, doneFlag] = stop(key, get).settled;
    if (pending !== '' && pending !== donePending) return pending;
    if (flag !== '' && flag !== doneFlag) return flag;
    return null;
  };
  /**
   * Writes the stop key, under the lock: `head` with the Revokes `settled`
   * marks dealt with (the ones it holds, unless a stop mark written after
   * reading them covers more; a Revoke written since stays under way).
   */
  const writeStop = (
    key: string,
    head: string,
    settled: Settled = stop(key).settled
  ) => {
    writable().setItem(LIVE_AGENT_STOP_PREFIX + key, stopValue(head, settled));
  };
  /**
   * Keeps room for a Revoke from any tab and answers its token; '' while a
   * Revoke is under way. Null when storage refuses (full or blocked):
   * nothing may be admitted then, since a Revoke may be held only in its
   * own tab.
   */
  const keep = (key: string): string | null => {
    try {
      // The room is the only key made here, so no Revoke ever finds its
      // space taken before it can flag the room (the re-check of 2fe26db).
      const kept = room(key);
      if (kept !== null) return revoking(key) !== null ? '' : kept;
      if (revoking(key) !== null) return '';
      const made = roomValue('');
      writable().setItem(LIVE_AGENT_ROOM_PREFIX + key, made);
      const now = room(key);
      if (now === made) return made;
      // A Revoke flagged it the moment it was made.
      return now?.startsWith(REVOKING_ROOM) ? '' : null;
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
      writeStop(key, newMark());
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
      return stoppedHere.has(key) || stop(key).stop || revoking(key) !== null;
    },

    async revoke(userId, projectId, send) {
      const key = scope(userId, projectId);
      const pending = newMark();
      const flag = (REVOKING_ROOM + pending).padEnd(
        LIVE_AGENT_ROOM_LENGTH,
        '-'
      );
      generations.set(key, (generations.get(key) ?? 0) + 1);
      // The flag, in place of the room's value: one write that needs no new
      // space, so it lands however full storage is and no tab sees this
      // Revoke half done. The pending key only where no room was kept yet.
      const flagRoom = (): boolean => {
        try {
          if (room(key) === null) return false;
          writable().setItem(LIVE_AGENT_ROOM_PREFIX + key, flag);
          return room(key) === flag;
        } catch {
          return false;
        }
      };
      let held = flagRoom();
      if (!held) {
        try {
          writable().setItem(PENDING_PREFIX + key, pending);
          held = true;
        } catch {
          // No space for it: an Allow may have made the room meanwhile, and
          // the flag fits in that.
          held = flagRoom();
        }
      }
      if (!held) stoppedHere.add(key);
      dispatch(userId, projectId);
      const markAndSend = async () => {
        let marked = false;
        // Read before the mark: only Revokes it covers are settled.
        const before = seen(key);
        // A new value every time: other tabs see a change.
        const mark = newMark();
        try {
          writeStop(key, mark);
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
          // In place, at the same length: it needs no new space.
          try {
            if (marked) writeStop(key, mark, before);
          } catch {
            // Still under way: it only stops more.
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
            // The mark and what it settles, in one write.
            writeStop(key, newMark(), seen(key));
          } catch {
            // The pending key or flag still holds it.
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
        try {
          // Only the mark, replaced in place and keeping what it settled: a
          // pending key or flag is a Revoke written outside the lock after
          // the check above, and it stays to win.
          if (stop(key).stop) writeStop(key, ALLOWED);
        } catch {
          // The mark still stands: nothing starts, and the user is asked
          // again.
          return false;
        }
        // A Revoke whose pending key or flag landed since the read above
        // wins here too, before this tab starts anything. Read strictly:
        // storage that cannot be read now may hide a mark, so it refuses.
        let allowed: boolean;
        try {
          allowed = !stop(key, strict).stop && revoking(key, strict) === null;
        } catch {
          return false;
        }
        // This tab's own stop (held where storage refused its writes) ends
        // only with an Allow that succeeded.
        if (allowed) stoppedHere.delete(key);
        return allowed;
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
 * Whether a `storage` event is another tab's Revoke: a revoking or stop
 * mark, or a room flag, written there. An Allow's value in the stop key is
 * not one, nor is a room's token.
 */
export function isLiveAgentStop(
  key: string | null,
  newValue: string | null
): boolean {
  return (
    key !== null &&
    newValue !== null &&
    ((key.startsWith(LIVE_AGENT_STOP_PREFIX) && parseStop(newValue).stop) ||
      (key.startsWith(LIVE_AGENT_ROOM_PREFIX) &&
        newValue.startsWith(REVOKING_ROOM)))
  );
}

/** Whether a `storage` event is another tab's Revoke of `projectId`. */
export function isLiveAgentStopFor(
  key: string | null,
  newValue: string | null,
  projectId: string
): boolean {
  return isLiveAgentStop(key, newValue) && key!.endsWith(`:${projectId}`);
}

export function resetLiveAgentConsentStopsForTests(): void {
  page = createLiveAgentConsentStops();
}
