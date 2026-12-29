/** Bounded state for one consent scope. Only v2 writers touch these keys.
 * Legacy floors/pins/remembered records remain intact in their old namespace.
 * An authenticated, explicitly requested Stop retires that entire namespace.
 * Web Locks serialize state replacement. A separate fixed-size fence changes
 * synchronously before a verified observation waits for the lock. A grant
 * binds both the committed state and fence, so pending persistence fails closed.
 */
import { CONSENT_SEQUENCE_CEILING } from '@openzcad/shared';
import {
  consentMinimumPermits,
  publishConsentMinimum
} from './consentFloorMarkers';
import type { GrantStorage } from './assistantConsentGrants';

export type ConsentKind = 'assistant' | 'live-agent';
export const CONSENT_STATE_PREFIX = 'openzcad:consent-state:v2:';
const FENCE = 'openzcad:consent-fence:v2:';
export interface ConsentGenerationState {
  consentGeneration: string;
  previousConsentGeneration: string;
  sequence: number;
  minimum: number;
  record: string;
  conflict: boolean;
  fence: string;
  /** Persisted before the request. A crash retries exactly this Stop. */
  pending?: { record: string; recordMac: string };
}
export const consentScope = (
  kind: ConsentKind,
  user: string,
  project: string
) => JSON.stringify([kind, user, project]);
export function consentStorage(): GrantStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
export function readConsentGeneration(
  kind: ConsentKind,
  user: string,
  project: string,
  storage = consentStorage()
): ConsentGenerationState | null {
  const raw = storage?.getItem(
    CONSENT_STATE_PREFIX + consentScope(kind, user, project)
  );
  if (!raw) return null;
  const state = JSON.parse(raw) as ConsentGenerationState;
  if (
    !/^[a-f0-9]{32}$/.test(state.consentGeneration) ||
    !Number.isSafeInteger(state.minimum) ||
    state.minimum < 1 ||
    state.minimum > CONSENT_SEQUENCE_CEILING + 1 ||
    !Number.isSafeInteger(state.sequence) ||
    state.sequence < 0 ||
    state.sequence > CONSENT_SEQUENCE_CEILING ||
    typeof state.record !== 'string' ||
    typeof state.fence !== 'string' ||
    typeof state.conflict !== 'boolean'
  )
    throw new Error('Unreadable project permission.');
  return state;
}
export function invalidateConsentGeneration(
  kind: ConsentKind,
  user: string,
  project: string,
  storage = consentStorage()
): string {
  const key = FENCE + consentScope(kind, user, project);
  const token = crypto.randomUUID();
  if (!storage) throw new Error('Browser storage is unavailable.');
  try {
    storage.setItem(key, token);
    if (storage.getItem(key) !== token) throw new Error();
  } catch {
    // Removal costs no quota and also invalidates every grant and pending click.
    storage.removeItem(key);
    throw new Error(
      'Browser storage is full or blocked. Free space and try again.'
    );
  }
  return token;
}
export function consentFence(
  kind: ConsentKind,
  user: string,
  project: string,
  storage = consentStorage()
): string | null {
  try {
    return storage?.getItem(FENCE + consentScope(kind, user, project)) ?? null;
  } catch {
    return null;
  }
}
export function consentStamp(
  kind: ConsentKind,
  user: string,
  project: string,
  sequence: number,
  storage = consentStorage()
): string | null {
  try {
    const state = readConsentGeneration(kind, user, project, storage);
    if (
      !state ||
      state.pending ||
      state.conflict ||
      sequence !== state.sequence ||
      sequence < state.minimum ||
      sequence > CONSENT_SEQUENCE_CEILING
    )
      return null;
    if (
      !storage ||
      !consentMinimumPermits(
        storage,
        consentScope(kind, user, project),
        state.consentGeneration,
        sequence
      )
    )
      return null;
    return storage.getItem(FENCE + consentScope(kind, user, project)) ===
      state.fence
      ? JSON.stringify([state.consentGeneration, state.fence, state.record])
      : null;
  } catch {
    return null;
  }
}
export async function withConsentState<T>(
  kind: ConsentKind,
  user: string,
  project: string,
  work: () => Promise<T> | T
): Promise<T> {
  if (!navigator.locks)
    throw new Error('Use a current browser to renew this project permission.');
  return navigator.locks.request(
    CONSENT_STATE_PREFIX + consentScope(kind, user, project),
    async () => work()
  );
}
export function storeConsentGeneration(
  kind: ConsentKind,
  user: string,
  project: string,
  state: ConsentGenerationState,
  storage = consentStorage()
): void {
  if (!storage) throw new Error('Browser storage is unavailable.');
  const key = CONSENT_STATE_PREFIX + consentScope(kind, user, project);
  const value = JSON.stringify(state);
  try {
    storage.setItem(key, value);
    if (storage.getItem(key) !== value) throw new Error();
  } catch (error) {
    storage.removeItem(FENCE + consentScope(kind, user, project));
    throw error;
  }
}
/** The record is authenticated before this call, including its scope/ceiling.
 * The first record at a sequence stays remembered. Conflicts remain blocked
 * until explicit authenticated retirement into another generation.
 */
export async function observeConsentGeneration(
  kind: ConsentKind,
  user: string,
  project: string,
  record: { consentGeneration: string; sequence: number; allowed: boolean },
  encoded: string,
  storage = consentStorage()
): Promise<boolean> {
  const before = readConsentGeneration(kind, user, project, storage);
  if (before && before.consentGeneration !== record.consentGeneration) {
    invalidateConsentGeneration(kind, user, project, storage);
    return false;
  }
  if (!before || before.consentGeneration !== record.consentGeneration)
    return false;
  const minimum = record.sequence + (record.allowed ? 0 : 1);
  if (!storage) return false;
  publishConsentMinimum(
    storage,
    consentScope(kind, user, project),
    record.consentGeneration,
    minimum
  );
  const fence =
    before.record !== encoded &&
    (!record.allowed || before.sequence === record.sequence)
      ? invalidateConsentGeneration(kind, user, project, storage)
      : before.fence;
  return withConsentState(kind, user, project, () => {
    const now = readConsentGeneration(kind, user, project, storage);
    if (!now || now.consentGeneration !== record.consentGeneration)
      return false;
    const conflict =
      now.conflict ||
      (now.sequence === record.sequence && now.record !== encoded);
    const stale = record.sequence < now.sequence;
    storeConsentGeneration(
      kind,
      user,
      project,
      {
        ...now,
        minimum: Math.max(now.minimum, minimum),
        conflict,
        sequence: Math.max(now.sequence, record.sequence),
        record: stale || conflict ? now.record : encoded,
        fence
      },
      storage
    );
    return !now.pending && !stale && !conflict;
  });
}
