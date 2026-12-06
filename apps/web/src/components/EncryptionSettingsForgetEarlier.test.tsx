import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EncryptionState } from '../lib/e2ee/accountKeys';
import type * as KeysModule from '../lib/e2ee/accountKeys';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting
} from '../lib/e2ee/pqFloorMarker';

const load = vi.hoisted(() => vi.fn());
const forget = vi.hoisted(() => vi.fn());
const offerFor = vi.hoisted(() => vi.fn());
vi.mock('../lib/e2ee/accountKeys', async (original) => {
  const actual = await original<typeof KeysModule>();
  // The offer reads the pin from IndexedDB, which these tests do not open.
  offerFor.mockImplementation(
    async (ctx: { userId: string }, state: EncryptionState) =>
      actual.canForgetEarlierAccountTrust(ctx.userId, state)
        ? { userId: ctx.userId, pin: null, marker: null, device: null }
        : null
  );
  return {
    ...actual,
    loadEncryption: load,
    earlierAccountTrustOffer: offerFor,
    forgetEarlierAccountTrust: forget
  };
});
// The invitations card reads the server; it is not what these tests cover.
vi.mock('./EncryptedInvitations', () => ({ EncryptedInvitations: () => null }));
const { EncryptionSettings } = await import('./EncryptionSettings');

afterEach(() => {
  load.mockReset();
  forget.mockReset();
  offerFor.mockClear();
  setPqFloorMarkersForTesting(null);
});

const notSetUp = {
  kind: 'not-set-up',
  previous: []
} as unknown as EncryptionState;
const OFFER = /remembers encryption keys that your account no longer shows/;

// #2618: after an erasure the user, and only the user, forgets the keys
// this browser remembers from the earlier account.
describe('Settings › Encryption › forgetting earlier keys', () => {
  it('asks for confirmation before forgetting, and Cancel forgets nothing', async () => {
    load.mockResolvedValue({ kind: 'fork', message: 'Another identity.' });
    forget.mockResolvedValue(notSetUp);
    render(<EncryptionSettings userId="user_forget" />);
    await screen.findByText(OFFER);
    expect(screen.getByText(/If you didn’t, stop and check/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /Forget on this browser/ })
    );
    expect(
      screen.getByText(/trust whatever keys the server shows next/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(forget).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: /Forget on this browser/ })
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Forget keys on this browser' })
      );
    });
    // The reset gets the trust the offer was shown for.
    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget.mock.calls[0]![1]).toEqual({
      userId: 'user_forget',
      pin: null,
      marker: null,
      device: null
    });
    await screen.findByText('Encryption is off');
  });

  it('offers it with encryption off only while this browser holds a floor', async () => {
    // Storage that holds the marker: a marker only this page held would
    // offer nothing until a reload (#2660).
    const items = new Map<string, string>();
    const markers = localStoragePqFloorMarkers({
      getItem: (name) => items.get(name) ?? null,
      setItem: (name, value) => void items.set(name, value),
      removeItem: (name) => void items.delete(name)
    });
    setPqFloorMarkersForTesting(markers);
    load.mockResolvedValue(notSetUp);
    const { unmount } = render(<EncryptionSettings userId="user_forget" />);
    await screen.findByText('Encryption is off');
    expect(screen.queryByText(OFFER)).toBeNull();
    unmount();

    markers.save({
      userId: 'user_forget',
      floorSequence: 4,
      floorEntryHash: 'cd'.repeat(32),
      identityKeyHash: 'cd'.repeat(32),
      identityMlDsaKeyHash: 'cd'.repeat(32)
    });
    render(<EncryptionSettings userId="user_forget" />);
    await screen.findByText(OFFER);
    expect(forget).not.toHaveBeenCalled();
  });
});
