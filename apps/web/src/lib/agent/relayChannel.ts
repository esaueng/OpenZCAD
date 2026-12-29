/**
 * The live agent bridge's transport (L21 slice B4), shared by both ends:
 * the app tab (`relayAgentPipe.ts`) and the local shim
 * (`openzcad-mcp --live`, which bundles this file). It knows the relay's
 * routes and close codes (`apps/web/worker/agentRelay.ts`) and runs one
 * established channel session (`@openzcad/crypto/post-quantum`) over a
 * WebSocket: one MCP JSON-RPC message per encrypted frame, in order.
 *
 * Nothing here imports the DOM or Node: the socket is any object with the
 * WHATWG `WebSocket` surface, which browsers and Node 22 both provide.
 */
import {
  AGENT_CHANNEL_MAX_FRAME_BYTES,
  AGENT_CHANNEL_MAX_PAYLOAD_BYTES,
  isAgentChannelError,
  type AgentChannelSession
} from '@openzcad/crypto/post-quantum';

// --- Relay routes and close codes -------------------------------------------

/**
 * The relay's close codes (`AGENT_RELAY_CLOSE` in the Worker; a test keeps
 * the two equal). The relay closes both ends with the same code.
 */
export const RELAY_CLOSE = Object.freeze({
  peerClosed: 1000,
  protocol: 4400,
  sessionEnded: 4401,
  expired: 4408,
  frameTooLarge: 4413,
  budgetExhausted: 4429,
  overloaded: 4503
});

/** A 128-bit slot id as canonical unpadded base64url, as the relay routes it. */
export const RELAY_SLOT_ID = /^[A-Za-z0-9_-]{21}[AQgw]$/;

/** Why a relay connection or channel ended, as a stable machine string. */
export type RelayEndReason =
  /** The other end closed the session (or went away). */
  | 'peer-closed'
  /** This end closed it. */
  | 'closed'
  /** The caller's abort signal fired. */
  | 'aborted'
  /** The relay saw a protocol violation (4400). */
  | 'protocol'
  /** The claiming tab's sign-in ended (4401). */
  | 'signed-out'
  /** Nobody claimed the slot within five minutes (4408). */
  | 'expired'
  /** Thirty minutes without a frame (4408, reason `idle`). */
  | 'idle'
  /** A frame over the relay's cap (4413). */
  | 'frame-too-large'
  /** The account's monthly relay bytes ran out (4429). */
  | 'budget-exhausted'
  /** The relay could not keep up, or failed (4503). */
  | 'overloaded'
  /**
   * The socket dropped without a relay close code, or the relay closed it
   * before the other end's authenticated close arrived (a cut stream).
   */
  | 'connection-lost'
  /** The relay refused the WebSocket upgrade (slot gone, taken or over a limit). */
  | 'relay-refused'
  /** The handshake ran but key confirmation failed: another pairing. */
  | 'pairing-failed'
  /** The channel refused a frame: altered, replayed, reordered or cut. */
  | 'channel-refused'
  /** The peer did not answer a handshake step in time. */
  | 'timeout'
  /** The user declined the comparison code on the fallback path. */
  | 'declined';

/** The end reason for a relay close code and its reason text. */
export function relayEndReason(code: number, reason: string): RelayEndReason {
  switch (code) {
    case RELAY_CLOSE.peerClosed:
      return 'peer-closed';
    case RELAY_CLOSE.protocol:
      return 'protocol';
    case RELAY_CLOSE.sessionEnded:
      return 'signed-out';
    case RELAY_CLOSE.expired:
      return reason === 'idle' ? 'idle' : 'expired';
    case RELAY_CLOSE.frameTooLarge:
      return 'frame-too-large';
    case RELAY_CLOSE.budgetExhausted:
      return 'budget-exhausted';
    case RELAY_CLOSE.overloaded:
      return 'overloaded';
    default:
      return 'connection-lost';
  }
}

const END_MESSAGES: Readonly<Record<RelayEndReason, string>> = {
  'peer-closed': 'The other end closed the live session.',
  closed: 'The live session was closed.',
  aborted: 'The live session was cancelled.',
  protocol: 'The relay ended the session after a protocol error.',
  'signed-out':
    'The OpenZCAD tab is no longer signed in, so the relay ended the session.',
  expired:
    'Nobody approved the connection within five minutes, so the connect link expired.',
  idle: 'The session was idle for 30 minutes, so the relay ended it.',
  'frame-too-large':
    'A message was larger than the relay’s 4 MiB frame limit, so the relay ended the session.',
  'budget-exhausted':
    'This account’s monthly agent relay allowance is used up, so the relay ended the session.',
  overloaded: 'The relay was overloaded and ended the session.',
  'connection-lost':
    'The connection was lost before the other end closed the live session.',
  'relay-refused':
    'The relay refused the connection. The link may have expired or been used, or the plan’s live agent sessions or monthly relay allowance may be used up.',
  'pairing-failed':
    'Pairing failed: the two ends do not share the same pairing. Start a new connection.',
  'channel-refused':
    'The encrypted channel refused a message (altered, replayed, out of order or cut short), so the session ended.',
  timeout: 'The other end did not answer in time.',
  declined: 'The check code was not confirmed, so the session ended.'
};

/** A sentence for the person reading the agent's transcript or the app. */
export function describeRelayEnd(reason: RelayEndReason): string {
  return END_MESSAGES[reason];
}

/** Base64url without padding, as the relay route and the fragment use. */
export function encodeSlotId(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** The 16 bytes of a canonical slot id, or null for anything else. */
export function decodeSlotId(text: string): Uint8Array | null {
  if (typeof text !== 'string' || !RELAY_SLOT_ID.test(text)) return null;
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '==');
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return bytes.byteLength === 16 && encodeSlotId(bytes) === text ? bytes : null;
}

/**
 * The relay's WebSocket URL for one end of a slot: `wss://` for an `https`
 * deployment, `ws://` only for the plain-HTTP local test origins the shim
 * accepts.
 */
export function relaySlotUrl(
  origin: string,
  slotId: string,
  role: 'shim' | 'tab'
): string {
  const url = new URL(origin);
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('The relay origin must be an http(s) origin.');
  if (!RELAY_SLOT_ID.test(slotId)) throw new Error('Not a relay slot id.');
  const scheme = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${url.host}/api/agent-relay/slots/${slotId}/${role}${role === 'tab' ? '?consentProtocol=2' : ''}`;
}

// --- The socket ---------------------------------------------------------------

/** The WHATWG WebSocket surface both ends use. */
export interface RelaySocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: ArrayBuffer | Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: never) => void
  ): void;
}

const SOCKET_OPEN = 1;
/** The relay's only text message is `{"type":"paired"}`. */
const MAX_TEXT_MESSAGE_CHARS = 256;
/**
 * Messages that may wait unread: the handshake reads one at a time, and a
 * session decrypts each as it arrives. A relay that floods either end past
 * these bounds loses the connection, not the process's memory.
 */
export const RELAY_MAX_QUEUED_MESSAGES = 256;
export const RELAY_MAX_QUEUED_BYTES = 8 * AGENT_CHANNEL_MAX_FRAME_BYTES;

function messageBytes(message: ArrayBuffer | string): number {
  return typeof message === 'string' ? message.length * 2 : message.byteLength;
}

/** How a relay socket ended. */
export interface RelaySocketEnd {
  code: number;
  reason: string;
  /** Whether the socket ever opened: a refused upgrade never does. */
  opened: boolean;
}

/**
 * One relay WebSocket as an ordered message queue: `next()` hands out
 * messages one at a time (during the handshake), then `listen()` switches
 * to push delivery for the session. Messages that arrive before either are
 * queued, so none is lost between steps.
 */
export class RelayLink {
  readonly opened: Promise<void>;
  readonly ended: Promise<RelaySocketEnd>;
  private queue: (ArrayBuffer | string)[] = [];
  private waiter: ((message: ArrayBuffer | string | null) => void) | null =
    null;
  private listener: ((message: ArrayBuffer | string) => void) | null = null;
  private end: RelaySocketEnd | null = null;
  private wasOpened = false;
  private queuedBytes = 0;

  constructor(private readonly socket: RelaySocketLike) {
    socket.binaryType = 'arraybuffer';
    let resolveOpened!: () => void;
    let rejectOpened!: (error: Error) => void;
    this.opened = new Promise<void>((resolve, reject) => {
      resolveOpened = resolve;
      rejectOpened = reject;
    });
    // Callers that only await `ended` must not see an unhandled rejection.
    this.opened.catch(() => {});
    let resolveEnded!: (end: RelaySocketEnd) => void;
    this.ended = new Promise((resolve) => (resolveEnded = resolve));
    socket.addEventListener('open', () => {
      this.wasOpened = true;
      resolveOpened();
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (this.end) return;
      const data: unknown = event.data;
      const message =
        typeof data === 'string'
          ? data
          : data instanceof ArrayBuffer
            ? data
            : ArrayBuffer.isView(data)
              ? new Uint8Array(
                  data.buffer,
                  data.byteOffset,
                  data.byteLength
                ).slice().buffer
              : null;
      // A Blob means `binaryType` was ignored; a message larger than the
      // protocol allows is no channel message. Either ends the link.
      if (
        message === null ||
        (typeof message === 'string'
          ? message.length > MAX_TEXT_MESSAGE_CHARS
          : message.byteLength > AGENT_CHANNEL_MAX_FRAME_BYTES)
      ) {
        this.close(1000);
        return;
      }
      if (this.listener) this.listener(message);
      else if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = null;
        waiter(message);
      } else {
        this.queue.push(message);
        this.queuedBytes += messageBytes(message);
        if (
          this.queue.length > RELAY_MAX_QUEUED_MESSAGES ||
          this.queuedBytes > RELAY_MAX_QUEUED_BYTES
        ) {
          this.queue = [];
          this.queuedBytes = 0;
          this.close(1000);
        }
      }
    });
    const finish = (code: number, reason: string) => {
      if (this.end) return;
      this.end = { code, reason, opened: this.wasOpened };
      rejectOpened(new Error('The relay connection closed before it opened.'));
      const waiter = this.waiter;
      this.waiter = null;
      waiter?.(null);
      resolveEnded(this.end);
    };
    socket.addEventListener('close', (event: CloseEvent) =>
      finish(event.code, event.reason)
    );
    // An error is always followed by close in browsers; Node may not, so
    // treat it as the end (code 1006, no relay reason).
    socket.addEventListener('error', () => finish(1006, ''));
  }

  get isEnded(): boolean {
    return this.end !== null;
  }

  /**
   * The next message, or null once the socket has ended (or `timeoutMs`
   * passed first, when given: then the link is closed).
   */
  next(timeoutMs?: number): Promise<ArrayBuffer | string | null> {
    if (this.queue.length > 0) {
      const message = this.queue.shift()!;
      this.queuedBytes -= messageBytes(message);
      return Promise.resolve(message);
    }
    if (this.end) return Promise.resolve(null);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.waiter = (message) => {
        if (timer !== undefined) clearTimeout(timer);
        resolve(message);
      };
      if (timeoutMs !== undefined)
        timer = setTimeout(() => {
          this.waiter = null;
          this.close(1000);
          resolve(null);
        }, timeoutMs);
    });
  }

  /** Delivers every later message (and any queued one) to `listener`. */
  listen(listener: (message: ArrayBuffer | string) => void): void {
    this.listener = listener;
    const queued = this.queue;
    this.queue = [];
    this.queuedBytes = 0;
    for (const message of queued) listener(message);
  }

  send(bytes: Uint8Array): boolean {
    if (this.end || this.socket.readyState !== SOCKET_OPEN) return false;
    this.socket.send(bytes);
    return true;
  }

  close(code = 1000, reason = ''): void {
    if (this.end) return;
    try {
      this.socket.close(code, reason);
    } catch {
      // Already closing.
    }
  }
}

// --- The channel --------------------------------------------------------------

export interface ChannelHandlers {
  /** Bound by the tab to its current permission, evaluated after sealing. */
  canSend?(): boolean;
  /** One decrypted message from the peer, in order. */
  message(text: string): void;
  /** Called once when the channel ends, for any reason. */
  end(reason: RelayEndReason): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * An established channel session over a relay link: text messages in and
 * out as encrypted frames. Sends keep call order. Any refusal of a received
 * frame, a text message from the relay after pairing, or the socket's end
 * ends the channel; `end` reports why exactly once.
 */
export class EncryptedChannel {
  private sending: Promise<unknown> = Promise.resolve();
  private receiving: Promise<unknown> = Promise.resolve();
  private finished: RelayEndReason | null = null;
  private peerClosed = false;
  /** A frame sealed and then dropped: the sequence has a gap from here. */
  private dropped = false;
  /** Frames received and not yet decrypted, bounded like the link's queue. */
  private pendingFrames = 0;
  private pendingBytes = 0;

  constructor(
    private readonly session: AgentChannelSession,
    private readonly link: RelayLink,
    private readonly handlers: ChannelHandlers
  ) {
    link.listen((message) => {
      if (this.finished) return;
      const size = messageBytes(message);
      this.pendingFrames += 1;
      this.pendingBytes += size;
      if (
        this.pendingFrames > RELAY_MAX_QUEUED_MESSAGES ||
        this.pendingBytes > RELAY_MAX_QUEUED_BYTES
      ) {
        this.finish('overloaded');
        link.close(1000);
        return;
      }
      this.receiving = this.receiving.then(async () => {
        try {
          await this.receive(message);
        } finally {
          this.pendingFrames -= 1;
          this.pendingBytes -= size;
        }
      });
    });
    void link.ended.then((end) => {
      // Queued behind every frame already received, as the protocol asks.
      this.receiving = this.receiving.then(() => this.transportEnded(end));
    });
  }

  get ended(): RelayEndReason | null {
    return this.finished;
  }

  /**
   * Encrypts and sends one message. False when the channel has ended, or
   * when the message is over the 4 MiB payload cap (nothing was sent and
   * the channel stays open: the caller answers with an error instead).
   */
  send(text: string): Promise<boolean> {
    const payload = encoder.encode(text);
    if (payload.byteLength > AGENT_CHANNEL_MAX_PAYLOAD_BYTES)
      return Promise.resolve(false);
    const run = this.sending.then(async () => {
      if (this.finished) return false;
      try {
        const frame = await this.session.seal(payload);
        // Ended while it sealed (a Disconnect, a consent revoked): it never
        // leaves, whatever was already under way.
        if (
          this.finished ||
          (this.handlers.canSend && !this.handlers.canSend())
        ) {
          this.dropped = true;
          void this.close('closed');
          return false;
        }
        return this.link.send(frame);
      } catch {
        return false;
      }
    });
    this.sending = run;
    return run;
  }

  /** Ends the channel from this side: an authenticated close, then the socket. */
  async close(reason: RelayEndReason = 'closed'): Promise<void> {
    if (this.finished) return;
    this.finish(reason);
    await this.sending.catch(() => {});
    try {
      // After a dropped frame the peer could not open the close (its
      // sequence skips one): only the socket closes then.
      if (!this.session.ended && !this.dropped)
        this.link.send(await this.session.close());
    } catch {
      // The session already ended; only the socket is left.
    }
    this.link.close(1000);
  }

  private finish(reason: RelayEndReason): void {
    if (this.finished) return;
    this.finished = reason;
    this.handlers.end(reason);
  }

  private async receive(message: ArrayBuffer | string): Promise<void> {
    if (this.finished) return;
    if (typeof message === 'string') {
      // After pairing the relay only forwards binary frames.
      this.finish('protocol');
      this.link.close(1000);
      return;
    }
    try {
      const opened = await this.session.open(new Uint8Array(message));
      if (opened.kind === 'close') {
        this.peerClosed = true;
        await this.close('peer-closed');
        return;
      }
      let text: string;
      try {
        text = decoder.decode(opened.payload);
      } catch {
        await this.close('channel-refused');
        return;
      }
      if (!this.finished) this.handlers.message(text);
    } catch (error) {
      this.finish(isAgentChannelError(error) ? 'channel-refused' : 'protocol');
      this.link.close(1000);
    }
  }

  private async transportEnded(end: RelaySocketEnd): Promise<void> {
    try {
      await this.session.transportEnded();
    } catch {
      // `truncated`: the relay's close code says why, below.
    }
    if (this.peerClosed) this.finish('peer-closed');
    else {
      // Without the peer's authenticated close, a plain close from the
      // relay is a cut stream, whatever code came with it.
      const reason = relayEndReason(end.code, end.reason);
      this.finish(reason === 'peer-closed' ? 'connection-lost' : reason);
    }
  }
}
