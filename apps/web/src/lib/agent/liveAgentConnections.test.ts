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
import { isEncryptedProject } from '../api';
import { watchProjectMigration } from '../projectMigrationWatch';
import { liveAgentConsentRequired } from './liveAgentConsentRequired';
import type { LiveAgentSession } from './liveAgentSession';
import type { LiveAgentHost } from './liveAgentWorkspace';

const SLOT = 'S'.repeat(22);
const pairingSecret = () => new Uint8Array(32).fill(1);

function host(
  projectId = 'p1',
  consentRequired: (projectId: string) => boolean = () => false
): LiveAgentHost {
  return {
    document: () => ({ projectId }) as never,
    consentRequired
  } as unknown as LiveAgentHost;
}

/** A session that answers every request with `{"id":…,"result":{}}`. */
function sessions(wait?: Promise<void>) {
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
            if (wait) await wait;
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

describe('live agent message admission', () => {
  async function connected(first = toolsList) {
    let resume!: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const relay = fakeRelayModule();
    const { made, createSession } = sessions(wait);
    const manager = new LiveAgentConnections({
      loadRelay: async () => relay,
      createSession,
      report: vi.fn()
    });
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(id, host());
    const fake = relay.relays[0]!;
    const running = fake.agentSends(first);
    await Promise.resolve();
    expect(made[0]!.received).toEqual([first]);
    return { manager, id, fake, running, resume, session: made[0]! };
  }

  it('serializes a burst and reuses capacity after completion', async () => {
    const { fake, running, resume, session } = await connected(initialize);
    const next = fake.agentSends(toolsList);
    await Promise.resolve();
    expect(session.received).toEqual([initialize]);
    resume();
    await Promise.all([running, next]);
    for (let i = 0; i < MAX_HELD_AGENT_MESSAGES; i++)
      await fake.agentSends(toolsList);
    expect(session.received.slice(0, 2)).toEqual([initialize, toolsList]);
    expect(fake.sent).toHaveLength(MAX_HELD_AGENT_MESSAGES + 2);
  });

  it('counts the active call and discards the backlog on overload', async () => {
    const { fake, running, resume, session } = await connected();
    const pending = Array.from({ length: MAX_HELD_AGENT_MESSAGES - 1 }, () =>
      fake.agentSends(toolsList)
    );
    expect(fake.closedByTab()).toBe(false);
    pending.push(fake.agentSends(''));
    expect(fake.closedByTab()).toBe(true);
    await Promise.all(pending);
    resume();
    await running;
    expect(session.received).toHaveLength(1);
    expect(fake.sent).toEqual([]);
  });

  it('charges raw text including surrogate pairs and JSON escapes until completion', async () => {
    const message =
      String.raw`{"id":3,"method":"tools\u002flist","params":{"label":"🔧"}}`.padEnd(
        1024 * 1024
      );
    const { fake, running, resume, session } = await connected(message);
    const pending = Array.from({ length: 3 }, () => fake.agentSends(message));
    expect(fake.closedByTab()).toBe(false);
    pending.push(fake.agentSends(' '));
    expect(fake.closedByTab()).toBe(true);
    await Promise.all(pending);
    resume();
    await running;
    expect(session.received).toHaveLength(1);
  });

  it.each(['link', 'code'] as const)(
    'keeps an overloaded %s connection ended during buffered delivery',
    async (path) => {
      const { manager, relay, createSession } = setup();
      const open = relay.openRelayAgentPipe;
      relay.openRelayAgentPipe = async (input) => {
        const pipe = await open(input);
        const deliver = () => {
          for (let i = 0; i <= MAX_HELD_AGENT_MESSAGES; i++)
            void relay.relays[0]!.agentSends(toolsList);
        };
        return {
          ...pipe,
          serve(server) {
            pipe.serve(server);
            if (path === 'link') deliver();
          },
          confirm() {
            pipe.confirm();
            deliver();
          }
        };
      };
      const id = await manager.open({
        path,
        slotId: SLOT,
        secret: path === 'link' ? pairingSecret() : null
      });
      if (path === 'code') manager.confirmComparison(id);
      expect(manager.list()[0]?.phase).toBe('ended');
      expect(relay.relays[0]!.closedByTab()).toBe(true);
      expect(createSession).not.toHaveBeenCalled();
    }
  );

  it('ends on a single oversized message before dispatch', async () => {
    const { fake, running, resume, session } = await connected();
    resume();
    await running;
    await fake.agentSends(' '.repeat(4 * 1024 * 1024 + 1));
    expect(fake.closedByTab()).toBe(true);
    expect(session.received).toHaveLength(1);
  });

  it('drops waiting messages on disconnect while the running call finishes separately', async () => {
    const { fake, manager, id, running, resume, session } = await connected();
    const finished = vi.fn();
    void running.then(finished);
    const dropped = fake.agentSends(toolsList);
    manager.disconnect(id);
    await dropped;
    expect(finished).not.toHaveBeenCalled();
    resume();
    await running;
    expect(session.received).toHaveLength(1);
    expect(fake.sent).toEqual([]);
  });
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

  async function consentSession(
    check: () => Promise<boolean>,
    current = () => true
  ) {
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
    await manager.release(id, host(), { check, current });
    return {
      manager,
      made,
      fake: relay.relays[0]!,
      advance: (ms: number) => {
        now += ms;
      }
    };
  }

  it.each(['overload', 'withdraw'] as const)(
    'charges a pending authorization and drops its backlog on %s',
    async (reason) => {
      let resume!: (allowed: boolean) => void;
      const authorization = new Promise<boolean>((resolve) => {
        resume = resolve;
      });
      const check = vi.fn(() => authorization);
      let granted = true;
      const { manager, made, fake, advance } = await consentSession(
        check,
        () => granted
      );
      advance(LIVE_AGENT_CONSENT_RECHECK_MS);
      const active = fake.agentSends(call);
      const completed = vi.fn();
      void active.then(completed);
      await Promise.resolve();
      expect(check).toHaveBeenCalledTimes(1);
      const waiting = Array.from({ length: MAX_HELD_AGENT_MESSAGES - 1 }, () =>
        fake.agentSends(toolsList)
      );
      expect(fake.closedByTab()).toBe(false);
      if (reason === 'withdraw') {
        granted = false;
        manager.grantsChanged();
      } else {
        waiting.push(fake.agentSends(toolsList));
      }
      expect(fake.closedByTab()).toBe(true);
      await Promise.all(waiting);
      expect(completed).not.toHaveBeenCalled();
      resume(true);
      await active;
      expect(check).toHaveBeenCalledTimes(1);
      expect(made[0]?.received).toEqual([]);
      expect(fake.sent).toEqual([]);
      expect(manager.list()[0]?.phase).toBe('ended');
    }
  );

  it('checks the current grant before each message even inside the recheck interval', async () => {
    let granted = true;
    const { made, fake } = await consentSession(
      async () => true,
      () => granted
    );
    await fake.agentSends(call);
    granted = false;
    await fake.agentSends(call);
    expect(made[0]?.received).toHaveLength(1);
    expect(made[0]?.closed).toBe(true);
  });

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
      await manager.release(id, host(), {
        check: async () => true,
        current: () => true
      });
      expect(createSession).not.toHaveBeenCalled();
    }
  });

  it('verifies again when another tab changes a consent', async () => {
    const { manager } = await consentSession(async () => false);
    manager.consentStopped(null);
    await vi.waitFor(() => expect(manager.list()[0]?.phase).toBe('ended'));
  });
});

describe('a plaintext project encrypted while an agent is connected', () => {
  /** A session started without consent; `encrypt` changes the project. */
  async function plaintextSession() {
    const { relay, made, createSession, manager } = setup();
    let encrypted = false;
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    const workspace = host('p1', (project) => encrypted && project === 'p1');
    await manager.release(id, workspace);
    expect(manager.list()[0]?.phase).toBe('connected');
    return {
      id,
      manager,
      made,
      createSession,
      workspace,
      fake: relay.relays[0]!,
      encrypt: () => {
        encrypted = true;
      }
    };
  }
  const needsPermission = {
    phase: 'ended',
    message: expect.stringMatching(/now encrypted.*connect again/) as string
  };

  it('ends the session before its next message, with no render in between', async () => {
    const { manager, made, fake, encrypt } = await plaintextSession();
    await fake.agentSends(toolsList);
    expect(fake.sent).toHaveLength(1);
    encrypt();
    await fake.agentSends(toolsList);
    expect(made[0]?.received).toHaveLength(1);
    expect(fake.sent).toHaveLength(1);
    expect(manager.list()[0]).toMatchObject(needsPermission);
    expect(made[0]?.closed).toBe(true);
    expect(fake.closedByTab()).toBe(true);
  });

  it('sends no answer to a call that was running when it was encrypted', async () => {
    const relay = fakeRelayModule();
    let encrypted = false;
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
            encrypted = true;
            send(JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }));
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
    await manager.release(
      id,
      host('p1', () => encrypted)
    );
    await relay.relays[0]!.agentSends(toolsList);
    expect(relay.relays[0]!.sent).toEqual([]);
    expect(manager.list()[0]).toMatchObject(needsPermission);
  });

  it.each(['staging', 'cutover', 'done'] as const)(
    'ends it when only the migration watch says so (%s): no pin, listing or render yet',
    async (state) => {
      const { relay, made, manager } = setup();
      const id = await manager.open({
        path: 'link',
        slotId: SLOT,
        secret: pairingSecret()
      });
      manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
      await manager.release(id, host('p1', liveAgentConsentRequired));
      const fake = relay.relays[0]!;
      await fake.agentSends(toolsList);
      expect(fake.sent).toHaveLength(1);

      const status = vi.fn(async () => ({
        migration: { projectId: 'p1', direction: 'encrypt', state } as never
      }));
      const stop = watchProjectMigration({
        projectId: 'p1',
        status,
        migrationOpen: async () => true,
        focusTarget: null,
        visibilityTarget: null
      });
      try {
        await vi.waitFor(() =>
          expect(liveAgentConsentRequired('p1')).toBe(true)
        );
        expect(isEncryptedProject('p1')).toBe(false);
        await fake.agentSends(toolsList);
        expect(made[0]?.received).toHaveLength(1);
        expect(fake.sent).toHaveLength(1);
        expect(manager.list()[0]).toMatchObject(needsPermission);

        // Connecting again under the lock asks for consent first.
        const again = await manager.open({
          path: 'link',
          slotId: SLOT,
          secret: pairingSecret()
        });
        manager.approve(again, 'read', { id: 'p1', name: 'P', consent: false });
        await manager.release(again, host('p1', liveAgentConsentRequired));
        expect(manager.list().at(-1)?.phase).toBe('consenting');
        expect(made).toHaveLength(1);
      } finally {
        stop();
      }
      expect(liveAgentConsentRequired('p1')).toBe(false);
    }
  );

  it('ends an idle session once the workspace shows the project encrypted', async () => {
    const { manager } = await plaintextSession();
    manager.refresh('p1', false);
    expect(manager.list()[0]?.phase).toBe('connected');
    manager.refresh('p1', true);
    expect(manager.list()[0]).toMatchObject(needsPermission);
  });

  it('only pauses a session bound to another project', async () => {
    const { manager } = await plaintextSession();
    manager.refresh('p2', true);
    expect(manager.list()[0]?.phase).toBe('paused');
  });

  it('asks for consent when the project was encrypted under an open card', async () => {
    const { manager, createSession } = setup();
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    // The card was drawn while the project was plaintext.
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    const encrypted = host('p1', () => true);
    await manager.release(id, encrypted);
    expect(createSession).not.toHaveBeenCalled();
    expect(manager.list()[0]?.phase).toBe('consenting');
    await manager.release(id, encrypted, {
      check: async () => true,
      current: () => true
    });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(manager.list()[0]?.phase).toBe('connected');
    // It holds consent now, so being encrypted does not end it.
    manager.refresh('p1', true);
    expect(manager.list()[0]?.phase).toBe('connected');
  });

  it('starts nothing when it is encrypted while the session is made', async () => {
    const relay = fakeRelayModule();
    const { made, createSession } = sessions();
    let encrypted = false;
    const manager = new LiveAgentConnections({
      loadRelay: async () => relay,
      report: () => undefined,
      createSession: async (options) => {
        const session = await createSession(options);
        encrypted = true;
        return session;
      }
    });
    const id = await manager.open({
      path: 'link',
      slotId: SLOT,
      secret: pairingSecret()
    });
    const held = relay.relays[0]!.agentSends(toolsList);
    manager.approve(id, 'read', { id: 'p1', name: 'P', consent: false });
    await manager.release(
      id,
      host('p1', () => encrypted)
    );
    await held;
    expect(made[0]).toMatchObject({ received: [], closed: true });
    expect(relay.relays[0]!.sent).toEqual([]);
    expect(manager.list()[0]).toMatchObject(needsPermission);
  });

  it('a Revoke for the project ends it too, here or from another tab', async () => {
    for (const change of [
      null,
      { key: `${LIVE_AGENT_STOP_PREFIX}user-1:p1`, newValue: 'm1' }
    ]) {
      const { manager, made } = await plaintextSession();
      manager.consentStopped('p2');
      expect(manager.list()[0]?.phase).toBe('connected');
      if (change) manager.consentStopped(null, change);
      else manager.consentStopped('p1');
      expect(manager.list()[0]?.phase).toBe('ended');
      expect(made[0]?.closed).toBe(true);
    }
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
