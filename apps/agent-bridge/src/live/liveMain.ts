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

/** How long a shutdown waits for the relay's side of the close handshake. */
const EXIT_GRACE_MS = 2_000;

/**
 * Node's WebSocket client (undici) assembles a whole message, by default up
 * to 128 MiB, before any listener sees it, so the link's own size check
 * would come too late. No relay message is larger than one channel frame:
 * a dispatcher with that payload cap makes the parser fail the connection
 * as soon as a frame header claims more. Undefined where the runtime has no
 * such option (the link's check after assembly still applies there).
 */
export function relayDispatcher(): object | undefined {
  const current = (globalThis as Record<symbol, unknown>)[UNDICI_DISPATCHER];
  const Dispatcher = (current as { constructor?: unknown } | undefined)
    ?.constructor;
  if (typeof Dispatcher !== 'function') return undefined;
  try {
    const dispatcher = new (
      Dispatcher as new (options: unknown) => {
        webSocketOptions?: { maxPayloadSize?: number };
      }
    )({ webSocket: { maxPayloadSize: AGENT_CHANNEL_MAX_FRAME_BYTES } });
    return dispatcher.webSocketOptions?.maxPayloadSize ===
      AGENT_CHANNEL_MAX_FRAME_BYTES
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
  const bridge = new LiveBridge({
    origin: args.origin,
    version,
    write: (message) => io.stdout.write(`${JSON.stringify(message)}\n`),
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
  await bridge.shutdown();
  // A relay that never completes the close handshake would hold the socket,
  // and so this process, open after the host has gone.
  setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
  return 0;
}
