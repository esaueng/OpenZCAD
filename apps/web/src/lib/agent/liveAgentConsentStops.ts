/**
 * A Revoke of a live local agent's consent on this device (L21 slice B5),
 * apart from the assistant's Stop (`e2ee/assistantConsentGrants.ts`): the
 * two consents are separate records, so neither one's Revoke touches the
 * other's sessions.
 *
 * A Revoke marks the project here before its revocation is sent. The mark
 * ends this tab's sessions on the project at once (an event), ends other
 * tabs' through the `storage` event its write raises, and makes the
 * consent check ask again until an Allow on this device clears it, even if
 * the revocation never reached the account. Small and import-free: the
 * Settings page and the connect UI both load it.
 */

export const LIVE_AGENT_STOP_PREFIX = 'openzcad:e2ee-live-agent-stop:v1:';
/** Dispatched on `window` with `{userId, projectId}`. */
export const LIVE_AGENT_CONSENT_STOPPED_EVENT =
  'openzcad:live-agent-consent-stopped';

type StopStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const scope = (userId: string, projectId: string) => `${userId}:${projectId}`;
/** Marks this page holds even where storage refuses a write. */
const stoppedHere = new Set<string>();
/** Revokes made in this page, per project: part of the stop token. */
const generations = new Map<string, number>();

function defaultStorage(): StopStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function newMark(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

/** Marks the project revoked here, then says so to this tab's sessions. */
export function stopLiveAgentConsent(
  userId: string,
  projectId: string,
  storage: StopStorage | null = defaultStorage()
): void {
  const key = scope(userId, projectId);
  stoppedHere.add(key);
  generations.set(key, (generations.get(key) ?? 0) + 1);
  try {
    // A new value every time: other tabs see a change, not a repeat.
    storage?.setItem(
      LIVE_AGENT_STOP_PREFIX + scope(userId, projectId),
      newMark()
    );
  } catch {
    // This page still holds it.
  }
  if (typeof window !== 'undefined')
    window.dispatchEvent(
      new CustomEvent(LIVE_AGENT_CONSENT_STOPPED_EVENT, {
        detail: { userId, projectId }
      })
    );
}

/** Revoked on this device and not allowed here since. */
export function liveAgentConsentStopped(
  userId: string,
  projectId: string,
  storage: StopStorage | null = defaultStorage()
): boolean {
  if (stoppedHere.has(scope(userId, projectId))) return true;
  try {
    return (
      storage?.getItem(LIVE_AGENT_STOP_PREFIX + scope(userId, projectId)) !=
      null
    );
  } catch {
    return false;
  }
}

/**
 * Which Revoke, if any, is in force for the project now: this page's count
 * and the shared mark. An Allow takes it before it starts and clears the
 * stop only while it is unchanged, so a Revoke made meanwhile, here or in
 * another tab, is never undone by an Allow that was already in flight.
 */
export function liveAgentStopToken(
  userId: string,
  projectId: string,
  storage: StopStorage | null = defaultStorage()
): string {
  const key = scope(userId, projectId);
  let mark: string | null;
  try {
    mark = storage?.getItem(LIVE_AGENT_STOP_PREFIX + key) ?? null;
  } catch {
    mark = null;
  }
  return JSON.stringify([generations.get(key) ?? 0, mark]);
}

/**
 * An Allow on this device that the account stored and verified, begun
 * under `token`. False, clearing nothing, when a Revoke came since: the
 * Allow then does not count.
 */
export function clearLiveAgentConsentStop(
  userId: string,
  projectId: string,
  token: string,
  storage: StopStorage | null = defaultStorage()
): boolean {
  if (liveAgentStopToken(userId, projectId, storage) !== token) return false;
  stoppedHere.delete(scope(userId, projectId));
  try {
    storage?.removeItem(LIVE_AGENT_STOP_PREFIX + scope(userId, projectId));
  } catch {
    // A mark left behind only asks again.
  }
  return true;
}

/**
 * Whether a `storage` event is another tab's Revoke of `projectId`: a mark
 * written there (an Allow's removal has no new value and is not one).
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
  stoppedHere.clear();
  generations.clear();
}
