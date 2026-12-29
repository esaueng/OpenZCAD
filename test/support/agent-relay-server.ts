/**
 * A real WebSocket endpoint in front of the agent relay's Durable Objects,
 * for end-to-end tests of `openzcad-mcp --live`. It listens on loopback,
 * routes each upgrade through the Worker's own `fetch` (the relay routes,
 * their auth and rate limits, the B3 objects from `agent-relay-harness`),
 * and then carries WebSocket frames between the TCP connection and the
 * object's hibernatable socket API (`webSocketMessage`, `webSocketClose`).
 *
 * The WebSocket framing (RFC 6455, server side, no extensions) is written
 * out here so the test needs no new dependency. A tab claim gets the session
 * cookie and the app's `Origin` added, as a signed-in browser tab sends them.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import {
  RelayTestSocket,
  installRelaySocketGlobals,
  type RelayNamespaces
} from './agent-relay-harness';

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

type WorkerFetch = (request: Request, env: never) => Promise<Response>;

/** The relay object's end of one connection, wired to a TCP socket. */
class BridgedSocket extends RelayTestSocket {
  private tcp: Socket | null = null;
  private pending: Buffer[] = [];

  attach(tcp: Socket): void {
    this.tcp = tcp;
    for (const frame of this.pending) tcp.write(frame);
    this.pending = [];
  }

  private write(frame: Buffer): void {
    // After this end's close nothing more reaches it, as in Workers.
    if (this.tcp?.writableEnded) return;
    if (this.tcp) this.tcp.write(frame);
    else this.pending.push(frame);
  }

  override send(data: ArrayBuffer | string): void {
    super.send(data);
    this.write(
      typeof data === 'string'
        ? encodeFrame(0x1, Buffer.from(data, 'utf8'))
        : encodeFrame(0x2, Buffer.from(new Uint8Array(data)))
    );
  }

  override close(code: number, reason: string): void {
    super.close(code, reason);
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.write(encodeFrame(0x8, body));
    this.tcp?.end();
  }

  /** The peer closed: no close frame goes back from the object. */
  markClosed(): void {
    this.readyState = RelayTestSocket.CLOSED;
  }
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.byteLength;
  const header =
    length < 126
      ? Buffer.from([0x80 | opcode, length])
      : length < 65536
        ? Buffer.alloc(4)
        : Buffer.alloc(10);
  if (length >= 126 && length < 65536) {
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else if (length >= 65536) {
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** Reads whole client frames (always masked) off a growing buffer. */
class FrameReader {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const frames: Frame[] = [];
    for (;;) {
      if (this.buffer.length < 2) return frames;
      const first = this.buffer[0]!;
      const second = this.buffer[1]!;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return frames;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return frames;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const masked = (second & 0x80) !== 0;
      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + length) return frames;
      const payload = Buffer.from(
        this.buffer.subarray(offset, offset + length)
      );
      if (masked) {
        for (let index = 0; index < payload.length; index += 1)
          payload[index]! ^= this.buffer[maskOffset + (index % 4)]!;
      }
      this.buffer = this.buffer.subarray(offset + length);
      frames.push({ fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload });
    }
  }
}

export interface AgentRelayServer {
  /** `http://127.0.0.1:<port>`: the origin the shim and the tab use. */
  origin: string;
  relays: RelayNamespaces;
  /** Slot ids whose shim end opened, in order. */
  openedSlots: string[];
  /** Turns the session cookie the server adds to tab claims on or off. */
  signedIn: boolean;
  close(): Promise<void>;
}

/**
 * Starts the endpoint. `appOrigin` is the deployment origin the Worker sees
 * (requests are rewritten onto it, and tab claims carry it as `Origin`).
 */
export async function startAgentRelayServer(options: {
  fetch: WorkerFetch;
  env: Record<string, unknown>;
  relays: RelayNamespaces;
  appOrigin: string;
  sessionCookie: string;
}): Promise<AgentRelayServer> {
  const globals = installRelaySocketGlobals();
  const original = (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  const serverEnds: BridgedSocket[] = [];
  (globalThis as { WebSocketPair?: unknown }).WebSocketPair =
    function WebSocketPair() {
      const server = new BridgedSocket();
      serverEnds.push(server);
      return [new RelayTestSocket(), server];
    };
  const tcpSockets = new Set<Socket>();
  const state: AgentRelayServer = {
    origin: '',
    relays: options.relays,
    openedSlots: [],
    signedIn: true,
    close: async () => {
      for (const socket of tcpSockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      (globalThis as { WebSocketPair?: unknown }).WebSocketPair = original;
      globals.restore();
    }
  };

  const server: Server = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  server.on('upgrade', (request: IncomingMessage, tcp: Socket, head) => {
    tcpSockets.add(tcp);
    tcp.on('close', () => tcpSockets.delete(tcp));
    void upgrade(request, tcp, head).catch(() => tcp.destroy());
  });

  async function upgrade(request: IncomingMessage, tcp: Socket, head: Buffer) {
    const path = request.url ?? '/';
    const match = /^\/api\/agent-relay\/slots\/([^/]+)\/(shim|tab)$/.exec(
      new URL(path, options.appOrigin).pathname
    );
    const headers: Record<string, string> = {
      upgrade: 'websocket',
      'cf-connecting-ip': '127.0.0.1'
    };
    if (typeof request.headers.origin === 'string')
      headers.origin = request.headers.origin;
    if (match?.[2] === 'tab') {
      headers.origin = options.appOrigin;
      if (state.signedIn) headers.cookie = options.sessionCookie;
    }
    const before = serverEnds.length;
    const response = await options.fetch(
      new Request(`${options.appOrigin}${path}`, { headers }),
      options.env as never
    );
    if (response.status !== 101 || serverEnds.length === before) {
      tcp.end(
        `HTTP/1.1 ${response.status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
      );
      return;
    }
    const end = serverEnds.at(-1)!;
    const relay = () => options.relays.relay(match![1]!);
    if (match![2] === 'shim') state.openedSlots.push(match![1]!);
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}${WEBSOCKET_GUID}`)
      .digest('base64');
    tcp.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    end.attach(tcp);

    const reader = new FrameReader();
    let fragments: Buffer[] = [];
    let fragmentOpcode = 0;
    let delivering: Promise<unknown> = Promise.resolve();
    let closed = false;
    // The object sees this end as closed (gone from its live sockets) only
    // when `webSocketClose` is dispatched, after every earlier message, as
    // in Workers; frames read after the close are not parsed.
    const finish = () => {
      if (closed) return;
      closed = true;
      delivering = delivering.then(() => {
        const wasOpen = end.readyState === RelayTestSocket.OPEN;
        end.markClosed();
        return wasOpen
          ? relay().webSocketClose(end as unknown as WebSocket)
          : undefined;
      });
    };
    const onData = (chunk: Buffer) => {
      for (const frame of reader.push(chunk)) {
        if (frame.opcode === 0x8) {
          // The object learns only that this end closed, as in Workers.
          if (end.readyState === RelayTestSocket.OPEN) {
            tcp.write(encodeFrame(0x8, frame.payload.subarray(0, 2)));
            tcp.end();
          }
          finish();
          return;
        }
        if (frame.opcode === 0x9) {
          tcp.write(encodeFrame(0xa, frame.payload));
          continue;
        }
        if (frame.opcode === 0xa) continue;
        if (frame.opcode !== 0x0) {
          fragmentOpcode = frame.opcode;
          fragments = [];
        }
        fragments.push(frame.payload);
        if (!frame.fin) continue;
        const payload = Buffer.concat(fragments);
        fragments = [];
        const message =
          fragmentOpcode === 0x1
            ? payload.toString('utf8')
            : payload.buffer.slice(
                payload.byteOffset,
                payload.byteOffset + payload.byteLength
              );
        // Every message that arrived before this end's close reaches the
        // object before `webSocketClose`, as in Workers, even when the close
        // frame came in the same read; only an end the relay itself closed
        // stops delivering.
        delivering = delivering.then(() =>
          end.closed === null
            ? relay().webSocketMessage(end as unknown as WebSocket, message)
            : undefined
        );
      }
    };
    if (head.length > 0) onData(head);
    tcp.on('data', onData);
    tcp.on('close', finish);
    tcp.on('error', finish);
  }

  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No relay test address.');
  state.origin = `http://127.0.0.1:${address.port}`;
  return state;
}
