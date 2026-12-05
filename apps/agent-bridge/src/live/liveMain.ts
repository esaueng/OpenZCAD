import { LineFramer, MAX_MCP_LINE_BYTES } from '@openzcad/agent-api';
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
    (new (url: string) => RelaySocketLike) | undefined;
  if (typeof NativeWebSocket !== 'function')
    throw new Error('Live mode needs Node 22 or newer (no WebSocket client).');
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
    return new NativeWebSocket(url);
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
  return 0;
}
