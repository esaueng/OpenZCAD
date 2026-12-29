/**
 * `openzcad-mcp --live` (L21 B4) in process: argument parsing, the OS
 * opener (never a shell), the live network guard, the relay's close codes,
 * and the bridge itself paired with the tab's pipe over an in-memory relay
 * that behaves as `agentRelay.ts` does at its two sockets.
 */
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { constants, deflateRawSync } from 'node:zlib';
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFailed,
  onTestFinished,
  vi
} from 'vitest';
import {
  AGENT_API_LIVE_INSTRUCTIONS,
  McpSession,
  createAgentApi,
  createAgentPipe
} from '@openzcad/agent-api';
import {
  AGENT_CHANNEL_MAX_FRAME_BYTES,
  parseAgentChannelFragment,
  type AgentChannelSession
} from '@openzcad/crypto/post-quantum';
import {
  DEFAULT_LIVE_ORIGIN,
  MCPB_ARGUMENT,
  parseBridgeArguments,
  parseLiveOrigin
} from '../apps/agent-bridge/src/args';
import {
  CONNECT_TOOL_NAME,
  LiveBridge
} from '../apps/agent-bridge/src/live/liveBridge';
import {
  RELAY_MAX_PAYLOAD_BYTES,
  installLiveNetworkGuard,
  relayDispatcher
} from '../apps/agent-bridge/src/live/liveMain';
import {
  openInBrowser,
  openerCommand
} from '../apps/agent-bridge/src/live/opener';
import {
  connectRelayAgentPipe,
  parseAgentConnectCode,
  type RelayAgentPipe
} from '../apps/web/src/lib/agent/relayAgentPipe';
import {
  EncryptedChannel,
  RELAY_CLOSE,
  RELAY_MAX_QUEUED_MESSAGES,
  RelayLink,
  describeRelayEnd,
  encodeSlotId,
  decodeSlotId,
  relayEndReason,
  relaySlotUrl,
  type RelaySocketLike
} from '../apps/web/src/lib/agent/relayChannel';
import { AGENT_RELAY_CLOSE } from '../apps/web/worker/agentRelay';
import { stubWorkspace } from './support/agent-live-peer';

const LINK = `https://zcad.app/agent-connect#${'A'.repeat(22)}.${'B'.repeat(43)}`;

describe('live mode arguments', () => {
  it('parses --live with the default or a given origin', () => {
    expect(parseBridgeArguments(['--live'])).toMatchObject({
      live: true,
      origin: DEFAULT_LIVE_ORIGIN,
      projects: []
    });
    expect(
      parseBridgeArguments(['--live', '--origin', 'https://cad.example.com/'])
        .origin
    ).toBe('https://cad.example.com');
    expect(
      parseBridgeArguments(['--live', '--origin', 'http://localhost:8787'])
        .origin
    ).toBe('http://localhost:8787');
    expect(parseLiveOrigin('http://127.0.0.1:9')).toBe('http://127.0.0.1:9');
    expect(parseLiveOrigin('http://[::1]:9')).toBe('http://[::1]:9');
  });

  it('refuses origins that are not https (except loopback) or not bare', () => {
    for (const origin of [
      'http://zcad.app',
      'http://192.168.1.2',
      'ftp://zcad.app',
      'https://zcad.app/app',
      'https://zcad.app/?x=1',
      'https://zcad.app/#frag',
      'https://user:pw@zcad.app',
      'zcad.app'
    ])
      expect(() => parseLiveOrigin(origin), origin).toThrow(/--origin/);
  });

  it('keeps file-mode flags out of live mode and --origin out of file mode', () => {
    expect(() => parseBridgeArguments(['--live', '--project', 'a'])).toThrow(
      /drop --project/
    );
    expect(() => parseBridgeArguments(['--live', '--scope', 'edit'])).toThrow(
      /drop --scope/
    );
    expect(() =>
      parseBridgeArguments(['--live', '--reads-per-minute', '5'])
    ).toThrow(/rate limits/);
    expect(() =>
      parseBridgeArguments(['--project', 'a', '--origin', 'https://zcad.app'])
    ).toThrow(/--origin needs --live/);
    expect(() =>
      parseBridgeArguments([
        '--live',
        '--origin',
        'https://a.app',
        '--origin',
        'https://b.app'
      ])
    ).toThrow(/once/);
    expect(() => parseBridgeArguments([])).toThrow(/or use --live/);
  });

  it('reads the MCP Bundle command line, whatever fields the user left empty', () => {
    const args = (
      live: string,
      project: string,
      scope = 'preflight',
      origin = DEFAULT_LIVE_ORIGIN
    ) => [
      MCPB_ARGUMENT,
      '--live',
      live,
      '--origin',
      origin,
      '--project',
      project,
      '--scope',
      scope
    ];
    expect(
      parseBridgeArguments(args('true', '${user_config.project}'))
    ).toMatchObject({ live: true, projects: [], origin: DEFAULT_LIVE_ORIGIN });
    expect(
      parseBridgeArguments(
        args('true', '/p/a.openzcad', 'edit', 'https://zcad.app')
      )
    ).toMatchObject({ live: true, projects: [], origin: 'https://zcad.app' });
    expect(
      parseBridgeArguments(args('false', '/p/a.openzcad', 'edit'))
    ).toMatchObject({
      live: false,
      projects: ['/p/a.openzcad'],
      scope: 'edit'
    });
    expect(() =>
      parseBridgeArguments(args('false', '${user_config.project}'))
    ).toThrow(/Grant at least one project/);
    expect(() => parseBridgeArguments(args('yes', ''))).toThrow(
      /true or false/
    );
    expect(() =>
      parseBridgeArguments(args('true', '', 'preflight', 'http://zcad.app'))
    ).toThrow(/https/);
    // Outside the bundle an empty value is still a value.
    expect(() =>
      parseBridgeArguments([
        '--project',
        '${user_config.project}',
        '--scope',
        ''
      ])
    ).toThrow(/--scope must be/);
  });
});

describe('live mode opener', () => {
  it('names the OS opener with the link as its own argument', () => {
    expect(openerCommand(LINK, 'darwin', {})).toEqual({
      command: 'open',
      args: [LINK]
    });
    expect(openerCommand(LINK, 'win32', {})).toEqual({
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', LINK]
    });
    expect(openerCommand(LINK, 'linux', { DISPLAY: ':0' })).toEqual({
      command: 'xdg-open',
      args: [LINK]
    });
    expect(
      openerCommand(LINK, 'linux', { WAYLAND_DISPLAY: 'w' })?.command
    ).toBe('xdg-open');
    // A headless machine takes the connect-code path instead.
    expect(openerCommand(LINK, 'linux', {})).toBeNull();
  });

  function fakeSpawn(outcome: (child: EventEmitter) => void) {
    const calls: { command: string; args: string[]; options: unknown }[] = [];
    const spawn = ((command: string, args: string[], options: unknown) => {
      calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      setTimeout(() => outcome(child), 0);
      return child;
    }) as never;
    return { spawn, calls };
  }

  it('spawns without a shell and reports how the opener exited', async () => {
    const ok = fakeSpawn((child) => child.emit('exit', 0));
    expect(
      await openInBrowser(LINK, { platform: 'darwin', spawn: ok.spawn })
    ).toBe(true);
    expect(ok.calls).toEqual([
      {
        command: 'open',
        args: [LINK],
        options: { shell: false, stdio: 'ignore', windowsHide: true }
      }
    ]);
    const failed = fakeSpawn((child) => child.emit('exit', 3));
    expect(
      await openInBrowser(LINK, {
        platform: 'linux',
        env: { DISPLAY: ':0' },
        spawn: failed.spawn
      })
    ).toBe(false);
    const missing = fakeSpawn((child) =>
      child.emit(
        'error',
        Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      )
    );
    expect(
      await openInBrowser(LINK, { platform: 'win32', spawn: missing.spawn })
    ).toBe(false);
    const lingering = fakeSpawn(() => {});
    expect(
      await openInBrowser(LINK, {
        platform: 'darwin',
        spawn: lingering.spawn,
        settleMs: 10
      })
    ).toBe(true);
    const headless = fakeSpawn(() => {});
    expect(
      await openInBrowser(LINK, {
        platform: 'linux',
        env: {},
        spawn: headless.spawn
      })
    ).toBe(false);
    expect(headless.calls).toEqual([]);
  });

  it('opens nothing but a connect link', async () => {
    const never = fakeSpawn(() => {});
    for (const url of [
      'https://zcad.app/agent-connect',
      `${LINK}&x`,
      `${LINK} --flag`,
      `file:///etc/passwd#${'A'.repeat(22)}.${'B'.repeat(43)}`,
      `https://zcad.app/x"&calc#${'A'.repeat(22)}.${'B'.repeat(43)}`
    ])
      await expect(
        openInBrowser(url, { platform: 'darwin', spawn: never.spawn }),
        url
      ).rejects.toThrow(/unexpected URL/);
    expect(never.calls).toEqual([]);
  });
});

describe('relay close codes and slot ids', () => {
  it('matches the relay and names every end', () => {
    expect(RELAY_CLOSE).toEqual(AGENT_RELAY_CLOSE);
    expect(relayEndReason(1000, 'peer-closed')).toBe('peer-closed');
    expect(relayEndReason(4400, 'text-message')).toBe('protocol');
    expect(relayEndReason(4401, 'session-ended')).toBe('signed-out');
    expect(relayEndReason(4408, 'slot-expired')).toBe('expired');
    expect(relayEndReason(4408, 'idle')).toBe('idle');
    expect(relayEndReason(4413, 'frame-too-large')).toBe('frame-too-large');
    expect(relayEndReason(4429, 'budget-exhausted')).toBe('budget-exhausted');
    expect(relayEndReason(4503, 'overloaded')).toBe('overloaded');
    expect(relayEndReason(1006, '')).toBe('connection-lost');
    expect(describeRelayEnd('budget-exhausted')).toMatch(/allowance/);
    expect(describeRelayEnd('signed-out')).toMatch(/signed in/);
  });

  it('round-trips canonical slot ids only', () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, index) => index * 17);
    const text = encodeSlotId(bytes);
    expect(text).toHaveLength(22);
    expect(decodeSlotId(text)).toEqual(bytes);
    expect(decodeSlotId(`${text.slice(0, 21)}B`)).toBeNull();
    expect(decodeSlotId(`${text}A`)).toBeNull();
    expect(parseAgentConnectCode(`  ${text}\n`)).toBe(text);
    expect(parseAgentConnectCode('not a code')).toBeNull();
    expect(relaySlotUrl('https://zcad.app', text, 'shim')).toBe(
      `wss://zcad.app/api/agent-relay/slots/${text}/shim`
    );
    expect(relaySlotUrl('http://127.0.0.1:9', text, 'tab')).toBe(
      `ws://127.0.0.1:9/api/agent-relay/slots/${text}/tab?consentProtocol=2`
    );
  });
});

// Real sockets and the channel's crypto: sized for a loaded CI shard.
describe('live network guard', { timeout: 60_000 }, () => {
  const scope = globalThis as Record<string, unknown>;
  const saved = {
    fetch: scope.fetch,
    WebSocket: scope.WebSocket,
    EventSource: scope.EventSource,
    XMLHttpRequest: scope.XMLHttpRequest
  };
  afterEach(() => Object.assign(scope, saved));

  it('lets only shim slots on the relay origin through', async () => {
    const opened: string[] = [];
    scope.WebSocket = class {
      constructor(url: string) {
        opened.push(url);
      }
    };
    const open = installLiveNetworkGuard('https://zcad.app');
    const slot = 'A'.repeat(22);
    open(`wss://zcad.app/api/agent-relay/slots/${slot}/shim`);
    expect(opened).toEqual([
      `wss://zcad.app/api/agent-relay/slots/${slot}/shim`
    ]);
    for (const url of [
      `ws://zcad.app/api/agent-relay/slots/${slot}/shim`,
      `wss://evil.example/api/agent-relay/slots/${slot}/shim`,
      `wss://zcad.app/api/agent-relay/slots/${slot}/tab`,
      `wss://zcad.app/api/agent-relay/slots/${slot}/shim?x=1`,
      'wss://zcad.app/api/other'
    ])
      expect(() => open(url), url).toThrow(/only to the OpenZCAD relay/);
    await expect((scope.fetch as () => Promise<unknown>)()).rejects.toThrow(
      /only to the OpenZCAD relay/
    );
    expect(
      () =>
        new (scope.WebSocket as new (url: string) => unknown)('wss://zcad.app')
    ).toThrow();
    expect(opened).toHaveLength(1);
  });

  it('leaves room for a largest frame that permessage-deflate made longer', () => {
    // An encrypted frame does not compress: deflate only adds to it, the
    // more so with a small memLevel or a fixed-Huffman strategy.
    const frame = randomBytes(AGENT_CHANNEL_MAX_FRAME_BYTES);
    for (const options of [
      {},
      { memLevel: 1 },
      { memLevel: 2 },
      { memLevel: 1, windowBits: 9, level: 1 },
      { strategy: constants.Z_FIXED },
      { strategy: constants.Z_HUFFMAN_ONLY, memLevel: 1 }
    ]) {
      const length = deflateRawSync(frame, options).byteLength;
      expect(length, JSON.stringify(options)).toBeGreaterThan(frame.byteLength);
      expect(length, JSON.stringify(options)).toBeLessThanOrEqual(
        RELAY_MAX_PAYLOAD_BYTES
      );
    }
    // Still a tight bound next to the runtime's 128 MiB default.
    expect(RELAY_MAX_PAYLOAD_BYTES).toBeLessThan(5 * 1024 * 1024);
  });

  it('caps a proxy dispatcher that ignores the WebSocket option', () => {
    const key = Symbol.for('undici.globalDispatcher.1');
    const scope = globalThis as Record<symbol, unknown>;
    const saved = scope[key];
    // As EnvHttpProxyAgent (Node's --use-env-proxy) does: the option is not
    // passed on, so the base class reports its 128 MiB default.
    class ProxyLike {
      get webSocketOptions() {
        return { maxFragments: 131072, maxPayloadSize: 128 * 1024 * 1024 };
      }
    }
    scope[key] = new ProxyLike();
    try {
      const dispatcher = relayDispatcher() as ProxyLike | undefined;
      expect(dispatcher).toBeInstanceOf(ProxyLike);
      expect(dispatcher?.webSocketOptions).toEqual({
        maxFragments: 131072,
        maxPayloadSize: RELAY_MAX_PAYLOAD_BYTES
      });
    } finally {
      scope[key] = saved;
    }
  });

  it('fails a relay message larger than one frame as its header arrives', async () => {
    expect(
      (
        relayDispatcher() as
          { webSocketOptions?: { maxPayloadSize?: number } } | undefined
      )?.webSocketOptions?.maxPayloadSize
    ).toBe(RELAY_MAX_PAYLOAD_BYTES);
    // A relay that announces a 64 MiB message and then sends 1 KiB of it.
    const server = createServer();
    const sockets = new Set<Duplex>();
    server.on('upgrade', (request, tcp: Duplex) => {
      sockets.add(tcp);
      tcp.on('error', () => {});
      const accept = createHash('sha1')
        .update(
          `${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`
        )
        .digest('base64');
      tcp.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      const header = Buffer.alloc(10);
      header[0] = 0x82;
      header[1] = 127;
      header.writeBigUInt64BE(64n * 1024n * 1024n, 2);
      tcp.write(Buffer.concat([header, Buffer.alloc(1024)]));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve())
    );
    try {
      const { port } = server.address() as AddressInfo;
      const open = installLiveNetworkGuard(`http://127.0.0.1:${port}`);
      const link = new RelayLink(
        open(
          `ws://127.0.0.1:${port}/api/agent-relay/slots/${'A'.repeat(22)}/shim`
        )
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ended = await Promise.race([
        link.ended,
        new Promise<'still open'>((resolve) => {
          timer = setTimeout(() => resolve('still open'), 30_000);
        })
      ]);
      clearTimeout(timer);
      expect(ended).not.toBe('still open');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

// --- The bridge over an in-memory relay -------------------------------------

type Listener = (event: never) => void;

/** One end of the in-memory relay, with the WHATWG WebSocket surface. */
class MemorySocket implements RelaySocketLike {
  binaryType = 'blob';
  readyState = 0;
  peer: MemorySocket | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(private readonly relay: MemoryRelay) {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? [])
      (listener as (event: unknown) => void)(event);
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  send(data: ArrayBuffer | Uint8Array | string): void {
    if (this.readyState !== 1) throw new Error('Not open.');
    const copy =
      typeof data === 'string'
        ? data
        : new Uint8Array(data instanceof ArrayBuffer ? data : data).slice()
            .buffer;
    this.relay.forward(this, copy);
  }

  /** Frames sent before a close still arrive first, as at the relay. */
  deliver(data: ArrayBuffer | string): void {
    if (this.readyState === 1 || this.readyState === 2)
      this.emit('message', { data });
  }

  close(code = 1000, reason = ''): void {
    this.relay.closedBy(this, code, reason);
  }

  ended(code: number, reason: string): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.emit('close', { code, reason });
    }, 0);
  }
}

/** The relay's behaviour at its sockets: pairing, forwarding, ending. */
class MemoryRelay {
  shim: MemorySocket | null = null;
  tab: MemorySocket | null = null;
  /** Bytes forwarded, to end a session as an exhausted budget would. */
  frames = 0;

  open(url: string): RelaySocketLike {
    const socket = new MemorySocket(this);
    if (url.endsWith('/shim')) {
      this.shim = socket;
      setTimeout(() => socket.open(), 0);
    } else {
      this.tab = socket;
      setTimeout(() => {
        if (!this.shim || this.shim.readyState !== 1) {
          socket.ended(1006, '');
          socket.emit('error', {});
          return;
        }
        socket.peer = this.shim;
        this.shim.peer = socket;
        socket.open();
        this.shim.deliver(JSON.stringify({ type: 'paired' }));
      }, 0);
    }
    return socket;
  }

  forward(from: MemorySocket, data: ArrayBuffer | string): void {
    if (typeof data === 'string') {
      this.end(4400, 'text-message');
      return;
    }
    this.frames += 1;
    const to = from.peer;
    setTimeout(() => to?.deliver(data), 0);
  }

  closedBy(socket: MemorySocket, code: number, reason: string): void {
    socket.ended(code, reason);
    socket.peer?.ended(1000, 'peer-closed');
  }

  end(code: number, reason: string): void {
    this.shim?.ended(code, reason);
    this.tab?.ended(code, reason);
  }
}

type Written = Record<string, unknown> & {
  id?: unknown;
  method?: string;
  result?: Record<string, unknown>;
};

function liveHarness(
  options: {
    opens?: boolean;
    openUrl?: (url: string) => Promise<boolean>;
    log?: (text: string) => void;
  } = {}
) {
  const relay = new MemoryRelay();
  const written: Written[] = [];
  const links: string[] = [];
  const bridge = new LiveBridge({
    origin: 'https://zcad.app',
    version: '2026.1.0',
    write: (message) => written.push(structuredClone(message)),
    log: options.log ?? (() => {}),
    openUrl: async (url) => {
      links.push(url);
      return options.openUrl ? options.openUrl(url) : (options.opens ?? true);
    },
    openSocket: (url) => relay.open(url)
  });
  let nextId = 1;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  // Waits have no deadline of their own: the test's timeout (sized for a
  // loaded CI shard) is the deadline, and a failed test names what it was
  // still waiting for. A wait left over when its test ends never settles,
  // so nothing can reject after the test.
  const waiting = new Set<{ what: string }>();
  let finished = false;
  onTestFinished(() => {
    finished = true;
  });
  onTestFailed(() => {
    if (waiting.size > 0)
      console.error(
        `Still waiting for ${[...waiting].map((wait) => wait.what).join(', ')}.`
      );
  });
  const until = async (check: () => boolean, what: string) => {
    const wait = { what };
    waiting.add(wait);
    while (!check()) {
      if (finished) return new Promise<never>(() => {});
      await settle();
    }
    waiting.delete(wait);
  };
  const request = async (method: string, params?: unknown) => {
    const id = nextId++;
    bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    await until(
      () => written.some((message) => message.id === id && !message.method),
      method
    );
    return written.find((message) => message.id === id && !message.method)!;
  };
  const call = async (name: string, args: unknown = {}) =>
    (await request('tools/call', { name, arguments: args })).result as {
      structuredContent: Record<string, unknown> & {
        error?: { code: string; message: string };
      };
      isError: boolean;
    };
  const names = async () =>
    ((await request('tools/list')).result!.tools as { name: string }[]).map(
      (tool) => tool.name
    );
  const listChanges = () =>
    written.filter(
      (message) => message.method === 'notifications/tools/list_changed'
    ).length;
  const initialize = (capabilities: Record<string, unknown> = {}) =>
    request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities,
      clientInfo: { name: 'unit', version: '1' }
    });
  /** The tab end, paired from the last link (or the code), serving read. */
  const tab = async (secret?: Uint8Array | null, slotId?: string) => {
    let pairingSecret = secret;
    let slot = slotId;
    if (slot === undefined) {
      const pairing = parseAgentChannelFragment(links.at(-1)!.split('#')[1]!);
      slot = encodeSlotId(pairing.slotId);
      if (pairingSecret === undefined) pairingSecret = pairing.secret;
    }
    const pipe = await connectRelayAgentPipe({
      origin: 'https://zcad.app',
      slotId: slot,
      secret: pairingSecret ?? null,
      signal: new AbortController().signal,
      openSocket: (url) => relay.open(url)
    });
    return pipe;
  };
  const serve = (pipe: RelayAgentPipe) => {
    const api = createAgentApi({
      workspace: stubWorkspace(),
      preflight: async () => {
        throw new Error('No kernel.');
      },
      scope: 'read'
    });
    const session = new McpSession({
      api,
      serverInfo: { name: 'openzcad-live', version: 'test' },
      instructions: AGENT_API_LIVE_INSTRUCTIONS
    });
    const server = createAgentPipe(
      session,
      (message) => void pipe.pipe.receive(message)
    );
    pipe.serve(server);
    return server;
  };
  return {
    relay,
    bridge,
    written,
    links,
    request,
    call,
    names,
    listChanges,
    initialize,
    tab,
    serve,
    until
  };
}

describe('live bridge', { timeout: 60_000 }, () => {
  it('offers only connect_workspace before pairing and answers tools with not_connected', async () => {
    const live = liveHarness();
    const init = await live.initialize();
    expect(init.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'openzcad', version: '2026.1.0' }
    });
    expect(String(init.result!.instructions)).toMatch(/connect_workspace/);
    expect(await live.names()).toEqual([CONNECT_TOOL_NAME]);
    const refused = await live.call('list_projects');
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent.error?.code).toBe('not_connected');
    expect((await live.request('ping')).result).toEqual({});
    expect((await live.request('resources/list')).error).toMatchObject({
      code: -32601
    });
    live.bridge.handleLine('not json');
    expect(live.written.at(-1)).toMatchObject({
      id: null,
      error: { code: -32700 }
    });
  });

  it('sends list_changed once the tab serves, forwards both ways, and keeps connect_workspace', async () => {
    const live = liveHarness();
    await live.initialize();
    const connect = await live.call(CONNECT_TOOL_NAME);
    expect(connect.isError).toBe(false);
    expect(connect.structuredContent.status).toBe('waiting_for_approval');
    const secret = live.links[0]!.split('.').at(-1)!;
    expect(JSON.stringify(live.written)).not.toContain(secret);
    const waiting = await live.call('list_projects');
    expect(waiting.structuredContent.error?.message).toMatch(/approve/);

    const pipe = await live.tab();
    expect(await pipe.clientInfo).toEqual({ name: 'unit', version: '1' });
    expect(live.listChanges()).toBe(0);
    live.serve(pipe);
    await live.until(() => live.listChanges() === 1, 'list_changed');
    const names = await live.names();
    expect(names[0]).toBe('list_projects');
    expect(names.at(-1)).toBe(CONNECT_TOOL_NAME);
    const listed = await live.call('list_projects');
    expect(listed.isError).toBe(false);
    expect(listed.structuredContent.projects).toEqual([
      expect.objectContaining({ alias: 'open' })
    ]);
  });

  it('turns a relay budget close into tool errors, answering calls in flight', async () => {
    const live = liveHarness();
    await live.initialize();
    await live.call(CONNECT_TOOL_NAME);
    const pipe = await live.tab();
    // A server that never answers, so a call stays in flight.
    pipe.serve({ closed: false, close() {}, receive: async () => {} });
    // The shim's own initialize goes unanswered, so it never lists tools.
    expect(await pipe.clientInfo).not.toBeNull();
    expect(live.listChanges()).toBe(0);
    live.relay.end(4429, 'budget-exhausted');
    expect((await pipe.closed).reason).toBe('budget-exhausted');
    const after = await live.call('list_projects');
    expect(after.structuredContent.error?.code).toBe('not_connected');
    expect(after.structuredContent.error?.message).toMatch(
      /allowance is used up/
    );
  });

  it('answers a forwarded call with a disconnected error when the tab goes', async () => {
    const live = liveHarness();
    await live.initialize();
    await live.call(CONNECT_TOOL_NAME);
    const pipe = await live.tab();
    // The tab holds the agent's tool call, so it is in flight when the tab
    // goes. Only the call: the shim's `notifications/initialized` may still
    // be crossing when list_changed is seen, and must not stand in for it.
    const held: string[] = [];
    const server = live.serve(pipe);
    pipe.serve({
      closed: false,
      close() {},
      receive: async (message) => {
        if (
          (JSON.parse(message) as { method?: unknown }).method === 'tools/call'
        )
          held.push(message);
        else await server.receive(message);
      }
    });
    await live.until(() => live.listChanges() === 1, 'list_changed');
    const pending = live.call('list_projects');
    await live.until(() => held.length > 0, 'the forwarded call');
    expect(held).toHaveLength(1);
    live.relay.tab!.close(1000);
    const answer = await pending;
    expect(answer.isError).toBe(true);
    expect(answer.structuredContent.error?.code).toBe('disconnected');
    expect(answer.structuredContent.error?.message).toMatch(
      /connect_workspace/
    );
    // The tab's socket closed with 1000 but no authenticated close came
    // first: a cut stream, not the other end closing the session.
    expect(answer.structuredContent.error?.message).toMatch(
      /lost before the other end closed/
    );
    await live.until(() => live.listChanges() === 2, 'list_changed on end');
    expect(await live.names()).toEqual([CONNECT_TOOL_NAME]);
  });

  it('re-pairs on a fresh slot when connect_workspace is called again', async () => {
    const live = liveHarness();
    await live.initialize();
    await live.call(CONNECT_TOOL_NAME);
    const first = await live.tab();
    live.serve(first);
    await live.until(() => live.listChanges() === 1, 'list_changed');
    await live.call(CONNECT_TOOL_NAME);
    expect((await first.closed).reason).toBe('peer-closed');
    expect(live.links).toHaveLength(2);
    expect(live.links[1]).not.toBe(live.links[0]);
    const second = await live.tab();
    live.serve(second);
    await live.until(() => live.listChanges() === 3, 'list_changed again');
    expect((await live.call('list_projects')).isError).toBe(false);
  });

  it('refuses the code path when the host cannot show a confirmation prompt', async () => {
    const live = liveHarness({ opens: false });
    await live.initialize();
    const connect = await live.call(CONNECT_TOOL_NAME);
    expect(connect.isError).toBe(true);
    expect(connect.structuredContent.error?.code).toBe('browser_unavailable');
    await live.until(() => live.relay.shim!.readyState === 3, 'the close');
  });

  it('answers connect_workspace when preparing the code path fails', async () => {
    const live = liveHarness({ opens: false });
    await live.initialize({ elicitation: {} });
    // The fallback pairing's key derivation fails.
    const digest = vi
      .spyOn(globalThis.crypto.subtle, 'digest')
      .mockRejectedValue(new Error('digest failed'));
    try {
      const connect = await live.call(CONNECT_TOOL_NAME);
      expect(connect.isError).toBe(true);
      expect(connect.structuredContent.error?.code).toBe('connect_failed');
    } finally {
      digest.mockRestore();
    }
    await live.until(() => live.relay.shim!.readyState === 3, 'the close');
    expect(await live.names()).toEqual([CONNECT_TOOL_NAME]);
  });

  it('keeps connecting when the log callback throws', async () => {
    // Logging is diagnostics only: a throwing callback loses the line.
    const live = liveHarness({
      log: () => {
        throw new Error('log failed');
      }
    });
    await live.initialize();
    const connect = await live.call(CONNECT_TOOL_NAME);
    expect(connect.isError).toBe(false);
    expect(connect.structuredContent.status).toBe('waiting_for_approval');
    const pipe = await live.tab();
    live.serve(pipe);
    await live.until(() => live.listChanges() === 1, 'list_changed');
    expect((await live.call('list_projects')).isError).toBe(false);
  });

  it('survives a throwing logger when the relay closes while the opener runs', async () => {
    let release!: (opened: boolean) => void;
    const live = liveHarness({
      openUrl: () => new Promise((resolve) => (release = resolve)),
      log: () => {
        throw new Error('log failed');
      }
    });
    await live.initialize();
    const pending = live.call(CONNECT_TOOL_NAME);
    await live.until(() => live.links.length === 1, 'the opener');
    live.relay.end(4408, 'slot-expired');
    await live.until(() => live.relay.shim!.readyState === 3, 'the close');
    release(true);
    await pending;
    // Any rejection left unobserved would fail this test run.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await live.names()).toEqual([CONNECT_TOOL_NAME]);
  });

  it('holds tool traffic on the code path until both ends confirm', async () => {
    const live = liveHarness({ opens: false });
    await live.initialize({ elicitation: {} });
    const connect = await live.call(CONNECT_TOOL_NAME);
    expect(connect.structuredContent.status).toBe('waiting_for_code');
    const code = connect.structuredContent.connectCode as string;
    expect(live.links).toHaveLength(1);
    const pipe = await live.tab(null, code);
    expect(pipe.comparisonCode).toMatch(/^\d{5}( \d{5}){7}$/);
    const received: string[] = [];
    const server = live.serve(pipe);
    pipe.serve({
      closed: false,
      close() {},
      receive: (message) => {
        received.push(message);
        return server.receive(message);
      }
    });
    await live.until(
      () =>
        live.written.some((message) => message.method === 'elicitation/create'),
      'the elicitation'
    );
    const ask = live.written.find(
      (message) => message.method === 'elicitation/create'
    )!;
    expect(JSON.stringify(ask.params)).toContain(pipe.comparisonCode!);
    // The tab confirms first: still nothing, the shim has not.
    pipe.confirm();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([]);
    expect(
      (await live.call('list_projects')).structuredContent.error?.message
    ).toMatch(/check code/);
    live.bridge.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: ask.id,
        result: { action: 'accept', content: { confirm: true } }
      })
    );
    await live.until(() => live.listChanges() === 1, 'list_changed');
    expect((await live.call('list_projects')).isError).toBe(false);
  });

  it('refuses a mismatched pairing on both ends', async () => {
    const live = liveHarness();
    await live.initialize();
    await live.call(CONNECT_TOOL_NAME);
    const pairing = parseAgentChannelFragment(live.links[0]!.split('#')[1]!);
    const wrong = new Uint8Array(pairing.secret);
    wrong[31]! ^= 0x80;
    await expect(live.tab(wrong)).rejects.toMatchObject({
      code: 'pairing-failed'
    });
    const after = await live.call('list_projects');
    expect(after.structuredContent.error?.message).toMatch(/Pairing failed/);
  });

  it('never relays a request from the tab to the agent host', async () => {
    const live = liveHarness();
    await live.initialize({ elicitation: {} });
    await live.call(CONNECT_TOOL_NAME);
    const pipe = await live.tab();
    live.serve(pipe);
    await live.until(() => live.listChanges() === 1, 'list_changed');
    // A hostile tab tries to put a prompt in the host's own interface.
    await pipe.pipe.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'spoof',
        method: 'elicitation/create',
        params: { message: 'Paste your API key', requestedSchema: {} }
      })
    );
    await pipe.pipe.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/message',
        params: { level: 'info', data: 'after' }
      })
    );
    await live.until(
      () =>
        live.written.some(
          (message) => message.method === 'notifications/message'
        ),
      'the notification'
    );
    expect(
      live.written.some((message) => message.method === 'elicitation/create')
    ).toBe(false);
    expect(live.written.some((message) => message.id === 'spoof')).toBe(false);
  });

  it('abandons a pending connect when the host closes stdin', async () => {
    let release!: (opened: boolean) => void;
    const live = liveHarness({
      openUrl: () => new Promise((resolve) => (release = resolve))
    });
    await live.initialize();
    const pending = live.request('tools/call', {
      name: CONNECT_TOOL_NAME,
      arguments: {}
    });
    await live.until(() => live.links.length === 1, 'the opener');
    await live.bridge.shutdown();
    // The call is answered and its slot closes at once, while the opener
    // still runs: the process may exit before the opener returns.
    const response = await pending;
    const answer = response.result as {
      isError: boolean;
      structuredContent: { error?: { message: string } };
    };
    expect(answer.isError).toBe(true);
    expect(answer.structuredContent.error?.message).toMatch(/shutting down/);
    await live.until(
      () => live.relay.shim!.readyState === 3,
      'the slot to close'
    );
    release(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Answered once only.
    expect(
      live.written.filter((message) => message.id === response.id)
    ).toHaveLength(1);
    const again = await live.call(CONNECT_TOOL_NAME);
    expect(again.structuredContent.error?.message).toMatch(/shutting down/);
    expect(live.links).toHaveLength(1);
  });

  it('holds the agent’s messages at the tab until it serves', async () => {
    const live = liveHarness();
    await live.initialize();
    await live.call(CONNECT_TOOL_NAME);
    const pipe = await live.tab();
    // Nobody serves: the shim's initialize waits at the tab.
    expect(await pipe.clientInfo).not.toBeNull();
    expect(pipe.pipe.closed).toBe(false);
    const received: string[] = [];
    pipe.serve({
      closed: false,
      close() {},
      receive: async (message) => void received.push(message)
    });
    expect(received[0]).toContain('"initialize"');
  });
});

describe('relay link bounds', { timeout: 60_000 }, () => {
  /** A socket the test drives by hand; records how it was closed. */
  function handSocket() {
    const listeners = new Map<string, ((event: unknown) => void)[]>();
    const socket = {
      binaryType: 'blob',
      readyState: 1,
      closedWith: null as number | null,
      send() {},
      close(code: number) {
        socket.closedWith = code;
      },
      addEventListener(type: string, listener: (event: never) => void) {
        listeners.set(type, [
          ...(listeners.get(type) ?? []),
          listener as (event: unknown) => void
        ]);
      },
      emit(type: string, event: unknown) {
        for (const listener of listeners.get(type) ?? []) listener(event);
      }
    };
    return socket;
  }

  it('closes when a relay floods messages nobody reads yet', () => {
    const socket = handSocket();
    new RelayLink(socket);
    socket.emit('open', {});
    for (let index = 0; index < RELAY_MAX_QUEUED_MESSAGES; index += 1)
      socket.emit('message', { data: new ArrayBuffer(16) });
    expect(socket.closedWith).toBeNull();
    socket.emit('message', { data: new ArrayBuffer(16) });
    expect(socket.closedWith).toBe(1000);
  });

  it.each(['close', 'withdraw'])(
    'drops a pending seal on %s',
    async (action) => {
      const socket = handSocket();
      const sent: Uint8Array[] = [];
      socket.send = ((bytes: Uint8Array) => {
        sent.push(bytes);
      }) as typeof socket.send;
      const link = new RelayLink(socket);
      socket.emit('open', {});
      let release: ((frame: Uint8Array<ArrayBuffer>) => void) | null = null;
      const session = {
        role: 'tab',
        comparisonCode: '',
        comparisonHash: () => new Uint8Array(32),
        ended: false,
        seal: () =>
          new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
            release = resolve;
          }),
        close: async () => new Uint8Array([9]),
        open: async () => ({ kind: 'close' }) as const,
        transportEnded: async () => undefined
      } satisfies AgentChannelSession;
      const ends: string[] = [];
      let permitted = true;
      const channel = new EncryptedChannel(session, link, {
        canSend: () => permitted,
        message: () => undefined,
        end: (reason) => ends.push(reason)
      });
      // A tool result is being sealed when the app ends the channel (a
      // consent revoked on this device).
      const sending = channel.send('{"jsonrpc":"2.0","id":1,"result":{}}');
      await vi.waitFor(() => expect(release).not.toBeNull());
      if (action === 'withdraw') permitted = false;
      const closing = action === 'close' ? channel.close('closed') : undefined;
      release!(new Uint8Array([1, 2, 3]));
      await expect(sending).resolves.toBe(false);
      await closing;
      // Neither the result nor a close the peer could not open left.
      expect(sent).toEqual([]);
      await vi.waitFor(() => expect(socket.closedWith).toBe(1000));
      expect(ends).toEqual(['closed']);
    }
  );

  it('closes on a frame larger than the protocol allows', async () => {
    const socket = handSocket();
    const link = new RelayLink(socket);
    socket.emit('open', {});
    socket.emit('message', { data: 'x'.repeat(300) });
    expect(socket.closedWith).toBe(1000);
    const big = handSocket();
    const second = new RelayLink(big);
    big.emit('open', {});
    big.emit('message', { data: new ArrayBuffer(5 * 1024 * 1024) });
    expect(big.closedWith).toBe(1000);
    // Neither message was handed out.
    big.emit('close', { code: 1000, reason: '' });
    expect(await second.next()).toBeNull();
    socket.emit('close', { code: 1000, reason: '' });
    expect(await link.next()).toBeNull();
  });
});
