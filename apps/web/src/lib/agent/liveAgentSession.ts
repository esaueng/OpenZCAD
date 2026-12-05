import {
  AGENT_API_LIVE_INSTRUCTIONS,
  McpSession,
  createAgentApi,
  createAgentPipe,
  type AgentPipe,
  type AgentScope
} from '@openzcad/agent-api';
import { APP_BUILD } from '../appBuild';
import {
  LiveAgentWorkspace,
  trackPointerGestures,
  type LiveAgentHost
} from './liveAgentWorkspace';

/** One agent connected to the project open in this tab. */
export interface LiveAgentSession {
  readonly scope: AgentScope;
  readonly workspace: LiveAgentWorkspace;
  /** Agent messages in; answers leave through the `send` it was made with. */
  readonly pipe: AgentPipe;
  close(): void;
}

export interface LiveAgentSessionOptions {
  host: LiveAgentHost;
  /**
   * What the user granted, chosen in the tab (B5's connect card; a
   * constructor argument until then). Never taken from the agent.
   */
  scope: AgentScope;
  /** Delivers one answer message to the agent's transport. */
  send(message: string): void;
  /** Where the user's pointer gestures are watched; the window by default. */
  gestureTarget?: EventTarget;
}

/**
 * Serves the agent API over a message pipe inside the tab (L21 slice B1):
 * the same MCP dispatcher, tools, rate limits and one-job kernel gate as the
 * file bridge, over the open project. The transport is the caller's.
 */
export function createLiveAgentSession(
  options: LiveAgentSessionOptions
): LiveAgentSession {
  const gestures = options.gestureTarget
    ? trackPointerGestures(options.gestureTarget)
    : typeof window === 'undefined'
      ? null
      : trackPointerGestures(window);
  const workspace = new LiveAgentWorkspace(
    options.host,
    () => gestures?.active() ?? false
  );
  const api = createAgentApi({
    workspace,
    preflight: workspace.preflight,
    scope: options.scope,
    live: workspace
  });
  const session = new McpSession({
    api,
    serverInfo: { name: 'openzcad-live', version: APP_BUILD.version },
    instructions: AGENT_API_LIVE_INSTRUCTIONS
  });
  const pipe = createAgentPipe(session, options.send);
  return {
    scope: options.scope,
    workspace,
    pipe,
    close() {
      // The workspace first: a call in flight must not commit after close.
      workspace.close();
      pipe.close();
      gestures?.dispose();
    }
  };
}
