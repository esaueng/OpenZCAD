/**
 * The app tab's end of the live agent bridge (L21 slice B4): it claims a
 * relay slot, runs the tab role of the channel handshake
 * (`docs/plans/l21-agent-channel-protocol.md`) and carries MCP messages
 * between the local shim (`openzcad-mcp --live`) and the tab's
 * `LiveAgentSession`.
 *
 * Load it lazily (`import('./relayAgentPipe')`): it pulls in ML-KEM through
 * `@openzcad/crypto/post-quantum` and must stay out of the entry chunk.
 *
 * Wiring, once the user approved on the connect card:
 *
 * ```ts
 * const relay = await openRelayAgentPipe({ slotId, secret, signal });
 * const session = createLiveAgentSession({
 *   host, scope, send: (message) => void relay.pipe.receive(message)
 * });
 * relay.serve(session.pipe);
 * void relay.closed.then(() => session.close());
 * ```
 *
 * On the fallback connect-code path (`secret: null`) both ends derive the
 * pairing from the slot id, so only the comparison code authenticates the
 * peer: no message reaches the session, and none leaves, until `confirm()`
 * after the user compared `comparisonCode` with the one the agent host
 * shows.
 */
import type { AgentPipe } from '@openzcad/agent-api';
import {
  acceptAgentChannelTab,
  deriveAgentChannelFallbackPairing,
  isAgentChannelError,
  type AgentChannelPairing,
  type AgentChannelSession
} from '@openzcad/crypto/post-quantum';
import {
  EncryptedChannel,
  RelayLink,
  decodeSlotId,
  describeRelayEnd,
  relaySlotUrl,
  type RelayEndReason,
  type RelaySocketLike
} from './relayChannel';

export interface OpenRelayAgentPipeInput {
  /** The deployment origin; the tab's own origin by default. */
  origin?: string;
  /** The relay slot id: 22 base64url characters. */
  slotId: string;
  /** The connect link's pairing secret; null on the connect-code path. */
  secret: Uint8Array | null;
  /** Aborting it closes the channel (or stops the claim). */
  signal: AbortSignal;
  canSend?: () => boolean;
}

/** The self-reported client from the agent's first `initialize`. */
export interface RelayAgentClientInfo {
  name: string;
  version: string | null;
}

export interface RelayAgentPipe {
  /**
   * The agent's end, as the tab's server sees it: `receive(message)` sends
   * one message from the server to the agent (pass it as
   * `createLiveAgentSession`'s `send`). Nothing is sent before `confirm()`
   * on the connect-code path. `close()` ends the channel.
   */
  pipe: AgentPipe;
  /**
   * The transcript's 40-digit comparison code on the connect-code path,
   * for the user to compare with the agent host's; null on the link path.
   */
  comparisonCode: string | null;
  /** The user confirmed `comparisonCode` (no-op on the link path). */
  confirm(): void;
  /** Resolves once, when the channel ended, with why. */
  closed: Promise<{ reason: string }>;
  /**
   * Hands the agent's messages to `server` (the `LiveAgentSession`'s
   * pipe). Messages that arrive earlier wait, bounded, until both this and
   * (on the connect-code path) `confirm()` have happened.
   */
  serve(server: AgentPipe): void;
  /**
   * The client the agent host names in its `initialize` (unverified: the
   * host says so itself), once its first message arrives; null when that
   * is not an `initialize` or the channel ends first.
   */
  clientInfo: Promise<RelayAgentClientInfo | null>;
}

/** Why `openRelayAgentPipe` rejected. `message` is for the user. */
export type RelayAgentPipeErrorCode =
  | 'invalid'
  | 'relay-refused'
  | 'relay-unavailable'
  | 'pairing-failed'
  | 'aborted';

export class RelayAgentPipeError extends Error {
  constructor(
    readonly code: RelayAgentPipeErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'RelayAgentPipeError';
  }
}

/** How long the tab waits for each of the shim's handshake messages. */
export const RELAY_HANDSHAKE_TIMEOUT_MS = 30_000;
/** Agent messages that may wait for `serve`/`confirm` before the channel ends. */
const MAX_HELD_MESSAGES = 64;
const MAX_HELD_BYTES = 8 * 1024 * 1024;
const MAX_CLIENT_NAME = 100;

/**
 * The connect code the user types on the fallback path: the 22-character
 * slot id, forgiving surrounding spaces. Null when it is not one.
 */
export function parseAgentConnectCode(text: string): string | null {
  if (typeof text !== 'string') return null;
  const code = text.trim();
  return decodeSlotId(code) ? code : null;
}

/**
 * Claims the slot as this tab and runs the handshake. Resolves once the
 * channel is established; rejects with a {@link RelayAgentPipeError}.
 */
export function openRelayAgentPipe(
  input: OpenRelayAgentPipeInput
): Promise<RelayAgentPipe> {
  return connectRelayAgentPipe({
    ...input,
    openSocket: (url) => new WebSocket(url) as unknown as RelaySocketLike
  });
}

/** {@link openRelayAgentPipe} over any WebSocket factory (tests, Node peers). */
export async function connectRelayAgentPipe(
  input: OpenRelayAgentPipeInput & {
    openSocket(url: string): RelaySocketLike;
    handshakeTimeoutMs?: number;
  }
): Promise<RelayAgentPipe> {
  const { signal } = input;
  const slot = decodeSlotId(input.slotId);
  if (!slot) throw new RelayAgentPipeError('invalid', 'Not a connect code.');
  const origin = input.origin ?? globalThis.location?.origin;
  if (!origin)
    throw new RelayAgentPipeError('invalid', 'No deployment origin to use.');
  if (signal.aborted)
    throw new RelayAgentPipeError('aborted', 'Connecting was cancelled.');
  const fallback = input.secret === null;
  let pairing: AgentChannelPairing;
  try {
    pairing =
      input.secret === null
        ? await deriveAgentChannelFallbackPairing(slot)
        : { slotId: slot, secret: input.secret };
  } catch {
    throw new RelayAgentPipeError('invalid', 'Not a valid connect link.');
  }

  const link = new RelayLink(
    input.openSocket(relaySlotUrl(origin, input.slotId, 'tab'))
  );
  const abortClaim = () => link.close(1000);
  signal.addEventListener('abort', abortClaim, { once: true });
  const timeout = input.handshakeTimeoutMs ?? RELAY_HANDSHAKE_TIMEOUT_MS;
  let session: AgentChannelSession;
  try {
    try {
      await link.opened;
    } catch {
      if (signal.aborted)
        throw new RelayAgentPipeError('aborted', 'Connecting was cancelled.');
      // A browser hides the refused upgrade's status: 404, 409 and 429 all
      // look the same here.
      throw new RelayAgentPipeError(
        'relay-refused',
        describeRelayEnd('relay-refused')
      );
    }
    const hello = await link.next(timeout);
    if (!(hello instanceof ArrayBuffer)) {
      link.close(1000);
      throw handshakeFailure(signal, hello === null ? 'timeout' : 'protocol');
    }
    let accepted;
    try {
      accepted = await acceptAgentChannelTab(pairing, new Uint8Array(hello));
    } catch {
      link.close(1000);
      throw handshakeFailure(signal, 'pairing-failed');
    }
    link.send(accepted.reply);
    const finish = await link.next(timeout);
    if (!(finish instanceof ArrayBuffer)) {
      // The shim checks the reply's key confirmation first and hangs up on
      // a mismatch: an end here is how a wrong pairing looks from the tab.
      const ended = finish === null && link.isEnded;
      link.close(1000);
      throw handshakeFailure(
        signal,
        ended ? 'refused' : finish === null ? 'timeout' : 'protocol'
      );
    }
    try {
      session = await accepted.handshake.confirm(new Uint8Array(finish));
    } catch (error) {
      link.close(1000);
      throw handshakeFailure(
        signal,
        isAgentChannelError(error, 'pairing-failed')
          ? 'pairing-failed'
          : 'protocol'
      );
    }
  } finally {
    signal.removeEventListener('abort', abortClaim);
    // The derived or given secret is no longer needed on this side.
    if (fallback) pairing.secret.fill(0);
  }

  let confirmed = !fallback;
  let server: AgentPipe | null = null;
  let held: string[] = [];
  let heldBytes = 0;
  let resolveClosed!: (value: { reason: string }) => void;
  const closed = new Promise<{ reason: string }>(
    (resolve) => (resolveClosed = resolve)
  );
  let resolveClient!: (value: RelayAgentClientInfo | null) => void;
  const clientInfo = new Promise<RelayAgentClientInfo | null>(
    (resolve) => (resolveClient = resolve)
  );
  let firstMessage = true;
  let ended = false;

  const deliver = () => {
    if (!server || !confirmed || ended) return;
    const pending = held;
    held = [];
    heldBytes = 0;
    for (const message of pending) void server.receive(message);
  };

  const channel = new EncryptedChannel(session, link, {
    ...(input.canSend ? { canSend: input.canSend } : {}),
    message(text) {
      if (firstMessage) {
        firstMessage = false;
        resolveClient(initializeClient(text));
      }
      if (server && confirmed) {
        void server.receive(text);
        return;
      }
      held.push(text);
      heldBytes += text.length * 2;
      if (held.length > MAX_HELD_MESSAGES || heldBytes > MAX_HELD_BYTES) {
        held = [];
        heldBytes = 0;
        void channel.close('overloaded');
      }
    },
    end(reason: RelayEndReason) {
      ended = true;
      held = [];
      signal.removeEventListener('abort', abort);
      resolveClient(null);
      resolveClosed({ reason });
    }
  });
  const abort = () => void channel.close('aborted');
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  let pipeClosed = false;
  const pipe: AgentPipe = {
    get closed() {
      return pipeClosed || ended;
    },
    close() {
      pipeClosed = true;
      void channel.close('closed');
    },
    async receive(message) {
      if (pipeClosed || ended || !confirmed) return;
      if (!(await channel.send(message))) {
        // Over the 4 MiB frame payload: answer the request instead, so the
        // agent is not left waiting.
        const id = requestId(message);
        if (id !== undefined && !ended)
          await channel.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              error: {
                code: -32603,
                message:
                  'The answer is larger than the live channel’s 4 MiB message limit.'
              }
            })
          );
      }
    }
  };

  return {
    pipe,
    comparisonCode: fallback ? session.comparisonCode : null,
    confirm() {
      confirmed = true;
      deliver();
    },
    closed,
    serve(target) {
      server = target;
      deliver();
    },
    clientInfo
  };
}

function handshakeFailure(
  signal: AbortSignal,
  reason: 'timeout' | 'protocol' | 'pairing-failed' | 'refused'
): RelayAgentPipeError {
  if (signal.aborted)
    return new RelayAgentPipeError('aborted', 'Connecting was cancelled.');
  if (reason === 'refused')
    return new RelayAgentPipeError(
      'pairing-failed',
      'The agent refused this pairing (the link may be wrong or altered) or stopped. Start a new connection from the agent.'
    );
  if (reason === 'pairing-failed')
    return new RelayAgentPipeError(
      'pairing-failed',
      describeRelayEnd('pairing-failed')
    );
  return new RelayAgentPipeError(
    'relay-unavailable',
    reason === 'timeout'
      ? 'The agent did not answer. Start a new connection from the agent.'
      : 'The connection broke off during pairing. Start a new connection from the agent.'
  );
}

/** The id of a JSON-RPC message, when it has a usable one. */
function requestId(message: string): string | number | undefined {
  try {
    const value: unknown = JSON.parse(message);
    if (value && typeof value === 'object' && 'id' in value) {
      const id = value.id;
      if (typeof id === 'string' || typeof id === 'number') return id;
    }
  } catch {
    // Not JSON: nothing to answer.
  }
  return undefined;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  return text ? text.slice(0, MAX_CLIENT_NAME) : null;
}

/** `clientInfo` of an `initialize` request, cleaned for display. */
function initializeClient(message: string): RelayAgentClientInfo | null {
  try {
    const value = JSON.parse(message) as {
      method?: unknown;
      params?: { clientInfo?: { name?: unknown; version?: unknown } };
    };
    if (value?.method !== 'initialize') return null;
    const name = cleanText(value.params?.clientInfo?.name);
    return name
      ? { name, version: cleanText(value.params?.clientInfo?.version) }
      : null;
  } catch {
    return null;
  }
}
