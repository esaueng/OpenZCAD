import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentApi } from '@openzcad/agent-api';
import {
  decodeAssistantConsent,
  decodeLiveAgentConsent,
  encodeAssistantConsent,
  encodeLiveAgentConsent,
  fromBase64Url,
  macAssistantConsent,
  macLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  ASSISTANT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE,
  type E2eeAssistantConsentRecord
} from '@openzcad/shared';
import * as consentModule from '../e2ee/assistantConsent';
import { lockAccount, rememberUnlockedAccount } from '../e2ee/unlockedKeys';
import {
  allowLiveAgentConsent,
  checkLiveAgentConsent,
  type LiveAgentConsentDeps
} from './liveAgentConsent';
import {
  LIVE_AGENT_CONSENT_ITEMS,
  LIVE_AGENT_CONSENT_TOOLS_BY_COPY_VERSION
} from './liveAgentConsentCopy';
import {
  LIVE_AGENT_LOCKS_UNAVAILABLE,
  LIVE_AGENT_STORAGE_UNAVAILABLE,
  LiveAgentLocksUnavailableError,
  LIVE_AGENT_ROOM_LENGTH,
  LIVE_AGENT_ROOM_PREFIX,
  LIVE_AGENT_STOP_LENGTH,
  createLiveAgentConsentStops,
  isLiveAgentStopFor,
  liveAgentConsentStops,
  resetLiveAgentConsentStopsForTests
} from './liveAgentConsentStops';
import { FakeLockManager, withLockManager } from '../../test/fakeLockManager';

const USER = 'user-1';
const PROJECT = 'project-1';
const ASSISTANT_ROUTE = 'v2|deployment|openrouter|model|abc';
const ACCOUNT_KEY = new Uint8Array(32).fill(5);

/**
 * One consent store as the Worker keeps it: a row per project, refusing
 * another kind's record, as each route's decoder does.
 */
function store(decode: (bytes: Uint8Array) => { allowed: boolean }) {
  const rows = new Map<string, E2eeAssistantConsentRecord>();
  const api: consentModule.AssistantConsentApi = {
    list: async () => ({ consents: [...rows.values()] }),
    load: async (projectId) => ({ consent: rows.get(projectId) ?? null }),
    save: async (projectId, request) => {
      const decoded = decode(fromBase64Url(request.record)) as ReturnType<
        typeof decodeAssistantConsent
      >;
      const record: E2eeAssistantConsentRecord = {
        projectId,
        record: request.record,
        recordMac: request.recordMac,
        allowed: decoded.allowed,
        copyVersion: decoded.copyVersion,
        route: decoded.route,
        sequence: decoded.sequence,
        updatedAt: '2026-12-05T00:00:00.000Z',
        revokedAt: decoded.allowed ? null : '2026-12-05T00:00:00.000Z'
      };
      rows.set(projectId, record);
      return { consent: record };
    },
    members: async () => ({ consents: [] })
  };
  return { api, rows };
}

/** An account with both stores, and this device's two contexts. */
function account() {
  const assistant = store(decodeAssistantConsent);
  const agent = store(decodeLiveAgentConsent);
  const assistantCtx: consentModule.AssistantConsentContext = {
    userId: USER,
    accountKey: ACCOUNT_KEY,
    api: assistant.api,
    pins: consentModule.memoryConsentPins()
  };
  const agentCtx: consentModule.AssistantConsentContext = {
    userId: USER,
    accountKey: ACCOUNT_KEY,
    api: agent.api,
    pins: consentModule.memoryConsentPins('live-agent'),
    kind: 'live-agent'
  };
  const deps: LiveAgentConsentDeps = { context: () => agentCtx };
  const assistantPermits = async () =>
    consentModule.consentPermits(
      await consentModule.loadAssistantConsent(assistantCtx, PROJECT),
      ASSISTANT_ROUTE
    );
  return { assistant, agent, assistantCtx, agentCtx, deps, assistantPermits };
}

/** A Revoke on this page whose write to the account fails. */
async function failedRevoke(): Promise<void> {
  await expect(
    liveAgentConsentStops().revoke(USER, PROJECT, () =>
      Promise.reject(new Error('offline'))
    )
  ).rejects.toThrow('offline');
}

beforeEach(() => {
  withLockManager();
  resetLiveAgentConsentStopsForTests();
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  resetLiveAgentConsentStopsForTests();
});

describe('the live agent consent', () => {
  it('asks until allowed, then verifies its own record under the account key', async () => {
    const { deps, agent, assistant } = account();
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'ask',
      floor: 0
    });
    await expect(allowLiveAgentConsent(USER, PROJECT, 0, deps)).resolves.toBe(
      true
    );
    const row = agent.rows.get(PROJECT)!;
    expect(row).toMatchObject({
      allowed: true,
      route: LIVE_AGENT_CONSENT_ROUTE,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      sequence: 1
    });
    // A record of its own kind, in its own store.
    expect(decodeLiveAgentConsent(fromBase64Url(row.record)).projectId).toBe(
      PROJECT
    );
    expect(assistant.rows.size).toBe(0);
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });
  });

  it('allowing or revoking one consent leaves the other as it was', async () => {
    const { deps, assistantCtx, agentCtx, assistantPermits } = account();
    // The assistant allowed first; then the agent.
    await consentModule.saveAssistantConsent(
      assistantCtx,
      PROJECT,
      { allowed: true, route: ASSISTANT_ROUTE },
      0
    );
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    expect(await assistantPermits()).toBe(true);
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });

    // Revoking the assistant leaves the agent allowed, without asking.
    const assistantState = await consentModule.loadAssistantConsent(
      assistantCtx,
      PROJECT
    );
    await consentModule.saveAssistantConsent(
      assistantCtx,
      PROJECT,
      { allowed: false, route: '' },
      consentModule.consentFloor(assistantState)
    );
    expect(await assistantPermits()).toBe(false);
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });

    // Allowing the assistant again, then revoking the agent, leaves the
    // assistant allowed.
    await consentModule.saveAssistantConsent(
      assistantCtx,
      PROJECT,
      { allowed: true, route: ASSISTANT_ROUTE },
      2
    );
    const agentState = await consentModule.loadAssistantConsent(
      agentCtx,
      PROJECT
    );
    await consentModule.saveAssistantConsent(
      agentCtx,
      PROJECT,
      { allowed: false, route: '' },
      consentModule.consentFloor(agentState)
    );
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask' });
    expect(await assistantPermits()).toBe(true);
  });

  it('never accepts a record the server made: another key, the assistant’s, or an older one', async () => {
    const { deps, agent, assistant, assistantCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const genuine = agent.rows.get(PROJECT)!;
    const asks = async () =>
      expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toMatchObject(
        { kind: 'ask' }
      );

    // A MAC the account key did not make.
    agent.rows.set(PROJECT, { ...genuine, recordMac: 'A'.repeat(43) });
    await asks();

    // A newer record MAC'd under another key.
    const forged = encodeLiveAgentConsent({
      userId: USER,
      projectId: PROJECT,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 9
    });
    agent.rows.set(PROJECT, {
      ...genuine,
      record: toBase64Url(forged),
      recordMac: toBase64Url(
        await macLiveAgentConsent(new Uint8Array(32).fill(6), forged)
      ),
      sequence: 9
    });
    await asks();

    // The account's genuine assistant consent, replayed as the agent's.
    await consentModule.saveAssistantConsent(
      assistantCtx,
      PROJECT,
      { allowed: true, route: ASSISTANT_ROUTE },
      0
    );
    agent.rows.set(PROJECT, { ...assistant.rows.get(PROJECT)!, sequence: 9 });
    await asks();
    // Even one naming the agent's route and copy under the assistant's kind.
    const replay = encodeAssistantConsent({
      userId: USER,
      projectId: PROJECT,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 9
    });
    agent.rows.set(PROJECT, {
      ...genuine,
      record: toBase64Url(replay),
      recordMac: toBase64Url(await macAssistantConsent(ACCOUNT_KEY, replay)),
      sequence: 9
    });
    await asks();

    // The genuine record back, after this device saw nothing newer: fine.
    agent.rows.set(PROJECT, genuine);
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });
    // An allowed record older than one this device saw: a rollback.
    const agentCtx = deps.context!(consentModule, USER)!;
    await consentModule.saveAssistantConsent(
      agentCtx,
      PROJECT,
      { allowed: false, route: '' },
      1
    );
    agent.rows.set(PROJECT, genuine);
    await asks();
  });

  it('is not the assistant’s check: the agent’s record never permits the assistant', async () => {
    const { deps, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const state = await consentModule.loadAssistantConsent(agentCtx, PROJECT);
    expect(consentModule.liveAgentConsentPermits(state)).toBe(true);
    expect(consentModule.consentPermits(state, LIVE_AGENT_CONSENT_ROUTE)).toBe(
      false
    );
    expect(state).toMatchObject({
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION
    });
    expect(LIVE_AGENT_CONSENT_COPY_VERSION).not.toBe(
      ASSISTANT_CONSENT_COPY_VERSION
    );
  });

  it('a Revoke on this device holds until an Allow here, whatever the account says', async () => {
    const { deps } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    // The revocation's write never landed: the account still allows.
    await failedRevoke();
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask', floor: 1 });
    await expect(allowLiveAgentConsent(USER, PROJECT, 1, deps)).resolves.toBe(
      true
    );
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });
  });

  it('an Allow in flight never undoes a Revoke made meanwhile (another tab’s included)', async () => {
    const { deps, agent } = account();
    let land!: () => void;
    const gate = new Promise<void>((resolve) => {
      land = resolve;
    });
    const save = agent.api.save;
    agent.api.save = async (projectId, request) => {
      const answer = await save(projectId, request);
      await gate;
      return answer;
    };
    const allowing = allowLiveAgentConsent(USER, PROJECT, 0, deps);
    await Promise.resolve();
    // The account already stores the Allow; the Revoke's write fails.
    const revoking = failedRevoke();
    land();
    await expect(allowing).resolves.toBe(false);
    await revoking;
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask' });
  });

  it('refuses a read that a newer pin overtook while it was in flight', async () => {
    const { deps, agent, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const allowance = agent.rows.get(PROJECT)!;
    let land!: () => void;
    const gate = new Promise<void>((resolve) => {
      land = resolve;
    });
    const read = agentCtx.pins.read.bind(agentCtx.pins);
    let pinRead!: () => void;
    const pinWasRead = new Promise<void>((resolve) => {
      pinRead = resolve;
    });
    agentCtx.pins.read = async (...args) => {
      const pin = await read(...args);
      pinRead();
      return pin;
    };
    agent.api.load = async () => {
      await gate;
      return { consent: allowance };
    };
    const checking = checkLiveAgentConsent(USER, PROJECT, deps);
    // The read has its pin (1) and waits for the account's answer.
    await pinWasRead;
    // Another tab read a revocation at sequence 2 and pinned it.
    await agentCtx.pins.write(USER, PROJECT, 2);
    land();
    await expect(checking).resolves.toMatchObject({ kind: 'ask', floor: 2 });
  });

  it('refuses another record at the sequence this device verified', async () => {
    const { deps, agent, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    // This device revokes at sequence 2 and verifies it.
    const revoked = await consentModule.saveAssistantConsent(
      agentCtx,
      PROJECT,
      { allowed: false, route: '' },
      1
    );
    expect(revoked).toMatchObject({ kind: 'verified', sequence: 2 });
    // Another device signed an Allow from the same floor; the server serves
    // that losing record at the same sequence.
    const rival = encodeLiveAgentConsent({
      userId: USER,
      projectId: PROJECT,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 2
    });
    agent.rows.set(PROJECT, {
      ...agent.rows.get(PROJECT)!,
      record: toBase64Url(rival),
      recordMac: toBase64Url(await macLiveAgentConsent(ACCOUNT_KEY, rival)),
      allowed: true,
      route: LIVE_AGENT_CONSENT_ROUTE,
      revokedAt: null
    });
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask' });
  });

  it('refuses an allowance once this device remembers a newer record, even mid-read', async () => {
    const { deps, agent, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const allowance = agent.rows.get(PROJECT)!;
    // Another tab verified a revocation at sequence 2 after this read took
    // its pin (1): the pin lags, the remembered record does not.
    agentCtx.pins.read = async () => 1;
    agentCtx.pins.seen = async () => ({ sequence: 2, record: 'revocation' });
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask', floor: 2 });
    // And one remembered only after the first look, before the answer.
    let looks = 0;
    agentCtx.pins.seen = async () =>
      ++looks === 1
        ? { sequence: 1, record: allowance.record }
        : { sequence: 1, record: 'revocation' };
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask' });
  });

  it('a verification landing between its last two reads still wins', async () => {
    const { deps, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    // Another verification in this tab pins a revocation at sequence 2
    // right after this check's first read of the final look, before it
    // remembers the record.
    const base = agentCtx.pins;
    let remembered = false;
    let injected = false;
    const after = async <T>(value: Promise<T>): Promise<T> => {
      const result = await value;
      if (remembered && !injected) {
        injected = true;
        await base.write(USER, PROJECT, 2);
      }
      return result;
    };
    const pins: consentModule.ConsentPinStore = {
      read: (...args) => after(base.read(...args)),
      write: (...args) => base.write(...args),
      seen: (...args) => after(base.seen!(...args)),
      remember: async (...args) => {
        await base.remember!(...args);
        remembered = true;
      }
    };
    await expect(
      checkLiveAgentConsent(USER, PROJECT, {
        context: () => ({ ...agentCtx, pins })
      })
    ).resolves.toMatchObject({ kind: 'ask', floor: 2 });
  });

  it('a verification whose pin write failed still wins when its record lands between the reads', async () => {
    const { deps, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    // Storage is full: another verification's pin write (to 2) is lost,
    // but its shorter revocation record is remembered, right after this
    // check's first look at the remembered record in its final look.
    const base = agentCtx.pins;
    let remembered = false;
    let injected = false;
    const pins: consentModule.ConsentPinStore = {
      read: (...args) => base.read(...args),
      write: (...args) => base.write(...args),
      seen: async (...args) => {
        const result = await base.seen!(...args);
        if (remembered && !injected) {
          injected = true;
          await base.remember!(USER, PROJECT, 2, 'revocation');
        }
        return result;
      },
      remember: async (...args) => {
        await base.remember!(...args);
        remembered = true;
      }
    };
    await expect(
      checkLiveAgentConsent(USER, PROJECT, {
        context: () => ({ ...agentCtx, pins })
      })
    ).resolves.toMatchObject({ kind: 'ask', floor: 2 });
  });

  it('keeps the first record remembered at a sequence', async () => {
    const pins = consentModule.memoryConsentPins('live-agent');
    await pins.remember!(USER, PROJECT, 2, 'revocation');
    await pins.remember!(USER, PROJECT, 2, 'rival allowance');
    await expect(pins.seen!(USER, PROJECT)).resolves.toEqual({
      sequence: 2,
      record: 'revocation'
    });
    // The assistant's pins are unchanged: the later one at a sequence wins.
    const assistantPins = consentModule.memoryConsentPins();
    await assistantPins.remember!(USER, PROJECT, 2, 'a');
    await assistantPins.remember!(USER, PROJECT, 2, 'b');
    await expect(assistantPins.seen!(USER, PROJECT)).resolves.toMatchObject({
      record: 'b'
    });
  });

  it('does not answer with an allowance under a replaced key once a newer pin lands', async () => {
    const { agent, agentCtx } = account();
    const oldKey = new Uint8Array(32).fill(4);
    const record = encodeLiveAgentConsent({
      userId: USER,
      projectId: PROJECT,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 1
    });
    const stored = toBase64Url(record);
    agent.rows.set(PROJECT, {
      projectId: PROJECT,
      record: stored,
      recordMac: toBase64Url(await macLiveAgentConsent(oldKey, record)),
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 1,
      updatedAt: 'x',
      revokedAt: null
    });
    let pin: number | null = null;
    const ctx: consentModule.AssistantConsentContext = {
      ...agentCtx,
      previousKey: oldKey,
      pins: {
        read: async () => pin,
        write: async (_u, _p, sequence) => {
          pin = Math.max(pin ?? 0, sequence);
        },
        seen: async () => ({ sequence: 1, record: stored })
      },
      api: {
        ...agent.api,
        // The re-MAC loses: another tab pinned a revocation meanwhile.
        save: async () => {
          pin = 3;
          throw new Error('stale');
        }
      }
    };
    await expect(
      consentModule.loadAssistantConsent(ctx, PROJECT)
    ).resolves.toMatchObject({ kind: 'refused', reason: 'rollback' });
  });

  it('a read-only verification never MACs a record under a replaced key again', async () => {
    const { agent, agentCtx } = account();
    const oldKey = new Uint8Array(32).fill(4);
    const record = encodeLiveAgentConsent({
      userId: USER,
      projectId: PROJECT,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 1
    });
    const stored: E2eeAssistantConsentRecord = {
      projectId: PROJECT,
      record: toBase64Url(record),
      recordMac: toBase64Url(await macLiveAgentConsent(oldKey, record)),
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence: 1,
      updatedAt: 'x',
      revokedAt: null
    };
    agent.rows.set(PROJECT, stored);
    // This device verified it before the rotation.
    await agentCtx.pins.write(USER, PROJECT, 1);
    await agentCtx.pins.remember?.(USER, PROJECT, 1, stored.record);
    const save = vi.fn(agent.api.save);
    const ctx = {
      ...agentCtx,
      previousKey: oldKey,
      api: { ...agent.api, save }
    };
    await expect(
      consentModule.verifyListedConsent(ctx, stored, false)
    ).resolves.toMatchObject({ kind: 'verified', allowed: true, sequence: 1 });
    expect(save).not.toHaveBeenCalled();
    // The default still MACs it again, as the assistant's list does.
    await expect(
      consentModule.verifyListedConsent(ctx, stored)
    ).resolves.toMatchObject({ kind: 'verified', sequence: 2 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a read-only verification writes no pin and remembers no record', async () => {
    const { deps, agent, agentCtx } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const stored = agent.rows.get(PROJECT)!;
    const fresh = consentModule.memoryConsentPins('live-agent');
    const ctx = { ...agentCtx, pins: fresh };
    await expect(
      consentModule.verifyListedConsent(ctx, stored, false)
    ).resolves.toMatchObject({ kind: 'verified', allowed: true, sequence: 1 });
    await expect(fresh.read(USER, PROJECT)).resolves.toBeNull();
    await expect(fresh.seen!(USER, PROJECT)).resolves.toBeNull();
    // The default pins it and remembers it, as the assistant's list does.
    await consentModule.verifyListedConsent(ctx, stored);
    await expect(fresh.read(USER, PROJECT)).resolves.toBe(1);
  });

  describe('across two tabs sharing storage and locks (finding A)', () => {
    /** Two tabs of one browser: their own memory, one storage, one lock manager. */
    function twoTabs() {
      const locks = new FakeLockManager();
      const tab = () =>
        createLiveAgentConsentStops({
          storage: () => localStorage,
          locks: () => locks,
          dispatch: () => undefined
        });
      return { a: tab(), b: tab() };
    }
    const failing = () => Promise.reject(new Error('offline'));

    it('an Allow in tab A in flight never overwrites tab B’s failed Revoke', async () => {
      const { deps, agent } = account();
      const { a, b } = twoTabs();
      let land!: () => void;
      const gate = new Promise<void>((resolve) => {
        land = resolve;
      });
      let stored!: () => void;
      const wasStored = new Promise<void>((resolve) => {
        stored = resolve;
      });
      const save = agent.api.save;
      agent.api.save = async (projectId, request) => {
        const answer = await save(projectId, request);
        stored();
        await gate;
        return answer;
      };
      // Tab A: the account stores the allowance, then its answer waits.
      const allowing = allowLiveAgentConsent(USER, PROJECT, 0, {
        ...deps,
        stops: a
      });
      await wasStored;
      expect(agent.rows.get(PROJECT)).toMatchObject({ allowed: true });
      // Tab B revokes meanwhile, and its write to the account fails.
      const revoking = expect(b.revoke(USER, PROJECT, failing)).rejects.toThrow(
        'offline'
      );
      land();
      await expect(allowing).resolves.toBe(false);
      await revoking;
      agent.api.save = save;
      // Both tabs ask again, though the account still holds the allowance.
      for (const stops of [a, b]) {
        expect(stops.stopped(USER, PROJECT)).toBe(true);
        await expect(
          checkLiveAgentConsent(USER, PROJECT, { ...deps, stops })
        ).resolves.toMatchObject({ kind: 'ask' });
      }
    });

    it('an Allow begun before tab B’s Revoke failed is refused once it gets the lock', async () => {
      const { deps } = account();
      const { a, b } = twoTabs();
      await allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops: a });
      // Tab B holds the lock while its revocation fails.
      let fail!: () => void;
      const sending = new Promise<never>((_, reject) => {
        fail = () => reject(new Error('offline'));
      });
      const revoking = expect(
        b.revoke(USER, PROJECT, () => sending)
      ).rejects.toThrow('offline');
      // Tab A's Allow begins before the Revoke settles and waits for the lock.
      const allowing = allowLiveAgentConsent(USER, PROJECT, 1, {
        ...deps,
        stops: a
      });
      fail();
      await revoking;
      await expect(allowing).resolves.toBe(false);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: a })
      ).resolves.toMatchObject({ kind: 'ask' });
      // An Allow asked for after the Revoke settled is a new choice.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: a })
      ).resolves.toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: b })
      ).resolves.toEqual({ kind: 'allowed' });
    });

    it('a Revoke still pending in another tab wins over an Allow that saw it', async () => {
      const { deps, agent } = account();
      const { a, b } = twoTabs();
      // Tab B's Revoke is pending (its tab closed before it took the lock).
      localStorage.setItem(
        `openzcad:e2ee-live-agent-stop:v1:revoking:${USER}:${PROJECT}`,
        'pending'
      );
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops: a })
      ).resolves.toBe(false);
      expect(agent.rows.size).toBe(0);
      expect(b.stopped(USER, PROJECT)).toBe(true);
      // It became a stop mark; the next Allow is a choice made after it.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops: a })
      ).resolves.toBe(true);
    });

    it('an Allow never erases a Revoke written after its last check', async () => {
      const { deps } = account();
      const locks = new FakeLockManager();
      const pendingKey = `openzcad:e2ee-live-agent-stop:v1:revoking:${USER}:${PROJECT}`;
      let storedAllowance = false;
      let pendingReads = 0;
      // Tab A's storage: once the allowance is stored, tab B (another
      // process, outside the lock) writes its pending Revoke just after
      // tab A's last read of that key, and closes before taking the lock.
      const racing: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
        getItem: (key) => {
          const value = localStorage.getItem(key);
          if (key === pendingKey && storedAllowance && ++pendingReads === 1)
            localStorage.setItem(pendingKey, 'tab-b');
          return value;
        },
        setItem: (key, value) => localStorage.setItem(key, value),
        removeItem: (key) => localStorage.removeItem(key)
      };
      const a = createLiveAgentConsentStops({
        storage: () => racing,
        locks: () => locks,
        dispatch: () => undefined
      });
      const allowed = allowLiveAgentConsent(USER, PROJECT, 0, {
        ...deps,
        stops: {
          ...a,
          allow: (userId, projectId, store) =>
            a.allow(userId, projectId, async () => {
              const ok = await store();
              storedAllowance = true;
              return ok;
            })
        }
      });
      // Tab A finds the Revoke before it answers, and starts nothing.
      await expect(allowed).resolves.toBe(false);
      expect(localStorage.getItem(pendingKey)).toBe('tab-b');
      // A tab opened later asks again, whatever the account holds.
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => locks,
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: later })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('refuses an Allow while storage refuses writes, so a Revoke kept only in its own tab wins', async () => {
      const { deps, agent } = account();
      const locks = new FakeLockManager();
      // The origin's quota is full: no tab can write its marks.
      const full: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
        getItem: (key) => localStorage.getItem(key),
        setItem: () => {
          throw new DOMException('full', 'QuotaExceededError');
        },
        removeItem: (key) => localStorage.removeItem(key)
      };
      const tab = () =>
        createLiveAgentConsentStops({
          storage: () => full,
          locks: () => locks,
          dispatch: () => undefined
        });
      const a = tab();
      const b = tab();
      // Tab B revokes; neither mark is written and the account write fails.
      const revoking = expect(b.revoke(USER, PROJECT, failing)).rejects.toThrow(
        'offline'
      );
      // Tab A's Allow, begun meanwhile, sees no shared change.
      const allowing = allowLiveAgentConsent(USER, PROJECT, 0, {
        ...deps,
        stops: a
      });
      await revoking;
      expect(b.stopped(USER, PROJECT)).toBe(true);
      await expect(allowing).rejects.toThrow(LIVE_AGENT_STORAGE_UNAVAILABLE);
      expect(agent.rows.size).toBe(0);
    });

    /**
     * localStorage with a quota, as browsers keep one per origin: every
     * key and value counts, and a write that would pass it throws. A value
     * replaced in place needs only its growth. `onSet` runs after a write.
     */
    function quota(capacity: number, onSet?: (key: string) => void) {
      const used = () =>
        Object.keys(localStorage).reduce(
          (total, key) =>
            total + key.length + (localStorage.getItem(key)?.length ?? 0),
          0
        );
      const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => {
          const before = localStorage.getItem(key);
          const after =
            used() -
            (before === null ? 0 : key.length + before.length) +
            key.length +
            value.length;
          if (after > capacity)
            throw new DOMException('full', 'QuotaExceededError');
          localStorage.setItem(key, value);
          onSet?.(key);
        },
        removeItem: (key) => localStorage.removeItem(key)
      };
      return { storage, used };
    }
    const pendingKey = `openzcad:e2ee-live-agent-stop:v1:revoking:${USER}:${PROJECT}`;

    it('an Allow never takes the space another tab’s Revoke needs (re-check 11)', async () => {
      const { deps, agent } = account();
      const locks = new FakeLockManager();
      // Nearly full: 200 bytes left, room for an Allow's own write (the
      // old probe: 160) but not for that and a Revoke's pending key (82).
      localStorage.setItem('filler', 'x'.repeat(1000));
      const capacity = quota(0).used() + 200;
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => locks,
        dispatch: () => undefined
      });
      // Tab B revokes the moment tab A's first write lands, and the
      // revocation never reaches the account.
      const tabB: { revoking?: Promise<void> } = {};
      const a = createLiveAgentConsentStops({
        storage: () =>
          quota(capacity, () => {
            tabB.revoking ??= expect(
              b.revoke(USER, PROJECT, failing)
            ).rejects.toThrow('offline');
          }).storage,
        locks: () => locks,
        dispatch: () => undefined
      });
      const allowed = allowLiveAgentConsent(USER, PROJECT, 0, {
        ...deps,
        stops: a
      });
      // Tab B's Revoke wins: tab A starts nothing.
      await expect(allowed).resolves.toBe(false);
      expect(tabB.revoking).toBeDefined();
      await tabB.revoking;
      for (const stops of [a, b]) {
        expect(stops.stopped(USER, PROJECT)).toBe(true);
        await expect(
          checkLiveAgentConsent(USER, PROJECT, { ...deps, stops })
        ).resolves.toMatchObject({ kind: 'ask' });
      }
      // The account holds the allowance; this browser asks again anyway.
      expect(agent.rows.get(PROJECT)).toMatchObject({ allowed: true });
    });

    const roomKey = `openzcad:e2ee-live-agent-room:v1:${USER}:${PROJECT}`;
    const stopKey = `openzcad:e2ee-live-agent-stop:v1:${USER}:${PROJECT}`;

    it('keeps room no smaller than a pending key and its mark', () => {
      expect(roomKey.length + LIVE_AGENT_ROOM_LENGTH).toBeGreaterThanOrEqual(
        pendingKey.length + 24
      );
      expect(LIVE_AGENT_ROOM_PREFIX).not.toMatch(/stop/);
    });

    it('a Revoke flags the room kept for it once storage is full', async () => {
      const { deps } = account();
      const locks = new FakeLockManager();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      expect(localStorage.getItem(roomKey)).toMatch(
        new RegExp(`^[0-9a-f]{24}-{${LIVE_AGENT_ROOM_LENGTH - 24}}$`)
      );
      // Storage fills to the last byte after the room was kept.
      const capacity = quota(0).used();
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => locks,
        dispatch: () => undefined
      });
      const revoked = b.revoke(USER, PROJECT, failing);
      // At once, before the lock and in place of the token: every tab sees
      // it, though no pending key fits.
      expect(localStorage.getItem(roomKey)).toMatch(
        new RegExp(`^revoking:[0-9a-f]{24}-{${LIVE_AGENT_ROOM_LENGTH - 33}}$`)
      );
      expect(
        isLiveAgentStopFor(roomKey, localStorage.getItem(roomKey), PROJECT)
      ).toBe(true);
      await expect(revoked).rejects.toThrow('offline');
      // Its mark found no room either; the flag holds it.
      expect(b.stopped(USER, PROJECT)).toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: b })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('making room on first use never overwrites a Revoke (re-check 14)', async () => {
      const { deps } = account();
      const locks = new FakeLockManager();
      const b = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => locks,
        dispatch: () => undefined
      });
      // Tab B's Revoke lands between tab A's read and its first write, and
      // tab B closes before it takes the lock.
      let fired = false;
      const a = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => localStorage.getItem(key),
          setItem: (key, value) => {
            if (!fired) {
              fired = true;
              void b.revoke(USER, PROJECT, failing).catch(() => undefined);
            }
            localStorage.setItem(key, value);
          },
          removeItem: (key) => localStorage.removeItem(key)
        }),
        locks: () => locks,
        dispatch: () => undefined
      });
      const pending = () => localStorage.getItem(pendingKey);
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops: a })
      ).resolves.toBe(false);
      expect(fired).toBe(true);
      // Its mark is intact, and a tab opened later asks again.
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      expect(
        pending() ??
          localStorage.getItem(
            `openzcad:e2ee-live-agent-stop:v1:${USER}:${PROJECT}`
          )
      ).not.toBeNull();
      expect(later.stopped(USER, PROJECT)).toBe(true);
    });

    it('a Revoke lands however full storage is, and an Allow under way refuses (re-check 15)', async () => {
      const { deps } = account();
      // A room already kept; storage full to the last byte.
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      await allowLiveAgentConsent(USER, PROJECT, 1, deps);
      const capacity = quota(0).used();
      // Tab B revokes while tab A stores its allowance, and closes before
      // it takes the lock: no pending key or stop mark fits.
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      const a = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      const allowed = allowLiveAgentConsent(USER, PROJECT, 2, {
        ...deps,
        stops: {
          ...a,
          allow: (userId, projectId, store) =>
            a.allow(userId, projectId, async () => {
              const ok = await store();
              void b.revoke(USER, PROJECT, failing).catch(() => undefined);
              return ok;
            })
        }
      });
      await expect(allowed).resolves.toBe(false);
      expect(localStorage.getItem(pendingKey)).toBeNull();
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: later })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('no tab’s making room takes a Revoke’s space, at any step of it (re-check 15, second round)', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      const capacity = quota(0).used();
      const a = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      // Tab A keeps room after every single step of tab B's Revoke, which
      // closes before it takes the lock.
      const full = quota(capacity).storage;
      const b = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => full.getItem(key),
          setItem: (key, value) => {
            try {
              full.setItem(key, value);
            } finally {
              a.keep(USER, PROJECT);
            }
          },
          removeItem: (key) => {
            full.removeItem(key);
            a.keep(USER, PROJECT);
          }
        }),
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      void b.revoke(USER, PROJECT, failing).catch(() => undefined);
      // Tab A's Allow then refuses, and so does a tab opened later.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: a })
      ).resolves.toBe(false);
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: later })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('a Revoke right after an Allow’s last read still holds for every tab', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      // A Revoke that reached the account, so the next Allow replaces its
      // stop mark.
      await liveAgentConsentStops().revoke(USER, PROJECT, () =>
        Promise.resolve()
      );
      const capacity = quota(0).used();
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      // Tab B revokes the moment tab A replaces its stop mark, the Allow's
      // last write, and closes before it takes the lock.
      let fired = false;
      const a = createLiveAgentConsentStops({
        storage: () => {
          const shared = quota(capacity).storage;
          return {
            ...shared,
            setItem: (key, value) => {
              shared.setItem(key, value);
              if (key === stopKey && value.startsWith('allowed')) {
                fired = true;
                void b.revoke(USER, PROJECT, failing).catch(() => undefined);
              }
            }
          };
        },
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      // Landed before the Allow's last read: it refuses.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: a })
      ).resolves.toBe(false);
      expect(fired).toBe(true);
      // And the Revoke is durable: every tab finds it.
      for (const stops of [
        a,
        createLiveAgentConsentStops({
          storage: () => localStorage,
          locks: () => new FakeLockManager(),
          dispatch: () => undefined
        })
      ]) {
        expect(stops.stopped(USER, PROJECT)).toBe(true);
        await expect(
          checkLiveAgentConsent(USER, PROJECT, { ...deps, stops })
        ).resolves.toMatchObject({ kind: 'ask' });
      }
    });

    it('settling a Revoke never erases a newer one (re-check 15, third round)', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      // Room for tab A's stop mark, and not a byte more.
      const capacity =
        quota(0).used() + stopKey.length + LIVE_AGENT_STOP_LENGTH;
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        // Closes before it takes the lock: never granted.
        locks: () => ({ request: () => new Promise<never>(() => undefined) }),
        dispatch: () => undefined
      });
      // Tab A's Revoke reaches the account. Right before each write it makes
      // after its stop mark, tab B revokes too, and B closes before it
      // takes the lock.
      let marked = false;
      let fired = false;
      const a = createLiveAgentConsentStops({
        storage: () => {
          const full = quota(capacity).storage;
          return {
            ...full,
            setItem: (key, value) => {
              if (marked && !fired) {
                fired = true;
                void b.revoke(USER, PROJECT, failing).catch(() => undefined);
              }
              full.setItem(key, value);
              if (key === stopKey) marked = true;
            }
          };
        },
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await a.revoke(USER, PROJECT, () => Promise.resolve());
      expect(fired).toBe(true);
      // Tab B's Revoke still wins over a later Allow in any tab.
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(true);
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: later })
      ).resolves.toBe(false);
      // That refusal settles it: an Allow asked for after it is a new choice.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 2, { ...deps, stops: later })
      ).resolves.toBe(true);
    });

    it('a Revoke that flagged the room leaves its space to the stop mark', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      // Free space for the stop mark, no more: a pending key written too
      // would leave it none.
      const capacity =
        quota(0).used() + stopKey.length + LIVE_AGENT_STOP_LENGTH;
      expect(pendingKey.length + 24).toBeLessThanOrEqual(
        stopKey.length + LIVE_AGENT_STOP_LENGTH
      );
      const tab = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await tab.revoke(USER, PROJECT, () => Promise.resolve());
      // The revocation reached the account: Allow works again here.
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: tab })
      ).resolves.toBe(true);
      expect(tab.stopped(USER, PROJECT)).toBe(false);
    });

    it('on first use, an Allow makes the room before anything a Revoke needs space for (re-check of 2fe26db)', async () => {
      const { deps, agentCtx } = account();
      // An allowance stored from another device; this browser never kept
      // room for it.
      await consentModule.saveAssistantConsent(
        agentCtx,
        PROJECT,
        { allowed: true, route: LIVE_AGENT_CONSENT_ROUTE },
        0
      );
      localStorage.setItem('filler', 'x'.repeat(1000));
      // Free space for the room and 40 bytes more, less than a pending key.
      const capacity =
        quota(0).used() + roomKey.length + LIVE_AGENT_ROOM_LENGTH + 40;
      expect(pendingKey.length + 24).toBeGreaterThan(40);
      // Tab B revokes the moment tab A's first write lands, and closes
      // before it takes the lock.
      const b = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => ({ request: () => new Promise<never>(() => undefined) }),
        dispatch: () => undefined
      });
      let fired = false;
      const a = createLiveAgentConsentStops({
        storage: () =>
          quota(capacity, () => {
            if (fired) return;
            fired = true;
            void b.revoke(USER, PROJECT, failing).catch(() => undefined);
          }).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      const allowed = await allowLiveAgentConsent(USER, PROJECT, 1, {
        ...deps,
        stops: a
      }).catch((caught: unknown) => caught);
      expect(fired).toBe(true);
      // Tab B's Revoke flagged the room: a tab opened later finds it, with
      // space to spare, and asks again whatever the account holds.
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(true);
      // And tab A started nothing.
      expect(allowed).toBe(false);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: later })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('a first-use Revoke whose stop mark lands is settled with it (re-check of 2fe26db)', async () => {
      const { deps } = account();
      const locks = new FakeLockManager();
      localStorage.setItem('filler', 'x'.repeat(1000));
      // No room kept yet. Space for a Revoke's pending key and stop mark,
      // and nothing more.
      let capacity =
        quota(0).used() +
        pendingKey.length +
        24 +
        stopKey.length +
        LIVE_AGENT_STOP_LENGTH;
      const tab = createLiveAgentConsentStops({
        storage: () => quota(capacity).storage,
        locks: () => locks,
        dispatch: () => undefined
      });
      // The revocation reaches the account.
      await tab.revoke(USER, PROJECT, () => Promise.resolve());
      expect(localStorage.getItem(pendingKey)).not.toBeNull();
      expect(localStorage.getItem(stopKey)).not.toBeNull();
      // Space frees for the room an Allow keeps, and no more: the Allow is
      // a new choice, and it works.
      capacity = quota(0).used() + roomKey.length + LIVE_AGENT_ROOM_LENGTH;
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops: tab })
      ).resolves.toBe(true);
      expect(tab.stopped(USER, PROJECT)).toBe(false);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: tab })
      ).resolves.toEqual({ kind: 'allowed' });
      // The Revoke it settled stays settled: a tab opened later allows too.
      const later = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => locks,
        dispatch: () => undefined
      });
      expect(later.stopped(USER, PROJECT)).toBe(false);
    });

    it('an Allow whose stop mark could not be replaced starts nothing', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      await liveAgentConsentStops().revoke(USER, PROJECT, () =>
        Promise.resolve()
      );
      // Storage refuses the Allow's last write, the one that replaces the
      // stop mark (blocked, say, after the allowance was stored).
      const tab = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => localStorage.getItem(key),
          setItem: (key, value) => {
            if (key === stopKey && value.startsWith('allowed'))
              throw new DOMException('blocked', 'SecurityError');
            localStorage.setItem(key, value);
          },
          removeItem: (key) => localStorage.removeItem(key)
        }),
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: tab })
      ).resolves.toBe(false);
      expect(tab.stopped(USER, PROJECT)).toBe(true);
    });

    it('an Allow that cannot read storage after its last write starts nothing', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      await liveAgentConsentStops().revoke(USER, PROJECT, () =>
        Promise.resolve()
      );
      // Tab B revokes the moment tab A replaces its stop mark, and closes
      // before it takes the lock; from then on tab A's storage cannot be
      // read (site data blocked, say).
      const b = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => ({ request: () => new Promise<never>(() => undefined) }),
        dispatch: () => undefined
      });
      let unreadable = false;
      const a = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => {
            if (unreadable) throw new DOMException('blocked', 'SecurityError');
            return localStorage.getItem(key);
          },
          setItem: (key, value) => {
            localStorage.setItem(key, value);
            if (key === stopKey && value.startsWith('allowed')) {
              void b.revoke(USER, PROJECT, failing).catch(() => undefined);
              unreadable = true;
            }
          },
          removeItem: (key) => localStorage.removeItem(key)
        }),
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: a })
      ).resolves.toBe(false);
      expect(unreadable).toBe(true);
      expect(b.stopped(USER, PROJECT)).toBe(true);
    });

    it('an Allow whose stop mark could not be replaced starts nothing, even once storage cannot be read', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      await liveAgentConsentStops().revoke(USER, PROJECT, () =>
        Promise.resolve()
      );
      let unreadable = false;
      const tab = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => {
            if (unreadable) throw new DOMException('blocked', 'SecurityError');
            return localStorage.getItem(key);
          },
          setItem: (key, value) => {
            if (key === stopKey && value.startsWith('allowed')) {
              unreadable = true;
              throw new DOMException('blocked', 'SecurityError');
            }
            localStorage.setItem(key, value);
          },
          removeItem: (key) => localStorage.removeItem(key)
        }),
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: tab })
      ).resolves.toBe(false);
      expect(unreadable).toBe(true);
      expect(localStorage.getItem(stopKey)).not.toMatch(/^allowed/);
    });

    it('a refused Allow keeps a Revoke held only in this tab', async () => {
      const { deps } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      await liveAgentConsentStops().revoke(USER, PROJECT, () =>
        Promise.resolve()
      );
      let blocked = true;
      let unreadable = false;
      const tab = createLiveAgentConsentStops({
        storage: () => ({
          getItem: (key) => {
            if (unreadable) throw new DOMException('blocked', 'SecurityError');
            return localStorage.getItem(key);
          },
          setItem: (key, value) => {
            if (blocked) throw new DOMException('blocked', 'SecurityError');
            localStorage.setItem(key, value);
            // Reads fail right after the Allow's last write.
            if (key === stopKey && value.startsWith('allowed'))
              unreadable = true;
          },
          removeItem: (key) => localStorage.removeItem(key)
        }),
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      // A Revoke while writes are blocked: held only in this tab's memory.
      await expect(tab.revoke(USER, PROJECT, failing)).rejects.toThrow(
        'offline'
      );
      expect(tab.stopped(USER, PROJECT)).toBe(true);
      // Writes recover; the account stores the Allow, but its final reads
      // fail, so it is refused.
      blocked = false;
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: tab })
      ).resolves.toBe(false);
      expect(unreadable).toBe(true);
      // Once reads recover, this tab still asks again.
      unreadable = false;
      expect(tab.stopped(USER, PROJECT)).toBe(true);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: tab })
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('a check refuses once a Revoke took the room while it read', async () => {
      const { deps, agent } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      const load = agent.api.load;
      agent.api.load = async (projectId) => {
        const answer = await load(projectId);
        // Another tab's Revoke flags the room, with storage full, and that
        // tab closes before it takes the lock.
        void createLiveAgentConsentStops({
          storage: () => quota(quota(0).used()).storage,
          locks: () => new FakeLockManager(),
          dispatch: () => undefined
        })
          .revoke(USER, PROJECT, failing)
          .catch(() => undefined);
        return answer;
      };
      await expect(
        checkLiveAgentConsent(USER, PROJECT, deps)
      ).resolves.toMatchObject({ kind: 'ask' });
      agent.api.load = load;
      await expect(
        checkLiveAgentConsent(USER, PROJECT, deps)
      ).resolves.toMatchObject({ kind: 'ask' });
    });

    it('admits nothing while storage refuses room for a Revoke', async () => {
      const { deps, agent } = account();
      // An allowance stored from another device; this browser never kept
      // room for it, and its storage is full.
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      localStorage.removeItem(roomKey);
      const full = createLiveAgentConsentStops({
        storage: () => quota(0).storage,
        locks: () => new FakeLockManager(),
        dispatch: () => undefined
      });
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops: full })
      ).resolves.toEqual({
        kind: 'unavailable',
        reason: LIVE_AGENT_STORAGE_UNAVAILABLE
      });
      const rows = agent.rows.size;
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 1, { ...deps, stops: full })
      ).rejects.toThrow(LIVE_AGENT_STORAGE_UNAVAILABLE);
      expect(agent.rows.size).toBe(rows);
    });

    it('keeping room is no stop: it ends no session in another tab', () => {
      expect(
        isLiveAgentStopFor(
          roomKey,
          localStorage.getItem(roomKey) ?? 'x',
          PROJECT
        )
      ).toBe(false);
      expect(isLiveAgentStopFor(pendingKey, 'a'.repeat(24), PROJECT)).toBe(
        true
      );
      // A Revoke's flag in its place is one.
      expect(
        isLiveAgentStopFor(roomKey, `revoking:${'a'.repeat(24)}`, PROJECT)
      ).toBe(true);
      // An Allow replacing a stop mark is none; the stop mark is one.
      expect(
        isLiveAgentStopFor(
          stopKey,
          `allowed|${'a'.repeat(24)}.`.padEnd(LIVE_AGENT_STOP_LENGTH, '-'),
          PROJECT
        )
      ).toBe(false);
      expect(
        isLiveAgentStopFor(
          stopKey,
          `${'b'.repeat(24)}|${'a'.repeat(24)}.`.padEnd(
            LIVE_AGENT_STOP_LENGTH,
            '-'
          ),
          PROJECT
        )
      ).toBe(true);
    });

    it('reseals the agent’s records after a key rotation under the consent lock', async () => {
      const { deps, agentCtx } = account();
      await allowLiveAgentConsent(USER, PROJECT, 0, deps);
      const serialized: string[] = [];
      await expect(
        consentModule.resealConsentsAfterRotation({
          ...agentCtx,
          serialize: (projectId, work) => {
            serialized.push(projectId);
            return work();
          }
        })
      ).resolves.toBe(true);
      expect(serialized).toEqual([PROJECT]);
    });

    it('the page’s live agent context reseals under the project’s consent lock', async () => {
      const locks = withLockManager();
      resetLiveAgentConsentStopsForTests();
      rememberUnlockedAccount(USER, {
        generation: 1,
        commitment: '00',
        accountKey: ACCOUNT_KEY.slice(),
        encryptionPrivateKey: {} as CryptoKey
      });
      try {
        const ctx = consentModule.liveAgentConsentContext(USER)!;
        const name = `openzcad:live-agent-consent:v1:${USER}:${PROJECT}`;
        await expect(
          ctx.serialize!(PROJECT, async () => locks.isHeld(name))
        ).resolves.toBe(true);
      } finally {
        lockAccount(USER);
      }
    });

    it('fails closed without Web Locks: nothing is allowed, and it says why', async () => {
      const { deps, agent } = account();
      const stops = createLiveAgentConsentStops({
        storage: () => localStorage,
        locks: () => null,
        dispatch: () => undefined
      });
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, { ...deps, stops })
      ).rejects.toBeInstanceOf(LiveAgentLocksUnavailableError);
      expect(agent.rows.size).toBe(0);
      await expect(
        checkLiveAgentConsent(USER, PROJECT, { ...deps, stops })
      ).resolves.toEqual({
        kind: 'unavailable',
        reason: LIVE_AGENT_LOCKS_UNAVAILABLE
      });
      // A Revoke still runs, and still stops this device.
      await expect(
        stops.revoke(USER, PROJECT, async () => 'sent')
      ).resolves.toBe('sent');
      expect(stops.stopped(USER, PROJECT)).toBe(true);
    });

    it('the page’s stops fail closed when the browser has no lock manager', async () => {
      const { deps } = account();
      vi.stubGlobal('navigator', {});
      resetLiveAgentConsentStopsForTests();
      await expect(
        checkLiveAgentConsent(USER, PROJECT, deps)
      ).resolves.toMatchObject({ kind: 'unavailable' });
      await expect(
        allowLiveAgentConsent(USER, PROJECT, 0, deps)
      ).rejects.toThrow(LIVE_AGENT_LOCKS_UNAVAILABLE);
    });
  });

  it('cannot connect while encryption is locked on this device', async () => {
    await expect(
      checkLiveAgentConsent(USER, PROJECT, { context: () => null })
    ).resolves.toMatchObject({ kind: 'unavailable', reason: /Unlock/ });
  });

  it('says so when the server stores no consent', async () => {
    const { agentCtx } = account();
    const failing: LiveAgentConsentDeps = {
      context: () => ({
        ...agentCtx,
        api: {
          ...agentCtx.api,
          load: async () => {
            throw Object.assign(new Error('off'), { status: 503 });
          }
        }
      })
    };
    await expect(
      checkLiveAgentConsent(USER, PROJECT, failing)
    ).resolves.toMatchObject({ kind: 'unavailable', reason: /doesn’t store/ });
  });

  it('carries over nothing from a Worker without the agent’s records', async () => {
    const { agentCtx, assistantCtx } = account();
    const missing = (ctx: consentModule.AssistantConsentContext) => ({
      ...ctx,
      api: {
        ...ctx.api,
        list: async () => {
          throw Object.assign(new Error('off'), { status: 503 });
        }
      }
    });
    await expect(
      consentModule.resealConsentsAfterRotation(missing(agentCtx))
    ).resolves.toBe(true);
    // The assistant's stays pending, as before.
    await expect(
      consentModule.resealConsentsAfterRotation(missing(assistantCtx))
    ).resolves.toBe(false);
  });
});

describe('the live agent consent copy', () => {
  it('lists every tool the live agent API serves, for this copy version', () => {
    // What an Edit-scope live session lists: every tool it can return.
    const tools = createAgentApi({
      workspace: {} as never,
      preflight: (() => undefined) as never,
      scope: 'edit',
      live: {} as never
    })
      .tools()
      .map((tool) => tool.name)
      .sort();
    // A new tool fails here until the copy says what it returns and
    // LIVE_AGENT_CONSENT_COPY_VERSION is bumped.
    expect(
      LIVE_AGENT_CONSENT_TOOLS_BY_COPY_VERSION[LIVE_AGENT_CONSENT_COPY_VERSION]
    ).toEqual(tools);
    const covered = new Set(
      LIVE_AGENT_CONSENT_ITEMS.flatMap((item) => item.tools)
    );
    expect([...covered].sort()).toEqual(tools);
  });

  it('names the view image', () => {
    expect(
      LIVE_AGENT_CONSENT_ITEMS.find((item) =>
        item.tools.includes('get_view_image')
      )?.detail
    ).toMatch(/image of the viewport/);
  });
});
