import type { AgentPipe } from '@openzcad/agent-api';
import type {
  RelayAgentPipe,
  RelayAgentPipeModule
} from '../lib/agent/agentRelay';

/** One relay channel a test drives as the agent's end. */
export interface FakeRelay {
  readonly input: { slotId: string; secret: Uint8Array | null };
  /** What the tab sent to the agent. */
  readonly sent: string[];
  readonly confirmed: () => boolean;
  readonly closedByTab: () => boolean;
  /** The agent sends one message; resolves once the tab handled it. */
  agentSends(message: string): Promise<void>;
  /** The relay ends the session with a reason. */
  end(reason: string): void;
}

/**
 * A stand-in for B4's `relayAgentPipe.ts` with its contract: `serve` hands
 * the agent's messages to the tab's server, `pipe.receive` carries the
 * tab's answers to the agent, and the connect-code path (no secret) has a
 * comparison code.
 */
export function fakeRelayModule(
  options: {
    clientName?: string | null;
    reject?: Error;
  } = {}
): RelayAgentPipeModule & { relays: FakeRelay[] } {
  const relays: FakeRelay[] = [];
  return {
    relays,
    parseAgentConnectCode: (text) =>
      /^[A-Za-z0-9_-]{22}$/.test(text.trim()) ? text.trim() : null,
    openRelayAgentPipe: async (input) => {
      if (options.reject) throw options.reject;
      let server: AgentPipe | null = null;
      let confirmed = false;
      let closed = false;
      let endWith: (value: { reason: string }) => void = () => undefined;
      const sent: string[] = [];
      const ended = new Promise<{ reason: string }>((resolve) => {
        endWith = resolve;
      });
      const relay: RelayAgentPipe = {
        comparisonCode:
          input.secret === null
            ? '12345 67890 12345 67890 12345 67890 12345 67890'
            : null,
        confirm: () => {
          confirmed = true;
        },
        serve: (next) => {
          server = next;
        },
        closed: ended,
        clientInfo: Promise.resolve(
          options.clientName === null
            ? null
            : { name: options.clientName ?? 'Claude Code', version: '1.0' }
        ),
        pipe: {
          get closed() {
            return closed;
          },
          close() {
            closed = true;
            endWith({ reason: 'aborted' });
          },
          async receive(message) {
            if (!closed) sent.push(message);
          }
        }
      };
      relays.push({
        input: { slotId: input.slotId, secret: input.secret?.slice() ?? null },
        sent,
        confirmed: () => confirmed,
        closedByTab: () => closed,
        agentSends: async (message) => {
          if (!server) throw new Error('Nothing serves this relay.');
          await server.receive(message);
        },
        end: (reason) => endWith({ reason })
      });
      return relay;
    }
  };
}
