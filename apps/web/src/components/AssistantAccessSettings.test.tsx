import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeAssistantConsent,
  decodeLiveAgentConsent,
  encodeAssistantConsent as rawEncodeAssistantConsent,
  encodeLiveAgentConsent as rawEncodeLiveAgentConsent,
  fromBase64Url,
  macAssistantConsent,
  macLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  ASSISTANT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE,
  type E2eeAssistantConsentRecord,
  type E2eeSaveAssistantConsentRequest
} from '@openzcad/shared';
import {
  memoryConsentPins,
  type AssistantConsentApi
} from '../lib/e2ee/assistantConsent';
import { E2eeApiError } from '../lib/e2ee/e2eeApi';
import {
  LIVE_AGENT_CONSENT_STOPPED_EVENT,
  liveAgentConsentStops,
  resetLiveAgentConsentStopsForTests
} from '../lib/agent/liveAgentConsentStops';
import { lockAccount, rememberUnlockedAccount } from '../lib/e2ee/unlockedKeys';
import { assistantConsentRoute } from '../lib/assistant/consentCopy';
import { withLockManager } from '../test/fakeLockManager';
import { AssistantAccessSettings, routeWords } from './AssistantAccessSettings';
import { AssistantConsentSummary } from './assistant/AssistantConsentSummary';

import {
  readConsentGeneration,
  withConsentState
} from '../lib/e2ee/consentGenerationState';
import {
  seedConsentGeneration,
  TEST_CONSENT_GENERATION
} from '../test/consentGeneration';
vi.mock('../lib/e2ee/accountRecordSigning', () => ({
  signAccountRecordWrite: async () => ({ statement: 'test', signature: 'test' })
}));
const encodeAssistantConsent = (
  value: Parameters<typeof rawEncodeAssistantConsent>[0]
) =>
  rawEncodeAssistantConsent({
    ...value,
    consentGeneration: TEST_CONSENT_GENERATION,
    previousConsentGeneration: 'legacy'
  });
const encodeLiveAgentConsent = (
  value: Parameters<typeof rawEncodeLiveAgentConsent>[0]
) =>
  rawEncodeLiveAgentConsent({
    ...value,
    consentGeneration: TEST_CONSENT_GENERATION,
    previousConsentGeneration: 'legacy'
  });
const USER = 'user_alice';
const ACCOUNT_KEY = new Uint8Array(32).fill(5);
const ASSISTANT_STATUS = {
  source: 'deployment',
  provider: 'openrouter',
  model: 'test-model',
  endpoint: 'https://openrouter.ai/api/v1/responses'
} as const;
const ROUTE = assistantConsentRoute(ASSISTANT_STATUS);

describe('routeWords', () => {
  it('names the key, provider and model of a stored route', () => {
    expect(routeWords(ROUTE)).toBe('OpenZCAD’s key · openrouter · test-model');
    expect(
      routeWords(
        assistantConsentRoute({
          source: 'personal',
          provider: 'openai',
          model: 'gpt-5'
        })
      )
    ).toBe('Your key · openai · gpt-5');
    expect(routeWords('deployment|openrouter|test-model')).toBe(
      'Unknown provider'
    );
  });
});

function unlock() {
  withLockManager();
  resetLiveAgentConsentStopsForTests();
  rememberUnlockedAccount(USER, {
    generation: 1,
    commitment: '00',
    accountKey: ACCOUNT_KEY.slice(),
    encryptionPrivateKey: {} as CryptoKey
  });
}

beforeEach(() => {
  withLockManager();
  resetLiveAgentConsentStopsForTests();
});

afterEach(async () => {
  // Drain deferred Settings verification before resetting this synthetic profile.
  lockAccount(USER);
  await liveAgentConsentStops()
    .check(USER, 'proj_a', async () => undefined)
    .catch(() => undefined);
  await withConsentState('live-agent', USER, 'proj_a', () => undefined).catch(
    () => undefined
  );
  localStorage.clear();
  vi.unstubAllGlobals();
  resetLiveAgentConsentStopsForTests();
});

async function row(
  projectId: string,
  sequence: number,
  allowed = true,
  key = ACCOUNT_KEY
): Promise<E2eeAssistantConsentRecord> {
  const record = encodeAssistantConsent({
    userId: USER,
    projectId,
    allowed,
    copyVersion: ASSISTANT_CONSENT_COPY_VERSION,
    route: allowed ? ROUTE : '',
    sequence
  });
  seedConsentGeneration(
    'assistant',
    USER,
    projectId,
    sequence,
    toBase64Url(record),
    allowed
  );
  return {
    projectId,
    record: toBase64Url(record),
    recordMac: toBase64Url(await macAssistantConsent(key, record)),
    allowed,
    copyVersion: ASSISTANT_CONSENT_COPY_VERSION,
    route: allowed ? ROUTE : '',
    sequence,
    updatedAt: '2026-10-24T00:00:00.000Z',
    revokedAt: allowed ? null : '2026-10-24T00:00:00.000Z'
  };
}

function fakeApi(initial: E2eeAssistantConsentRecord[]) {
  const rows = new Map(initial.map((entry) => [entry.projectId, entry]));
  const api: AssistantConsentApi = {
    list: vi.fn(async () => ({ consents: [...rows.values()] })),
    load: vi.fn(async (projectId: string) => ({
      consent: rows.get(projectId) ?? null
    })),
    save: vi.fn(
      async (projectId: string, request: E2eeSaveAssistantConsentRequest) => {
        const decoded = decodeAssistantConsent(fromBase64Url(request.record));
        const entry: E2eeAssistantConsentRecord = {
          projectId,
          ...request,
          allowed: decoded.allowed,
          copyVersion: decoded.copyVersion,
          route: decoded.route,
          sequence: decoded.sequence,
          updatedAt: '2026-10-24T01:00:00.000Z',
          revokedAt: decoded.allowed ? null : '2026-10-24T01:00:00.000Z'
        };
        rows.set(projectId, entry);
        return { consent: entry };
      }
    ),
    members: vi.fn(async () => ({
      consents: [
        { userId: USER, allowed: true, updatedAt: 'x' },
        { userId: 'user_bob', allowed: true, updatedAt: 'x' },
        { userId: 'user_carol', allowed: false, updatedAt: 'x' }
      ]
    }))
  };
  return { api, rows };
}

const loadProjectName = async (id: string) =>
  id === 'proj_a' ? 'Secret bracket' : 'Forged one';

describe('Settings › Encryption › Assistant access (ADR-024 6-1)', () => {
  it('asks nothing of the consent routes while encrypted projects are closed', async () => {
    unlock();
    const { api } = fakeApi([await row('proj_a', 3)]);
    const config = vi.fn(async () => ({
      enabled: true,
      projectsEnabled: false
    }));
    const { container } = render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={{ ...api, config }}
        pins={memoryConsentPins()}
        loadProjectName={loadProjectName}
      />
    );
    await waitFor(() => expect(config).toHaveBeenCalled());
    expect(api.list).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('lists verified consents by name and revokes with the next sequence', async () => {
    unlock();
    const user = userEvent.setup();
    const loadName = vi.fn(loadProjectName);
    const { api, rows } = fakeApi([
      await row('proj_a', 3),
      // The server cannot make a project look allowed: a wrong key's MAC.
      await row('proj_b', 1, true, new Uint8Array(32).fill(1)),
      await row('proj_revoked', 5, false)
    ]);
    render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={loadName}
      />
    );
    expect(await screen.findByText('Secret bracket')).toBeTruthy();
    expect(screen.getByText('Allowed on another device')).toBeTruthy();
    expect(screen.getByText(/did not verify with your keys/)).toBeTruthy();
    expect(loadName.mock.calls).toEqual([['proj_a'], ['proj_b']]);
    await user.click(
      screen.getByRole('button', {
        name: 'Revoke assistant access to Secret bracket'
      })
    );
    await waitFor(() =>
      expect(rows.get('proj_a')).toMatchObject({ allowed: false, sequence: 4 })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: 'Revoke assistant access to Secret bracket'
        })
      ).toBeNull()
    );
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(loadName).toHaveBeenCalledTimes(2);
  });

  it('skips project names entirely with no consent records', async () => {
    unlock();
    const { api } = fakeApi([]);
    const loadName = vi.fn(loadProjectName);
    render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={loadName}
      />
    );
    expect(await screen.findByText('None')).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(loadName).not.toHaveBeenCalled();
  });

  it('revokes past an Allow stored since the list was read (stale sequence)', async () => {
    unlock();
    const user = userEvent.setup();
    const { api, rows } = fakeApi([await row('proj_a', 1)]);
    const save = api.save;
    let raced = false;
    api.save = vi.fn(
      async (projectId: string, request: E2eeSaveAssistantConsentRequest) => {
        if (!raced) {
          raced = true;
          // Another device's Allow lands at sequence 2 first: the account
          // refuses this revocation's sequence 2 as stale.
          rows.set(projectId, await row(projectId, 2));
          throw new E2eeApiError(
            409,
            'A newer assistant choice is already stored for this project. Reload and try again.',
            'E2EE_ASSISTANT_CONSENT_STALE'
          );
        }
        return save(projectId, request);
      }
    );
    render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={async () => 'Secret bracket'}
      />
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Revoke assistant access to Secret bracket'
      })
    );
    await waitFor(() =>
      expect(rows.get('proj_a')).toMatchObject({ allowed: false, sequence: 3 })
    );
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refreshes an exhausted cached choice before revoking', async () => {
    unlock();
    const { api, rows } = fakeApi([
      await row('proj_a', 0x7fffffff, true, new Uint8Array(32).fill(9))
    ]);
    render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={loadProjectName}
      />
    );
    const revoke = await screen.findByRole('button', {
      name: 'Revoke assistant access to Secret bracket'
    });
    rows.delete('proj_a');
    await userEvent.setup().click(revoke);
    await waitFor(() =>
      expect(rows.get('proj_a')).toMatchObject({ allowed: false, sequence: 1 })
    );
  });

  it('shows nothing when the account cannot store consent', async () => {
    unlock();
    const api: AssistantConsentApi = {
      list: vi.fn(async () => {
        throw new E2eeApiError(503, 'Not yet.');
      }),
      load: vi.fn(),
      save: vi.fn(),
      members: vi.fn()
    };
    const { container } = render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={loadProjectName}
      />
    );
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});

describe('the project properties row (ADR-024 6-1, M6)', () => {
  it('says who allowed it, verified for this account', async () => {
    const { api } = fakeApi([await row('proj_a', 2)]);
    render(
      <AssistantConsentSummary
        projectId="proj_a"
        userId={async () => USER}
        loadStatus={async () => ASSISTANT_STATUS}
        context={(_module, userId) => ({
          userId,
          accountKey: ACCOUNT_KEY,
          api,
          pins: memoryConsentPins()
        })}
      />
    );
    expect(
      await screen.findByText('Allowed by you · allowed by 1 other member')
    ).toBeTruthy();
  });

  it('says it will ask again when the provider policy changes', async () => {
    const { api } = fakeApi([await row('proj_a', 2)]);
    render(
      <AssistantConsentSummary
        projectId="proj_a"
        userId={async () => USER}
        loadStatus={async () => ({
          ...ASSISTANT_STATUS,
          encryptedProjectMayTrain: true
        })}
        context={(_module, userId) => ({
          userId,
          accountKey: ACCOUNT_KEY,
          api,
          pins: memoryConsentPins()
        })}
      />
    );
    expect(
      await screen.findByText(/older provider policy; it asks again/)
    ).toBeTruthy();
    expect(screen.queryByText(/Allowed by you/)).toBeNull();
  });

  it('does not trust a record the account key does not verify', async () => {
    const { api } = fakeApi([
      await row('proj_a', 2, true, new Uint8Array(32).fill(1))
    ]);
    render(
      <AssistantConsentSummary
        projectId="proj_a"
        userId={async () => USER}
        context={(_module, userId) => ({
          userId,
          accountKey: ACCOUNT_KEY,
          api,
          pins: memoryConsentPins()
        })}
      />
    );
    expect(await screen.findByText(/did not verify/)).toBeTruthy();
  });
});

describe('Settings › Encryption › Assistant access, once per mount', () => {
  it('reads the consents and the visible name once per mount', async () => {
    unlock();
    const { api } = fakeApi([await row('proj_a', 3)]);
    const loadName = vi.fn(loadProjectName);
    render(
      <AssistantAccessSettings
        userId={USER}
        unlocked
        api={api}
        pins={memoryConsentPins()}
        loadProjectName={loadName}
      />
    );
    expect(await screen.findByText('Secret bracket')).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(loadName.mock.calls).toEqual([['proj_a']]);
  });
});

describe('Settings › Encryption › Local agent access (L21 B5)', () => {
  async function agentRow(
    projectId: string,
    sequence: number
  ): Promise<E2eeAssistantConsentRecord> {
    const record = encodeLiveAgentConsent({
      userId: USER,
      projectId,
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence
    });
    seedConsentGeneration(
      'live-agent',
      USER,
      projectId,
      sequence,
      toBase64Url(record),
      true
    );
    return {
      projectId,
      record: toBase64Url(record),
      recordMac: toBase64Url(await macLiveAgentConsent(ACCOUNT_KEY, record)),
      allowed: true,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: LIVE_AGENT_CONSENT_ROUTE,
      sequence,
      updatedAt: '2026-12-05T00:00:00.000Z',
      revokedAt: null
    };
  }

  it('lists the agent’s own records and revokes one without the assistant’s', async () => {
    unlock();
    const user = userEvent.setup();
    const agent = fakeApi([await agentRow('proj_a', 2)]);
    // The fake decodes the assistant's kind; the agent's has its own.
    agent.api.save = vi.fn(
      async (projectId: string, request: E2eeSaveAssistantConsentRequest) => {
        const decoded = decodeLiveAgentConsent(fromBase64Url(request.record));
        const entry: E2eeAssistantConsentRecord = {
          projectId,
          ...request,
          allowed: decoded.allowed,
          copyVersion: decoded.copyVersion,
          route: decoded.route,
          sequence: decoded.sequence,
          updatedAt: '2026-12-05T01:00:00.000Z',
          revokedAt: decoded.allowed ? null : '2026-12-05T01:00:00.000Z'
        };
        agent.rows.set(projectId, entry);
        return { consent: entry };
      }
    );
    const stopped = vi.fn();
    window.addEventListener(LIVE_AGENT_CONSENT_STOPPED_EVENT, stopped);
    try {
      render(
        <AssistantAccessSettings
          userId={USER}
          unlocked
          kind="live-agent"
          api={agent.api}
          pins={memoryConsentPins()}
          loadProjectName={loadProjectName}
        />
      );
      expect(await screen.findByText('Local agent access')).toBeTruthy();
      // The group shows once the list is read; its rows once verified.
      expect(await screen.findByText('Allowed on another device')).toBeTruthy();
      await user.click(
        await screen.findByRole('button', {
          name: 'Revoke local agent access to Secret bracket'
        })
      );
      await waitFor(() =>
        expect(agent.rows.get('proj_a')).toMatchObject({
          allowed: false,
          sequence: 3
        })
      );
      // This device's sessions end, and it asks again until an Allow here;
      // the assistant's Stop generation is never touched.
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(liveAgentConsentStops().stopped(USER, 'proj_a')).toBe(true);
      expect(
        Object.keys(localStorage).filter((key) =>
          key.startsWith('openzcad:e2ee-assistant-')
        )
      ).toEqual([]);
    } finally {
      window.removeEventListener(LIVE_AGENT_CONSENT_STOPPED_EVENT, stopped);
      localStorage.clear();
      resetLiveAgentConsentStopsForTests();
    }
  });

  it('commits the new generation minimum without changing legacy pins', async () => {
    unlock();
    const locks = withLockManager();
    resetLiveAgentConsentStopsForTests();
    // Another device revoked: sequence 3. This device pinned 1 before.
    const revoked = await agentRow('proj_a', 3);
    const record = encodeLiveAgentConsent({
      userId: USER,
      projectId: 'proj_a',
      allowed: false,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
      route: '',
      sequence: 3
    });
    const agent = fakeApi([
      {
        ...revoked,
        record: toBase64Url(record),
        recordMac: toBase64Url(await macLiveAgentConsent(ACCOUNT_KEY, record)),
        allowed: false,
        route: '',
        revokedAt: '2026-12-05T00:00:00.000Z'
      }
    ]);
    const pins = memoryConsentPins('live-agent');
    await pins.write(USER, 'proj_a', 1);
    const name = `openzcad:live-agent-consent:v1:${USER}:proj_a`;
    const write = pins.write.bind(pins);
    let heldWhileWriting: boolean | null = null;
    pins.write = async (...args) => {
      heldWhileWriting = locks.isHeld(name);
      return write(...args);
    };
    try {
      render(
        <AssistantAccessSettings
          userId={USER}
          unlocked
          kind="live-agent"
          api={agent.api}
          pins={pins}
          loadProjectName={loadProjectName}
        />
      );
      // A later replay of the older allowance is then a rollback here.
      await waitFor(async () =>
        expect(
          readConsentGeneration('live-agent', USER, 'proj_a')?.minimum
        ).toBe(4)
      );
      expect(heldWhileWriting).toBeNull();
      expect(await pins.read(USER, 'proj_a')).toBe(1);
    } finally {
      // Deferred verification is drained by afterEach before global cleanup.
    }
  });

  it('lists and commits a verified minimum while the legacy consent coordinator is occupied', async () => {
    unlock();
    const locks = withLockManager();
    resetLiveAgentConsentStopsForTests();
    const agent = fakeApi([await agentRow('proj_a', 2)]);
    const pins = memoryConsentPins('live-agent');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Another tab's Allow holds the project's lock.
    void locks.request(
      `openzcad:live-agent-consent:v1:${USER}:proj_a`,
      () => held
    );
    try {
      render(
        <AssistantAccessSettings
          userId={USER}
          unlocked
          kind="live-agent"
          api={agent.api}
          pins={pins}
          loadProjectName={loadProjectName}
        />
      );
      // The list shows (Revoke included) while the Allow holds the lock,
      // and publishes only the grant minimum, with no re-MAC outside the lock.
      expect(await screen.findByText('Allowed on another device')).toBeTruthy();
      expect(
        await screen.findByRole('button', {
          name: 'Revoke local agent access to Secret bracket'
        })
      ).toBeTruthy();
      expect(agent.api.save).not.toHaveBeenCalled();
      expect(readConsentGeneration('live-agent', USER, 'proj_a')).toMatchObject(
        { sequence: 2, minimum: 2 }
      );
      // Its pin writes wait for the lock, behind the Allow, and then land.
      expect(
        locks.pendingCount(`openzcad:live-agent-consent:v1:${USER}:proj_a`)
      ).toBe(1);
      expect(await pins.read(USER, 'proj_a')).toBeNull();
      release();
      await waitFor(async () =>
        expect(
          readConsentGeneration('live-agent', USER, 'proj_a')?.sequence
        ).toBe(2)
      );
    } finally {
      release();
      // Deferred verification is drained by afterEach before global cleanup.
    }
  });
});
