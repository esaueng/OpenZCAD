/**
 * The `/agent-connect#<slot>.<secret>` link a local agent's shim opens
 * (L21 slice B5, plan "Pairing and channel crypto", step 2), and the state
 * the app needs before the connect UI loads. In the entry chunk, so it
 * stays small and imports nothing: the card, the relay and the crypto load
 * behind the lazy boundary (`components/agent/LiveAgentConnect.tsx`).
 *
 * The fragment carries the pairing secret. It is taken off the address bar
 * and out of history before anything else runs, kept in this page's memory
 * only (never storage), and handed to at most one other app tab over a
 * same-origin `BroadcastChannel` when that tab has a project open (the
 * offer and the answer load lazily, from `agentConnectHandoff.ts`).
 */

export const AGENT_CONNECT_PATH = '/agent-connect';

/** `<22 base64url>.<43 base64url>`: the slot id and the pairing secret. */
export const AGENT_CONNECT_FRAGMENT = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

/** What the connect UI has to show or do. */
export type AgentConnectRequest =
  /** A fragment from the shim's link: `<slot>.<secret>`. */
  | { readonly kind: 'link'; readonly fragment: string; readonly id: number }
  /** The Agent menu's fallback: the user enters a connect code. */
  | { readonly kind: 'code'; readonly id: number };

export interface AgentConnectState {
  /** A connect request waiting for the card, or null. */
  readonly request: AgentConnectRequest | null;
  /** This link went to another open tab; this one only says so. */
  readonly handedOff: boolean;
  /** Connections the lazy UI holds (opening, connected or ended). */
  readonly connections: number;
}

let state: AgentConnectState = {
  request: null,
  handedOff: false,
  connections: 0
};
let nextRequestId = 1;
const listeners = new Set<() => void>();

function update(next: Partial<AgentConnectState>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function agentConnectState(): AgentConnectState {
  return state;
}

export function subscribeAgentConnect(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the UI needs to be loaded at all. */
export function agentConnectActive(value: AgentConnectState): boolean {
  return value.request !== null || value.handedOff || value.connections > 0;
}

/** Queues a link's fragment for the card in this tab. */
export function requestAgentConnectLink(fragment: string): void {
  update({
    request: { kind: 'link', fragment, id: nextRequestId++ },
    handedOff: false
  });
}

/** The Agent menu's "Connect with a code". */
export function requestAgentConnectCode(): void {
  update({ request: { kind: 'code', id: nextRequestId++ } });
}

/** The card took or declined the request. */
export function clearAgentConnectRequest(id: number): void {
  if (state.request?.id === id) update({ request: null });
}

export function dismissAgentConnectHandoff(): void {
  update({ handedOff: false });
}

export function setAgentConnectConnections(connections: number): void {
  if (connections !== state.connections) update({ connections });
}

/**
 * Takes the link off the address bar and out of history at once. Returns
 * the fragment when it is well formed, else null; any `/agent-connect`
 * URL is scrubbed either way, so a malformed secret is not left behind.
 */
export function captureAgentConnectLink(
  location: Pick<Location, 'pathname' | 'hash'> = globalThis.location,
  history: Pick<History, 'replaceState' | 'state'> = globalThis.history
): string | null {
  const path = location.pathname.replace(/\/+$/, '');
  if (path !== AGENT_CONNECT_PATH) return null;
  const fragment = location.hash.replace(/^#/, '');
  // Replaces the entry: Back cannot return to the secret either.
  history.replaceState(history.state, '', '/');
  return AGENT_CONNECT_FRAGMENT.test(fragment) ? fragment : null;
}

/**
 * Startup: scrubs a link, then offers it to an open tab; when none takes
 * it, this tab keeps it for its card, shown once a project is open.
 */
export function startAgentConnectLink(
  load: () => Promise<{
    handOffAgentConnect(fragment: string): Promise<boolean>;
  }> = () => import('./agentConnectHandoff')
): void {
  const fragment = captureAgentConnectLink();
  if (!fragment) return;
  // The offer loads only for a link: it stays out of the entry chunk.
  void load()
    .then((module) => module.handOffAgentConnect(fragment))
    .catch(() => false)
    .then((taken) => {
      if (taken) update({ handedOff: true });
      // Never over a request that came meanwhile (a code being entered, a
      // link another tab handed here): this link is dropped, and the agent
      // asks again.
      else if (state.request === null) requestAgentConnectLink(fragment);
    });
}
