import {
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE
} from '@openzcad/shared';
import {
  consentFence,
  consentStamp,
  consentScope,
  readConsentGeneration
} from '../e2ee/consentGenerationState';
import { publishConsentMinimum } from '../e2ee/consentFloorMarkers';
import { floorKeys, type GrantStorage } from '../e2ee/assistantConsentGrants';

const GRANT = 'openzcad:e2ee-live-agent-grant:v2:';
// Reserve the click under the lock. If Settings cannot store a floor,
// removing this key invalidates both existing and still-publishing grants.
const CLICK = 'openzcad:e2ee-live-agent-click:v2:';
const FLOOR = 'openzcad:e2ee-live-agent-floor:v1:';
export const LIVE_AGENT_GRANT_CHANGED = 'openzcad:live-agent-grant-changed';
const clickFences = new Map<string, string | null>();
const unstored = new Map<string, number>();

function storage(): GrantStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function changed() {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new Event(LIVE_AGENT_GRANT_CHANGED));
}

export function isLiveAgentGrantKey(key: string | null): boolean {
  return (
    key === null ||
    key.startsWith(GRANT) ||
    key.startsWith(CLICK) ||
    key.startsWith(FLOOR) ||
    key.startsWith('openzcad:consent-')
  );
}

/** Separate keys let Settings publish without waiting for any writer. */
export function raiseLiveAgentFloor(
  userId: string,
  projectId: string,
  minimum: number,
  store = storage()
): void {
  const active = readConsentGeneration('live-agent', userId, projectId, store);
  if (active && store) {
    try {
      publishConsentMinimum(
        store,
        consentScope('live-agent', userId, projectId),
        active.consentGeneration,
        minimum
      );
    } catch {
      store.removeItem(CLICK + userId + ':' + projectId);
    }
    changed();
    return;
  }
  const key = userId + ':' + projectId;
  const own = FLOOR + key + ':' + minimum;
  try {
    if (!store) throw new Error();
    if (store.getItem(own) !== '1') store.setItem(own, '1');
    if (store.getItem(own) !== '1') throw new Error();
    if ((unstored.get(key) ?? 0) <= minimum) unstored.delete(key);
    for (const lower of floorKeys(store, userId, projectId, FLOOR)) {
      if (lower.sequence < minimum) store.removeItem(lower.key);
    }
  } catch {
    unstored.set(key, Math.max(unstored.get(key) ?? 0, minimum));
    try {
      store?.removeItem(CLICK + key);
      store?.removeItem(GRANT + key);
    } catch {
      // The in-memory minimum still holds in this tab.
    }
  }
  changed();
}

/** The minimum is for authorization only. A Stop at n requires n + 1. */
export function liveAgentSequenceCurrent(
  userId: string,
  projectId: string,
  sequence: number
): boolean {
  return consentStamp('live-agent', userId, projectId, sequence) !== null;
}

/** The route and copy are fixed for this kind. Bind a session to one click. */
export function liveAgentGrant(
  userId: string,
  projectId: string,
  sequence?: number
): string | null {
  try {
    const raw = storage()?.getItem(GRANT + userId + ':' + projectId);
    if (!raw) return null;
    const grant = JSON.parse(raw) as Record<string, unknown>;
    return typeof grant.id === 'string' &&
      grant.id.length > 0 &&
      storage()?.getItem(CLICK + userId + ':' + projectId) === grant.id &&
      grant.route === LIVE_AGENT_CONSENT_ROUTE &&
      grant.copyVersion === LIVE_AGENT_CONSENT_COPY_VERSION &&
      typeof grant.permission === 'string' &&
      typeof grant.sequence === 'number' &&
      consentStamp('live-agent', userId, projectId, grant.sequence) ===
        grant.permission &&
      (sequence === undefined || sequence === grant.sequence) &&
      liveAgentSequenceCurrent(userId, projectId, grant.sequence)
      ? grant.id
      : null;
  } catch {
    return null;
  }
}

export function beginLiveAgentGrant(
  userId: string,
  projectId: string
): string | null {
  try {
    const id = crypto.randomUUID();
    const key = CLICK + userId + ':' + projectId;
    const store = storage();
    clickFences.set(
      userId + ':' + projectId,
      consentFence('live-agent', userId, projectId)
    );
    store?.setItem(key, id);
    changed();
    return store?.getItem(key) === id ? id : null;
  } catch {
    return null;
  }
}

/** Only the Allow handler, under the consent lock, may publish a grant. */
export function grantLiveAgent(
  userId: string,
  projectId: string,
  sequence: number,
  id: string
): boolean {
  const permission = consentStamp('live-agent', userId, projectId, sequence);
  if (
    !permission ||
    clickFences.get(userId + ':' + projectId) !==
      consentFence('live-agent', userId, projectId)
  )
    return false;
  try {
    storage()?.setItem(
      GRANT + userId + ':' + projectId,
      JSON.stringify({
        id,
        permission,
        sequence,
        route: LIVE_AGENT_CONSENT_ROUTE,
        copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION
      })
    );
    changed();
    return liveAgentGrant(userId, projectId, sequence) === id;
  } catch {
    return false;
  }
}
