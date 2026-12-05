/**
 * Test pieces for the live agent bridge (L21 B4): a migrated Worker
 * environment with the relay objects and one signed-in account, and a
 * Node-side "tab" that runs the tab's real pipe code
 * (`connectRelayAgentPipe`) in front of the agent API over a stub
 * workspace. The stub has one project and no kernel: the transport is what
 * these tests exercise.
 */
import { createHash } from 'node:crypto';
import {
  AGENT_API_LIVE_INSTRUCTIONS,
  AgentToolError,
  McpSession,
  createAgentApi,
  createAgentPipe,
  type AgentPipe,
  type AgentScope,
  type AgentWorkspace
} from '@openzcad/agent-api';
import {
  connectRelayAgentPipe,
  type RelayAgentPipe
} from '../../apps/web/src/lib/agent/relayAgentPipe';
import type { RelaySocketLike } from '../../apps/web/src/lib/agent/relayChannel';
import { RelayNamespaces } from './agent-relay-harness';
import { migratedDatabase, sqliteD1 } from './sqlite-d1';

export const APP_ORIGIN = 'https://beta.zcad.app';
const TOKEN = 's'.repeat(43);
export const SESSION_COOKIE = `__Host-openzcad_session=${TOKEN}`;

/** A beta Worker environment over SQLite D1 with one signed-in Free user. */
export function relayEnvironment(): {
  env: Record<string, unknown>;
  relays: RelayNamespaces;
} {
  const db = migratedDatabase();
  const now = Math.floor(Date.now() / 1000);
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    'user_live',
    'live@example.com',
    new Date().toISOString()
  );
  db.prepare(
    `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
     VALUES (?, ?, ?, ?)`
  ).run(
    createHash('sha256').update(TOKEN).digest('hex'),
    'user_live',
    now,
    now + 30 * 24 * 60 * 60
  );
  const relays = new RelayNamespaces({
    ENVIRONMENT: 'beta',
    AUTH_MODE: 'email-code',
    AUTH_SESSION_DAYS: '30',
    AUTH_OTP_PEPPER: 'test-pepper',
    DB: sqliteD1(db)
  });
  return { env: relays.env, relays };
}

/** A workspace with one project and nothing behind it. */
export function stubWorkspace(): AgentWorkspace {
  const refuse = () => {
    throw new AgentToolError('refused', 'The stub workspace has no kernel.');
  };
  return {
    projects: async () => [
      {
        alias: 'open',
        projectId: 'project_live',
        name: 'Bracket',
        units: 'mm',
        version: 7,
        schemaVersion: 1
      }
    ],
    load: async () => refuse(),
    derive: async () => refuse(),
    commit: async () => refuse()
  };
}

export interface TabPeer {
  relay: RelayAgentPipe;
  /** Messages the tab's server received from the agent. */
  received: string[];
  /** Starts serving: the user approved with `scope`. */
  serve(scope?: AgentScope): AgentPipe;
}

/** Claims `slotId` as the signed-in tab and runs the tab's handshake. */
export async function connectTab(options: {
  origin: string;
  slotId: string;
  secret: Uint8Array | null;
  signal?: AbortSignal;
}): Promise<TabPeer> {
  const relay = await connectRelayAgentPipe({
    origin: options.origin,
    slotId: options.slotId,
    secret: options.secret,
    signal: options.signal ?? new AbortController().signal,
    openSocket: (url) => new WebSocket(url) as unknown as RelaySocketLike,
    // Sized for a loaded CI shard, inside the e2e suite's test timeout.
    handshakeTimeoutMs: 60_000
  });
  const received: string[] = [];
  return {
    relay,
    received,
    serve(scope = 'read') {
      const api = createAgentApi({
        workspace: stubWorkspace(),
        preflight: async () => {
          throw new AgentToolError('refused', 'No kernel.');
        },
        scope
      });
      const session = new McpSession({
        api,
        serverInfo: { name: 'openzcad-live', version: 'test' },
        instructions: AGENT_API_LIVE_INSTRUCTIONS
      });
      const server = createAgentPipe(
        session,
        (message) => void relay.pipe.receive(message)
      );
      const recording: AgentPipe = {
        get closed() {
          return server.closed;
        },
        close: () => server.close(),
        receive(message) {
          received.push(message);
          return server.receive(message);
        }
      };
      relay.serve(recording);
      return recording;
    }
  };
}
