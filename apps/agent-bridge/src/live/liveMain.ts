import process from 'node:process';
import { LineFramer, MAX_MCP_LINE_BYTES } from '@openzcad/agent-api';
import { AGENT_CHANNEL_MAX_FRAME_BYTES } from '@openzcad/crypto/post-quantum';
import {
  RELAY_SLOT_ID,
  type RelaySocketLike
} from '../../../web/src/lib/agent/relayChannel';
import type { BridgeArguments } from '../args';
import type { BridgeIo } from '../main';
import { LiveBridge } from './liveBridge';
import { openInBrowser } from './opener';

const SHIM_PATH = new RegExp(
  `^/api/agent-relay/slots/${RELAY_SLOT_ID.source.slice(1, -1)}/shim$`
);

/** Where Node's bundled undici keeps its global dispatcher. */
const UNDICI_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

/**
 * zlib's bound on deflated length for any compression parameters
 * (`deflateBound` without the stored-block shortcut it takes only for the
 * default memLevel and window), plus room for the sync-flush marker.
 */
function deflateBound(length: number): number {
  return length + ((length + 7) >> 3) + ((length + 63) >> 6) + 1_024;
}

/**
 * The largest message the relay socket accepts, on the wire and inflated.
 * A frame is at most `AGENT_CHANNEL_MAX_FRAME_BYTES`, but with
 * permessage-deflate the cap applies to the compressed length too, and
 * deflate can make encrypted (incompressible) bytes longer: by a fraction
 * of a percent at zlib's defaults, by up to about 14% with other settings a
 * relay might choose. The cap allows the worst case (under 5 MiB, against
 * the runtime's 128 MiB default); the link refuses anything over the exact
 * frame size once assembled.
 */
export const RELAY_MAX_PAYLOAD_BYTES = deflateBound(
  AGENT_CHANNEL_MAX_FRAME_BYTES
);

/**
 * How long the process may outlive its last stdout write, for the relay's
 * side of the close handshake.
 */
const EXIT_GRACE_MS = 2_000;

/**
 * After the host closes stdin, the process exits once its queued answers
 * have made no progress toward the host for this long: a host that waits
 * for the exit before reading would otherwise wait forever, while one that
 * reads, however slowly, still gets every answer.
 */
const EXIT_STALL_MS = 10_000;
const EXIT_STALL_CHECK_MS = 500;

/**
 * Exits the process once nothing written to stdout has reached the host for
 * `EXIT_STALL_MS`, counted from when stdin closed. `flushedAt` is when the
 * last write was handed to the host. Unref'd, so it never keeps the process
 * alive by itself.
 */
function exitWhenStalled(flushedAt: () => number): void {
  const closedAt = Date.now();
  setInterval(() => {
    if (Date.now() - Math.max(closedAt, flushedAt()) >= EXIT_STALL_MS)
      process.exit(0);
  }, EXIT_STALL_CHECK_MS).unref();
}

/**
 * Node's WebSocket client (undici) assembles a whole message, by default up
 * to 128 MiB, before any listener sees it, so the link's own size check
 * would come too late. A fresh dispatcher of the global one's kind (an
 * `Agent`, or `EnvHttpProxyAgent` under `--use-env-proxy`, which keeps the
 * proxy routing) with a payload cap of about one frame makes the parser
 * fail the connection as soon as a frame header claims more. Undefined
 * where the runtime has no such option (the link's check after assembly
 * still applies there).
 */
export function relayDispatcher(): object | undefined {
  const current = (globalThis as Record<symbol, unknown>)[UNDICI_DISPATCHER];
  const Dispatcher = (current as { constructor?: unknown } | undefined)
    ?.constructor;
  if (typeof Dispatcher !== 'function') return undefined;
  try {
    const dispatcher = new (
      Dispatcher as new (options: unknown) => {
        webSocketOptions?: { maxFragments?: number; maxPayloadSize?: number };
      }
    )({ webSocket: { maxPayloadSize: RELAY_MAX_PAYLOAD_BYTES } });
    const options = dispatcher.webSocketOptions;
    if (options?.maxPayloadSize !== RELAY_MAX_PAYLOAD_BYTES) {
      // EnvHttpProxyAgent does not pass `webSocket` on to its base class.
      // The WebSocket client reads only this property, so set it here.
      Object.defineProperty(dispatcher, 'webSocketOptions', {
        value: { ...options, maxPayloadSize: RELAY_MAX_PAYLOAD_BYTES }
      });
    }
    return dispatcher.webSocketOptions?.maxPayloadSize ===
      RELAY_MAX_PAYLOAD_BYTES
      ? dispatcher
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Live mode reaches one host only: the configured deployment's relay, over
 * a WebSocket to a shim slot route. Every other web network global is
 * replaced with a refusal, and the WebSocket global itself too, so nothing
 * else in the bundle can open a connection behind the shim's back. Returns
 * the one opener that is allowed.
 */
export function installLiveNetworkGuard(
  origin: string
): (url: string) => RelaySocketLike {
  const scope = globalThis as Record<string, unknown>;
  const NativeWebSocket = scope.WebSocket as
    (new (url: string, init?: object) => RelaySocketLike) | undefined;
  if (typeof NativeWebSocket !== 'function')
    throw new Error('Live mode needs Node 22 or newer (no WebSocket client).');
  // Read after `WebSocket`: touching it loads undici and its dispatcher.
  const dispatcher = relayDispatcher();
  const relay = new URL(origin);
  const wsOrigin = `${relay.protocol === 'https:' ? 'wss:' : 'ws:'}//${relay.host}`;
  const refuse = () => {
    throw new Error('openzcad-mcp --live connects only to the OpenZCAD relay.');
  };
  scope.fetch = async () => refuse();
  for (const name of ['WebSocket', 'EventSource', 'XMLHttpRequest'])
    if (name in scope)
      scope[name] = class {
        constructor() {
          refuse();
        }
      };
  return (url) => {
    const target = new URL(url);
    if (
      `${target.protocol}//${target.host}` !== wsOrigin ||
      !SHIM_PATH.test(target.pathname) ||
      target.search ||
      target.hash
    )
      refuse();
    return dispatcher
      ? new NativeWebSocket(url, { dispatcher })
      : new NativeWebSocket(url);
  };
}

/**
 * Runs `openzcad-mcp --live` until the agent host closes stdin. Loads no
 * kernel and opens no file: the tools run in the app tab.
 */
export async function runLive(
  args: BridgeArguments,
  version: string,
  io: BridgeIo
): Promise<number> {
  const openSocket = installLiveNetworkGuard(args.origin);
  let flushedAt = 0;
  const bridge = new LiveBridge({
    origin: args.origin,
    version,
    write: (message) =>
      io.stdout.write(`${JSON.stringify(message)}\n`, () => {
        flushedAt = Date.now();
      }),
    log: (text) => io.stderr.write(`openzcad-mcp: ${text}\n`),
    openUrl: (url) => openInBrowser(url),
    openSocket
  });
  io.stderr.write(
    `openzcad-mcp: live mode for ${args.origin}. Call connect_workspace to pair with the open project.\n`
  );
  const framer = new LineFramer(
    MAX_MCP_LINE_BYTES,
    (line) => bridge.handleLine(line),
    () => bridge.oversized(MAX_MCP_LINE_BYTES)
  );
  for await (const chunk of io.stdin as AsyncIterable<Uint8Array | string>)
    framer.push(chunk);
  framer.push('\n');
  exitWhenStalled(() => flushedAt);
  await bridge.shutdown();
  // Every answer already written reaches the host first, however slowly it
  // reads. After that, a relay that never completes the close handshake
  // must not hold the socket, and so this process, open.
  await new Promise<void>((resolve) => io.stdout.write('', () => resolve()));
  setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
  return 0;
}
