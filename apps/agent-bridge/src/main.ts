import { USAGE, parseBridgeArguments } from './args';
import { runLive } from './live/liveMain';

export interface BridgeIo {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
}

/**
 * In file mode the server makes no network request: plaintext stays on this machine and
 * goes only to the agent that spawned it. Replacing the web network globals
 * turns any accidental use into a loud refusal rather than a silent upload.
 */
export function installNetworkGuard(): void {
  const refuse = () => {
    throw new Error('openzcad-mcp makes no network requests.');
  };
  const scope = globalThis as Record<string, unknown>;
  scope.fetch = async () => refuse();
  for (const name of ['WebSocket', 'EventSource', 'XMLHttpRequest'])
    if (name in scope)
      scope[name] = class {
        constructor() {
          refuse();
        }
      };
}

/**
 * stdout carries the protocol and nothing else. Library code that logs
 * through `console` is routed to stderr so it can never corrupt a message.
 */
function routeConsoleToStderr(stderr: NodeJS.WritableStream): void {
  const write = (...values: unknown[]) =>
    stderr.write(
      `${values.map((value) => (typeof value === 'string' ? value : String(value))).join(' ')}\n`
    );
  console.log = write;
  console.info = write;
  console.debug = write;
  console.warn = write;
  console.error = write;
}

export async function main(
  argv: readonly string[],
  version: string,
  io: BridgeIo = process
): Promise<number> {
  let args;
  try {
    args = parseBridgeArguments(argv);
  } catch (error) {
    io.stderr.write(`openzcad-mcp: ${(error as Error).message}\n`);
    return 2;
  }
  if (args.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  if (args.version) {
    io.stdout.write(`${version}\n`);
    return 0;
  }
  if (io.stdin.isTTY) {
    io.stderr.write(
      'openzcad-mcp: this server is started by an MCP agent host over stdio, not run in a terminal. See --help.\n'
    );
    return 2;
  }
  routeConsoleToStderr(io.stderr);
  if (args.live) {
    // Live mode: a relay to the app tab. No kernel, file or grant, so it
    // also runs on Windows; its own guard allows only the relay.
    try {
      return await runLive(args, version, io);
    } catch (error) {
      io.stderr.write(`openzcad-mcp: ${(error as Error).message}\n`);
      return 1;
    }
  }
  // File mode loads the exact kernel, whose module compiles its WASM as
  // soon as it is imported: keep it out of live mode's process.
  const { runFileMode } = await import('./fileMode');
  return runFileMode(args, version, io);
}
