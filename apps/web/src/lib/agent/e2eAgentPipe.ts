import { isAgentScope, type AgentScope } from '@openzcad/agent-api';
import {
  connectInProcessAgent,
  latestLiveAgentHost,
  type InProcessAgentPipe
} from './inProcessAgentPipe';
import type { LiveAgentHost } from './liveAgentWorkspace';

/**
 * The live agent bridge's in-process test pipe, exposed for Playwright.
 * Compiled only into `VITE_E2E=1` builds: `App.tsx` imports this module
 * behind that constant, so production bundles never contain it.
 */
export interface E2EAgentBridge {
  /**
   * Connects a session to the project open now, with the scope the test
   * grants in place of the user; any earlier session closes.
   */
  connect(scope: AgentScope): void;
  /** One JSON-RPC message string; resolves with the answer, or null. */
  request(message: string): Promise<string | null>;
  close(): void;
}

declare global {
  interface Window {
    __openzcadE2EAgent?: E2EAgentBridge;
  }
}

/** Installs `window.__openzcadE2EAgent`; returns its removal. */
export function installE2EAgentBridge(
  current: () => LiveAgentHost | null
): () => void {
  let connection: InProcessAgentPipe | null = null;
  const bridge: E2EAgentBridge = {
    connect(scope) {
      if (!isAgentScope(scope))
        throw new Error(`Unknown scope "${String(scope)}".`);
      connection?.close();
      connection = connectInProcessAgent({
        host: latestLiveAgentHost(current),
        scope
      });
    },
    request(message) {
      if (!connection) throw new Error('Connect an agent session first.');
      return connection.request(message);
    },
    close() {
      connection?.close();
      connection = null;
    }
  };
  window.__openzcadE2EAgent = bridge;
  return () => {
    bridge.close();
    if (window.__openzcadE2EAgent === bridge) delete window.__openzcadE2EAgent;
  };
}
