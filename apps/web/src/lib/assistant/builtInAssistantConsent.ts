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
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  currentAssistantDataConsent,
  type AssistantDataConsent,
  type AssistantDataConsentRecord
} from '@openzcad/shared';
import { api, ApiError } from '../api';

export interface BuiltInAssistantConsentState {
  /**
   * The answer the server holds, null until it has been read. Never set
   * ahead of the server: a "Don't use AI" that has not been saved leaves
   * the account's answer as it was, and says so in `error`.
   */
  consent: AssistantDataConsent | null;
  /** The record's revision, which the next answer is based on. */
  revision: number;
  /**
   * The revision is known to be out of date (a conflict that did not say
   * what the record now holds) and is being read again: no answer is sent,
   * Try again included, until it has been.
   */
  stale: boolean;
  /** Why the last read or save failed, for the account to see. */
  error: string | null;
  /** An answer is being saved: no other answer is taken meanwhile. */
  saving: boolean;
  /**
   * The answer whose save failed (true for "Use AI"), which Try again
   * sends again; null when there is nothing to retry.
   */
  failedChoice: boolean | null;
}

const EMPTY: BuiltInAssistantConsentState = {
  consent: null,
  revision: 0,
  stale: false,
  error: null,
  saving: false,
  failedChoice: null
};

const READ_FAILED = 'Couldn’t check whether this account uses the built-in AI.';
const CONFLICT =
  'Your answer changed in another tab or on another device. Check it and choose again.';
/** A "Don't use AI" that lost to a "Use AI" given elsewhere first. */
const DECLINE_OVERRULED =
  'AI was turned on from another tab or device. Your choice wasn’t saved.';
const ACCOUNT_CHANGED =
  'Another account is signed in now. Reloading OpenZCAD for it…';

const entries = new Map<string, BuiltInAssistantConsentState>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

/**
 * What happens when the server reports that another account is signed in
 * than the one this page shows (it signed in in another tab): the page
 * reloads for it, so nothing here answers for or shows the wrong account.
 */
let accountChanged: () => void = () => window.location.reload();

/** For tests: replace the reload. Returns the restore. */
export function setBuiltInAssistantAccountChangedHandler(
  handler: () => void
): () => void {
  const previous = accountChanged;
  accountChanged = handler;
  return () => {
    accountChanged = previous;
  };
}

function set(account: string, next: Partial<BuiltInAssistantConsentState>) {
  entries.set(account, { ...(entries.get(account) ?? EMPTY), ...next });
  for (const listener of listeners) listener();
}

function fromRecord(record: AssistantDataConsentRecord) {
  return {
    consent: currentAssistantDataConsent(record),
    revision: Number.isSafeInteger(record.revision) ? record.revision : 0
  };
}

/** The record a conflict's body reports the account now holds, if valid. */
function conflictRecord(error: ApiError): AssistantDataConsentRecord | null {
  const current = error.details?.current as
    Partial<AssistantDataConsentRecord> | undefined;
  if (
    !current ||
    typeof current !== 'object' ||
    (current.consent !== 'allowed' &&
      current.consent !== 'declined' &&
      current.consent !== 'unasked') ||
    typeof current.version !== 'number' ||
    !Number.isSafeInteger(current.revision) ||
    (current.revision ?? -1) < 0
  ) {
    return null;
  }
  return current as AssistantDataConsentRecord;
}

function isAccountMismatch(error: unknown) {
  return (
    error instanceof ApiError &&
    error.code === ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
  );
}

/**
 * Reads the account's answer. `keepError` keeps a save's error on show (a
 * conflict's, say) while the record it is about is read again.
 */
function load(account: string, keepError = false): Promise<void> {
  const pending = loading.get(account);
  if (pending) return pending;
  const started = api
    .getAssistantDataConsent(account)
    .then(
      (record) =>
        set(account, {
          ...fromRecord(record),
          stale: false,
          ...(keepError ? {} : { error: null })
        }),
      (error: unknown) => {
        if (isAccountMismatch(error)) {
          set(account, { error: ACCOUNT_CHANGED });
          accountChanged();
          return;
        }
        set(account, { error: READ_FAILED });
      }
    )
    .finally(() => loading.delete(account));
  loading.set(account, started);
  return started;
}

/**
 * Stores the account's explicit answer, for the account it was shown to
 * and based on the revision last read. Nothing changes on this device
 * until the server has stored it: a failed "Don't use AI" leaves the
 * account's answer as the server holds it, shown with the error, and
 * `failedChoice` keeps the answer for Try again. Only one answer is saved
 * at a time. True when the server stored it.
 */
export async function chooseBuiltInAssistantConsent(
  account: string,
  allowed: boolean
): Promise<boolean> {
  const current = entries.get(account) ?? EMPTY;
  // Not read yet, another answer still on its way, or a revision known to
  // be out of date: nothing is sent, so answers reach the server one at a
  // time, in the order they were given, each based on the record it saw.
  if (current.saving || current.stale || current.consent === null) {
    return false;
  }
  set(account, { saving: true, error: null });
  try {
    const record = await api.saveAssistantDataConsent({
      consent: allowed ? 'allowed' : 'declined',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      accountId: account,
      expectedRevision: current.revision
    });
    set(account, {
      ...fromRecord(record),
      saving: false,
      error: null,
      failedChoice: null
    });
    return true;
  } catch (error) {
    if (isAccountMismatch(error)) {
      // Another account signed in since this choice was shown: it is not
      // this page's to answer, and the page reloads for it.
      set(account, {
        saving: false,
        failedChoice: null,
        error: ACCOUNT_CHANGED
      });
      accountChanged();
      return false;
    }
    if (
      error instanceof ApiError &&
      error.code === ASSISTANT_DATA_CONSENT_CONFLICT_CODE
    ) {
      // Another tab or device answered first: its answer stands, and this
      // one is offered again against it, based on the record the refusal
      // reports at once. Without one, Try again waits for a fresh read.
      const record = conflictRecord(error);
      const fresh = record ? fromRecord(record) : null;
      set(account, {
        ...(fresh ?? {}),
        stale: fresh === null,
        saving: false,
        failedChoice: allowed,
        // A decline that lost to "Use AI" says so: the assistant is on for
        // the account, and this choice did not change that.
        error:
          !allowed && fresh?.consent === 'allowed'
            ? DECLINE_OVERRULED
            : CONFLICT
      });
      if (!fresh) await load(account, true);
      return false;
    }
    set(account, {
      saving: false,
      failedChoice: allowed,
      error: allowed
        ? 'Couldn’t save your answer. Nothing was sent; try again.'
        : current.consent === 'allowed'
          ? 'Couldn’t turn off the built-in AI: it is still on for your account. Try again.'
          : 'Couldn’t save “Don’t use AI” to your account. Nothing is sent meanwhile; try again.'
    });
    return false;
  }
}

/**
 * Whether the panel still asks: the account has not allowed the built-in
 * AI, or its own "Don't use AI" was not saved (another tab turned AI on
 * first, say). That decline is never dropped in silence: the card stays,
 * with what happened and Try again, and the composer stays off.
 */
export function builtInAssistantOptInPending(
  state: Pick<BuiltInAssistantConsentState, 'consent' | 'failedChoice'>
): boolean {
  return state.consent !== 'allowed' || state.failedChoice === false;
}

/** Sends the answer whose save failed again, never its opposite. */
export function retryBuiltInAssistantConsent(account: string) {
  const failed = entries.get(account)?.failedChoice ?? null;
  return failed === null
    ? Promise.resolve(false)
    : chooseBuiltInAssistantConsent(account, failed);
}

/**
 * An answer from the assistant panel's card, or its Try again. A saved
 * "Don't use AI" also turns the built-in assistant off; until the server
 * has it, the panel stays open with the save error, and the assistant is
 * not treated as off while the account still has it on.
 *
 * `builtInSelected` says whether the built-in assistant is the selected
 * one. It is read when the answer is given and again once it is saved: a
 * decline answered for the built-in assistant never turns off a personal
 * key the user switched to while it was saving.
 */
export async function answerBuiltInAssistantFromPanel(
  consent: {
    choose(allowed: boolean): Promise<boolean>;
    failedChoice: boolean | null;
  },
  answer: boolean | 'retry',
  assistant: {
    builtInSelected(): boolean;
    turnOffBuiltIn(): void;
  }
): Promise<boolean> {
  const allowed = answer === 'retry' ? consent.failedChoice : answer;
  if (allowed === null) return false;
  const answeredForBuiltIn = assistant.builtInSelected();
  const saved = await consent.choose(allowed);
  if (saved && !allowed && answeredForBuiltIn && assistant.builtInSelected()) {
    assistant.turnOffBuiltIn();
  }
  return saved;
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
  /** Sends the answer whose save failed again. */
  retry(): Promise<boolean>;
} {
  const key = account ?? null;
  const state = useSyncExternalStore(
    subscribe,
    () => (key ? (entries.get(key) ?? EMPTY) : EMPTY),
    () => EMPTY
  );
  const known = state.consent !== null;
  const stale = state.stale;
  useEffect(() => {
    if (key && active && (!known || stale)) void load(key, stale);
  }, [key, active, known, stale]);
  const choose = useCallback(
    (allowed: boolean) =>
      key
        ? chooseBuiltInAssistantConsent(key, allowed)
        : Promise.resolve(false),
    [key]
  );
  const retry = useCallback(
    () => (key ? retryBuiltInAssistantConsent(key) : Promise.resolve(false)),
    [key]
  );
  return { ...state, choose, retry };
}
