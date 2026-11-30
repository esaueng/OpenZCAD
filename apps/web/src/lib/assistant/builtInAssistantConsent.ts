/**
 * The signed-in account's answer to the built-in assistant's opt-in, read
 * from and written to its own server record
 * (`/api/settings/assistant-data-consent`), never the settings document.
 * Nothing here is cached on the device across sessions and nothing rides a
 * settings save or the upload when an account signs in, so each account
 * answers for itself: a newly signed-in account starts unasked.
 *
 * One store per page, keyed by account, so the assistant panel and
 * Settings › AI Assistant read and change the same answer.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  currentAssistantDataConsent,
  type AssistantDataConsent
} from '@openzcad/shared';
import { api } from '../api';

export interface BuiltInAssistantConsentState {
  /** Null until the account's answer has been read. */
  consent: AssistantDataConsent | null;
  /** Why the last read or save failed, for the account to see. */
  error: string | null;
  saving: boolean;
}

const EMPTY: BuiltInAssistantConsentState = {
  consent: null,
  error: null,
  saving: false
};

const entries = new Map<string, BuiltInAssistantConsentState>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function set(account: string, next: Partial<BuiltInAssistantConsentState>) {
  entries.set(account, { ...(entries.get(account) ?? EMPTY), ...next });
  for (const listener of listeners) listener();
}

function load(account: string): Promise<void> {
  const pending = loading.get(account);
  if (pending) return pending;
  const started = api
    .getAssistantDataConsent()
    .then(
      (record) =>
        set(account, {
          consent: currentAssistantDataConsent(record),
          error: null
        }),
      () =>
        set(account, {
          error: 'Couldn’t check whether this account uses the built-in AI.'
        })
    )
    .finally(() => loading.delete(account));
  loading.set(account, started);
  return started;
}

/**
 * Stores the account's explicit answer. A "Don't use AI" applies on this
 * device at once, even before the server has it; "Use AI" applies only once
 * the server has stored it. True when the server stored it.
 */
export async function chooseBuiltInAssistantConsent(
  account: string,
  allowed: boolean
): Promise<boolean> {
  const previous = entries.get(account)?.consent ?? null;
  set(account, {
    saving: true,
    error: null,
    ...(allowed ? {} : { consent: 'declined' })
  });
  try {
    const record = await api.saveAssistantDataConsent({
      consent: allowed ? 'allowed' : 'declined',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION
    });
    set(account, {
      consent: currentAssistantDataConsent(record),
      saving: false
    });
    return true;
  } catch {
    set(account, {
      saving: false,
      ...(allowed ? { consent: previous } : {}),
      error: allowed
        ? 'Couldn’t save your answer. Nothing was sent; try again.'
        : 'Turned off on this device, but couldn’t save it to your account. Try again.'
    });
    return false;
  }
}

/**
 * The account refused a request for want of the opt-in (perhaps answered
 * "Don't use AI" on another device): read its answer again.
 */
export function refreshBuiltInAssistantConsent(account: string | null) {
  if (!account) return;
  void load(account);
}

/** For tests: forget every account's answer. */
export function resetBuiltInAssistantConsentStore() {
  entries.clear();
  loading.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The account's answer, read while `active` (a signed-in account on the
 * built-in assistant). Without an account it stays null: there is nothing
 * to ask, and the Worker serves the built-in assistant only to accounts.
 */
export function useBuiltInAssistantConsent(
  account: string | null | undefined,
  active: boolean
): BuiltInAssistantConsentState & {
  choose(allowed: boolean): Promise<boolean>;
} {
  const key = account ?? null;
  const state = useSyncExternalStore(
    subscribe,
    () => (key ? (entries.get(key) ?? EMPTY) : EMPTY),
    () => EMPTY
  );
  const known = state.consent !== null;
  useEffect(() => {
    if (key && active && !known) void load(key);
  }, [key, active, known]);
  const choose = useCallback(
    (allowed: boolean) =>
      key
        ? chooseBuiltInAssistantConsent(key, allowed)
        : Promise.resolve(false),
    [key]
  );
  return { ...state, choose };
}
