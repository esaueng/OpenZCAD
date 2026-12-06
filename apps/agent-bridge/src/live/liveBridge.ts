import {
  AGENT_API_LIVE_INSTRUCTIONS,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  MCP_PROTOCOL_VERSIONS
} from '@openzcad/agent-api';
import {
  deriveAgentChannelFallbackPairing,
  formatAgentChannelFragment,
  generateAgentChannelPairing,
  isAgentChannelError,
  startAgentChannelShim,
  type AgentChannelPairing
} from '@openzcad/crypto/post-quantum';
import {
  EncryptedChannel,
  RelayLink,
  describeRelayEnd,
  encodeSlotId,
  relayEndReason,
  relaySlotUrl,
  type RelayEndReason,
  type RelaySocketLike
} from '../../../web/src/lib/agent/relayChannel';

type JsonRpcId = string | number;
type Message = Record<string, unknown>;

export interface LiveBridgeOptions {
  /** The deployment origin (already validated). */
  origin: string;
  /** The app version, reported as `serverInfo.version`. */
  version: string;
  /** Writes one protocol message to the agent host (stdout). */
  write(message: Message): void;
  /** Diagnostics for the user (stderr); never the protocol stream. */
  log(text: string): void;
  /** Opens the connect link in the user's browser; false if it could not. */
  openUrl(url: string): Promise<boolean>;
  /** Opens a WebSocket to the relay. */
  openSocket(url: string): RelaySocketLike;
  /** Test hook: the pairing to use instead of a fresh random one. */
  pairing?: () => AgentChannelPairing;
  /** How long to wait for the relay socket to open. */
  openTimeoutMs?: number;
  /** How long to wait for the tab's handshake reply. */
  handshakeTimeoutMs?: number;
}

export const CONNECT_TOOL_NAME = 'connect_workspace';

/** The one tool listed before pairing, and kept after it to re-pair. */
export const CONNECT_TOOL = Object.freeze({
  name: CONNECT_TOOL_NAME,
  title: 'Connect to OpenZCAD',
  description:
    "Connects to the project open in the user's OpenZCAD app. It opens the app in the user's browser, where they approve the connection and choose what you may do (read, preflight or edit). Once they approve, the OpenZCAD tools appear in the tool list. Call it again to start a new connection after a session ends.",
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false
  },
  annotations: {
    title: 'Connect to OpenZCAD',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true
  }
});

export const LIVE_SHIM_INSTRUCTIONS = `This server connects you to the project open in the user's OpenZCAD app. Until it is connected, its only tool is connect_workspace: call it, then tell the user to approve the connection in OpenZCAD. When they approve, the tool list changes to the OpenZCAD tools the user allowed. If a call says the session ended, call connect_workspace again.

${AGENT_API_LIVE_INSTRUCTIONS}`;

const INTERNAL_ID = 'openzcad-mcp/';

type Phase = 'waiting' | 'confirming' | 'initializing' | 'ready' | 'ended';

interface Forwarded {
  id: JsonRpcId;
  kind: 'list' | 'call' | 'other';
}

/** One pairing attempt and, once paired, its session. */
/** A connect_workspace call that has not been answered yet. */
interface PendingConnect {
  readonly id: JsonRpcId;
  readonly link: RelayLink;
  answered: boolean;
}

interface Attempt {
  readonly generation: number;
  readonly link: RelayLink;
  readonly mode: 'link' | 'code';
  phase: Phase;
  channel: EncryptedChannel | null;
  readonly forwarded: Map<string, Forwarded>;
  /** Settles the shim's own request to the tab or host, if one waits. */
  readonly waiting: Map<string, (message: Message | null) => void>;
}

/** Read through a call: the phase changes while the pairing awaits. */
function isEnded(attempt: Attempt): boolean {
  return attempt.phase === 'ended';
}

function idKey(id: JsonRpcId): string {
  return JSON.stringify(id);
}

function isId(value: unknown): value is JsonRpcId {
  return (
    (typeof value === 'string' && value.length <= 200) ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  );
}

function isObject(value: unknown): value is Message {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toolResult(value: Record<string, unknown>, isError: boolean) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    isError
  };
}

function toolError(code: string, message: string) {
  return toolResult({ error: { code, message } }, true);
}

function timeout(ms: number): Promise<'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms);
    timer.unref?.();
  });
}

/**
 * `openzcad-mcp --live` (L21 slice B4): MCP over stdio towards the agent
 * host, encrypted frames through the relay towards the app tab. It holds no
 * project, file, account credential or kernel. Before pairing it answers
 * the agent itself with only `connect_workspace`; after the handshake it
 * forwards every message both ways, adding `connect_workspace` to the
 * tab's tool list so the agent can re-pair. On the fallback connect-code
 * path it holds all tool traffic until the user confirms the comparison
 * code in the agent host's own prompt (MCP elicitation), which the model
 * cannot answer for them.
 */
export class LiveBridge {
  private attempt: Attempt | null = null;
  private generation = 0;
  /** Set once the host closed stdin: no new or pending pairing goes on. */
  private stopped = false;
  /**
   * connect_workspace calls still opening their slot or the browser, by
   * their slot's link. Each is answered exactly once (`answerConnect`).
   */
  private readonly connecting = new Map<RelayLink, PendingConnect>();
  private lastEnd: RelayEndReason | null = null;
  private initializeParams: Message | null = null;
  private readonly hostWaiting = new Map<
    string,
    (message: Message | null) => void
  >();

  constructor(private readonly options: LiveBridgeOptions) {}

  /**
   * A diagnostic line on stderr. Logging is never allowed to break the
   * session: a callback that throws loses the line, nothing else.
   */
  private log(text: string): void {
    try {
      this.options.log(text);
    } catch {
      // Diagnostics only.
    }
  }

  /** One line from the agent host. */
  handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.fail(null, JSON_RPC_PARSE_ERROR, 'Parse error.');
      return;
    }
    this.handle(message);
  }

  /** An oversized line was discarded. */
  oversized(maxBytes: number): void {
    this.fail(
      null,
      JSON_RPC_INVALID_REQUEST,
      `Request larger than ${maxBytes} bytes was discarded.`
    );
  }

  /** The agent host closed stdin: end the session cleanly. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    // A connect_workspace call still opening its slot or the browser sees a
    // newer generation and gives up; its slot closes now, not when the
    // opener returns.
    this.generation += 1;
    // Their answers go out now, before the process's output is flushed for
    // exit, not when their opener returns.
    for (const [link, pending] of this.connecting) {
      link.close(1000);
      this.answerConnect(pending, this.superseded());
    }
    this.connecting.clear();
    const attempt = this.attempt;
    if (!attempt) return;
    if (attempt.channel) await attempt.channel.close('closed');
    else attempt.link.close(1000);
    this.end(attempt, 'closed');
  }

  private handle(message: unknown): void {
    if (!isObject(message) || message.jsonrpc !== '2.0') {
      this.fail(
        null,
        JSON_RPC_INVALID_REQUEST,
        'Expected one JSON-RPC 2.0 message object (batches are not supported).'
      );
      return;
    }
    const hasId = Object.hasOwn(message, 'id');
    const method = message.method;
    if (typeof method !== 'string') {
      // A response from the host: to the shim's own request, or dropped
      // (the tab never asks the host anything).
      if (hasId && isId(message.id)) {
        const key = idKey(message.id);
        const waiter = this.hostWaiting.get(key);
        if (waiter) {
          this.hostWaiting.delete(key);
          waiter(message);
        }
      }
      return;
    }
    if (!hasId) {
      // Notifications (initialized, cancelled) matter only to the tab.
      if (this.attempt?.phase === 'ready')
        void this.attempt.channel!.send(JSON.stringify(message));
      return;
    }
    if (!isId(message.id)) {
      this.fail(null, JSON_RPC_INVALID_REQUEST, 'Invalid JSON-RPC 2.0 id.');
      return;
    }
    const id = message.id;
    const params = isObject(message.params) ? message.params : {};
    if (method === 'initialize') {
      this.initialize(id, params);
      return;
    }
    if (method === 'ping') {
      this.options.write({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/call' && params.name === CONNECT_TOOL_NAME) {
      void this.connect(id);
      return;
    }
    const attempt = this.attempt;
    if (attempt?.phase === 'ready') {
      this.forward(attempt, id, method, message);
      return;
    }
    if (method === 'tools/list') {
      this.options.write({
        jsonrpc: '2.0',
        id,
        result: { tools: [CONNECT_TOOL] }
      });
      return;
    }
    if (method === 'tools/call') {
      this.answerTool(id, toolError('not_connected', this.notConnected()));
      return;
    }
    this.fail(
      id,
      JSON_RPC_METHOD_NOT_FOUND,
      `Method not found: ${method.slice(0, 100)}`
    );
  }

  private initialize(id: JsonRpcId, params: Message): void {
    this.initializeParams = structuredClone(params);
    const requested = params.protocolVersion;
    const protocolVersion =
      typeof requested === 'string' &&
      (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : MCP_PROTOCOL_VERSIONS[0];
    this.options.write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'openzcad', version: this.options.version },
        instructions: LIVE_SHIM_INSTRUCTIONS
      }
    });
  }

  private hostElicits(): boolean {
    const capabilities = this.initializeParams?.capabilities;
    return isObject(capabilities) && isObject(capabilities.elicitation);
  }

  private notConnected(): string {
    const attempt = this.attempt;
    if (attempt && attempt.phase !== 'ended')
      return attempt.phase === 'confirming'
        ? 'Waiting for the user to confirm the check code in this agent host and in OpenZCAD.'
        : 'Waiting for the user to approve the connection in OpenZCAD. The OpenZCAD tools appear once they do.';
    if (this.lastEnd && this.lastEnd !== 'closed')
      return `${describeRelayEnd(this.lastEnd)} Call connect_workspace to connect again.`;
    return 'Not connected to OpenZCAD. Call connect_workspace first.';
  }

  private answerTool(id: JsonRpcId, result: unknown): void {
    this.options.write({ jsonrpc: '2.0', id, result });
  }

  private fail(id: JsonRpcId | null, code: number, message: string): void {
    this.options.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  // --- Pairing ------------------------------------------------------------

  private superseded(): ReturnType<typeof toolError> {
    return this.stopped
      ? toolError('closed', 'The server is shutting down.')
      : toolError(
          'closed',
          'A newer connect_workspace call replaced this one.'
        );
  }

  private async connect(id: JsonRpcId): Promise<void> {
    if (this.stopped) {
      this.answerTool(id, this.superseded());
      return;
    }
    const previous = this.attempt;
    if (previous) {
      this.attempt = null;
      this.end(previous, 'closed');
      if (previous.channel) void previous.channel.close('closed');
      else previous.link.close(1000);
    }
    const generation = ++this.generation;
    const { origin } = this.options;
    const pairing = (this.options.pairing ?? generateAgentChannelPairing)();
    const slotId = encodeSlotId(pairing.slotId);
    let link: RelayLink;
    try {
      link = new RelayLink(
        this.options.openSocket(relaySlotUrl(origin, slotId, 'shim'))
      );
    } catch {
      pairing.secret.fill(0);
      this.answerTool(
        id,
        toolError('relay_unreachable', 'Could not open the relay connection.')
      );
      return;
    }
    const pending: PendingConnect = { id, link, answered: false };
    this.connecting.set(link, pending);
    try {
      await this.prepare(pending, generation, pairing, link);
    } catch {
      // A step failed unexpectedly (key derivation, say): the call still
      // gets an answer, and nothing rejects behind the host's back.
      // The slot closes and the call is answered first; ending an attempt
      // already installed comes last, and nothing it throws escapes.
      pairing.secret.fill(0);
      link.close(1000);
      this.answerConnect(
        pending,
        toolError(
          'connect_failed',
          'Could not prepare the connection. Call connect_workspace again.'
        )
      );
      const attempt = this.attempt;
      if (attempt?.link === link) {
        try {
          this.end(attempt, 'protocol');
        } catch {
          // The call is answered; the attempt is ended as far as it got.
        }
      }
    } finally {
      this.connecting.delete(link);
    }
  }

  /** Answers a connect_workspace call, once. */
  private answerConnect(
    pending: PendingConnect,
    result: ReturnType<typeof toolError>
  ): void {
    if (pending.answered) return;
    pending.answered = true;
    this.connecting.delete(pending.link);
    this.answerTool(pending.id, result);
  }

  /** The rest of `connect`, from an opening slot to a waiting attempt. */
  private async prepare(
    pending: PendingConnect,
    generation: number,
    initialPairing: AgentChannelPairing,
    link: RelayLink
  ): Promise<void> {
    let pairing = initialPairing;
    const { origin } = this.options;
    const slotId = encodeSlotId(pairing.slotId);
    const opened = await Promise.race([
      link.opened.then(
        () => 'open' as const,
        () => 'failed' as const
      ),
      timeout(this.options.openTimeoutMs ?? 15_000)
    ]);
    if (opened !== 'open' || generation !== this.generation) {
      link.close(1000);
      pairing.secret.fill(0);
      this.answerConnect(
        pending,
        generation !== this.generation
          ? this.superseded()
          : toolError(
              'relay_unreachable',
              `Could not reach the OpenZCAD relay at ${origin}. Check the network connection, and that this deployment offers the live agent bridge, then call connect_workspace again.`
            )
      );
      return;
    }

    const url = `${origin}/agent-connect#${formatAgentChannelFragment(pairing)}`;
    let launched: boolean;
    try {
      launched = await this.options.openUrl(url);
    } catch {
      launched = false;
    }
    if (generation !== this.generation) {
      link.close(1000);
      pairing.secret.fill(0);
      this.answerConnect(pending, this.superseded());
      return;
    }
    let mode: Attempt['mode'] = 'link';
    if (!launched) {
      pairing.secret.fill(0);
      if (!this.hostElicits()) {
        link.close(1000);
        this.answerConnect(
          pending,
          toolError(
            'browser_unavailable',
            'Could not open a browser on this machine, and this agent host cannot show the confirmation prompt (MCP elicitation) that connecting with a code needs. Run the agent on a computer where it can open a browser, or use an agent host that supports elicitation.'
          )
        );
        return;
      }
      pairing = await deriveAgentChannelFallbackPairing(pairing.slotId);
      mode = 'code';
      if (generation !== this.generation) {
        link.close(1000);
        this.answerConnect(pending, this.superseded());
        return;
      }
    }

    const attempt: Attempt = {
      generation,
      link,
      mode,
      phase: 'waiting',
      channel: null,
      forwarded: new Map(),
      waiting: new Map()
    };
    this.attempt = attempt;
    void link.ended.then((end) => {
      // Before the channel exists, the link's end is the attempt's end.
      if (!attempt.channel)
        this.end(attempt, relayEndReason(end.code, end.reason));
    });
    void this.pair(attempt, pairing);

    if (mode === 'link') {
      this.log(
        'Opened OpenZCAD in the browser. Waiting for the user to approve the connection there.'
      );
      this.answerConnect(
        pending,
        toolResult(
          {
            status: 'waiting_for_approval',
            message:
              'OpenZCAD opened in the user’s browser. Ask the user to approve the connection there and choose what you may do. The OpenZCAD tools appear in the tool list once they approve. The request expires in 5 minutes.'
          },
          false
        )
      );
      return;
    }
    this.log(
      `Could not open a browser. Connect code: ${slotId}. Enter it in OpenZCAD under Agent › Connect with a code.`
    );
    this.answerConnect(
      pending,
      toolResult(
        {
          status: 'waiting_for_code',
          connectCode: slotId,
          message: `Could not open a browser on this machine. Ask the user to open ${origin} in their browser, choose Agent › Connect with a code, and enter this connect code: ${slotId}. OpenZCAD then shows a 40-digit check code, and this agent host asks the user to confirm the check code it received. The user must confirm on both sides only if the two codes are exactly the same. The code expires in 5 minutes.`
        },
        false
      )
    );
  }

  private async pair(
    attempt: Attempt,
    pairing: AgentChannelPairing
  ): Promise<void> {
    const { link } = attempt;
    try {
      // The relay says `paired` (its only text message) once a tab claimed.
      const paired = await link.next();
      if (paired === null) return; // `link.ended` reports why.
      if (!this.isPaired(paired)) {
        link.close(1000);
        this.end(attempt, 'protocol');
        return;
      }
      const { hello, handshake } = await startAgentChannelShim(pairing);
      pairing.secret.fill(0);
      link.send(hello);
      const reply = await link.next(this.options.handshakeTimeoutMs ?? 60_000);
      if (reply === null && link.isEnded) return; // `link.ended` reports why.
      if (!(reply instanceof ArrayBuffer)) {
        link.close(1000);
        this.end(attempt, reply === null ? 'timeout' : 'protocol');
        return;
      }
      let established;
      try {
        established = await handshake.finish(new Uint8Array(reply));
      } catch (error) {
        link.close(1000);
        this.end(
          attempt,
          isAgentChannelError(error, 'pairing-failed')
            ? 'pairing-failed'
            : 'protocol'
        );
        return;
      }
      if (isEnded(attempt)) return;
      link.send(established.finish);
      const { session } = established;
      attempt.channel = new EncryptedChannel(session, link, {
        message: (text) => this.fromTab(attempt, text),
        end: (reason) => this.end(attempt, reason)
      });
      if (attempt.mode === 'code') {
        attempt.phase = 'confirming';
        const confirmed = await this.confirmCode(
          attempt,
          session.comparisonCode
        );
        if (isEnded(attempt)) return;
        if (!confirmed) {
          await attempt.channel.close('declined');
          return;
        }
      }
      attempt.phase = 'initializing';
      const answer = await this.requestTab(attempt, 'initialize', {
        protocolVersion: MCP_PROTOCOL_VERSIONS[0],
        capabilities: {},
        clientInfo: { name: 'unknown', version: '0' },
        ...this.initializeParams
      });
      if (isEnded(attempt)) return;
      if (!answer || !isObject(answer.result)) {
        await attempt.channel.close('protocol');
        return;
      }
      await attempt.channel.send(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
      );
      if (isEnded(attempt)) return;
      attempt.phase = 'ready';
      this.log('Connected to the OpenZCAD tab.');
      this.options.write({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed'
      });
    } catch (error) {
      link.close(1000);
      this.end(
        attempt,
        isAgentChannelError(error, 'pairing-failed')
          ? 'pairing-failed'
          : 'protocol'
      );
    } finally {
      pairing.secret.fill(0);
    }
  }

  private isPaired(message: ArrayBuffer | string): boolean {
    if (typeof message !== 'string') return false;
    try {
      const value: unknown = JSON.parse(message);
      return isObject(value) && value.type === 'paired';
    } catch {
      return false;
    }
  }

  /**
   * Asks the user, through the host's own prompt, whether OpenZCAD shows
   * the same code. The model neither sees nor answers an elicitation.
   */
  private async confirmCode(attempt: Attempt, code: string): Promise<boolean> {
    this.log(
      `Check code for this connection: ${code}. Confirm in OpenZCAD and here only if both show exactly this code.`
    );
    const key = `${INTERNAL_ID}confirm/${attempt.generation}`;
    const answer = new Promise<Message | null>((resolve) => {
      this.hostWaiting.set(idKey(key), resolve);
      attempt.waiting.set(`host:${key}`, resolve);
    });
    this.options.write({
      jsonrpc: '2.0',
      id: key,
      method: 'elicitation/create',
      params: {
        message: `OpenZCAD connection check. OpenZCAD shows a check code for this connection. Confirm only if it is exactly:\n\n${code}\n\nIf it differs, decline: someone may be intercepting the connection.`,
        requestedSchema: {
          type: 'object',
          properties: {
            confirm: {
              type: 'boolean',
              title: 'OpenZCAD shows exactly this code',
              description:
                'Check every digit against the code shown in OpenZCAD.'
            }
          },
          required: ['confirm']
        }
      }
    });
    const response = await answer;
    this.hostWaiting.delete(idKey(key));
    attempt.waiting.delete(`host:${key}`);
    const result =
      response && isObject(response.result) ? response.result : null;
    return (
      result?.action === 'accept' &&
      isObject(result.content) &&
      result.content.confirm === true
    );
  }

  /** A request from the shim itself to the tab; null if the session ends. */
  private async requestTab(
    attempt: Attempt,
    method: string,
    params: Message
  ): Promise<Message | null> {
    const id = `${INTERNAL_ID}${method}/${attempt.generation}`;
    const answer = new Promise<Message | null>((resolve) =>
      attempt.waiting.set(idKey(id), resolve)
    );
    if (
      !(await attempt.channel!.send(
        JSON.stringify({ jsonrpc: '2.0', id, method, params })
      ))
    ) {
      attempt.waiting.delete(idKey(id));
      return null;
    }
    return answer;
  }

  // --- The session ----------------------------------------------------------

  private forward(
    attempt: Attempt,
    id: JsonRpcId,
    method: string,
    message: Message
  ): void {
    const key = idKey(id);
    attempt.forwarded.set(key, {
      id,
      kind:
        method === 'tools/list'
          ? 'list'
          : method === 'tools/call'
            ? 'call'
            : 'other'
    });
    void attempt.channel!.send(JSON.stringify(message)).then((sent) => {
      if (sent || !attempt.forwarded.delete(key)) return;
      // Ended in the meantime (`end` answers what it finds), or too large.
      if (method === 'tools/call')
        this.answerTool(
          id,
          toolError(
            'too_large',
            'The request is too large for the live channel.'
          )
        );
      else
        this.fail(
          id,
          JSON_RPC_INTERNAL_ERROR,
          'The live channel refused the request.'
        );
    });
  }

  private fromTab(attempt: Attempt, text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.log('The tab sent a message that is not JSON; dropped it.');
      return;
    }
    if (!isObject(message)) return;
    if (typeof message.method !== 'string') {
      if (!isId(message.id)) return;
      const key = idKey(message.id);
      const waiter = attempt.waiting.get(key);
      if (waiter) {
        attempt.waiting.delete(key);
        waiter(message);
        return;
      }
      const forwarded = attempt.forwarded.get(key);
      if (!forwarded) return;
      attempt.forwarded.delete(key);
      if (
        forwarded.kind === 'list' &&
        isObject(message.result) &&
        Array.isArray(message.result.tools) &&
        !message.result.tools.some(
          (tool) => isObject(tool) && tool.name === CONNECT_TOOL_NAME
        )
      )
        message.result.tools.push(CONNECT_TOOL);
      this.options.write(message);
      return;
    }
    // A request from the tab would put words in the host's own interface
    // (an `elicitation/create` under this server's name, say). The tab's
    // tool session never asks the host anything: only notifications pass.
    if (Object.hasOwn(message, 'id')) {
      this.log('The tab sent a request to the agent host; dropped it.');
      return;
    }
    if (attempt.phase === 'ready') this.options.write(message);
  }

  /** Ends `attempt` once: answers what waits on it, tells the agent. */
  private end(attempt: Attempt, reason: RelayEndReason): void {
    if (attempt.phase === 'ended') return;
    const wasReady = attempt.phase === 'ready';
    attempt.phase = 'ended';
    if (this.attempt === attempt) this.lastEnd = reason;
    for (const resolve of attempt.waiting.values()) resolve(null);
    attempt.waiting.clear();
    const message = `${describeRelayEnd(reason)} Call connect_workspace to connect again.`;
    for (const { id, kind } of attempt.forwarded.values()) {
      if (kind === 'call')
        this.answerTool(id, toolError('disconnected', message));
      else if (kind === 'list')
        this.options.write({
          jsonrpc: '2.0',
          id,
          result: { tools: [CONNECT_TOOL] }
        });
      else this.fail(id, JSON_RPC_INTERNAL_ERROR, message);
    }
    attempt.forwarded.clear();
    if (this.attempt === attempt)
      this.log(`Live session ended: ${describeRelayEnd(reason)}`);
    if (wasReady)
      this.options.write({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed'
      });
  }
}
