/**
 * A share delegation a device removal signed and has not stored yet
 * (ADR-024, share links): the removal signs the replacement, which names
 * only the devices left, while it holds the identity key, and keeps it
 * here before anything that a lock can end. The removal's follow-up sends
 * it; when a lock ends the follow-up first, the next page open or removal
 * does (`storePendingShareDelegation`), as `PendingCutoffStore` does for
 * the removal's cutoff statement. Signed statements only: no secrets.
 */
import type { E2eeShareLinksApi, E2eeSignedStatement } from '@openzcad/shared';
import { realmStorageName } from '../deploymentRealm';

export interface PendingShareDelegationStore {
  read(userId: string): E2eeSignedStatement | null;
  save(userId: string, signed: E2eeSignedStatement): void;
  /** Forgets `signed`, and only it: a newer one kept meanwhile stays. */
  forget(userId: string, signed: E2eeSignedStatement): void;
}

const PREFIX = realmStorageName('openzcad:e2ee-pending-share-delegation:v1');
const KEY = (userId: string) => `${PREFIX}:${userId}`;

const parse = (text: string | null): E2eeSignedStatement | null => {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<E2eeSignedStatement>;
    return typeof value.statement === 'string' &&
      typeof value.signature === 'string'
      ? { statement: value.statement, signature: value.signature }
      : null;
  } catch {
    return null;
  }
};

/** In localStorage, beside the pending cutoffs. */
export function localPendingShareDelegations(
  storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem'
  > | null = typeof window === 'undefined' ? null : window.localStorage
): PendingShareDelegationStore {
  const read = (userId: string) => {
    try {
      return parse(storage?.getItem(KEY(userId)) ?? null);
    } catch {
      return null;
    }
  };
  return {
    read,
    save(userId, signed) {
      try {
        storage?.setItem(KEY(userId), JSON.stringify(signed));
      } catch {
        // Blocked storage keeps nothing; the sharing dialog asks again.
      }
    },
    forget(userId, signed) {
      if (read(userId)?.statement !== signed.statement) return;
      try {
        storage?.removeItem(KEY(userId));
      } catch {
        // Nothing to forget.
      }
    }
  };
}

export function memoryPendingShareDelegations(): PendingShareDelegationStore {
  const kept = new Map<string, E2eeSignedStatement>();
  return {
    read: (userId) => kept.get(userId) ?? null,
    save: (userId, signed) => void kept.set(userId, signed),
    forget(userId, signed) {
      if (kept.get(userId)?.statement === signed.statement) kept.delete(userId);
    }
  };
}

/**
 * Sends the delegation kept for `userId`, if any: `'stored'` once the
 * account holds it, `'none'` when nothing was kept or the account refused
 * it for good (a newer delegation is stored, or the devices it names
 * changed again), and `'kept'` when it stays for the next try.
 */
export async function storePendingShareDelegation(
  api: Pick<E2eeShareLinksApi, 'putDelegation'>,
  pending: PendingShareDelegationStore,
  userId: string
): Promise<'stored' | 'none' | 'kept'> {
  const signed = pending.read(userId);
  if (!signed) return 'none';
  try {
    await api.putDelegation(signed);
    pending.forget(userId, signed);
    return 'stored';
  } catch (error) {
    const { status, code } = (error ?? {}) as {
      status?: unknown;
      code?: unknown;
    };
    // A newer delegation is stored, or it names a device the list no
    // longer certifies (400): neither changes on a retry. A list that
    // moved during the write (`E2EE_DEVICE_LIST_CHANGED`) may not have.
    if (code === 'E2EE_SHARE_DELEGATION_STALE' || status === 400) {
      pending.forget(userId, signed);
      return 'none';
    }
    return 'kept';
  }
}
