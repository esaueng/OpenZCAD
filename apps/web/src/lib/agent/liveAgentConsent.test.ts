import { describe, expect, it } from 'vitest';
import { createAgentApi } from '@openzcad/agent-api';
import { decodeAssistantConsent, fromBase64Url } from '@openzcad/crypto';
import {
  ASSISTANT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE,
  type E2eeAssistantConsentRecord
} from '@openzcad/shared';
import * as consentModule from '../e2ee/assistantConsent';
import {
  allowLiveAgentConsent,
  checkLiveAgentConsent,
  type LiveAgentConsentDeps
} from './liveAgentConsent';
import {
  LIVE_AGENT_CONSENT_ITEMS,
  LIVE_AGENT_CONSENT_TOOLS_BY_COPY_VERSION
} from './liveAgentConsentCopy';

const USER = 'user-1';
const PROJECT = 'project-1';
const ASSISTANT_ROUTE = 'v2|deployment|openrouter|model|abc';

/** An account that stores one record per project, as the Worker does. */
function account() {
  const stored = new Map<string, E2eeAssistantConsentRecord>();
  const api: consentModule.AssistantConsentApi = {
    list: async () => ({ consents: [...stored.values()] }),
    load: async (projectId) => ({ consent: stored.get(projectId) ?? null }),
    save: async (projectId, request) => {
      const decoded = decodeAssistantConsent(fromBase64Url(request.record));
      const record: E2eeAssistantConsentRecord = {
        projectId,
        record: request.record,
        recordMac: request.recordMac,
        allowed: decoded.allowed,
        copyVersion: decoded.copyVersion,
        route: decoded.route,
        sequence: decoded.sequence,
        updatedAt: '2026-12-05T00:00:00.000Z',
        revokedAt: null
      };
      stored.set(projectId, record);
      return { consent: record };
    },
    members: async () => ({ consents: [] })
  };
  const ctx: consentModule.AssistantConsentContext = {
    userId: USER,
    accountKey: new Uint8Array(32).fill(5),
    api,
    pins: consentModule.memoryConsentPins()
  };
  const deps: LiveAgentConsentDeps = { context: () => ctx };
  return { ctx, deps, stored };
}

describe('the live agent consent', () => {
  it('asks until allowed, then verifies under the account key', async () => {
    const { deps, stored } = account();
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'ask',
      floor: 0
    });
    await expect(allowLiveAgentConsent(USER, PROJECT, 0, deps)).resolves.toBe(
      true
    );
    expect(stored.get(PROJECT)).toMatchObject({
      allowed: true,
      route: LIVE_AGENT_CONSENT_ROUTE,
      copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION
    });
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'allowed'
    });
  });

  it('never stands in for the assistant’s consent, nor the other way', async () => {
    const { ctx, deps } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const agentState = await consentModule.loadAssistantConsent(ctx, PROJECT);
    expect(consentModule.liveAgentConsentPermits(agentState)).toBe(true);
    expect(consentModule.consentPermits(agentState, ASSISTANT_ROUTE)).toBe(
      false
    );
    expect(
      consentModule.consentPermits(agentState, LIVE_AGENT_CONSENT_ROUTE)
    ).toBe(false);

    // The assistant's own Allow writes its copy and route; the agent asks
    // again, past the record it replaced.
    const assistantState = await consentModule.saveAssistantConsent(
      ctx,
      PROJECT,
      { allowed: true, route: ASSISTANT_ROUTE },
      consentModule.consentFloor(agentState)
    );
    expect(assistantState).toMatchObject({
      copyVersion: ASSISTANT_CONSENT_COPY_VERSION
    });
    expect(consentModule.consentPermits(assistantState, ASSISTANT_ROUTE)).toBe(
      true
    );
    expect(consentModule.liveAgentConsentPermits(assistantState)).toBe(false);
    await expect(checkLiveAgentConsent(USER, PROJECT, deps)).resolves.toEqual({
      kind: 'ask',
      floor: 2
    });
  });

  it('refuses a record the account key did not MAC', async () => {
    const { deps, stored } = account();
    await allowLiveAgentConsent(USER, PROJECT, 0, deps);
    const record = stored.get(PROJECT)!;
    stored.set(PROJECT, { ...record, recordMac: 'A'.repeat(43) });
    await expect(
      checkLiveAgentConsent(USER, PROJECT, deps)
    ).resolves.toMatchObject({ kind: 'ask' });
  });

  it('cannot connect while encryption is locked on this device', async () => {
    await expect(
      checkLiveAgentConsent(USER, PROJECT, { context: () => null })
    ).resolves.toMatchObject({ kind: 'unavailable', reason: /Unlock/ });
  });

  it('says so when the server stores no consent', async () => {
    const { ctx } = account();
    const failing: LiveAgentConsentDeps = {
      context: () => ({
        ...ctx,
        api: {
          ...ctx.api,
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
