import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  type AssistantDataConsentTicketedRecord
} from '@openzcad/shared';
import { api, ApiError } from '../api';
import {
  answerBuiltInAssistantFromPanel,
  builtInAssistantMaySend,
  builtInAssistantOptInPending,
  refreshBuiltInAssistantConsent,
  resetBuiltInAssistantConsentStore,
  setBuiltInAssistantAccountChangedHandler,
  useBuiltInAssistantConsent
} from './builtInAssistantConsent';

/**
 * The built-in assistant's opt-in on the client: each account's own server
 * record, read per account, so one account's answer never stands for
 * another's on a shared device (review round 1, finding 2).
 */

// Each read (and stored answer) carries the one-time ticket its answer
// presents.
const ALLOWED: AssistantDataConsentTicketedRecord = {
  consent: 'allowed',
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  updatedAt: 1,
  revision: 1,
  ticket: 'ticket-allowed'
};
const DECLINED: AssistantDataConsentTicketedRecord = {
  ...ALLOWED,
  consent: 'declined',
  revision: 2,
  ticket: 'ticket-declined'
};
const UNASKED: AssistantDataConsentTicketedRecord = {
  consent: 'unasked',
  version: 0,
  updatedAt: null,
  revision: 0,
  ticket: 'ticket-unasked'
};
const answer = (
  consent: 'allowed' | 'declined',
  expectedRevision: number,
  accountId = 'user_a',
  ticket: unknown = expect.any(String)
) => ({
  consent,
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  accountId,
  expectedRevision,
  ticket
});
/**
 * "Don't use AI" as the client sends it: no revision, and the last read's
 * ticket while it holds one (review round 6).
 */
const decline = (accountId = 'user_a', ticket?: string) => ({
  consent: 'declined',
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  accountId,
  ...(ticket ? { ticket } : {})
});
/** A 409 conflict as the Worker sends it: the record and a fresh ticket. */
const conflict = (
  current: AssistantDataConsentTicketedRecord,
  ticket = 'ticket-conflict'
) => {
  const { ticket: _ignored, ...record } = current;
  return new ApiError(409, 'changed', ASSISTANT_DATA_CONSENT_CONFLICT_CODE, {
    current: record,
    ticket
  });
};

beforeEach(() => resetBuiltInAssistantConsentStore());
afterEach(() => vi.restoreAllMocks());

describe('the built-in assistant’s opt-in, per account', () => {
  it('reads a newly signed-in account’s own answer, not the last account’s', async () => {
    // The server holds an answer for A only; B has never been asked.
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(ALLOWED)
      .mockResolvedValueOnce(UNASKED);
    const { result, rerender } = renderHook<
      ReturnType<typeof useBuiltInAssistantConsent>,
      { account: string | undefined }
    >(({ account }) => useBuiltInAssistantConsent(account, true), {
      initialProps: { account: 'user_a' }
    });
    await waitFor(() => expect(result.current.consent).toBe('allowed'));
    // A signs out: nothing to ask, nothing claimed.
    rerender({ account: undefined });
    expect(result.current.consent).toBeNull();
    // B signs in on the same device.
    rerender({ account: 'user_b' });
    expect(result.current.consent).toBeNull();
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads an answer to an older copy as unasked', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue({
      ...ALLOWED,
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION - 1
    });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
  });

  // Review round 2, finding 4: a failed opt-out never reads as off, and
  // trying again sends the same answer, not its opposite.
  it('turns AI off here at once on “Don’t use AI”, keeps it off after a failed save, and Try again resends the decline', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(ALLOWED);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(DECLINED);
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('allowed'));
    await act(async () => {
      expect(await result.current.choose(false)).toBe(false);
    });
    // The server still holds "allowed", but this device is off and says
    // so: nothing is sent until the decline is confirmed.
    expect(result.current).toMatchObject({
      consent: 'allowed',
      declining: true,
      declineSaving: false,
      failedChoice: false
    });
    expect(builtInAssistantMaySend(result.current)).toBe(false);
    expect(result.current.error).toMatch(/stays off on this device/);
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    expect(save.mock.calls).toEqual([
      [decline('user_a', 'ticket-allowed')],
      [decline('user_a', 'ticket-allowed')]
    ]);
    expect(result.current).toMatchObject({
      consent: 'declined',
      declining: false,
      failedChoice: null,
      error: null
    });
  });

  it('turns the assistant off from the panel only once the decline is saved', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    vi.spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...DECLINED, revision: 1 });
    const turnOff = vi.fn();
    const assistant = { builtInSelected: () => true, turnOffBuiltIn: turnOff };
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, false, assistant);
    });
    // The panel stays open with its save error.
    expect(turnOff).not.toHaveBeenCalled();
    expect(result.current.error).not.toBeNull();
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, 'retry', assistant);
    });
    expect(turnOff).toHaveBeenCalledTimes(1);
    expect(result.current.consent).toBe('declined');
  });

  // Review round 2, finding 2: answers are given one at a time, in order.
  it('takes no second answer while one is saving, and sends the revision it was based on', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    let finish!: (record: AssistantDataConsentTicketedRecord) => void;
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve))
      );
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.choose(false);
    });
    expect(result.current.saving).toBe(true);
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(decline('user_a', 'ticket-unasked'));
    await act(async () => {
      finish({ ...DECLINED, revision: 1 });
      expect(await first).toBe(true);
    });
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 1,
      saving: false
    });
  });

  it('takes the account’s answer from the refusal when another tab answered first', async () => {
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED);
    vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValueOnce(
      conflict({ ...DECLINED, revision: 1 })
    );
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    // The later decline stands; the older allow was not applied.
    await waitFor(() => expect(result.current.consent).toBe('declined'));
    expect(result.current.revision).toBe(1);
    expect(result.current.error).toMatch(/another tab or on another device/);
    expect(read).toHaveBeenCalledTimes(1);
  });

  // Review round 3, finding 4: a conflict's retry is based on the record
  // the refusal reports, not the revision it was refused for.
  it('retries a refused answer against the revision the 409 reports, without waiting for a read', async () => {
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      // The follow-up read never comes back.
      .mockImplementation(() => new Promise(() => {}));
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(conflict({ ...DECLINED, revision: 1 }))
      .mockResolvedValueOnce({ ...ALLOWED, revision: 2 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 1,
      stale: false,
      failedChoice: true
    });
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    // The retry presents the ticket the 409 carried, never the spent one.
    expect(save.mock.calls).toEqual([
      [answer('allowed', 0, 'user_a', 'ticket-unasked')],
      [answer('allowed', 1, 'user_a', 'ticket-conflict')]
    ]);
    expect(result.current).toMatchObject({ consent: 'allowed', revision: 2 });
  });

  it('holds Try again after a conflict that reports no record until the record is read again', async () => {
    let reread!: (record: AssistantDataConsentTicketedRecord) => void;
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockImplementationOnce(
        () => new Promise((resolve) => (reread = resolve))
      );
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(
        new ApiError(409, 'changed', ASSISTANT_DATA_CONSENT_CONFLICT_CODE)
      )
      .mockResolvedValueOnce({ ...ALLOWED, revision: 2 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.choose(true);
    });
    await waitFor(() => expect(result.current.stale).toBe(true));
    // The revision it would be based on is known to be out of date.
    await act(async () => {
      expect(await result.current.retry()).toBe(false);
      expect(await result.current.choose(true)).toBe(false);
    });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      // Another tab had answered.
      reread({ ...DECLINED, revision: 1 });
      await first;
    });
    expect(result.current).toMatchObject({ stale: false, revision: 1 });
    expect(result.current.error).toMatch(/another tab or on another device/);
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    expect(save.mock.calls).toEqual([
      [answer('allowed', 0)],
      [answer('allowed', 1)]
    ]);
  });

  // Review round 3, finding 2, as round 5 settles it: a decline never
  // loses to an answer given elsewhere. It names no revision, so another
  // tab's "Use AI" cannot refuse it, and it is never dropped in silence.
  it('lands a decline over a “Use AI” another tab gave first, and turns the assistant off', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    // Another tab allowed (revision 1); the decline lands over it.
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockResolvedValueOnce({ ...DECLINED, revision: 2 });
    const turnOff = vi.fn();
    const assistant = { builtInSelected: () => true, turnOffBuiltIn: turnOff };
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(
        await answerBuiltInAssistantFromPanel(result.current, false, assistant)
      ).toBe(true);
    });
    expect(save.mock.calls).toEqual([[decline('user_a', 'ticket-unasked')]]);
    expect(turnOff).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 2,
      declining: false,
      failedChoice: null,
      error: null
    });
  });

  it('asks no more once the account allows AI and nothing of its own is unresolved', () => {
    const settled = {
      consent: 'allowed',
      failedChoice: null,
      saving: false,
      stale: false
    } as const;
    expect(builtInAssistantMaySend(settled)).toBe(true);
    expect(builtInAssistantOptInPending(settled)).toBe(false);
    // Review round 4, finding 2: anything of the account's own still
    // unresolved holds every send, not only the composer.
    for (const unresolved of [
      { ...settled, failedChoice: false },
      { ...settled, failedChoice: true },
      { ...settled, saving: true },
      { ...settled, stale: true },
      { ...settled, consent: 'unasked' as const },
      { ...settled, consent: 'declined' as const },
      { ...settled, consent: null }
    ]) {
      expect(builtInAssistantMaySend(unresolved)).toBe(false);
      expect(builtInAssistantOptInPending(unresolved)).toBe(true);
    }
  });

  // Review round 3, finding 3: a delayed decline turns off only the
  // built-in assistant, and only while it is still the one selected.
  it('never turns off a personal key chosen while the panel’s decline was saving', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    let finish!: (record: AssistantDataConsentTicketedRecord) => void;
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    let builtIn = true;
    const turnOff = vi.fn();
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    let pending!: Promise<boolean>;
    act(() => {
      pending = answerBuiltInAssistantFromPanel(result.current, false, {
        builtInSelected: () => builtIn,
        turnOffBuiltIn: turnOff
      });
    });
    // The user switches to a personal token while "Don't use AI" saves.
    builtIn = false;
    await act(async () => {
      finish({ ...DECLINED, revision: 1 });
      expect(await pending).toBe(true);
    });
    expect(result.current.consent).toBe('declined');
    expect(turnOff).not.toHaveBeenCalled();
  });

  it('never turns anything off for a decline given while a personal key was selected', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    vi.spyOn(api, 'saveAssistantDataConsent').mockResolvedValueOnce({
      ...DECLINED,
      revision: 1
    });
    let builtIn = false;
    const turnOff = vi.fn();
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      const saved = answerBuiltInAssistantFromPanel(result.current, false, {
        builtInSelected: () => builtIn,
        turnOffBuiltIn: turnOff
      });
      // Back on the built-in assistant before the save returns.
      builtIn = true;
      expect(await saved).toBe(true);
    });
    expect(turnOff).not.toHaveBeenCalled();
  });

  // Review round 2, finding 1: the card answers only for its own account.
  it('answers for the account the choice was shown to, and reloads when another has signed in', async () => {
    const reload = vi.fn();
    const restore = setBuiltInAssistantAccountChangedHandler(reload);
    try {
      const read = vi
        .spyOn(api, 'getAssistantDataConsent')
        .mockResolvedValue(UNASKED);
      const save = vi
        .spyOn(api, 'saveAssistantDataConsent')
        .mockRejectedValueOnce(
          new ApiError(
            409,
            'Another account is signed in now.',
            ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
          )
        );
      const { result } = renderHook(() =>
        useBuiltInAssistantConsent('user_a', true)
      );
      await waitFor(() => expect(result.current.consent).toBe('unasked'));
      expect(read).toHaveBeenCalledWith('user_a');
      await act(async () => {
        expect(await result.current.choose(true)).toBe(false);
      });
      expect(save).toHaveBeenCalledWith(answer('allowed', 0, 'user_a'));
      expect(reload).toHaveBeenCalledTimes(1);
      // Never "allowed" in this tab, and nothing more to send from it.
      expect(result.current.consent).toBe('unasked');
      expect(result.current.failedChoice).toBeNull();
    } finally {
      restore();
    }
  });

  it('reloads when a read finds another account signed in', async () => {
    const reload = vi.fn();
    const restore = setBuiltInAssistantAccountChangedHandler(reload);
    try {
      vi.spyOn(api, 'getAssistantDataConsent').mockRejectedValueOnce(
        new ApiError(409, 'other', ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE)
      );
      const { result } = renderHook(() =>
        useBuiltInAssistantConsent('user_a', true)
      );
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(result.current.consent).toBeNull();
    } finally {
      restore();
    }
  });

  it('reads nothing while inactive', () => {
    const read = vi.spyOn(api, 'getAssistantDataConsent');
    renderHook(() => useBuiltInAssistantConsent('user_a', false));
    expect(read).not.toHaveBeenCalled();
  });
});

/** A read held until the test resolves (or rejects) it. */
function deferred() {
  let resolve!: (record: AssistantDataConsentTicketedRecord) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<AssistantDataConsentTicketedRecord>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('review round 4: the one-time ticket on the client', () => {
  // Finding 4: a read that started before a 409 resolves after it.
  it('never lets an older read overwrite the record a 409 reported', async () => {
    const older = deferred();
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockImplementationOnce(() => older.promise);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(conflict({ ...DECLINED, revision: 2 }))
      .mockResolvedValueOnce({ ...ALLOWED, revision: 3 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    // A refusal elsewhere asks for the record again; that read is slow.
    act(() => refreshBuiltInAssistantConsent('user_a'));
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    expect(result.current).toMatchObject({ consent: 'declined', revision: 2 });
    // The older read lands: revision 1, from before the 409's record.
    await act(async () => {
      older.resolve({ ...ALLOWED, revision: 1, ticket: 'ticket-old' });
      await older.promise;
    });
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 2,
      failedChoice: true
    });
    // Try again presents the 409's ticket, not the older read's.
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    expect(save.mock.calls[1]).toEqual([
      answer('allowed', 2, 'user_a', 'ticket-conflict')
    ]);
  });

  it('ignores an older read of the same revision, by request order', async () => {
    const older = deferred();
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockImplementationOnce(() => older.promise);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(conflict({ ...DECLINED, revision: 2 }))
      .mockResolvedValueOnce({ ...ALLOWED, revision: 3 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    act(() => refreshBuiltInAssistantConsent('user_a'));
    await act(async () => {
      await result.current.choose(true);
    });
    await act(async () => {
      older.resolve({ ...DECLINED, revision: 2, ticket: 'ticket-old' });
      await older.promise;
    });
    await act(async () => {
      await result.current.choose(true);
    });
    expect(save.mock.calls[1]?.[0]).toMatchObject({
      ticket: 'ticket-conflict'
    });
  });

  // Finding 5: a failed read is never final.
  it('offers Reload after a failed read, and reads again on it', async () => {
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ALLOWED);
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.readFailed).toBe(true));
    expect(result.current.consent).toBeNull();
    expect(result.current.error).toMatch(/Couldn’t check/);
    // No loop: the failed read waits for Reload.
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.reload();
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({
      consent: 'allowed',
      readFailed: false,
      error: null,
      stale: false
    });
  });

  it('offers Reload when the read after a refusal fails, and the answer stays unresolved', async () => {
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...DECLINED, revision: 2 });
    vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValueOnce(
      new ApiError(409, 'refused', ASSISTANT_DATA_CONSENT_TICKET_CODE)
    );
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      await result.current.choose(true);
    });
    expect(result.current).toMatchObject({
      readFailed: true,
      stale: true,
      failedChoice: true
    });
    expect(builtInAssistantMaySend(result.current)).toBe(false);
    await act(async () => {
      await result.current.reload();
    });
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 2,
      stale: false,
      readFailed: false,
      failedChoice: true
    });
    expect(builtInAssistantMaySend(result.current)).toBe(false);
  });

  it('presents the latest read’s ticket, and after a refused ticket reads again without resending', async () => {
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockResolvedValueOnce({ ...UNASKED, ticket: 'ticket-fresh' });
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(
        new ApiError(409, 'refused', ASSISTANT_DATA_CONSENT_TICKET_CODE)
      )
      .mockResolvedValueOnce(ALLOWED);
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    // Read again, nothing resent: the account chooses again.
    expect(read).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      answer('allowed', 0, 'user_a', 'ticket-unasked')
    );
    expect(result.current).toMatchObject({
      consent: 'unasked',
      stale: false,
      failedChoice: true,
      error: 'Your answer wasn’t saved. Check it and choose again.'
    });
    await act(async () => {
      expect(await result.current.choose(true)).toBe(true);
    });
    expect(save.mock.calls[1]).toEqual([
      answer('allowed', 0, 'user_a', 'ticket-fresh')
    ]);
  });

  it('never sends an answer without a ticket: it reads one first', async () => {
    const { ticket: _none, ...bare } = UNASKED;
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(bare)
      .mockResolvedValueOnce(UNASKED);
    const save = vi.spyOn(api, 'saveAssistantDataConsent');
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    // Without a ticket the record is read again on its own.
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.stale).toBe(false));
    expect(save).not.toHaveBeenCalled();
  });
});

describe('review round 5: a decline needs no record and waits for nothing', () => {
  it('sends a decline at once while the record is being read again, with no ticket', async () => {
    const reread = deferred();
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(ALLOWED)
      .mockImplementationOnce(() => reread.promise);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(
        new ApiError(409, 'refused', ASSISTANT_DATA_CONSENT_TICKET_CODE)
      )
      .mockResolvedValueOnce(DECLINED);
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('allowed'));
    // A refused "Use AI" leaves the record stale while it is read again.
    let refused!: Promise<boolean>;
    act(() => {
      refused = result.current.choose(true);
    });
    await waitFor(() => expect(result.current.stale).toBe(true));
    await waitFor(() => expect(result.current.saving).toBe(false));
    await act(async () => {
      expect(await result.current.choose(false)).toBe(true);
    });
    expect(save.mock.calls[1]).toEqual([decline()]);
    expect(result.current).toMatchObject({
      consent: 'declined',
      declining: false
    });
    reread.resolve({ ...DECLINED, ticket: 'ticket-reread' });
    await act(async () => {
      await refused;
    });
  });

  it('lets a decline overtake a “Use AI” still saving, and keeps AI off throughout', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    let allowLands!: (record: AssistantDataConsentTicketedRecord) => void;
    let declineLands!: (record: AssistantDataConsentTicketedRecord) => void;
    vi.spyOn(api, 'saveAssistantDataConsent')
      .mockImplementationOnce(
        () => new Promise((resolve) => (allowLands = resolve))
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (declineLands = resolve))
      );
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    let allow!: Promise<boolean>;
    let declined!: Promise<boolean>;
    act(() => {
      allow = result.current.choose(true);
    });
    act(() => {
      declined = result.current.choose(false);
    });
    expect(result.current.declining).toBe(true);
    // The server took the "Use AI" first; the decline still decides here.
    await act(async () => {
      allowLands({ ...ALLOWED, revision: 1 });
      expect(await allow).toBe(false);
    });
    expect(result.current).toMatchObject({
      consent: 'allowed',
      declining: true,
      saving: true
    });
    expect(builtInAssistantMaySend(result.current)).toBe(false);
    await act(async () => {
      declineLands({ ...DECLINED, revision: 2 });
      expect(await declined).toBe(true);
    });
    expect(result.current).toMatchObject({
      consent: 'declined',
      revision: 2,
      declining: false,
      saving: false,
      failedChoice: null
    });
  });
});

/**
 * Review round 6, finding 2: a decline starts a record only with the read's
 * ticket. Where the account has none and this page holds no ticket the
 * server takes, nothing is stored: the account stays unanswered, nothing
 * is turned off, and the choice is asked again.
 */
describe('review round 6: a decline with no record to land on', () => {
  const UNANSWERED: AssistantDataConsentTicketedRecord = {
    consent: 'unasked',
    version: 0,
    updatedAt: null,
    revision: 0
  };

  it('sends the read’s ticket with the decline, so a first answer is stored', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockResolvedValueOnce({ ...DECLINED, revision: 1 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(await result.current.choose(false)).toBe(true);
    });
    expect(save.mock.calls).toEqual([[decline('user_a', 'ticket-unasked')]]);
    expect(result.current.consent).toBe('declined');
  });

  it('keeps the account unanswered and asks again when the server stored nothing', async () => {
    vi.spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockResolvedValueOnce({ ...UNASKED, ticket: 'ticket-fresh' });
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockResolvedValueOnce(UNANSWERED);
    const turnOff = vi.fn();
    const assistant = { builtInSelected: () => true, turnOffBuiltIn: turnOff };
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(
        await answerBuiltInAssistantFromPanel(result.current, false, assistant)
      ).toBe(false);
    });
    expect(save).toHaveBeenCalledTimes(1);
    // Not turned off, not shown as declined: the card asks again, with a
    // fresh read's ticket for the next answer.
    expect(turnOff).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.stale).toBe(false));
    expect(result.current).toMatchObject({
      consent: 'unasked',
      declining: false,
      saving: false,
      failedChoice: null
    });
    expect(result.current.error).toMatch(/choose again/);
    expect(builtInAssistantOptInPending(result.current)).toBe(true);
    expect(builtInAssistantMaySend(result.current)).toBe(false);
  });
});
