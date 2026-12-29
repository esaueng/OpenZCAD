import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentScope } from '@openzcad/agent-api';
import {
  agentConnectState,
  clearAgentConnectRequest,
  requestAgentConnectCode,
  requestAgentConnectLink
} from '../../lib/agent/agentConnectLink';
import { liveAgentConnections } from '../../lib/agent/liveAgentConnections';
import {
  LIVE_AGENT_CONSENT_STOPPED_EVENT,
  LIVE_AGENT_ROOM_LENGTH,
  LIVE_AGENT_ROOM_PREFIX,
  LIVE_AGENT_STOP_PREFIX
} from '../../lib/agent/liveAgentConsentStops';
import type * as AgentRelayModule from '../../lib/agent/agentRelay';
import type { LiveAgentHost } from '../../lib/agent/liveAgentWorkspace';
import { fakeRelayModule } from '../../test/fakeRelayAgentPipe';
import { useLiveAgentProjectEpoch } from '../../lib/agent/useLiveAgentProjectEpoch';
import {
  LiveAgentConnect,
  type LiveAgentConnectProps
} from './LiveAgentConnect';

const mocks = vi.hoisted(() => ({
  relay: null as ReturnType<typeof fakeRelayModule> | null,
  sessions: [] as { scope: AgentScope; received: string[]; closed: boolean }[],
  current: vi.fn(() => true),
  check: vi.fn(),
  allow: vi.fn()
}));

vi.mock('../../lib/agent/agentRelay', async (original) => ({
  ...(await original<typeof AgentRelayModule>()),
  loadRelayAgentPipe: async () => mocks.relay
}));

vi.mock('../../lib/agent/liveAgentSession', () => ({
  createLiveAgentSession: ({
    scope,
    send,
    host
  }: {
    host: LiveAgentHost;
    scope: AgentScope;
    send(message: string): void;
  }) => {
    const record = { scope, received: [] as string[], closed: false };
    mocks.sessions.push(record);
    const epoch = host.projectEpoch();
    return {
      scope,
      workspace: {
        get isPaused() {
          return host.projectEpoch() !== epoch;
        }
      },
      pipe: {
        closed: false,
        close() {},
        async receive(message: string) {
          record.received.push(message);
          const { id } = JSON.parse(message) as { id: number };
          send(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }));
        }
      },
      close() {
        record.closed = true;
      }
    };
  }
}));

vi.mock('../../lib/agent/liveAgentConsent', () => ({
  checkLiveAgentConsent: mocks.check,
  holdLiveAgentGrant: () => mocks.current,
  allowLiveAgentConsent: mocks.allow
}));

// A canonical `<slot>.<secret>` fragment (the secret's last character
// leaves its unused low bits zero).
const FRAGMENT = `${'A'.repeat(22)}.${'B'.repeat(42)}A`;
const SLOT_CODE = 'C'.repeat(22);
const toolsList = JSON.stringify({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/list'
});

function host(projectId = 'p1'): LiveAgentHost {
  return {
    document: () => ({ projectId }),
    projectEpoch: () => 0,
    consentRequired: () => false
  } as unknown as LiveAgentHost;
}

function props(
  overrides: Partial<LiveAgentConnectProps> = {}
): LiveAgentConnectProps {
  return {
    host: () => host(),
    project: { id: 'p1', name: 'Bracket', encrypted: false },
    userId: 'u1',
    refusal: null,
    ...overrides
  };
}

beforeEach(() => {
  mocks.relay = fakeRelayModule();
  mocks.sessions.length = 0;
  mocks.check.mockReset();
  mocks.current.mockReset().mockReturnValue(true);
  mocks.allow.mockReset();
});

afterEach(() => {
  act(() => {
    liveAgentConnections.closeAll();
    for (const view of liveAgentConnections.list())
      liveAgentConnections.dismiss(view.id);
    const request = agentConnectState().request;
    if (request) clearAgentConnectRequest(request.id);
  });
});

async function openCard() {
  act(() => requestAgentConnectLink(FRAGMENT));
  return screen.findByRole('dialog', { name: 'Connect an agent' });
}

describe('LiveAgentConnect', () => {
  it('names the project and the unverified client, with Preflight chosen', async () => {
    render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    expect(
      within(card).getByText(/Connect an agent to Bracket\?/)
    ).toBeTruthy();
    expect(await within(card).findByText('Claude Code')).toBeTruthy();
    expect(within(card).getByText(/not verified/)).toBeTruthy();
    expect(
      within(card).getByRole<HTMLInputElement>('radio', { name: /Preflight/ })
        .checked
    ).toBe(true);
    // The relay got the fragment's slot and secret, and nothing was sent.
    expect(mocks.relay!.relays[0]!.input.slotId).toBe('A'.repeat(22));
    expect(mocks.relay!.relays[0]!.input.secret).toHaveLength(32);
    expect(mocks.relay!.relays[0]!.sent).toEqual([]);
  });

  it('approves with the chosen scope, shows the pill, and disconnects', async () => {
    const user = userEvent.setup();
    render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    const relay = mocks.relay!.relays[0]!;
    const held = relay.agentSends(toolsList);
    await user.click(within(card).getByRole('radio', { name: /Edit/ }));
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await held;
    expect(mocks.sessions[0]?.scope).toBe('edit');
    expect(relay.sent).toHaveLength(1);

    const pill = await screen.findByRole('status');
    expect(pill.textContent).toContain('Claude Code · Edit');
    await user.click(
      screen.getByRole('button', { name: 'Disconnect Claude Code' })
    );
    expect(relay.closedByTab()).toBe(true);
    expect(mocks.sessions[0]?.closed).toBe(true);
    expect((await screen.findByRole('status')).textContent).toContain(
      'Disconnected.'
    );
  });

  it('decline closes the channel without a session', async () => {
    const user = userEvent.setup();
    render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Decline' }));
    expect(mocks.relay!.relays[0]!.closedByTab()).toBe(true);
    expect(mocks.sessions).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the connect code needs the comparison confirmed before any tool is listed', async () => {
    const user = userEvent.setup();
    render(<LiveAgentConnect {...props()} />);
    act(() => requestAgentConnectCode());
    const form = await screen.findByRole('dialog', {
      name: 'Connect an agent with a code'
    });
    await user.type(within(form).getByLabelText('Connect code'), 'nope');
    await user.click(within(form).getByRole('button', { name: 'Connect' }));
    expect(within(form).getByRole('alert').textContent).toMatch(
      /isn’t a connect code/
    );
    await user.clear(within(form).getByLabelText('Connect code'));
    await user.type(within(form).getByLabelText('Connect code'), SLOT_CODE);
    await user.click(within(form).getByRole('button', { name: 'Connect' }));

    const card = await screen.findByRole('dialog', {
      name: 'Connect an agent'
    });
    expect(within(card).getByLabelText('Comparison code').textContent).toMatch(
      /^12345 67890/
    );
    const relay = mocks.relay!.relays[0]!;
    expect(relay.input).toEqual({ slotId: SLOT_CODE, secret: null });
    const held = relay.agentSends(toolsList);
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(relay.confirmed()).toBe(false);

    await user.click(within(card).getByRole('button', { name: 'Codes match' }));
    expect(relay.confirmed()).toBe(true);
    // Still nothing listed: the user has not approved a scope yet.
    expect(relay.sent).toEqual([]);
    await user.click(
      (await screen.findByRole('dialog', { name: 'Connect an agent' })) &&
        screen.getByRole('button', { name: 'Approve' })
    );
    await held;
    expect(mocks.sessions[0]?.scope).toBe('preflight');
    expect(relay.sent).toHaveLength(1);
  });

  it('a code that differs ends the connection', async () => {
    const user = userEvent.setup();
    render(<LiveAgentConnect {...props()} />);
    act(() => requestAgentConnectCode());
    const form = await screen.findByRole('dialog', {
      name: 'Connect an agent with a code'
    });
    await user.type(within(form).getByLabelText('Connect code'), SLOT_CODE);
    await user.click(within(form).getByRole('button', { name: 'Connect' }));
    const card = await screen.findByRole('dialog', {
      name: 'Connect an agent'
    });
    await user.click(
      within(card).getByRole('button', { name: 'Codes differ' })
    );
    expect(mocks.relay!.relays[0]!.closedByTab()).toBe(true);
    expect(mocks.relay!.relays[0]!.confirmed()).toBe(false);
  });

  describe('an encrypted project', () => {
    const encrypted = () =>
      props({ project: { id: 'p1', name: 'Secret', encrypted: true } });

    it('sends nothing until consent, and nothing at all when refused', async () => {
      const user = userEvent.setup();
      mocks.check.mockResolvedValue({ kind: 'ask', floor: 3 });
      render(<LiveAgentConnect {...encrypted()} />);
      const card = await openCard();
      const relay = mocks.relay!.relays[0]!;
      void relay.agentSends(toolsList);
      await user.click(within(card).getByRole('button', { name: 'Approve' }));

      const consent = await screen.findByRole('dialog', {
        name: /Let a local agent read this encrypted project\?/
      });
      expect(consent.textContent).toContain('A picture of the view');
      expect(consent.textContent).toContain('cannot be recalled');
      expect(consent.textContent).toContain('“Claude Code”');
      // The two consents are separate records, and neither replaces the
      // other; only Settings lists the agent's.
      expect(consent.textContent).not.toContain('replaces');
      expect(consent.textContent).toContain(
        'separate from the assistant’s access'
      );
      expect(consent.textContent).toContain(
        'Settings › Encryption › Local agent access'
      );
      expect(mocks.check).toHaveBeenCalledWith('u1', 'p1');
      expect(mocks.sessions).toEqual([]);
      expect(relay.sent).toEqual([]);

      await user.click(
        within(consent).getByRole('button', { name: 'Don’t allow' })
      );
      expect(relay.closedByTab()).toBe(true);
      expect(mocks.allow).not.toHaveBeenCalled();
      expect(mocks.sessions).toEqual([]);
      expect(relay.sent).toEqual([]);
    });

    it('starts once the consent is stored', async () => {
      const user = userEvent.setup();
      mocks.check.mockResolvedValue({ kind: 'ask', floor: 3 });
      mocks.allow.mockResolvedValue(true);
      render(<LiveAgentConnect {...encrypted()} />);
      const card = await openCard();
      const relay = mocks.relay!.relays[0]!;
      const held = relay.agentSends(toolsList);
      await user.click(within(card).getByRole('button', { name: 'Approve' }));
      const consent = await screen.findByRole('dialog', {
        name: /encrypted project/
      });
      await user.click(
        within(consent).getByRole('button', { name: 'Allow for this project' })
      );
      await held;
      expect(mocks.allow).toHaveBeenCalledWith('u1', 'p1', 3);
      expect(mocks.sessions[0]?.scope).toBe('preflight');
      expect(relay.sent).toHaveLength(1);
    });

    it('does not ask again under a consent that verifies', async () => {
      const user = userEvent.setup();
      mocks.check.mockResolvedValue({ kind: 'allowed' });
      render(<LiveAgentConnect {...encrypted()} />);
      const card = await openCard();
      await user.click(within(card).getByRole('button', { name: 'Approve' }));
      await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('ends with the reason when consent cannot be checked', async () => {
      const user = userEvent.setup();
      mocks.check.mockResolvedValue({
        kind: 'unavailable',
        reason:
          'Unlock encryption on this device to connect an agent to this project.'
      });
      render(<LiveAgentConnect {...encrypted()} />);
      const card = await openCard();
      await user.click(within(card).getByRole('button', { name: 'Approve' }));
      expect((await screen.findByRole('status')).textContent).toContain(
        'Unlock encryption'
      );
      expect(mocks.sessions).toEqual([]);
    });
  });

  it.each(['local', 'storage'])(
    'ends an idle session on a %s grant change',
    async (source) => {
      mocks.check.mockResolvedValue({ kind: 'allowed' });
      render(
        <LiveAgentConnect
          {...props({ project: { id: 'p1', name: 'Secret', encrypted: true } })}
        />
      );
      const card = await openCard();
      await userEvent
        .setup()
        .click(within(card).getByRole('button', { name: 'Approve' }));
      await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
      mocks.current.mockReturnValue(false);
      act(() => {
        window.dispatchEvent(
          source === 'storage'
            ? new StorageEvent('storage', {
                key: 'openzcad:e2ee-live-agent-floor:v1:u1:p1:2',
                newValue: '1'
              })
            : new Event('openzcad:live-agent-grant-changed')
        );
      });
      expect(mocks.sessions[0]?.closed).toBe(true);
      expect(mocks.relay!.relays[0]!.closedByTab()).toBe(true);
      expect(mocks.check).toHaveBeenCalledTimes(1);
    }
  );

  it('a Revoke of the agent’s consent in this tab ends the session', async () => {
    const user = userEvent.setup();
    mocks.check.mockResolvedValue({ kind: 'allowed' });
    render(
      <LiveAgentConnect
        {...props({ project: { id: 'p1', name: 'Secret', encrypted: true } })}
      />
    );
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_AGENT_CONSENT_STOPPED_EVENT, {
          detail: { userId: 'u1', projectId: 'p1' }
        })
      );
    });
    expect((await screen.findByRole('status')).textContent).toContain(
      'withdrawn'
    );
    expect(mocks.sessions[0]?.closed).toBe(true);
    expect(mocks.relay!.relays[0]!.closedByTab()).toBe(true);
  });

  it('another tab’s Revoke ends the session; its Allow, or the assistant’s Stop, does not', async () => {
    const user = userEvent.setup();
    mocks.check.mockResolvedValue({ kind: 'allowed' });
    render(
      <LiveAgentConnect
        {...props({ project: { id: 'p1', name: 'Secret', encrypted: true } })}
      />
    );
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
    const key = `${LIVE_AGENT_STOP_PREFIX}u1:p1`;
    await act(async () => {
      // The assistant's own Stop, and an Allow there clearing a mark.
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'openzcad:e2ee-assistant-stop:v1:u1:p1',
          oldValue: 'g1',
          newValue: 'g2'
        })
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key, oldValue: 'm1', newValue: null })
      );
      await Promise.resolve();
    });
    expect(mocks.sessions[0]?.closed).toBe(false);
    expect(mocks.relay!.relays[0]!.closedByTab()).toBe(false);
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key, oldValue: null, newValue: 'm2' })
      );
    });
    expect((await screen.findByRole('status')).textContent).toContain(
      'withdrawn'
    );
    expect(mocks.sessions[0]?.closed).toBe(true);
  });

  it('another tab’s Revoke that only flagged the room ends the session (storage full)', async () => {
    const user = userEvent.setup();
    mocks.check.mockResolvedValue({ kind: 'allowed' });
    render(
      <LiveAgentConnect
        {...props({ project: { id: 'p1', name: 'Secret', encrypted: true } })}
      />
    );
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
    const key = `${LIVE_AGENT_ROOM_PREFIX}u1:p1`;
    const stopKey = `${LIVE_AGENT_STOP_PREFIX}u1:p1`;
    await act(async () => {
      // Room kept by a check, and an Allow there replacing a stop mark:
      // neither is a Revoke.
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          oldValue: null,
          newValue: 'c'.repeat(24).padEnd(LIVE_AGENT_ROOM_LENGTH, '-')
        })
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: stopKey,
          oldValue: 'm1',
          newValue: `allowed|${'a'.repeat(24)}.`
        })
      );
      await Promise.resolve();
    });
    expect(mocks.sessions[0]?.closed).toBe(false);
    // A Revoke whose pending key and stop mark found no space writes only
    // its flag, in place of the room's token.
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          oldValue: 'c'.repeat(24).padEnd(LIVE_AGENT_ROOM_LENGTH, '-'),
          newValue: `revoking:${'d'.repeat(24)}`.padEnd(
            LIVE_AGENT_ROOM_LENGTH,
            '-'
          )
        })
      );
    });
    expect((await screen.findByRole('status')).textContent).toContain(
      'withdrawn'
    );
    expect(mocks.sessions[0]?.closed).toBe(true);
  });

  it('a user made a viewer while the card is open cannot approve', async () => {
    const { rerender } = render(<LiveAgentConnect {...props()} />);
    await openCard();
    rerender(<LiveAgentConnect {...props({ refusal: 'viewer' })} />);
    await vi.waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Connect an agent' })
      ).toBeNull()
    );
    expect(mocks.relay!.relays[0]!.closedByTab()).toBe(true);
    expect(mocks.sessions).toEqual([]);
    expect(screen.getByRole('status').textContent).toContain(
      'so the agent was disconnected'
    );
  });

  it('tells a viewer why it cannot connect, and opens no channel', async () => {
    render(<LiveAgentConnect {...props({ refusal: 'viewer' })} />);
    act(() => requestAgentConnectLink(FRAGMENT));
    expect((await screen.findByRole('status')).textContent).toContain(
      'Only people who can edit it can connect an agent.'
    );
    expect(mocks.relay!.relays).toEqual([]);
  });

  it('asks a signed-out user to sign in, and opens no channel', async () => {
    render(<LiveAgentConnect {...props({ userId: null })} />);
    act(() => requestAgentConnectLink(FRAGMENT));
    expect((await screen.findByRole('status')).textContent).toContain(
      'Sign in to connect an agent'
    );
    expect(mocks.relay!.relays).toEqual([]);
  });

  it('waits for a project, then shows the card', async () => {
    const { rerender } = render(
      <LiveAgentConnect {...props({ project: null })} />
    );
    act(() => requestAgentConnectLink(FRAGMENT));
    expect((await screen.findByRole('status')).textContent).toContain(
      'Open a project'
    );
    rerender(<LiveAgentConnect {...props()} />);
    expect(
      await screen.findByRole('dialog', { name: 'Connect an agent' })
    ).toBeTruthy();
  });

  it('pauses the pill when another project opens', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await screen.findByRole('status');
    rerender(
      <LiveAgentConnect
        {...props({ project: { id: 'p2', name: 'Other', encrypted: false } })}
      />
    );
    expect((await screen.findByRole('status')).textContent).toContain(
      'Paused: Bracket is no longer open'
    );
  });

  it.each([
    [false, true, true, true],
    [true, true, true, false]
  ] as const)(
    'updates the pill after an epoch change with unchanged consent state (%s, %s -> %s, %s)',
    async (encrypted, migrating, nextEncrypted, nextMigrating) => {
      function Workspace({
        encrypted,
        migrating
      }: {
        encrypted: boolean;
        migrating: boolean;
      }) {
        const epoch = useLiveAgentProjectEpoch('p1', encrypted, migrating);
        return (
          <LiveAgentConnect
            {...props({
              host: () => ({ ...host(), projectEpoch: () => epoch.current }),
              project: {
                id: 'p1',
                name: 'Bracket',
                encrypted: encrypted || migrating
              }
            })}
          />
        );
      }
      const user = userEvent.setup();
      mocks.check.mockResolvedValue({ kind: 'allowed' });
      const { rerender } = render(
        <Workspace encrypted={encrypted} migrating={migrating} />
      );
      const card = await openCard();
      await user.click(within(card).getByRole('button', { name: 'Approve' }));
      await vi.waitFor(() =>
        expect(liveAgentConnections.list()[0]?.phase).toBe('connected')
      );
      rerender(
        <Workspace encrypted={nextEncrypted} migrating={nextMigrating} />
      );
      await vi.waitFor(() =>
        expect(liveAgentConnections.list()[0]?.phase).toBe('paused')
      );
      expect((await screen.findByRole('status')).textContent).toContain(
        'Paused:'
      );
    }
  );

  it('ends a session when the same project turns encrypted, and asks the next one', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await vi.waitFor(() => expect(mocks.sessions).toHaveLength(1));
    expect(mocks.check).not.toHaveBeenCalled();
    rerender(
      <LiveAgentConnect
        {...props({ project: { id: 'p1', name: 'Bracket', encrypted: true } })}
      />
    );
    expect((await screen.findByRole('status')).textContent).toContain(
      'this project is now encrypted'
    );
    expect(mocks.sessions[0]?.closed).toBe(true);

    mocks.check.mockResolvedValue({ kind: 'ask', floor: 0 });
    const again = await openCard();
    await user.click(within(again).getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByRole('dialog', {
        name: /Let a local agent read this encrypted project\?/
      })
    ).toBeTruthy();
    expect(mocks.sessions).toHaveLength(1);
  });

  it('shows the relay’s end of a session', async () => {
    const user = userEvent.setup();
    render(<LiveAgentConnect {...props()} />);
    const card = await openCard();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await screen.findByRole('status');
    act(() => mocks.relay!.relays[0]!.end('idle'));
    await vi.waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        '30 minutes without activity'
      )
    );
  });
});
