import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONSENT_SEQUENCE_CEILING as C,
  LIVE_AGENT_CONSENT_ROUTE
} from '@openzcad/shared';
import {
  encodeAssistantConsent,
  encodeLiveAgentConsent,
  macAssistantConsent,
  macLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  loadAssistantConsent,
  saveAssistantConsent,
  localStorageConsentPins,
  type AssistantConsentContext
} from './assistantConsent';
import {
  consentFence,
  observeConsentGeneration,
  readConsentGeneration,
  withConsentState
} from './consentGenerationState';
import {
  consentMinimumPermits,
  initializeConsentMarkers,
  publishConsentMinimum,
  CONSENT_MARKER_BUDGET
} from './consentFloorMarkers';
import {
  assistantGrant,
  beginAssistantAllow,
  completeAssistantAllow,
  prepareAssistantGrant
} from './assistantConsentGrants';
import {
  beginLiveAgentGrant,
  grantLiveAgent,
  liveAgentGrant
} from '../agent/liveAgentGrants';
import type { E2eeAssistantConsentRecord } from '@openzcad/shared';

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  let queue = Promise.resolve();
  vi.stubGlobal('navigator', {
    locks: {
      request: (_name: string, work: () => unknown) => {
        const run = queue.then(work);
        queue = run.then(
          () => undefined,
          () => undefined
        );
        return run;
      }
    }
  });
});
describe.each(['assistant', 'live-agent'] as const)(
  '%s generation migration and floor fence',
  (kind) => {
    const key = new Uint8Array(32).fill(9);
    const encode =
      kind === 'assistant' ? encodeAssistantConsent : encodeLiveAgentConsent;
    const mac =
      kind === 'assistant' ? macAssistantConsent : macLiveAgentConsent;
    async function fixture() {
      let remote: E2eeAssistantConsentRecord | null = null;
      let fail = false;
      const ctx: AssistantConsentContext = {
        userId: 'u',
        accountKey: key,
        kind,
        pins: localStorageConsentPins(localStorage, kind),
        signWrite: async () => ({
          statement: 'synthetic',
          signature: 'synthetic'
        }),
        api: {
          load: async () => ({ consent: remote }),
          list: async () => ({ consents: remote ? [remote] : [] }),
          members: async () => ({ consents: [] }),
          save: async (_project, body) => {
            if (fail) throw new Error('offline');
            const decoded = JSON.parse(
              new TextDecoder().decode(
                Uint8Array.from(
                  atob(body.record.replace(/-/g, '+').replace(/_/g, '/')),
                  (c) => c.charCodeAt(0)
                )
              )
            ) as {
              allowed: boolean;
              sequence: number;
              route: string;
              copyVersion: number;
              consentGeneration: string;
            };
            remote = {
              ...body,
              ...decoded,
              projectId: 'p',
              updatedAt: 'now',
              revokedAt: decoded.allowed ? null : 'now'
            };
            return { consent: remote };
          }
        }
      };
      const save = (allowed = true) =>
        saveAssistantConsent(
          ctx,
          'p',
          {
            allowed,
            route: kind === 'assistant' ? 'route' : LIVE_AGENT_CONSENT_ROUTE
          },
          C
        );
      const row = async (
        allowed: boolean,
        sequence: number,
        generation = readConsentGeneration(kind, 'u', 'p')!.consentGeneration
      ) => {
        const current = readConsentGeneration(kind, 'u', 'p')!;
        const bytes = encode({
          userId: 'u',
          projectId: 'p',
          allowed,
          sequence,
          route: allowed
            ? kind === 'assistant'
              ? 'route'
              : LIVE_AGENT_CONSENT_ROUTE
            : '',
          copyVersion: 1,
          consentGeneration: generation,
          previousConsentGeneration: current.previousConsentGeneration
        });
        return {
          ...remote!,
          record: toBase64Url(bytes),
          recordMac: toBase64Url(await mac(key, bytes)),
          sequence,
          allowed
        };
      };
      const grant = () => {
        const state = readConsentGeneration(kind, 'u', 'p')!;
        if (kind === 'live-agent')
          return grantLiveAgent(
            'u',
            'p',
            state.sequence,
            beginLiveAgentGrant('u', 'p')!
          );
        prepareAssistantGrant('u', 'p');
        return completeAssistantAllow(beginAssistantAllow('u', 'p')!, {
          sequence: state.sequence,
          route: 'route',
          copyVersion: 1
        });
      };
      const current = () =>
        kind === 'assistant'
          ? assistantGrant('u', 'p') !== null
          : liveAgentGrant('u', 'p') !== null;
      return {
        ctx,
        save,
        row,
        grant,
        current,
        setRemote: (r: E2eeAssistantConsentRecord) => {
          remote = r;
        },
        offline: (value: boolean) => {
          fail = value;
        }
      };
    }
    it.each([C, C + 1])(
      'authentically retires a floor-only legacy profile at %i, then needs another explicit Allow',
      async (minimum) => {
        const legacy = `openzcad:${kind === 'assistant' ? 'e2ee-assistant-consent-floor' : 'e2ee-live-agent-floor'}:v1:u:p:${minimum}`;
        localStorage.setItem(legacy, '1');
        localStorage.setItem(
          `openzcad:e2ee-${kind}-consent-pin:v1:u:p`,
          String(C)
        );
        localStorage.setItem(
          `openzcad:e2ee-${kind}-consent-seen:v1:u:p`,
          'remembered conflict'
        );
        const f = await fixture();
        expect(f.current()).toBe(false);
        expect(await f.save()).toMatchObject({
          kind: 'verified',
          allowed: false,
          sequence: 1
        });
        expect(f.grant()).toBeFalsy();
        expect(localStorage.getItem(legacy)).toBe('1');
        expect(await f.save()).toMatchObject({
          kind: 'verified',
          allowed: true,
          sequence: 2
        });
        expect(f.grant()).toBeTruthy();
        expect(f.current()).toBe(true);
      }
    );
    it('keeps a pending higher Stop across lower observations, arbitrary key reordering and an occupied lock', async () => {
      const f = await fixture();
      await f.save();
      await f.save();
      expect(f.grant()).toBeTruthy();
      let release!: () => void;
      let entered!: () => void;
      const enteredPromise = new Promise<void>((r) => {
        entered = r;
      });
      const occupied = withConsentState(
        kind,
        'u',
        'p',
        () =>
          new Promise<void>((r) => {
            release = r;
            entered();
          })
      );
      await enteredPromise;
      const state = readConsentGeneration(kind, 'u', 'p')!;
      const stop = observeConsentGeneration(
        kind,
        'u',
        'p',
        {
          consentGeneration: state.consentGeneration,
          sequence: 40,
          allowed: false
        },
        'authenticated-stop-40'
      );
      expect(f.current()).toBe(false);
      const lower = observeConsentGeneration(
        kind,
        'u',
        'p',
        {
          consentGeneration: state.consentGeneration,
          sequence: 3,
          allowed: true
        },
        'authenticated-allow-3'
      );
      // No key(index)/length inventory is permitted at the authorization boundary.
      vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
        throw new Error('reordered');
      });
      expect(f.current()).toBe(false);
      release();
      await occupied;
      await stop;
      await lower;
      expect(readConsentGeneration(kind, 'u', 'p')!.minimum).toBe(41);
      expect(f.grant()).toBeFalsy();
      expect(f.current()).toBe(false);
    });
    it('refuses authentic conflicting same-sequence records and old grants after genuine terminal recovery', async () => {
      const f = await fixture();
      await f.save();
      await f.save();
      expect(f.grant()).toBeTruthy();
      const original = readConsentGeneration(kind, 'u', 'p')!;
      const stopped = await f.row(false, 2);
      f.setRemote(stopped);
      expect(await loadAssistantConsent(f.ctx, 'p')).toMatchObject({
        kind: 'refused'
      });
      expect(f.current()).toBe(false);
      // A terminal record still has a valid MAC. Recovery is a fresh Stop.
      const terminal = await f.row(false, C);
      f.setRemote(terminal);
      await loadAssistantConsent(f.ctx, 'p');
      expect(await f.save()).toMatchObject({ allowed: false, sequence: 1 });
      expect(readConsentGeneration(kind, 'u', 'p')!.consentGeneration).not.toBe(
        original.consentGeneration
      );
      expect(await f.save()).toMatchObject({ allowed: true, sequence: 2 });
      expect(f.grant()).toBeTruthy();
      f.setRemote(stopped);
      expect(await loadAssistantConsent(f.ctx, 'p')).toMatchObject({
        kind: 'refused'
      });
    });
    it('retains an interrupted Stop proposal across reload and retries the same generation', async () => {
      const f = await fixture();
      f.offline(true);
      await expect(f.save()).rejects.toThrow('offline');
      const pending = readConsentGeneration(kind, 'u', 'p')!;
      expect(pending.pending).toBeDefined();
      expect(f.current()).toBe(false);
      f.offline(false);
      expect(await f.save()).toMatchObject({ allowed: false });
      expect(readConsentGeneration(kind, 'u', 'p')!.consentGeneration).toBe(
        pending.consentGeneration
      );
      expect(await f.save()).toMatchObject({ allowed: true });
      expect(f.grant()).toBeTruthy();
    });
    it('keeps total storage bounded across repeated renewal and interrupted cleanup', async () => {
      const f = await fixture();
      await f.save();
      await f.save();
      const remove = localStorage.removeItem.bind(localStorage);
      for (let attempt = 0; attempt < 20; attempt++) {
        f.setRemote(await f.row(false, C));
        await loadAssistantConsent(f.ctx, 'p');
        // A cleanup interruption only leaves the inactive bank occupied.
        const spy = vi
          .spyOn(localStorage, 'removeItem')
          .mockImplementation((key) => {
            if (
              attempt % 2 === 0 &&
              key.includes('consent-floor') &&
              !key.endsWith('ready')
            )
              return;
            remove(key);
          });
        expect(await f.save()).toMatchObject({ allowed: false, sequence: 1 });
        spy.mockRestore();
        expect(await f.save()).toMatchObject({ allowed: true, sequence: 2 });
        expect(f.grant()).toBeTruthy();
        expect(localStorage.length).toBeLessThanOrEqual(
          2 * (CONSENT_MARKER_BUDGET + 1) + 8
        );
      }
    });
    it('fails closed when minimum and health writes fail, then renews after space is available', async () => {
      const f = await fixture();
      await f.save();
      await f.save();
      expect(f.grant()).toBeTruthy();
      const original = readConsentGeneration(kind, 'u', 'p')!;
      const set = localStorage.setItem.bind(localStorage);
      const spy = vi
        .spyOn(localStorage, 'setItem')
        .mockImplementation((key, value) => {
          if (key.includes('consent-floor')) throw new Error('synthetic quota');
          set(key, value);
        });
      await expect(
        observeConsentGeneration(
          kind,
          'u',
          'p',
          {
            consentGeneration: original.consentGeneration,
            sequence: 3,
            allowed: false
          },
          'stop-3'
        )
      ).rejects.toThrow('synthetic quota');
      spy.mockRestore();
      expect(f.current()).toBe(false);
      expect(f.grant()).toBeFalsy();
      expect(await f.save()).toMatchObject({ allowed: false, sequence: 1 });
      expect(await f.save()).toMatchObject({ allowed: true, sequence: 2 });
      expect(f.grant()).toBeTruthy();
    });
    it('can renew again after quota fails while committing an acknowledged Stop', async () => {
      const f = await fixture();
      const save = f.ctx.api.save;
      let restore: (() => void) | undefined;
      f.ctx.api.save = async (...args) => {
        const response = await save(...args);
        const set = localStorage.setItem.bind(localStorage);
        const spy = vi
          .spyOn(localStorage, 'setItem')
          .mockImplementation((key, value) => {
            if (key.includes('consent-floor'))
              throw new Error('synthetic quota after acknowledgement');
            set(key, value);
          });
        restore = () => spy.mockRestore();
        return response;
      };
      await expect(f.save()).rejects.toThrow();
      restore?.();
      f.ctx.api.save = save;
      expect(f.current()).toBe(false);
      expect(await f.save()).toMatchObject({ allowed: false, sequence: 1 });
      expect(await f.save()).toMatchObject({ allowed: true, sequence: 2 });
      expect(f.grant()).toBeTruthy();
    });
    it('uses a string legacy predecessor when a damaged row supplies an array generation', async () => {
      const f = await fixture();
      f.setRemote({
        projectId: 'p',
        allowed: true,
        route: 'route',
        sequence: 1,
        copyVersion: 1,
        updatedAt: 'now',
        revokedAt: null,
        record: toBase64Url(
          new TextEncoder().encode(
            JSON.stringify({ consentGeneration: ['a'.repeat(32)] })
          )
        ),
        recordMac: toBase64Url(new Uint8Array(32))
      });
      expect(await f.save()).toMatchObject({
        kind: 'verified',
        allowed: false,
        sequence: 1
      });
      expect(
        readConsentGeneration(kind, 'u', 'p')?.previousConsentGeneration
      ).toBe('legacy');
      expect(await f.save()).toMatchObject({ allowed: true, sequence: 2 });
      expect(f.grant()).toBeTruthy();
    });
    it('refuses above-ceiling input before publishing any minimum', async () => {
      const f = await fixture();
      await f.save();
      await f.save();
      expect(f.grant()).toBeTruthy();
      const before = readConsentGeneration(kind, 'u', 'p')!;
      f.setRemote(await f.row(false, C + 1));
      expect(await loadAssistantConsent(f.ctx, 'p')).toMatchObject({
        kind: 'refused'
      });
      expect(readConsentGeneration(kind, 'u', 'p')).toEqual(before);
      expect(consentFence(kind, 'u', 'p')).toBe(before.fence);
    });
  }
);
it('uses a bounded monotone floor fence, including C+1 and conservative bucket exhaustion', () => {
  const store = localStorage;
  const scope = 'synthetic';
  const gen = 'a'.repeat(32);
  initializeConsentMarkers(store, scope, gen);
  for (let m = 1; m <= 256; m++) {
    publishConsentMinimum(store, scope, gen, m);
    for (let n = 1; n < m; n++)
      expect(consentMinimumPermits(store, scope, gen, n)).toBe(false);
  }
  expect(store.length).toBeLessThanOrEqual(CONSENT_MARKER_BUDGET + 1);
  publishConsentMinimum(store, scope, gen, C + 1);
  expect(consentMinimumPermits(store, scope, gen, C)).toBe(false);
});

it('a paused retired writer cannot erase a floor in a reused marker bank', () => {
  const scope = 'reuse';
  const old = '1'.repeat(32),
    active = '3'.repeat(32);
  initializeConsentMarkers(localStorage, scope, old);
  const set = localStorage.setItem.bind(localStorage);
  let resumed = false;
  const spy = vi
    .spyOn(localStorage, 'setItem')
    .mockImplementation((key, value) => {
      if (!resumed && key.includes(':31:')) {
        resumed = true;
        initializeConsentMarkers(localStorage, scope, active);
        publishConsentMinimum(localStorage, scope, active, 40);
      }
      set(key, value);
    });
  expect(() => publishConsentMinimum(localStorage, scope, old, 3)).toThrow();
  spy.mockRestore();
  expect(resumed).toBe(true);
  for (let sequence = 1; sequence < 40; sequence++)
    expect(consentMinimumPermits(localStorage, scope, active, sequence)).toBe(
      false
    );
});
