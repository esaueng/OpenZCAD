/**
 * The offer half of the `/agent-connect` link handoff (L21 slice B5): a tab
 * the shim's link opened offers the fragment to the app's other tabs over
 * the same-origin channel. Loaded only when a link arrives, so it stays out
 * of the entry chunk; the answering half lives in `agentConnectLink.ts`.
 */
import {
  AGENT_CONNECT_HANDOFF_MS,
  TAB_ID,
  openChannel,
  randomId,
  type HandoffMessage
} from './agentConnectLink';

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
