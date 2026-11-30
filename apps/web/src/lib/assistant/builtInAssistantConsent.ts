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
 *
 * "Don't use AI" takes effect on this device at once (review round 5): it
 * blocks every send and aborts, through the account's send signal
 * ({@link builtInAssistantSendSignal}), every built-in request in progress
 * or queued, before its save starts. The server always applies a decline
 * over an answer the account holds (no ticket, no revision), so it can
 * fail only on a network or server error; until the server has confirmed
 * it, nothing is sent. Where the account has no record, the decline starts
 * one only with the last read's ticket (review round 6); without it the
 * account stays unanswered and is asked again.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  currentAssistantDataConsent,
  type AssistantCredentialSource,
  type AssistantDataConsent,
  type AssistantDataConsentRecord,
  type AssistantDataConsentTicketedRecord,
  type AssistantIntendedRoute
} from '@openzcad/shared';
import { api, ApiError } from '../api';
import {
  ASSISTANT_OPT_IN_DECLINED_HERE,
  ASSISTANT_OPT_IN_PENDING,
  ASSISTANT_PERSONAL_KEY_SWITCH_PENDING
} from './dataConsentCopy';

export interface BuiltInAssistantConsentState {
  /**
   * The answer the server holds, null until it has been read. Never set
   * ahead of the server: a "Don't use AI" that has not been saved yet is
   * `declining`, and the account's answer reads as the server holds it.
   */
  consent: AssistantDataConsent | null;
  /**
   * "Don't use AI" was given on this device and the server has not
   * confirmed it yet (it is saving, or its save failed): the built-in AI is
   * off here meanwhile, and nothing is sent to it.
   */
  declining: boolean;
  /** A "Don't use AI" is on its way to the server ("Saving…"). */
  declineSaving: boolean;
  /** The record's revision, which the next answer is based on. */
  revision: number;
  /**
   * The record (or its one-time ticket) is known to be out of date and is
   * being read again: no answer is sent, Try again included, until it has
   * been.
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
  /**
   * The last read failed and nothing newer has been read since: Reload
   * (`reload()`) reads again, so the controls are never stuck.
   */
  readFailed: boolean;
}

const EMPTY: BuiltInAssistantConsentState = {
  consent: null,
  declining: false,
  declineSaving: false,
  revision: 0,
  stale: false,
  error: null,
  saving: false,
  failedChoice: null,
  readFailed: false
};

const READ_FAILED = 'Couldn’t check whether this account uses the built-in AI.';
const CONFLICT =
  'Your answer changed in another tab or on another device. Check it and choose again.';
/** A "Don't use AI" whose save failed: only a network or server error. */
const DECLINE_FAILED =
  'Couldn’t save “Don’t use AI” to your account. The built-in AI stays off on this device and nothing is sent; try again.';
/** The answer's one-time ticket was refused: read again and choose again. */
const CHOOSE_AGAIN = 'Your answer wasn’t saved. Check it and choose again.';
const ACCOUNT_CHANGED =
  'Another account is signed in now. Reloading OpenZCAD for it…';

const entries = new Map<string, BuiltInAssistantConsentState>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
/** Per account, the "Don't use AI" on its way to the server. */
const declines = new Map<string, Promise<boolean>>();
/**
 * Per account, how many times "Don't use AI" was given on this page: a
 * "Use AI" whose save settles after a later decline leaves that decline's
 * state alone.
 */
const declineEpochs = new Map<string, number>();
/**
 * Per account, the signal every built-in request is sent under. A decline
 * (or a record read that no longer allows AI) aborts it and starts a new
 * one, so whatever was in progress or queued stops where it is: the
 * stream's fetch, a native credential being readied, a retry after a 401
 * and the stream's own retry all check it immediately before they send.
 */
const sendControllers = new Map<string, AbortController>();

/**
 * The signal a built-in request for `account` is sent under, as it is
 * now. Aborted the moment the account says "Don't use AI" on this page.
 */
export function builtInAssistantSendSignal(account: string): AbortSignal {
  let controller = sendControllers.get(account);
  if (!controller) {
    controller = new AbortController();
    sendControllers.set(account, controller);
  }
  return controller.signal;
}

/** Aborts every built-in request of `account` in progress or queued. */
function tripBuiltInAssistantSends(account: string) {
  const controller = sendControllers.get(account);
  sendControllers.delete(account);
  controller?.abort(
    new DOMException(
      'The built-in AI was turned off. Nothing more was sent.',
      'AbortError'
    )
  );
}

/**
 * Per account, what the shown record came with: its one-time ticket, which
 * the next answer presents, and the order of the response it came in.
 */
interface Applied {
  ticket: string | null;
  /** The shown record's revision; -1 before any. */
  revision: number;
  /** The sequence number of the response it came from. */
  seq: number;
}
const applied = new Map<string, Applied>();
/**
 * Orders responses: a read takes the next number when it starts, and a
 * write's response (a stored answer or a 409's record) when it arrives.
 */
let sequence = 0;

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

function appliedFor(account: string): Applied {
  return applied.get(account) ?? { ticket: null, revision: -1, seq: 0 };
}

function validTicket(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Takes a record the server returned, unless the client already shows a
 * newer one. A read is older when it started before the response the shown
 * record came in and holds no later revision: a read that resolves after
 * a 409 (or a stored answer) never overwrites it. A read that started
 * later saw the server after that response, so it stands whatever its
 * revision (lower only after the record was erased). A write's response
 * stands unless the shown record has a later revision. True when taken.
 */
function apply(
  account: string,
  record: AssistantDataConsentRecord,
  ticket: string | null,
  source: { read: number } | 'write',
  extra: Partial<BuiltInAssistantConsentState> = {}
): boolean {
  const revision = Number.isSafeInteger(record.revision) ? record.revision : 0;
  const shown = appliedFor(account);
  const seq = source === 'write' ? ++sequence : source.read;
  const newer =
    source === 'write'
      ? revision >= shown.revision
      : revision > shown.revision || seq > shown.seq;
  if (!newer) return false;
  applied.set(account, { ticket, revision, seq: Math.max(seq, shown.seq) });
  const consent = currentAssistantDataConsent(record);
  // Declined elsewhere, or no longer allowed for any reason: whatever this
  // page still has on its way to the built-in AI stops.
  if (consent !== 'allowed') tripBuiltInAssistantSends(account);
  // A failed answer the account now holds anyway (given in another tab,
  // say) is resolved: nothing is left to retry. A decline still saving
  // waits for its own response.
  const current = entries.get(account);
  const failed = current?.failedChoice ?? null;
  const resolved =
    failed !== null &&
    consent === (failed ? 'allowed' : 'declined') &&
    !declines.has(account);
  set(account, {
    consent,
    revision,
    // Without a ticket no answer can be taken: read again first.
    stale: ticket === null,
    readFailed: false,
    ...extra,
    ...(resolved ? { failedChoice: null, error: null, declining: false } : {})
  });
  return true;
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
 * Reads the account's answer and a fresh one-time ticket for answering
 * it. `keepError` keeps a save's error on show (a conflict's, say) while
 * the record it is about is read again. `fresh` starts a new read even
 * while one is on its way: that one started before whatever made this one
 * necessary, and may come back older than what is shown.
 */
function load(
  account: string,
  { keepError = false, fresh = false } = {}
): Promise<void> {
  const pending = loading.get(account);
  if (pending && !fresh) return pending;
  const seq = ++sequence;
  // Done before the response is taken, so what it sets off (a record
  // without a ticket, say) can start a read of its own.
  const settle = () => {
    if (loading.get(account) === started) loading.delete(account);
  };
  const started: Promise<void> = api.getAssistantDataConsent(account).then(
    (record: AssistantDataConsentTicketedRecord) => {
      settle();
      const shownError = entries.get(account)?.error ?? null;
      apply(
        account,
        record,
        validTicket(record.ticket),
        { read: seq },
        {
          // A read's own failure is over once a read succeeds.
          error: keepError && shownError !== READ_FAILED ? shownError : null
        }
      );
    },
    (error: unknown) => {
      settle();
      if (isAccountMismatch(error)) {
        set(account, { error: ACCOUNT_CHANGED });
        accountChanged();
        return;
      }
      // A failure of a read older than what is shown changes nothing.
      if (seq < appliedFor(account).seq) return;
      // A save's error stays on show: it says what the account holds.
      const shownError = entries.get(account)?.error ?? null;
      set(account, {
        error: keepError && shownError ? shownError : READ_FAILED,
        readFailed: true
      });
    }
  );
  loading.set(account, started);
  return started;
}

/**
 * "Don't use AI", for the account it was shown to. Before anything is
 * awaited it aborts every built-in request of the account in progress or
 * queued and marks the account `declining`, which blocks every send; then
 * it saves the decline, which needs no ticket and no revision. Until the
 * server confirms it the built-in AI stays off here: a failed save keeps
 * `declining`, says so, and keeps the decline for Try again. A decline
 * already saving is not sent twice. True when the server stored it.
 */
function declineBuiltInAssistant(account: string): Promise<boolean> {
  tripBuiltInAssistantSends(account);
  declineEpochs.set(account, (declineEpochs.get(account) ?? 0) + 1);
  const pending = declines.get(account);
  if (pending) return pending;
  set(account, {
    declining: true,
    declineSaving: true,
    saving: true,
    error: null
  });
  // The last read's ticket, if this page still holds one: the server needs
  // it only to start a record the account does not have yet. It stays
  // held: a stored decline replaces it, and one that reached the server
  // has invalidated it, which a later answer's refusal reports.
  const { ticket } = appliedFor(account);
  const run = (async () => {
    try {
      const record = await api.saveAssistantDataConsent({
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: account,
        ...(ticket === null ? {} : { ticket })
      });
      declines.delete(account);
      if (currentAssistantDataConsent(record) !== 'declined') {
        // The account has no record to decline over and this page held no
        // ticket the server would start one with (review round 6): nothing
        // was stored, and the account is unanswered, which blocks the
        // built-in AI as a decline would. The choice is asked again, with
        // a fresh read's ticket.
        apply(account, record, null, 'write');
        set(account, {
          declining: false,
          declineSaving: false,
          saving: false,
          stale: true,
          failedChoice: null,
          error: CHOOSE_AGAIN
        });
        await load(account, { keepError: true, fresh: true });
        return false;
      }
      apply(account, record, validTicket(record.ticket), 'write');
      set(account, {
        declining: false,
        declineSaving: false,
        saving: false,
        error: null,
        failedChoice: null
      });
      return true;
    } catch (error) {
      declines.delete(account);
      if (isAccountMismatch(error)) {
        // Another account signed in since this choice was shown: the page
        // reloads for it. Nothing is sent meanwhile.
        set(account, {
          declineSaving: false,
          saving: false,
          failedChoice: null,
          error: ACCOUNT_CHANGED
        });
        accountChanged();
        return false;
      }
      // Only a network or server error: the server takes every decline.
      set(account, {
        declineSaving: false,
        saving: false,
        failedChoice: false,
        error: DECLINE_FAILED
      });
      return false;
    }
  })();
  declines.set(account, run);
  return run;
}

/**
 * Stores the account's explicit answer, for the account it was shown to.
 * "Don't use AI" applies at once ({@link declineBuiltInAssistant}). "Use
 * AI" is based on the revision last read and presents that read's
 * one-time ticket, and nothing changes on this device until the server
 * has stored it; `failedChoice` keeps a failed answer for Try again.
 * Nothing is ever resent on its own: a refused ticket or a conflict reads
 * the record again (or takes it from the 409) and the account chooses
 * again. Only one "Use AI" is saved at a time, and never while a decline
 * is saving. True when the server stored it.
 */
export async function chooseBuiltInAssistantConsent(
  account: string,
  allowed: boolean
): Promise<boolean> {
  if (!allowed) return declineBuiltInAssistant(account);
  const current = entries.get(account) ?? EMPTY;
  const { ticket } = appliedFor(account);
  // Not read yet, another answer (a decline included) still on its way,
  // or a record or ticket known to be out of date: nothing is sent, so
  // answers reach the server one at a time, in the order they were given,
  // each based on the record it saw.
  if (current.saving || current.stale || current.consent === null) {
    return false;
  }
  if (ticket === null) {
    set(account, { stale: true });
    void load(account, { fresh: true });
    return false;
  }
  // The ticket is used by this answer whatever comes of it.
  applied.set(account, { ...appliedFor(account), ticket: null });
  set(account, { saving: true, error: null });
  const epoch = declineEpochs.get(account) ?? 0;
  // A "Don't use AI" given since this answer was sent stands: this one's
  // outcome changes nothing the decline set.
  const superseded = () => (declineEpochs.get(account) ?? 0) !== epoch;
  const settledSaving = () => ({ saving: declines.has(account) });
  try {
    const record = await api.saveAssistantDataConsent({
      consent: 'allowed',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      accountId: account,
      expectedRevision: current.revision,
      ticket
    });
    apply(account, record, validTicket(record.ticket), 'write');
    set(
      account,
      superseded()
        ? settledSaving()
        : {
            saving: false,
            error: null,
            failedChoice: null,
            // A later explicit "Use AI" replaces a decline that failed.
            declining: false
          }
    );
    return !superseded();
  } catch (error) {
    if (superseded()) {
      // The decline given since decides; this answer is simply dropped,
      // and the record is read again for the next one.
      set(account, { ...settledSaving(), stale: true });
      await load(account, { keepError: true, fresh: true });
      return false;
    }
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
      // one is offered again against it, based on the record and ticket
      // the refusal reports at once; it wins over any older read still on
      // its way. Without them, Try again waits for a fresh read.
      const record = conflictRecord(error);
      const nextTicket = validTicket(error.details?.ticket);
      const took = record ? apply(account, record, nextTicket, 'write') : false;
      const holds = record ? currentAssistantDataConsent(record) : null;
      // The account already holds this very answer: nothing is left to do.
      const settled = took && holds === 'allowed';
      set(account, {
        saving: false,
        failedChoice: settled ? null : true,
        error: settled ? null : CONFLICT,
        ...(took ? {} : { stale: true })
      });
      if (!took || nextTicket === null) {
        await load(account, { keepError: true, fresh: true });
      }
      return false;
    }
    if (
      error instanceof ApiError &&
      error.code === ASSISTANT_DATA_CONSENT_TICKET_CODE
    ) {
      // The ticket was not one the server would take (used, expired, or
      // the session changed under it): read again, and the account
      // chooses again. The answer is kept on show, never resent.
      set(account, {
        saving: false,
        stale: true,
        failedChoice: true,
        error: CHOOSE_AGAIN
      });
      await load(account, { keepError: true, fresh: true });
      return false;
    }
    set(account, {
      saving: false,
      failedChoice: true,
      // The ticket is spent: the next answer needs a fresh read's.
      stale: true,
      error: 'Couldn’t save your answer. Nothing was sent; try again.'
    });
    await load(account, { keepError: true, fresh: true });
    return false;
  }
}

/**
 * The one decision whether built-in AI may send a request for this
 * account now. Every send path asks it, through the assistant panel's
 * gate: the composer, Try again, a smaller retry, a question card's Send,
 * a drawing sent from the keyboard, and the stream's own retry. Only an
 * answer the server holds as "Use AI", for this account, with nothing of
 * the account's own unresolved: no "Don't use AI" that failed or lost, no
 * answer being saved, and no record being read again.
 */
export function builtInAssistantMaySend(
  state: Pick<
    BuiltInAssistantConsentState,
    'consent' | 'failedChoice' | 'saving' | 'stale'
  > &
    Partial<Pick<BuiltInAssistantConsentState, 'declining'>>
): boolean {
  return (
    state.consent === 'allowed' &&
    state.declining !== true &&
    state.failedChoice === null &&
    !state.saving &&
    !state.stale
  );
}

/**
 * {@link builtInAssistantMaySend} for `account` as the store holds it at
 * this very moment, not as the last render saw it: what a send asks
 * immediately before it goes.
 */
export function builtInAssistantMaySendNow(account: string): boolean {
  return builtInAssistantMaySend(entries.get(account) ?? EMPTY);
}

/** Whether "Don't use AI" was given here and is not confirmed yet. */
export function builtInAssistantDecliningNow(account: string): boolean {
  return (entries.get(account) ?? EMPTY).declining;
}

/**
 * Which assistant a request from this page reaches, as the Worker decides
 * it: from the account's saved settings, not this device's selection.
 * `switching-to-personal`: a personal key is selected here, but the
 * account's settings the Worker reads do not say so yet (the save is on
 * its way, stalled or failed, or the account's settings are not read
 * yet), so a request would still reach the built-in AI. Signed out there
 * is no built-in AI to reach: the Worker serves it only to accounts.
 */
export type BuiltInAssistantRoute =
  'signed-out' | 'built-in' | 'switching-to-personal' | 'personal';

export function builtInAssistantRoute({
  account,
  selected,
  saved
}: {
  account: string | null | undefined;
  /** This device's selection (`appSettings.assistant.credentialSource`). */
  selected: AssistantCredentialSource;
  /**
   * The account's saved selection, as the last settings response from the
   * server holds it; null while unknown.
   */
  saved: AssistantCredentialSource | null | undefined;
}): BuiltInAssistantRoute {
  if (!account) return 'signed-out';
  if (selected === 'deployment') return 'built-in';
  return saved === 'personal' ? 'personal' : 'switching-to-personal';
}

/**
 * The assistant panel's live gate on the built-in AI, read at the moment
 * of each send rather than from the last render.
 */
export interface BuiltInAssistantSendGate {
  /** Why nothing may go to the built-in AI now, or null when it may. */
  refusal(): string | null;
  /**
   * The signal a request sent now goes under: aborted the moment the
   * account says "Don't use AI" on this page. Null when the request would
   * not reach the built-in AI.
   */
  signal(): AbortSignal | null;
  /**
   * The route a request sent now states to the Worker
   * (`assistantStream.ts`'s `intendedRoute`), as {@link refusal} judged it:
   * `personal` only once the account's saved settings select the personal
   * key, `builtin` otherwise, signed out included (the Worker serves an
   * anonymous caller only the built-in AI). The Worker refuses a request
   * whose stated route its saved settings do not select, so a tab whose
   * copy of them is out of date reaches neither provider.
   */
  intendedRoute(): AssistantIntendedRoute;
}

/**
 * The gate, reading the account and both selections fresh on every call
 * (`read`), so a switch or a decline made since the last render counts.
 * The built-in gate stays in force until a switch to a personal key has
 * been saved to the account's settings: until then the Worker would still
 * use the built-in AI, so nothing is sent at all.
 */
export function createBuiltInAssistantSendGate(
  read: () => Parameters<typeof builtInAssistantRoute>[0]
): BuiltInAssistantSendGate {
  return {
    refusal() {
      const input = read();
      const route = builtInAssistantRoute(input);
      if (route === 'signed-out' || route === 'personal') return null;
      if (route === 'switching-to-personal') {
        return ASSISTANT_PERSONAL_KEY_SWITCH_PENDING;
      }
      const account = input.account as string;
      if (builtInAssistantDecliningNow(account)) {
        return ASSISTANT_OPT_IN_DECLINED_HERE;
      }
      return builtInAssistantMaySendNow(account)
        ? null
        : `${ASSISTANT_OPT_IN_PENDING} Nothing was sent.`;
    },
    signal() {
      const input = read();
      const route = builtInAssistantRoute(input);
      return route === 'built-in' || route === 'switching-to-personal'
        ? builtInAssistantSendSignal(input.account as string)
        : null;
    },
    intendedRoute() {
      return builtInAssistantRoute(read()) === 'personal'
        ? 'personal'
        : 'builtin';
    }
  };
}

/**
 * Whether the panel still asks: anything but {@link builtInAssistantMaySend}.
 * The account has not allowed the built-in AI, or its own "Don't use AI"
 * was not saved (another tab turned AI on first, say), or an answer is
 * being saved or read again. That decline is never dropped in silence:
 * the card stays, with what happened and Try again, and nothing sends.
 */
export function builtInAssistantOptInPending(
  state: Pick<
    BuiltInAssistantConsentState,
    'consent' | 'failedChoice' | 'saving' | 'stale'
  > &
    Partial<Pick<BuiltInAssistantConsentState, 'declining'>>
): boolean {
  return !builtInAssistantMaySend(state);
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
export function refreshBuiltInAssistantConsent(
  account: string | null,
  { fresh = false }: { fresh?: boolean } = {}
) {
  if (!account) return;
  void load(account, { fresh });
}

/** Reads the account's answer again after a failed read (Reload). */
export function reloadBuiltInAssistantConsent(account: string | null) {
  if (!account) return Promise.resolve();
  // A failed answer's error stays until it is resolved.
  const keepError = (entries.get(account)?.failedChoice ?? null) !== null;
  return load(account, { keepError, fresh: true });
}

/** For tests: forget every account's answer. */
export function resetBuiltInAssistantConsentStore() {
  entries.clear();
  loading.clear();
  applied.clear();
  declines.clear();
  declineEpochs.clear();
  for (const account of [...sendControllers.keys()]) {
    tripBuiltInAssistantSends(account);
  }
  sequence = 0;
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
  /** Reads the account's answer again, after a failed read. */
  reload(): Promise<void>;
} {
  const key = account ?? null;
  const state = useSyncExternalStore(
    subscribe,
    () => (key ? (entries.get(key) ?? EMPTY) : EMPTY),
    () => EMPTY
  );
  const known = state.consent !== null;
  const stale = state.stale;
  const readFailed = state.readFailed;
  // A failed read waits for Reload rather than looping.
  useEffect(() => {
    if (key && active && (!known || stale) && !readFailed) {
      void load(key, { keepError: stale });
    }
  }, [key, active, known, stale, readFailed]);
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
  const reload = useCallback(() => reloadBuiltInAssistantConsent(key), [key]);
  return { ...state, choose, retry, reload };
}
