import { describe, expect, it, vi } from 'vitest';
import type { AgentScope } from '@openzcad/agent-api';
import { fakeRelayModule } from '../../test/fakeRelayAgentPipe';
import { LIVE_AGENT_STOP_PREFIX } from './liveAgentConsentStops';
import {
  LIVE_AGENT_CONSENT_RECHECK_MS,
  LiveAgentConnections,
  MAX_HELD_AGENT_MESSAGES,
  cleanClientName,
  initializeClientName
} from './liveAgentConnections';
import type { LiveAgentSession } from './liveAgentSession';
import type { LiveAgentHost } from './liveAgentWorkspace';

const SLOT = 'S'.repeat(22);
const pairingSecret = () => new Uint8Array(32).fill(1);

function host(projectId = 'p1'): LiveAgentHost {
  return {
    document: () => ({ projectId }) as never
  } as unknown as LiveAgentHost;
}

/** A session that answers every request with `{"id":…,"result":{}}`. */
function sessions() {
  const made: { scope: AgentScope; received: string[]; closed: boolean }[] = [];
  const createSession = vi.fn(
    async ({
      scope,
      send
    }: {
      scope: AgentScope;
      send(message: string): void;
    }): Promise<LiveAgentSession> => {
      const record = { scope, received: [] as string[], closed: false };
      made.push(record);
      return {
        scope,
        workspace: { isPaused: false } as never,
        pipe: {
          closed: false,
          close() {},
          async receive(message: string) {
            record.received.push(message);
            const { id } = JSON.parse(message) as { id: number };
            send(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
          }
        },
        close() {
          record.closed = true;
        }
      };
    }
  );
  return { made, createSession };
}

function setup(options: Parameters<typeof fakeRelayModule>[0] = {}) {
  const relay = fakeRelayModule(options);
  const { made, createSession } = sessions();
  const report = vi.fn();
  const manager = new LiveAgentConnections({
    loadRelay: async () => relay,
    createSession,
    report
  });
  return { relay, made, createSession, manager, report };
}

const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { clientInfo: { name: 'Claude‮ Code\u0007', version: '1' } }
});
const toolsList = JSON.stringify({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/list'
});

describe('LiveAgentConnections', () => {
  it('holds every agent message until the user approves, then answers in order', async () => {
    const { relay, made, createSession, manager } = setup({ clientName: null });
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: new Uint8Array(32).fill(7)
    });
    const fake = relay.relays[0]!;
    expect(fake.input.secret?.[0]).toBe(7);
    expect(manager.list()[0]).toMatchObject({ phase: 'approving' });

    const first = fake.agentSends(initialize);
    const second = fake.agentSends(toolsList);
    await Promise.resolve();
    // The name is read from the held initialize; nothing has been answered
    // and no session exists.
    expect(manager.list()[0]?.clientName).toBe('Claude Code');
    expect(fake.sent).toEqual([]);
    expect(createSession).not.toHaveBeenCalled();

    manager.approve(id, 'edit', { id: 'p1', name: 'Bracket', consent: false });
    await manager.release(id, host('p1'));
    await Promise.all([first, second]);
    expect(made[0]?.scope).toBe('edit');
    expect(made[0]?.received).toEqual([initialize, toolsList]);
    expect(fake.sent.map((m) => (JSON.parse(m) as { id: number }).id)).toEqual([
      1, 2
    ]);
    expect(manager.list()[0]).toMatchObject({
      phase: 'connected',
      scope: 'edit',
      projectName: 'Bracket'
    });
  });

  it('wipes the pairing secret it was given once the channel opened', async () => {
    const { manager } = setup();
    const secret = new Uint8Array(32).fill(9);
    await manager.open({ path: 'link', slotId: SLOT, secret });
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });

  it('on the code path, waits for the comparison before the card', async () => {
    const { relay, manager } = setup();
    const id = await manager.open({ path: 'code', slotId: SLOT, secret: null });
    expect(manager.list()[0]).toMatchObject({
      phase: 'comparing',
      comparisonCode: expect.stringMatching(/^\d{5}( \d{5}){7}$/) as string
    });
    // Approval is refused until the codes are confirmed.
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    expect(manager.list()[0]?.phase).toBe('comparing');
    expect(relay.relays[0]!.confirmed()).toBe(false);
    manager.confirmComparison(id);
    expect(relay.relays[0]!.confirmed()).toBe(true);
    expect(manager.list()[0]?.phase).toBe('approving');
  });

  it('a decline closes the channel and leaves nothing to show', async () => {
    const { relay, manager, createSession } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    void relay.relays[0]!.agentSends(initialize);
    manager.disconnect(id);
    expect(relay.relays[0]!.closedByTab()).toBe(true);
    expect(manager.list()).toEqual([]);
    expect(createSession).not.toHaveBeenCalled();
    expect(relay.relays[0]!.sent).toEqual([]);
  });

  it('disconnect ends a session and says so', async () => {
    const { relay, made, manager } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host());
    manager.disconnect(id);
    expect(made[0]?.closed).toBe(true);
    expect(relay.relays[0]!.closedByTab()).toBe(true);
    expect(manager.list()[0]).toMatchObject({
      phase: 'ended',
      message: 'Disconnected.'
    });
    manager.dismiss(id);
    expect(manager.list()).toEqual([]);
  });

  it('shows why the relay ended a session', async () => {
    const { relay, manager } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host());
    relay.relays[0]!.end('budget-exhausted');
    await vi.waitFor(() =>
      expect(manager.list()[0]?.message).toMatch(/monthly relay allowance/)
    );
  });

  it('shows the relay’s refusal', async () => {
    const { manager } = setup({
      reject: Object.assign(new Error('The relay refused the connection.'), {
        code: 'relay-refused'
      })
    });
    await manager.open({ path: 'link', slotId: SLOT, secret: pairingSecret() });
    expect(manager.list()[0]).toMatchObject({
      phase: 'ended',
      message: 'The relay refused the connection.'
    });
  });

  it('says so when the build has no relay', async () => {
    const manager = new LiveAgentConnections({
      loadRelay: async () => null,
      report: () => undefined
    });
    await manager.open({ path: 'link', slotId: SLOT, secret: pairingSecret() });
    expect(manager.list()[0]?.message).toMatch(/aren’t available/);
  });

  it('ends a connection whose agent floods it before approval', async () => {
    const { relay, manager } = setup();
    await manager.open({ path: 'link', slotId: SLOT, secret: pairingSecret() });
    for (let i = 0; i <= MAX_HELD_AGENT_MESSAGES; i++)
      void relay.relays[0]!.agentSends(toolsList);
    expect(manager.list()[0]?.phase).toBe('ended');
    expect(relay.relays[0]!.closedByTab()).toBe(true);
  });

  it('refuses to start on a project other than the one approved', async () => {
    const { manager, createSession } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'edit', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host('p2'));
    expect(createSession).not.toHaveBeenCalled();
    expect(manager.list()[0]?.phase).toBe('ended');
  });

  it('pauses a session once its project is no longer open', async () => {
    const { manager } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host());
    manager.refresh('p1');
    expect(manager.list()[0]?.phase).toBe('connected');
    manager.refresh('p2');
    expect(manager.list()[0]?.phase).toBe('paused');
  });

  it('marks an agent waiting while its calls answer busy', async () => {
    const relay = fakeRelayModule();
    const manager = new LiveAgentConnections({
      loadRelay: async () => relay,
      report: () => undefined,
      createSession: async ({ scope, send }) => ({
        scope,
        workspace: { isPaused: false } as never,
        pipe: {
          closed: false,
          close() {},
          async receive() {
            send(
              JSON.stringify({
                jsonrpc: '2.0',
                id: 3,
                result: { structuredContent: { error: 'busy' } }
              })
            );
          }
        },
        close() {}
      })
    });
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host());
    await relay.relays[0]!.agentSends(toolsList);
    expect(manager.list()[0]?.waiting).toBe(true);
  });

  it('opens nothing while blocked, even for a link decoded before the block', async () => {
    const { relay, manager } = setup();
    manager.block('You can view this project but not edit it');
    await manager.open({ path: 'link', slotId: SLOT, secret: pairingSecret() });
    expect(relay.relays).toEqual([]);
    expect(manager.list()[0]?.phase).toBe('ended');
    manager.block(null);
  });

  it('reports how many connections exist, for the lazy boundary', async () => {
    const { manager, report } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    expect(report).toHaveBeenLastCalledWith(1);
    manager.disconnect(id);
    expect(report).toHaveBeenLastCalledWith(0);
  });
});

describe('an encrypted project’s consent while connected', () => {
  const call = JSON.stringify({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'get_document', arguments: {} }
  });

  async function consentSession(check: () => Promise<boolean>) {
    const relay = fakeRelayModule();
    const { made, createSession } = sessions();
    let now = 0;
    const manager = new LiveAgentConnections({
      loadRelay: async () => relay,
      createSession,
      report: () => undefined,
      now: () => now
    });
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: true });
    expect(manager.list()[0]?.phase).toBe('consenting');
    // Approved with consent, it cannot start without the recurring check.
    await manager.release(id, host());
    expect(createSession).not.toHaveBeenCalled();
    await manager.release(id, host(), { check });
    return {
      manager,
      made,
      fake: relay.relays[0]!,
      advance: (ms: number) => {
        now += ms;
      }
    };
  }

  it('verifies again before a later tool call, and ends once it no longer does', async () => {
    let permitted = true;
    const check = vi.fn(async () => permitted);
    const { manager, made, fake, advance } = await consentSession(check);
    await fake.agentSends(call);
    expect(check).not.toHaveBeenCalled();
    expect(made[0]?.received).toHaveLength(1);

    permitted = false;
    advance(LIVE_AGENT_CONSENT_RECHECK_MS);
    await fake.agentSends(call);
    expect(check).toHaveBeenCalledTimes(1);
    // Refused before the session saw it: nothing more was returned.
    expect(made[0]?.received).toHaveLength(1);
    expect(fake.sent).toHaveLength(1);
    expect(manager.list()[0]).toMatchObject({
      phase: 'ended',
      message: expect.stringMatching(/withdrawn/) as string
    });
  });

  it('verifies again for any message, however its method is spelled', async () => {
    const check = vi.fn(async () => false);
    const { manager, made, fake, advance } = await consentSession(check);
    advance(LIVE_AGENT_CONSENT_RECHECK_MS);
    // "tools/call" with an escaped slash: the dispatcher decodes it.
    await fake.agentSends(
      '{"jsonrpc":"2.0","id":4,"method":"tools\\/call","params":{"name":"get_document","arguments":{}}}'
    );
    expect(check).toHaveBeenCalledTimes(1);
    expect(made[0]?.received).toEqual([]);
    expect(manager.list()[0]?.phase).toBe('ended');
  });

  it('ends when another tab’s Revoke names the project, whatever the account says', async () => {
    const { manager } = await consentSession(async () => true);
    const mark = (projectId: string, newValue: string | null) => ({
      key: `${LIVE_AGENT_STOP_PREFIX}user-1:${projectId}`,
      newValue
    });
    manager.consentStopped(null, mark('other', 'm1'));
    // An Allow there removes its mark: not a Revoke.
    manager.consentStopped(null, mark('p1', null));
    await Promise.resolve();
    expect(manager.list()[0]?.phase).toBe('connected');
    manager.consentStopped(null, mark('p1', 'm2'));
    expect(manager.list()[0]?.phase).toBe('ended');
  });

  it('ends at once when this tab stops the project’s consent', async () => {
    const { manager, fake, made } = await consentSession(async () => true);
    manager.consentStopped('other-project');
    expect(manager.list()[0]?.phase).toBe('connected');
    manager.consentStopped('p1');
    expect(manager.list()[0]?.phase).toBe('ended');
    expect(fake.closedByTab()).toBe(true);
    expect(made[0]?.closed).toBe(true);
  });

  it('a Revoke while the consent dialog is open ends the card, here or in another tab', async () => {
    for (const revoke of [
      (manager: LiveAgentConnections) => manager.consentStopped('p1'),
      (manager: LiveAgentConnections) =>
        manager.consentStopped(null, {
          key: `${LIVE_AGENT_STOP_PREFIX}user-1:p1`,
          newValue: 'm1'
        })
    ]) {
      const relay = fakeRelayModule();
      const { createSession } = sessions();
      const manager = new LiveAgentConnections({
        loadRelay: async () => relay,
        createSession,
        report: () => undefined
      });
      const id = await manager.open({
        path: 'link',
        slotId: SLOT,
        secret: pairingSecret()
      });
      manager.approve(id, 'read', { id: 'p1', name: 'P', consent: true });
      expect(manager.list()[0]?.phase).toBe('consenting');
      revoke(manager);
      expect(manager.list()[0]?.phase).toBe('ended');
      // An Allow that lands afterwards starts nothing.
      await manager.release(id, host(), { check: async () => true });
      expect(createSession).not.toHaveBeenCalled();
    }
  });

  it('verifies again when another tab changes a consent', async () => {
    const { manager } = await consentSession(async () => false);
    manager.consentStopped(null);
    await vi.waitFor(() => expect(manager.list()[0]?.phase).toBe('ended'));
  });
});

describe('client names', () => {
  it('drops control and direction-override characters and bounds the length', () => {
    expect(cleanClientName('Claude‮ Code\u0007')).toBe('Claude Code');
    expect(cleanClientName('x'.repeat(200))?.length).toBe(64);
    expect(cleanClientName('​')).toBeNull();
    expect(cleanClientName(42)).toBeNull();
  });

  it('reads only an initialize request', () => {
    expect(initializeClientName(initialize)).toBe('Claude Code');
    expect(initializeClientName(toolsList)).toBeNull();
    expect(initializeClientName('{"method":"initialize"')).toBeNull();
  });
});
