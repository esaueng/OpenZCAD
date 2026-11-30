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
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, false, turnOff);
    });
    // The panel stays open with its save error.
    expect(turnOff).not.toHaveBeenCalled();
    expect(result.current.error).not.toBeNull();
    await act(async () => {
      await answerBuiltInAssistantFromPanel(result.current, 'retry', turnOff);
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

  it('reads the account’s answer again when another tab answered first', async () => {
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockResolvedValueOnce(UNASKED)
      .mockResolvedValueOnce({ ...DECLINED, revision: 1 });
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
    expect(read).toHaveBeenCalledTimes(2);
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
