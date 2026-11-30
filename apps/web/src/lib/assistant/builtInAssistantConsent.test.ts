import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  type AssistantDataConsentRecord
} from '@openzcad/shared';
import { api, ApiError } from '../api';
import {
  answerBuiltInAssistantFromPanel,
  builtInAssistantOptInPending,
  resetBuiltInAssistantConsentStore,
  setBuiltInAssistantAccountChangedHandler,
  useBuiltInAssistantConsent
} from './builtInAssistantConsent';

/**
 * The built-in assistant's opt-in on the client: each account's own server
 * record, read per account, so one account's answer never stands for
 * another's on a shared device (review round 1, finding 2).
 */

const ALLOWED: AssistantDataConsentRecord = {
  consent: 'allowed',
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  updatedAt: 1,
  revision: 1
};
const DECLINED: AssistantDataConsentRecord = {
  ...ALLOWED,
  consent: 'declined',
  revision: 2
};
const UNASKED: AssistantDataConsentRecord = {
  consent: 'unasked',
  version: 0,
  updatedAt: null,
  revision: 0
};
const answer = (
  consent: 'allowed' | 'declined',
  expectedRevision: number,
  accountId = 'user_a'
) => ({
  consent,
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  accountId,
  expectedRevision
});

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
  it('keeps the server’s answer after a failed save, and Try again resends the same answer', async () => {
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
    // Still on for the account, and saying so.
    expect(result.current.consent).toBe('allowed');
    expect(result.current.failedChoice).toBe(false);
    expect(result.current.error).toMatch(/still on/);
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    expect(save.mock.calls).toEqual([
      [answer('declined', 1)],
      [answer('declined', 1)]
    ]);
    expect(result.current).toMatchObject({
      consent: 'declined',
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
    let finish!: (record: AssistantDataConsentRecord) => void;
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
    expect(save).toHaveBeenCalledWith(answer('declined', 0));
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
      new ApiError(409, 'changed', ASSISTANT_DATA_CONSENT_CONFLICT_CODE, {
        current: { ...DECLINED, revision: 1 }
      })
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
      .mockRejectedValueOnce(
        new ApiError(409, 'changed', ASSISTANT_DATA_CONSENT_CONFLICT_CODE, {
          current: { ...DECLINED, revision: 1 }
        })
      )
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
    expect(save.mock.calls).toEqual([
      [answer('allowed', 0)],
      [answer('allowed', 1)]
    ]);
    expect(result.current).toMatchObject({ consent: 'allowed', revision: 2 });
  });

  it('holds Try again after a conflict that reports no record until the record is read again', async () => {
    let reread!: (record: AssistantDataConsentRecord) => void;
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
      .mockResolvedValueOnce({ ...DECLINED, revision: 2 });
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.choose(false);
    });
    await waitFor(() => expect(result.current.stale).toBe(true));
    // The revision it would be based on is known to be out of date.
    await act(async () => {
      expect(await result.current.retry()).toBe(false);
      expect(await result.current.choose(false)).toBe(false);
    });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      reread({ ...DECLINED, revision: 1 });
      await first;
    });
    expect(result.current).toMatchObject({ stale: false, revision: 1 });
    expect(result.current.error).toMatch(/another tab or on another device/);
    await act(async () => {
      expect(await result.current.retry()).toBe(true);
    });
    expect(save.mock.calls).toEqual([
      [answer('declined', 0)],
      [answer('declined', 1)]
    ]);
  });

  // Review round 3, finding 2: the user's own decline is never dropped in
  // silence when another tab turned AI on first.
  it('keeps a decline that lost to “Use AI” elsewhere on show, with Try again', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(
        new ApiError(409, 'changed', ASSISTANT_DATA_CONSENT_CONFLICT_CODE, {
          current: { ...ALLOWED, revision: 1 }
        })
      )
      .mockResolvedValueOnce({ ...DECLINED, revision: 2 });
    const turnOff = vi.fn();
    const assistant = { builtInSelected: () => true, turnOffBuiltIn: turnOff };
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, false, assistant);
    });
    // The account has AI on now, and the card still says what happened:
    // the composer stays off and the decline is offered again.
    expect(result.current).toMatchObject({
      consent: 'allowed',
      revision: 1,
      failedChoice: false
    });
    expect(result.current.error).toBe(
      'AI was turned on from another tab or device. Your choice wasn’t saved.'
    );
    expect(builtInAssistantOptInPending(result.current)).toBe(true);
    expect(turnOff).not.toHaveBeenCalled();
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, 'retry', assistant);
    });
    expect(save.mock.calls[1]).toEqual([answer('declined', 1)]);
    expect(turnOff).toHaveBeenCalledTimes(1);
    expect(builtInAssistantOptInPending(result.current)).toBe(true);
    expect(result.current).toMatchObject({
      consent: 'declined',
      failedChoice: null,
      error: null
    });
  });

  it('asks no more once the account allows AI and nothing of its own failed', () => {
    expect(
      builtInAssistantOptInPending({ consent: 'allowed', failedChoice: null })
    ).toBe(false);
    expect(
      builtInAssistantOptInPending({ consent: 'allowed', failedChoice: true })
    ).toBe(false);
    expect(
      builtInAssistantOptInPending({ consent: 'unasked', failedChoice: null })
    ).toBe(true);
  });

  // Review round 3, finding 3: a delayed decline turns off only the
  // built-in assistant, and only while it is still the one selected.
  it('never turns off a personal key chosen while the panel’s decline was saving', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    let finish!: (record: AssistantDataConsentRecord) => void;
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
