import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  type AssistantDataConsentRecord
} from '@openzcad/shared';
import { api } from '../api';
import {
  resetBuiltInAssistantConsentStore,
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
  updatedAt: 1
};
const UNASKED: AssistantDataConsentRecord = {
  consent: 'unasked',
  version: 0,
  updatedAt: null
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
    const { result, rerender } = renderHook(
      ({ account }) => useBuiltInAssistantConsent(account, true),
      { initialProps: { account: 'user_a' as string | undefined } }
    );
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

  it('applies "Don’t use AI" at once, and "Use AI" only once the server has it', async () => {
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(UNASKED);
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() =>
      useBuiltInAssistantConsent('user_a', true)
    );
    await waitFor(() => expect(result.current.consent).toBe('unasked'));
    await act(async () => {
      expect(await result.current.choose(true)).toBe(false);
    });
    expect(result.current.consent).toBe('unasked');
    expect(result.current.error).toMatch(/Nothing was sent/);
    await act(async () => {
      expect(await result.current.choose(false)).toBe(false);
    });
    expect(result.current.consent).toBe('declined');
    expect(save.mock.calls).toEqual([
      [{ consent: 'allowed', version: BUILT_IN_ASSISTANT_CONSENT_VERSION }],
      [{ consent: 'declined', version: BUILT_IN_ASSISTANT_CONSENT_VERSION }]
    ]);
  });

  it('reads nothing while inactive', () => {
    const read = vi.spyOn(api, 'getAssistantDataConsent');
    renderHook(() => useBuiltInAssistantConsent('user_a', false));
    expect(read).not.toHaveBeenCalled();
  });
});
