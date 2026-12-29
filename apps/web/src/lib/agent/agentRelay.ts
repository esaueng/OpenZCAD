import type { AgentPipe } from '@openzcad/agent-api';

/**
 * The tab end of the relay channel (L21 slice B4, `relayAgentPipe.ts`), as
 * the connect UI uses it. B4 owns that module; this file only states the
 * contract and loads it lazily by its path.
 *
 * - `slotId` is the 22-character base64url slot id. On the link path it
 *   comes with the pairing `secret`; on the fallback connect-code path the
 *   secret is null, the result's `comparisonCode` is set, and nothing
 *   reaches the server passed to `serve` until `confirm()`.
 * - `pipe.receive(message)` sends one message from the tab's MCP server to
 *   the agent; `serve(server)` hands the agent's messages to that server.
 *   `pipe.close()` ends the channel; `closed` resolves with a short reason.
 * - The promise rejects with a `RelayAgentPipeError` whose `code` is
 *   `invalid`, `relay-refused`, `pairing-failed`, `relay-unavailable` or
 *   `aborted`, and whose message is for the user.
 */
export interface RelayAgentPipe {
  readonly pipe: AgentPipe;
  readonly comparisonCode: string | null;
  confirm(): void;
  serve(server: AgentPipe): void;
  readonly closed: Promise<{ reason: string }>;
  /**
   * The agent's self-reported, cleaned `clientInfo` from its first message,
   * or null. On the connect-code path it arrives only after the user
   * confirmed the code in the agent host too.
   */
  readonly clientInfo?: Promise<{
    name: string;
    version: string | null;
  } | null>;
}

export interface RelayAgentPipeModule {
  openRelayAgentPipe(input: {
    origin?: string;
    slotId: string;
    secret: Uint8Array | null;
    signal: AbortSignal;
    canSend?: () => boolean;
  }): Promise<RelayAgentPipe>;
  /** What the user typed as a connect code: the slot id, or null. */
  parseAgentConnectCode(text: string): string | null;
}

declare global {
  interface Window {
    /** A relay stand-in a Playwright spec installs (`VITE_E2E=1` builds). */
    __openzcadE2ERelayPipe?: RelayAgentPipeModule;
  }
}

// By path, so the build carries the module once B4 lands it and this file
// still compiles before then; an absent module is "not in this build".
const relayModules: Record<string, () => Promise<RelayAgentPipeModule>> =
  import.meta.glob<RelayAgentPipeModule>('./relayAgentPipe.ts');

/** The relay module, or null when this build has none. */
export async function loadRelayAgentPipe(): Promise<RelayAgentPipeModule | null> {
  if (import.meta.env.VITE_E2E === '1' && window.__openzcadE2ERelayPipe)
    return window.__openzcadE2ERelayPipe;
  const load = relayModules['./relayAgentPipe.ts'];
  return load ? load() : null;
}

/** What a relay rejection or ended session says to the user. */
export function relayErrorMessage(error: unknown): string {
  const message =
    error instanceof Error && error.message
      ? error.message
      : 'The agent could not be connected.';
  return message;
}

/** Why a connected session ended, in words, from the relay's reason. */
export function relayClosedMessage(reason: string): string {
  switch (reason) {
    case 'peer-closed':
      return 'The agent disconnected.';
    case 'budget-exhausted':
      return 'Your plan’s monthly relay allowance for live agents is used up.';
    case 'idle':
      return 'Ended after 30 minutes without activity.';
    case 'signed-out':
      return 'Ended because this tab is no longer signed in.';
    case 'frame-too-large':
      return 'Ended because a message was too large for the relay.';
    case 'overloaded':
      return 'The relay is busy. Ask the agent to connect again in a moment.';
    case 'aborted':
    case 'disconnected':
      return 'Disconnected.';
    default:
      return 'The connection to the agent was lost.';
  }
}
