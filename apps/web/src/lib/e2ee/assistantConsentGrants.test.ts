import { readConsentGeneration } from './consentGenerationState';
import {
  seedConsentGeneration,
  TEST_CONSENT_GENERATION
} from '../../test/consentGeneration';
import { withLockManager } from '../../test/fakeLockManager';
import {
  encodeAssistantConsent,
  macAssistantConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  createAssistantConsentApi,
  localStorageConsentPins,
  verifyListedConsent
} from './assistantConsent';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASSISTANT_ALLOW_PENDING_PREFIX,
  ASSISTANT_GRANT_PREFIX,
  ASSISTANT_STOP_PREFIX,
  assistantGrant,
  assistantGrantCurrent,
  beginAssistantAllow,
  completeAssistantAllow,
  prepareAssistantGrant,
  raiseAssistantConsentFloor,
  resetAssistantGrantMemoryForTests,
  stopAssistantGrant,
  withdrawAssistantAllow
} from './assistantConsentGrants';

const RECORD = { sequence: 3, route: 'v2|deployment|p|m|d', copyVersion: 1 };

/** Storage that can refuse writes or reads, as full or blocked storage does. */
function storage() {
  const values = new Map<string, string>([
    [ASSISTANT_STOP_PREFIX + 'u:p', 'g'.repeat(36)]
  ]);
  const faults = { write: false, read: false, remove: false };
  const store = {
    faults,
    values,
    get length() {
      return values.size;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    getItem(key: string) {
      if (faults.read) throw new Error('blocked');
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (faults.write) throw new Error('QuotaExceededError');
      values.set(key, value);
    },
    removeItem(key: string) {
      if (faults.remove) throw new Error('blocked');
      values.delete(key);
    }
  };
  seedConsentGeneration(
    'assistant',
    'u',
    'p',
    RECORD.sequence,
    'test-record',
    true,
    store
  );
  return store;
}

beforeEach(() => {
  withLockManager();
  resetAssistantGrantMemoryForTests();
});

describe('this device’s assistant grants', () => {
  it('a verified Stop at the granted sequence ends the grant without replacing the pin', async () => {
    const store = storage();
    const ctx = {
      userId: 'u',
      accountKey: new Uint8Array(32).fill(7),
      api: createAssistantConsentApi(),
      pins: localStorageConsentPins(store)
    };
    const row = async (allowed: boolean, sequence = RECORD.sequence) => {
      const choice = {
        ...RECORD,
        userId: 'u',
        projectId: 'p',
        sequence,
        consentGeneration: TEST_CONSENT_GENERATION,
        previousConsentGeneration: 'legacy',
        allowed,
        route: allowed ? RECORD.route : ''
      };
      const bytes = encodeAssistantConsent(choice);
      return {
        ...choice,
        record: toBase64Url(bytes),
        recordMac: toBase64Url(
          await macAssistantConsent(ctx.accountKey, bytes)
        ),
        updatedAt: 'now',
        revokedAt: null
      };
    };
    const allow = await row(true);
    seedConsentGeneration(
      'assistant',
      'u',
      'p',
      RECORD.sequence,
      allow.record,
      true,
      store
    );
    await verifyListedConsent(ctx, allow);
    const grant = completeAssistantAllow(
      beginAssistantAllow('u', 'p', store)!,
      RECORD,
      store
    )!;
    const send = { ...RECORD, userId: 'u', projectId: 'p', grant: grant.id };
    expect(assistantGrantCurrent(send, store)).toBe(true);
    const conflict = await verifyListedConsent(ctx, await row(false));
    expect.soft(assistantGrantCurrent(send, store)).toBe(false);
    expect(conflict.kind).toBe('refused');
    expect(readConsentGeneration('assistant', 'u', 'p', store)?.record).toBe(
      allow.record
    );
    await verifyListedConsent(ctx, allow);
    resetAssistantGrantMemoryForTests();
    expect(assistantGrantCurrent(send, store)).toBe(false);
  });

  it('grants only the Allow clicked last, and only if no Stop came after it', () => {
    const store = storage();
    const first = beginAssistantAllow('u', 'p', store)!;
    const second = beginAssistantAllow('u', 'p', store)!;
    expect(completeAssistantAllow(first, RECORD, store)).toBeNull();
    const grant = completeAssistantAllow(second, RECORD, store)!;
    expect(grant).toMatchObject(RECORD);
    expect(
      assistantGrantCurrent(
        { userId: 'u', projectId: 'p', ...RECORD, grant: grant.id },
        store
      )
    ).toBe(true);

    const inFlight = beginAssistantAllow('u', 'p', store)!;
    stopAssistantGrant('u', 'p', store);
    expect(assistantGrant('u', 'p', store)).toBeNull();
    expect(completeAssistantAllow(inFlight, RECORD, store)).toBeNull();
    expect(assistantGrant('u', 'p', store)).toBeNull();
    // An Allow clicked after the Stop goes through.
    const later = beginAssistantAllow('u', 'p', store)!;
    expect(completeAssistantAllow(later, RECORD, store)).not.toBeNull();
  });

  it('is per account and project, and a withdrawn Allow grants nothing', () => {
    const store = storage();
    const ticket = beginAssistantAllow('u', 'p', store)!;
    withdrawAssistantAllow(ticket, store);
    expect(completeAssistantAllow(ticket, RECORD, store)).toBeNull();
    seedConsentGeneration(
      'assistant',
      'u',
      'q',
      RECORD.sequence,
      'test-record',
      true,
      store
    );
    expect(prepareAssistantGrant('u', 'q', store)).toBe(true);
    const other = beginAssistantAllow('u', 'q', store)!;
    const grant = completeAssistantAllow(other, RECORD, store)!;
    expect(assistantGrant('u', 'p', store)).toBeNull();
    expect(assistantGrant('v', 'q', store)).toBeNull();
    expect(
      assistantGrantCurrent(
        { userId: 'u', projectId: 'p', ...RECORD, grant: grant.id },
        store
      )
    ).toBe(false);
  });

  it('fails closed when storage refuses', () => {
    const store = storage();
    store.faults.write = true;
    expect(beginAssistantAllow('u', 'p', store)).toBeNull();
    store.faults.write = false;
    const ticket = beginAssistantAllow('u', 'p', store)!;
    store.faults.write = true;
    expect(completeAssistantAllow(ticket, RECORD, store)).toBeNull();
    store.faults.write = false;
    const grant = completeAssistantAllow(
      beginAssistantAllow('u', 'p', store)!,
      RECORD,
      store
    )!;
    const consent = { userId: 'u', projectId: 'p', ...RECORD, grant: grant.id };
    store.faults.read = true;
    expect(assistantGrantCurrent(consent, store)).toBe(false);
    store.faults.read = false;
    expect(assistantGrantCurrent(consent, store)).toBe(true);
    // A Stop whose removal storage refuses still holds in this tab.
    store.faults.remove = true;
    stopAssistantGrant('u', 'p', store);
    expect(assistantGrantCurrent(consent, store)).toBe(false);
  });

  it('never lets another tab read a grant written after a Stop interleaved with the write', () => {
    // Tab A completes its Allow; between its pending check and its grant
    // write, tab B stops (moves the generation, removes the keys). Tab C
    // reads the grant right after A wrote it, before A's own re-check.
    const shared = storage();
    let seenByC: unknown = 'not read';
    const tabA = {
      get length() {
        return shared.length;
      },
      key: (index: number) => shared.key(index),
      getItem: (key: string) => shared.getItem(key),
      removeItem: (key: string) => shared.removeItem(key),
      setItem(key: string, value: string) {
        if (key === 'openzcad:e2ee-assistant-grant:v2:u:p') {
          shared.setItem(`${ASSISTANT_STOP_PREFIX}u:p`, 'x'.repeat(36));
          shared.removeItem(`${ASSISTANT_ALLOW_PENDING_PREFIX}u:p`);
          shared.removeItem(`${ASSISTANT_GRANT_PREFIX}u:p`);
          shared.setItem(key, value);
          seenByC = assistantGrant('u', 'p', shared);
          return;
        }
        shared.setItem(key, value);
      }
    };
    const ticket = beginAssistantAllow('u', 'p', tabA)!;
    expect(completeAssistantAllow(ticket, RECORD, tabA)).toBeNull();
    expect(seenByC).toBeNull();
    expect(assistantGrant('u', 'p', shared)).toBeNull();
  });

  it('is not current once any tab verified a newer record, whatever order the floors land in', () => {
    const store = storage();
    const grant = completeAssistantAllow(
      beginAssistantAllow('u', 'p', store)!,
      RECORD,
      store
    )!;
    const consent = { userId: 'u', projectId: 'p', ...RECORD, grant: grant.id };
    // Its own record, verified: still current.
    raiseAssistantConsentFloor('u', 'p', RECORD.sequence, store);
    expect(assistantGrantCurrent(consent, store)).toBe(true);
    // Another tab verifies a revocation past it; a delayed verification of
    // an older record lands after. The floor does not come back down.
    raiseAssistantConsentFloor('u', 'p', RECORD.sequence + 2, store);
    raiseAssistantConsentFloor('u', 'p', RECORD.sequence + 1, store);
    expect(assistantGrantCurrent(consent, store)).toBe(false);
  });

  it('removes an older grant when the floor cannot be written', () => {
    const store = storage();
    const grant = completeAssistantAllow(
      beginAssistantAllow('u', 'p', store)!,
      RECORD,
      store
    )!;
    const consent = { userId: 'u', projectId: 'p', ...RECORD, grant: grant.id };
    store.faults.write = true;
    raiseAssistantConsentFloor('u', 'p', RECORD.sequence + 1, store);
    store.faults.write = false;
    expect(assistantGrantCurrent(consent, store)).toBe(false);
    expect(store.values.has(`${ASSISTANT_GRANT_PREFIX}u:p`)).toBe(false);
  });

  it('never lets an Allow’s first use overwrite a Stop made as it was clicked', () => {
    // Tab A reads that the project has no Stop yet; before its first write
    // (whatever it is), tab B stops. A must not grant.
    const shared = storage();
    let stopped = false;
    const tabA = {
      ...shared,
      get length() {
        return shared.length;
      },
      key: (index: number) => shared.key(index),
      getItem: (key: string) => shared.getItem(key),
      removeItem: (key: string) => shared.removeItem(key),
      setItem(key: string, value: string) {
        if (!stopped) {
          stopped = true;
          shared.setItem(`${ASSISTANT_STOP_PREFIX}u:p`, 'x'.repeat(36));
          shared.removeItem(`${ASSISTANT_GRANT_PREFIX}u:p`);
        }
        shared.setItem(key, value);
      }
    };
    const ticket = beginAssistantAllow('u', 'p', tabA)!;
    expect(completeAssistantAllow(ticket, RECORD, tabA)).toBeNull();
    expect(assistantGrant('u', 'p', shared)).toBeNull();
    expect(shared.getItem(`${ASSISTANT_STOP_PREFIX}u:p`)).toBe('x'.repeat(36));
  });

  it.each(['stop', 'floor'] as const)(
    'invalidates a pending grant across tabs when the %s cannot be stored',
    (change) => {
      const shared = storage();
      const ticket = beginAssistantAllow('u', 'p', shared)!;
      const publishingTab = {
        ...shared,
        setItem(key: string, value: string) {
          if (key === ASSISTANT_GRANT_PREFIX + 'u:p') {
            shared.faults.write = true;
            if (change === 'stop') stopAssistantGrant('u', 'p', shared);
            else
              raiseAssistantConsentFloor('u', 'p', RECORD.sequence + 1, shared);
            shared.faults.write = false;
            resetAssistantGrantMemoryForTests();
            expect(prepareAssistantGrant('u', 'p', shared)).toBe(true);
          }
          shared.setItem(key, value);
          expect(assistantGrant('u', 'p', shared)).toBeNull();
        }
      };
      expect(completeAssistantAllow(ticket, RECORD, publishingTab)).toBeNull();
      expect(assistantGrant('u', 'p', shared)).toBeNull();
    }
  );

  it('requires a generation before a prompt can grant access', () => {
    const store = storage();
    expect(beginAssistantAllow('u', 'unprepared', store)).toBeNull();
    expect(prepareAssistantGrant('u', 'unprepared', store)).toBe(true);
    const ticket = beginAssistantAllow('u', 'unprepared', store)!;
    expect(completeAssistantAllow(ticket, RECORD, store)).toBeNull();
  });

  it('reads a malformed grant as none', () => {
    const store = storage();
    store.values.set(
      'openzcad:e2ee-assistant-grant:v2:u:p',
      JSON.stringify({
        sequence: 0,
        route: '',
        copyVersion: 1,
        id: 'x',
        stop: 'y'
      })
    );
    expect(assistantGrant('u', 'p', store)).toBeNull();
    store.values.set('openzcad:e2ee-assistant-grant:v2:u:p', '{');
    expect(assistantGrant('u', 'p', store)).toBeNull();
  });
});
