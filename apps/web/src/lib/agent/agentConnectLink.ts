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
 * same-origin `BroadcastChannel` when that tab has a project open.
 */

export const AGENT_CONNECT_PATH = '/agent-connect';

/** `<22 base64url>.<43 base64url>`: the slot id and the pairing secret. */
const AGENT_CONNECT_FRAGMENT = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

const CHANNEL_NAME = 'openzcad:agent-connect:v1';
/** How long a new tab waits for an open tab to take the request. */
export const AGENT_CONNECT_HANDOFF_MS = 800;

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

type HandoffMessage =
  | { t: 'offer'; id: string; from: string }
  | { t: 'can'; id: string; tab: string }
  | { t: 'take'; id: string; tab: string; fragment: string }
  | { t: 'taken'; id: string; tab: string };

function randomId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

/** This page's id on the handoff channel. */
const TAB_ID = typeof crypto === 'undefined' ? 'tab' : randomId();

function openChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined'
      ? null
      : new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

/**
 * Offers the link to the app's other tabs. The first that has a project
 * open and answers gets the fragment, and only that one. Resolves whether
 * a tab took it; false after `timeoutMs` without one.
 */
export function handOffAgentConnect(
  fragment: string,
  timeoutMs = AGENT_CONNECT_HANDOFF_MS,
  tabId = TAB_ID
): Promise<boolean> {
  const channel = openChannel();
  if (!channel) return Promise.resolve(false);
  const id = randomId();
  return new Promise((resolve) => {
    let chosen: string | null = null;
    const finish = (taken: boolean) => {
      clearTimeout(timer);
      channel.close();
      resolve(taken);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
      const message = event.data;
      if (!message || message.id !== id) return;
      if (message.t === 'can' && chosen === null) {
        chosen = message.tab;
        channel.postMessage({
          t: 'take',
          id,
          tab: chosen,
          fragment
        } satisfies HandoffMessage);
      } else if (message.t === 'taken' && message.tab === chosen) {
        finish(true);
      }
    };
    channel.postMessage({
      t: 'offer',
      id,
      from: tabId
    } satisfies HandoffMessage);
  });
}

/**
 * Answers other tabs' offers while `canTake()` holds (a project is open,
 * no request is waiting here). A taken link is queued for this tab's card.
 */
export function listenForAgentConnect(
  canTake: () => boolean,
  tabId = TAB_ID
): () => void {
  const channel = openChannel();
  if (!channel) return () => undefined;
  // One offer at a time: a second answered before the first's fragment
  // arrived would overwrite it, though both senders were told it was taken.
  let promised: { id: string; until: number } | null = null;
  channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
    const message = event.data;
    if (!message || typeof message.id !== 'string') return;
    if (promised && Date.now() > promised.until) promised = null;
    // The sender chose another tab: this one is free for the next offer.
    if (
      message.t === 'take' &&
      message.tab !== tabId &&
      message.id === promised?.id
    )
      promised = null;
    if (
      message.t === 'offer' &&
      message.from !== tabId &&
      promised === null &&
      canTake()
    ) {
      promised = {
        id: message.id,
        until: Date.now() + AGENT_CONNECT_HANDOFF_MS
      };
      channel.postMessage({
        t: 'can',
        id: message.id,
        tab: tabId
      } satisfies HandoffMessage);
    } else if (
      message.t === 'take' &&
      message.tab === tabId &&
      message.id === promised?.id
    ) {
      promised = null;
      // Unacknowledged, the sender keeps the link and shows it itself.
      if (
        typeof message.fragment !== 'string' ||
        !AGENT_CONNECT_FRAGMENT.test(message.fragment) ||
        state.request !== null
      )
        return;
      requestAgentConnectLink(message.fragment);
      channel.postMessage({
        t: 'taken',
        id: message.id,
        tab: tabId
      } satisfies HandoffMessage);
    }
  };
  return () => channel.close();
}

/**
 * Startup: scrubs a link, then offers it to an open tab; when none takes
 * it, this tab keeps it for its card, shown once a project is open.
 */
export function startAgentConnectLink(): void {
  const fragment = captureAgentConnectLink();
  if (!fragment) return;
  void handOffAgentConnect(fragment).then((taken) => {
    if (taken) update({ handedOff: true });
    else requestAgentConnectLink(fragment);
  });
}
