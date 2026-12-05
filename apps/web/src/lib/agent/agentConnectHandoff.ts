/**
 * The `/agent-connect` link handoff between the app's tabs (L21 slice B5):
 * a tab the shim's link opened offers the fragment over a same-origin
 * channel, and an open tab with a project answers and takes it. Loaded
 * lazily (the offer when a link arrives, the answer once the app mounts),
 * so it stays out of the entry chunk.
 */
import {
  AGENT_CONNECT_FRAGMENT,
  agentConnectState,
  requestAgentConnectLink
} from './agentConnectLink';

const CHANNEL_NAME = 'openzcad:agent-connect:v1';
/** How long a new tab waits for an open tab to take the request. */
export const AGENT_CONNECT_HANDOFF_MS = 800;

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
        agentConnectState().request !== null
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
