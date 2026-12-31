import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateRecoveryKey } from '@openzcad/crypto';
import type { AccountView, E2eeContext } from '../lib/e2ee/accountKeys';
import { notifyContactsChanged } from '../lib/e2ee/contactFocus';
import type * as ContactsModule from '../lib/e2ee/contacts';
import type { ContactsBook } from '../lib/e2ee/contacts';

/**
 * ADR-024, verified pins: on a device whose contacts list no other device
 * confirmed, contacts verified elsewhere show as seen, with a way to have
 * another device confirm the list.
 */

const loadContacts = vi.fn<() => Promise<ContactsBook>>();
const sealContactsList = vi.fn<(...args: unknown[]) => Promise<ContactsBook>>();
const inspectContact = vi.fn<() => Promise<never>>();

vi.mock('../lib/e2ee/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof ContactsModule>()),
  loadContacts: () => loadContacts(),
  sealContactsList: (...args: unknown[]) => sealContactsList(...args),
  inspectContact: () => inspectContact(),
  ownVerificationCode: async () => ({
    hash: new Uint8Array(32),
    code: '00000 00000 00000 00000 00000 00000 00000 00000'
  })
}));

const { EncryptionContacts, OwnContactCode } =
  await import('./EncryptionContacts');
const { ContactsError } = await import('../lib/e2ee/contacts');
const { lockAccount, rememberUnlockedAccount } =
  await import('../lib/e2ee/unlockedKeys');

const account = {
  userId: 'user_alice',
  generation: 1,
  list: { headHash: new Uint8Array(32), unlockTargets: [] }
} as unknown as AccountView;
const keys = { userId: 'user_alice' } as unknown as E2eeContext;

function book(listConfirmed: boolean, status = 'verified'): ContactsBook {
  return {
    userId: 'user_alice',
    generation: 1,
    list: {
      contacts: new Map([['user_bob', { status }]])
    } as unknown as ContactsBook['list'],
    listConfirmed,
    people: [{ userId: 'user_bob', email: 'bob@example.com' }],
    contacts: [
      {
        userId: 'user_bob',
        email: 'bob@example.com',
        standing: listConfirmed ? 'verified' : 'seen'
      }
    ]
  };
}

beforeEach(() => {
  loadContacts.mockReset();
  sealContactsList.mockReset();
});

describe('People opened again', () => {
  afterEach(() => lockAccount('user_alice'));

  /** Opens People once with the keys unlocked, then leaves it. */
  async function openOnce(people = book(true)) {
    rememberUnlockedAccount('user_alice', {
      generation: 1,
      commitment: '00',
      accountKey: new Uint8Array(32).fill(7),
      encryptionPrivateKey: {} as CryptoKey
    });
    loadContacts.mockResolvedValue(people);
    const view = render(<EncryptionContacts keys={keys} account={account} />);
    await screen.findByText('bob@example.com');
    view.unmount();
  }

  const refusal = () =>
    new ContactsError('fork', 'The contacts list went back.');
  /** The next read's answer, to give later. */
  function nextRead() {
    let settle!: { answer(people: ContactsBook): void; refuse(): void };
    loadContacts.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        settle = { answer: resolve, refuse: () => reject(refusal()) };
      })
    );
    return settle;
  }

  it.each(['before', 'after'] as const)(
    'says what the read refuses %s a check begun meanwhile ends',
    async (order) => {
      await openOnce();
      const read = nextRead();
      let finish!: () => void;
      inspectContact.mockReturnValueOnce(
        new Promise((_, reject) => {
          finish = () => reject(new Error('offline'));
        })
      );
      render(<EncryptionContacts keys={keys} account={account} />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Check bob@example.com' })
      );
      const steps =
        order === 'before' ? [read.refuse, finish] : [finish, read.refuse];
      for (const step of steps) await act(async () => step());
      // The check's own failure is said beside it, not instead of it.
      expect(
        screen.getAllByRole('alert').map((alert) => alert.textContent)
      ).toEqual([
        expect.stringContaining('The contacts list went back.'),
        expect.stringContaining('Contacts are unavailable.')
      ]);
      // It stands through other work, until verified people replace them.
      inspectContact.mockReturnValueOnce(new Promise(() => {}));
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Check bob@example.com' })
        );
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The contacts list went back.'
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      });
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  // The list a signature stores makes an answer from before it an old one.
  it.each([
    ['stored', true],
    ['refused', false]
  ])(
    'does not take a read from before a signature for a rollback once it is %s',
    async (_, stored) => {
      const people = book(true);
      const plaintext = {
        ...people,
        list: { ...people.list!, sealed: null }
      } as ContactsBook;
      await openOnce(plaintext);
      const read = nextRead();
      render(<EncryptionContacts keys={keys} account={account} />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Seal contacts list' })
      );
      fireEvent.change(screen.getByLabelText('Recovery key'), {
        target: { value: (await generateRecoveryKey()).formatted }
      });
      let sign!: () => void;
      sealContactsList.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          sign = () =>
            stored ? resolve(people) : reject(new Error('offline'));
        })
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Seal with recovery key' })
      );
      await waitFor(() => expect(sealContactsList).toHaveBeenCalledOnce());
      await act(async () => read.refuse());
      expect(screen.queryByText(/The contacts list went back/)).toBeNull();
      // A signature that brought no newer people reads them again.
      loadContacts.mockRejectedValue(refusal());
      const reads = loadContacts.mock.calls.length;
      if (stored) loadContacts.mockResolvedValue(people);
      await act(async () => sign());
      await waitFor(() =>
        expect(loadContacts.mock.calls.length).toBe(reads + 1)
      );
      expect(screen.queryByText(/The contacts list went back/) !== null).toBe(
        !stored
      );
    }
  );

  it('does not let the read replace people shown since it began', async () => {
    await openOnce();
    let arrive!: () => void;
    loadContacts.mockReturnValueOnce(
      new Promise((resolve) => {
        arrive = () => resolve(book(false));
      })
    );
    render(<EncryptionContacts keys={keys} account={account} />);
    notifyContactsChanged();
    await waitFor(() => expect(loadContacts).toHaveBeenCalledTimes(3));
    await act(async () => arrive());
    expect(screen.getByText('Verified')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('EncryptionContacts', () => {
  it.each(['empty', 'untrusted'] as const)(
    'offers confirmation for an unconfirmed %s list',
    async (kind) => {
      const baseline = book(false, 'untrusted');
      const answer: ContactsBook = {
        ...baseline,
        list: kind === 'empty' ? null : baseline.list,
        contacts: []
      };
      loadContacts.mockResolvedValue(answer);
      const confirm = vi.fn();
      render(
        <EncryptionContacts
          keys={keys}
          account={account}
          onConfirmFromDevice={confirm}
        />
      );
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Confirm from another device'
        })
      );
      expect(confirm).toHaveBeenCalledOnce();
    }
  );

  it('shows verified contacts as seen on an unconfirmed device and offers confirmation', async () => {
    loadContacts.mockResolvedValue(book(false));
    const confirm = vi.fn();
    render(
      <EncryptionContacts
        keys={keys}
        account={account}
        onConfirmFromDevice={confirm}
      />
    );
    // Seen elsewhere reads as Not verified here (L11 plan §6, People).
    expect(await screen.findByText('Not verified')).toBeTruthy();
    expect(screen.queryByText('Verified')).toBeNull();
    expect(screen.getByText('1 · 0 verified')).toBeTruthy();
    expect(
      screen.getByText(/No other device of yours has confirmed/)
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm from another device' })
    );
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('says nothing more once the list is confirmed', async () => {
    loadContacts.mockResolvedValue(book(true));
    render(
      <EncryptionContacts
        keys={keys}
        account={account}
        onConfirmFromDevice={vi.fn()}
      />
    );
    expect(await screen.findByText('Verified')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText('1 · 1 verified')).toBeTruthy()
    );
    expect(screen.queryByText(/No other device of yours/)).toBeNull();
  });

  it('offers to seal a plaintext list, and stops once it is sealed (ADR-024 amendment 2026-11-14)', async () => {
    const plaintext = book(true);
    loadContacts.mockResolvedValue({
      ...plaintext,
      list: { ...plaintext.list!, sealed: null }
    });
    const sealedBook: ContactsBook = {
      ...plaintext,
      list: {
        ...plaintext.list!,
        sealed: {
          sequence: 0,
          recordHash: new Uint8Array(32),
          accountKeySequence: 0
        }
      }
    };
    // The server holds the sealed list from then on.
    sealContactsList.mockImplementation(async () => {
      loadContacts.mockResolvedValue(sealedBook);
      return sealedBook;
    });
    render(<EncryptionContacts keys={keys} account={account} />);
    expect(
      await screen.findByText(/stored where the server can read whom you/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Seal contacts list' }));
    fireEvent.change(screen.getByLabelText('Recovery key'), {
      target: { value: 'not a key' }
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Seal with recovery key' })
    );
    // A recovery key that does not parse never reaches the seal.
    expect(await screen.findByText(/That is not a recovery key/)).toBeTruthy();
    expect(sealContactsList).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Recovery key'), {
      target: { value: (await generateRecoveryKey()).formatted }
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Seal with recovery key' })
    );
    await waitFor(() => expect(sealContactsList).toHaveBeenCalledOnce());
    expect(sealContactsList.mock.calls[0]![3]).toBeInstanceOf(Uint8Array);
    await waitFor(() =>
      expect(screen.queryByText(/stored where the server can read/)).toBeNull()
    );
    expect(screen.queryByLabelText('Recovery key')).toBeNull();
  });

  it('says nothing about sealing a sealed list', async () => {
    loadContacts.mockResolvedValue(book(true));
    render(<EncryptionContacts keys={keys} account={account} />);
    expect(await screen.findByText('Verified')).toBeTruthy();
    expect(screen.queryByText(/stored where the server can read/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Seal contacts list' })
    ).toBeNull();
  });

  it('lists People as Verified or Not verified, without your own code (L11 plan §6)', async () => {
    loadContacts.mockResolvedValue({
      ...book(true),
      contacts: [
        { userId: 'user_bob', email: 'bob@example.com', standing: 'verified' },
        {
          userId: 'user_carol',
          email: 'carol@example.com',
          standing: 'not-checked'
        },
        { userId: 'user_dan', email: 'dan@example.com', standing: 'seen' }
      ]
    });
    render(<EncryptionContacts keys={keys} account={account} />);
    expect(await screen.findByRole('heading', { name: 'People' })).toBeTruthy();
    expect(screen.getByText('3 · 1 verified')).toBeTruthy();
    expect(screen.getAllByText('Verified')).toHaveLength(1);
    expect(screen.getAllByText('Not verified')).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: 'Verify carol@example.com' })
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Check bob@example.com' })
    ).toBeTruthy();
    // Your own code is in the verify panel and under Advanced, not here.
    expect(screen.queryByText('Your contact code')).toBeNull();
  });

  it('shows your own contact code on its own, for Advanced', async () => {
    render(<OwnContactCode account={account} />);
    expect(
      (await screen.findByLabelText('Your contact code')).textContent
    ).toBe('00000 00000 00000 00000 00000 00000 00000 00000');
    fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }));
    expect(
      screen.getByRole('img', { name: 'Your contact code as a QR code' })
    ).toBeTruthy();
  });
});
