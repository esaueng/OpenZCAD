/**
 * In-memory stand-ins for the Workers runtime pieces the agent relay
 * (`apps/web/worker/agentRelay.ts`) uses: hibernatable WebSockets with tags
 * and attachments, Durable Object storage with an alarm, and namespaces that
 * map names to live objects. Storage records every write so a test can prove
 * what was (and was not) persisted.
 */
import {
  AgentRelay,
  AgentRelayAccount
} from '../../apps/web/worker/agentRelay';

export class RelayTestSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = RelayTestSocket.OPEN;
  /** What the relay sent this end, by reference: never copied. */
  readonly sent: (ArrayBuffer | string)[] = [];
  closed: { code: number; reason: string } | null = null;
  tags: string[] = [];
  private attachment: unknown = null;

  accept(): void {}

  send(data: ArrayBuffer | string): void {
    if (this.readyState !== RelayTestSocket.OPEN) {
      throw new Error('WebSocket is closed.');
    }
    this.sent.push(data);
  }

  close(code: number, reason: string): void {
    if (this.readyState === RelayTestSocket.CLOSED) {
      throw new Error('WebSocket is already closed.');
    }
    this.closed = { code, reason };
    this.readyState = RelayTestSocket.CLOSED;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }

  /** Binary messages the relay delivered to this end. */
  frames(): ArrayBuffer[] {
    return this.sent.filter(
      (entry): entry is ArrayBuffer => entry instanceof ArrayBuffer
    );
  }

  /** Text (control) messages the relay delivered to this end. */
  controls(): unknown[] {
    return this.sent
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry): unknown => JSON.parse(entry));
  }
}

export interface StorageWrite {
  key: string;
  value: unknown;
}

export interface TestObjectContext {
  values: Map<string, unknown>;
  writes: StorageWrite[];
  alarm(): number | null;
  sockets: RelayTestSocket[];
  context: unknown;
}

export function objectContext(): TestObjectContext {
  const values = new Map<string, unknown>();
  const writes: StorageWrite[] = [];
  const sockets: RelayTestSocket[] = [];
  let alarm: number | null = null;
  return {
    values,
    writes,
    sockets,
    alarm: () => alarm,
    context: {
      storage: {
        async get<T>(key: string): Promise<T | undefined> {
          return structuredClone(values.get(key)) as T | undefined;
        },
        async put(key: string, value: unknown): Promise<void> {
          writes.push({ key, value: structuredClone(value) });
          values.set(key, structuredClone(value));
        },
        async delete(key: string | string[]): Promise<number> {
          let deleted = 0;
          for (const entry of Array.isArray(key) ? key : [key]) {
            if (values.delete(entry)) deleted += 1;
          }
          return deleted;
        },
        async list<T>(options: { prefix: string }): Promise<Map<string, T>> {
          const listed = new Map<string, T>();
          for (const key of [...values.keys()].sort()) {
            if (key.startsWith(options.prefix)) {
              listed.set(key, structuredClone(values.get(key)) as T);
            }
          }
          return listed;
        },
        async deleteAll(): Promise<void> {
          values.clear();
        },
        async getAlarm(): Promise<number | null> {
          return alarm;
        },
        async setAlarm(time: number): Promise<void> {
          alarm = time;
        },
        async deleteAlarm(): Promise<void> {
          alarm = null;
        }
      },
      acceptWebSocket(socket: WebSocket, tags: string[] = []): void {
        const fake = socket as unknown as RelayTestSocket;
        fake.tags = tags;
        sockets.push(fake);
      },
      getWebSockets(tag?: string): WebSocket[] {
        return sockets.filter(
          (socket) =>
            socket.readyState === RelayTestSocket.OPEN &&
            (tag === undefined || socket.tags.includes(tag))
        ) as unknown as WebSocket[];
      }
    }
  };
}

/**
 * Both namespaces over one environment. `hibernate` rebuilds an object over
 * the same context, as the runtime does after evicting it.
 */
export class RelayNamespaces {
  readonly relayContexts = new Map<string, TestObjectContext>();
  readonly accountContexts = new Map<string, TestObjectContext>();
  private readonly relays = new Map<string, AgentRelay>();
  private readonly accounts = new Map<string, AgentRelayAccount>();
  readonly env: Record<string, unknown>;

  constructor(extraEnv: Record<string, unknown> = {}) {
    this.env = {
      ...extraEnv,
      AGENT_RELAY: { getByName: (name: string) => this.relay(name) },
      AGENT_RELAY_ACCOUNTS: { getByName: (name: string) => this.account(name) }
    };
  }

  relay(name: string): AgentRelay {
    let relay = this.relays.get(name);
    if (!relay) {
      const context = this.relayContexts.get(name) ?? objectContext();
      this.relayContexts.set(name, context);
      relay = new AgentRelay(context.context, this.env);
      this.relays.set(name, relay);
    }
    return relay;
  }

  account(name: string): AgentRelayAccount {
    let account = this.accounts.get(name);
    if (!account) {
      const context = this.accountContexts.get(name) ?? objectContext();
      this.accountContexts.set(name, context);
      account = new AgentRelayAccount(context.context, this.env);
      this.accounts.set(name, account);
    }
    return account;
  }

  hibernate(name: string): AgentRelay {
    this.relays.delete(name);
    return this.relay(name);
  }
}

interface WorkerGlobals {
  WebSocketPair?: unknown;
  Response?: unknown;
}

/**
 * `WebSocketPair` and a `Response` that accepts status 101, as in Workers.
 * `serverSockets` lists each pair's relay end in creation order.
 */
export function installRelaySocketGlobals(): {
  serverSockets: RelayTestSocket[];
  restore(): void;
} {
  const globals = globalThis as WorkerGlobals;
  const original = {
    WebSocketPair: globals.WebSocketPair,
    Response: globals.Response
  };
  const NativeResponse = globalThis.Response;
  const serverSockets: RelayTestSocket[] = [];

  class UpgradeResponse extends NativeResponse {
    override webSocket?: WebSocket | null;

    constructor(body?: BodyInit | null, init?: ResponseInit) {
      if (init?.status === 101) {
        super(null, { ...init, status: 200 });
        Object.defineProperty(this, 'status', { value: 101 });
        this.webSocket = init.webSocket;
        return;
      }
      super(body, init);
    }
  }

  globals.WebSocketPair = function WebSocketPair() {
    const client = new RelayTestSocket();
    const server = new RelayTestSocket();
    serverSockets.push(server);
    return [client, server];
  };
  globals.Response = UpgradeResponse;
  return {
    serverSockets,
    restore() {
      globals.WebSocketPair = original.WebSocketPair;
      globals.Response = original.Response;
    }
  };
}

/** A canonical 128-bit slot id (22 base64url characters). */
export function slotId(seed: number): string {
  const bytes = new Uint8Array(16);
  bytes.fill(seed & 0xff);
  bytes[0] = (seed >> 8) & 0xff;
  return Buffer.from(bytes).toString('base64url');
}

/** `size` bytes of a recognisable pattern, as a fresh ArrayBuffer. */
export function frame(size: number, seed = 0x5a): ArrayBuffer {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = (seed + index * 31) & 0xff;
  }
  return bytes.buffer;
}
