/**
 * The live agent bridge relay (L21 slice B3): the slot and account Durable
 * Objects in `apps/web/worker/agentRelay.ts`, over in-memory sockets and
 * storage. The relay must forward opaque frames unchanged and in order, never
 * store or log one, bind a slot to its first shim and one tab, and end the
 * session on close, expiry, idleness, sign-out and spent budgets.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import {
  AGENT_RELAY_CLOSE,
  AGENT_RELAY_IDLE_MS,
  AGENT_RELAY_MAX_FRAME_BYTES,
  AGENT_RELAY_MIN_FRAME_BYTES,
  AGENT_RELAY_CLOSE_DRAIN_MS,
  AGENT_RELAY_MIN_FRAME_CHARGE_BYTES,
  AGENT_RELAY_REFUND_RETRY_MS,
  AGENT_RELAY_RESERVATION_BYTES,
  AGENT_RELAY_SESSION_RECHECK_MS,
  AGENT_RELAY_SLOT_TOMBSTONE_MS,
  AGENT_RELAY_TIER_LIMITS,
  AGENT_RELAY_UNPAIRED_MS,
  type AgentRelayLimits
} from '../apps/web/worker/agentRelay';
import {
  RelayNamespaces,
  frame,
  installRelaySocketGlobals,
  slotId,
  type RelayTestSocket
} from './support/agent-relay-harness';

let globals: ReturnType<typeof installRelaySocketGlobals>;

beforeAll(() => {
  globals = installRelaySocketGlobals();
});

afterAll(() => {
  globals.restore();
});

const START = Date.UTC(2026, 11, 4, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const FREE = AGENT_RELAY_TIER_LIMITS.free;
const PREMIUM = AGENT_RELAY_TIER_LIMITS.premium;

function request(
  path: 'shim' | 'tab',
  slot: string,
  headers: Record<string, string> = {}
): Request {
  return new Request(`https://agent-relay.internal/${path}`, {
    headers: {
      upgrade: 'websocket',
      'x-openzcad-agent-relay-slot': slot,
      ...headers
    }
  });
}

function claimHeaders(
  account: string,
  limits: AgentRelayLimits = FREE,
  credential?: { table: 'auth_sessions'; tokenHash: string }
): Record<string, string> {
  return {
    'x-openzcad-agent-relay-account': account,
    'x-openzcad-consent-protocol': '2',
    'x-openzcad-agent-relay-limits': JSON.stringify(limits),
    ...(credential
      ? { 'x-openzcad-agent-relay-credential': JSON.stringify(credential) }
      : {})
  };
}

async function openShim(
  relays: RelayNamespaces,
  slot: string
): Promise<RelayTestSocket> {
  const response = await relays.relay(slot).fetch(request('shim', slot));
  expect(response.status).toBe(101);
  return globals.serverSockets.at(-1)!;
}

async function claim(
  relays: RelayNamespaces,
  slot: string,
  account = 'user_a',
  limits: AgentRelayLimits = FREE,
  credential?: { table: 'auth_sessions'; tokenHash: string }
): Promise<Response> {
  return relays
    .relay(slot)
    .fetch(request('tab', slot, claimHeaders(account, limits, credential)));
}

async function pair(
  relays: RelayNamespaces,
  slot: string,
  account = 'user_a',
  limits: AgentRelayLimits = FREE,
  credential?: { table: 'auth_sessions'; tokenHash: string }
): Promise<{ shim: RelayTestSocket; tab: RelayTestSocket }> {
  const shim = await openShim(relays, slot);
  const response = await claim(relays, slot, account, limits, credential);
  expect(response.status).toBe(101);
  return { shim, tab: globals.serverSockets.at(-1)! };
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

/** The runtime's view of a client closing its socket. */
async function clientCloses(
  relays: RelayNamespaces,
  slot: string,
  socket: RelayTestSocket
): Promise<void> {
  socket.readyState = 3;
  await relays.relay(slot).webSocketClose(socket as unknown as WebSocket);
}

/**
 * The time the slot's object next schedules its alarm, as it does so: an
 * event to wait on rather than a deadline.
 */
function nextAlarm(relays: RelayNamespaces, slot: string): Promise<number> {
  const { storage } = relays.relayContexts.get(slot)!.context as {
    storage: { setAlarm(time: number): Promise<void> };
  };
  const setAlarm = storage.setAlarm.bind(storage);
  return new Promise((resolve) => {
    storage.setAlarm = async (time: number) => {
      storage.setAlarm = setAlarm;
      await setAlarm(time);
      resolve(time);
    };
  });
}

function deliver(
  relays: RelayNamespaces,
  slot: string,
  from: RelayTestSocket,
  data: ArrayBuffer | string
): Promise<void> {
  return relays
    .relay(slot)
    .webSocketMessage(from as unknown as WebSocket, data);
}

describe('agent relay slots', () => {
  it('binds a slot to its first shim and refuses a second one', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(1);
    const shim = await openShim(relays, slot);

    const second = await relays.relay(slot).fetch(request('shim', slot));
    expect(second.status).toBe(409);
    expect(await code(second)).toBe('AGENT_RELAY_SLOT_TAKEN');
    expect(shim.closed).toBeNull();
    expect(relays.relayContexts.get(slot)!.alarm()).toBe(
      START + AGENT_RELAY_UNPAIRED_MS
    );
  });

  it('lets one signed-in tab claim the slot and tells the shim', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(2);
    const { shim, tab } = await pair(relays, slot);
    expect(shim.controls()).toEqual([{ type: 'paired' }]);
    expect(tab.sent).toEqual([]);

    const again = await claim(relays, slot, 'user_a');
    expect(again.status).toBe(409);
    expect(await code(again)).toBe('AGENT_RELAY_SLOT_CLAIMED');
    const other = await claim(relays, slot, 'user_b');
    expect(other.status).toBe(409);
    expect(shim.closed).toBeNull();
    expect(tab.closed).toBeNull();
  });

  it('refuses a claim without an account', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(3);
    const shim = await openShim(relays, slot);
    const response = await relays.relay(slot).fetch(request('tab', slot));
    expect(response.status).toBe(401);
    expect(shim.closed).toBeNull();
  });

  it('refuses two simultaneous claims of one slot', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(4);
    await openShim(relays, slot);
    const [first, second] = await Promise.all([
      claim(relays, slot, 'user_a'),
      claim(relays, slot, 'user_b')
    ]);
    expect([first.status, second.status].sort()).toEqual([101, 409]);
  });

  it('expires an unclaimed slot after five minutes and keeps its id refused', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(5);
    const shim = await openShim(relays, slot);

    vi.setSystemTime(START + AGENT_RELAY_UNPAIRED_MS - 1);
    await relays.relay(slot).alarm();
    expect(shim.closed).toBeNull();

    vi.setSystemTime(START + AGENT_RELAY_UNPAIRED_MS);
    await relays.relay(slot).alarm();
    expect(shim.closed).toEqual({
      code: AGENT_RELAY_CLOSE.expired,
      reason: 'slot-expired'
    });
    const late = await claim(relays, slot);
    expect(late.status).toBe(404);
    expect(await code(late)).toBe('AGENT_RELAY_SLOT_UNAVAILABLE');
    // A leaked link cannot be replayed through a new shim on the same slot.
    const reopened = await relays.relay(slot).fetch(request('shim', slot));
    expect(reopened.status).toBe(409);

    // The tombstone goes after a day.
    vi.setSystemTime(
      START + AGENT_RELAY_UNPAIRED_MS + AGENT_RELAY_SLOT_TOMBSTONE_MS
    );
    await relays.relay(slot).alarm();
    expect(relays.relayContexts.get(slot)!.values.size).toBe(0);
    expect(relays.relayContexts.get(slot)!.alarm()).toBeNull();
  });

  it('refuses a claim that arrives after expiry even before the alarm runs', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(6);
    const shim = await openShim(relays, slot);
    vi.setSystemTime(START + AGENT_RELAY_UNPAIRED_MS + 1);
    const response = await claim(relays, slot);
    expect(response.status).toBe(404);
    expect(shim.closed?.code).toBe(AGENT_RELAY_CLOSE.expired);
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 0
    });
  });

  it('refuses a claim of a slot whose shim already left', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(7);
    const shim = await openShim(relays, slot);
    await clientCloses(relays, slot, shim);
    const response = await claim(relays, slot);
    expect(response.status).toBe(404);
  });
});

describe('agent relay forwarding', () => {
  it('forwards each frame unchanged, in order, in both directions', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(10);
    const { shim, tab } = await pair(relays, slot);

    const hello = frame(1252, 1);
    const reply = frame(1188, 2);
    const finish = frame(35, 3);
    const data = [frame(4096, 4), frame(27, 5), frame(70_000, 6)];
    const helloCopy = new Uint8Array(hello.slice(0));
    await deliver(relays, slot, shim, hello);
    await deliver(relays, slot, tab, reply);
    await deliver(relays, slot, shim, finish);
    for (const entry of data) await deliver(relays, slot, tab, entry);

    expect(tab.frames()).toEqual([hello, finish]);
    expect(shim.frames()).toEqual([reply, ...data]);
    // The very bytes the sender handed over: not copied, not altered.
    expect(tab.frames()[0]).toBe(hello);
    expect(new Uint8Array(tab.frames()[0]!)).toEqual(helloCopy);
  });

  it('keeps order when a reservation round trip is in flight', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(11);
    const { shim, tab } = await pair(relays, slot, 'user_a', {
      sessions: 1,
      monthlyBytes: 64 * 1024 * 1024
    });
    // The first claim reserved 8 MiB; two full frames need another round.
    const frames = [
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 1),
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 2),
      frame(100, 3),
      frame(200, 4)
    ];
    await Promise.all(
      frames.map((entry) => deliver(relays, slot, shim, entry))
    );
    expect(tab.frames()).toEqual(frames);
    expect(shim.closed).toBeNull();
  });

  it('forwards a frame at the protocol cap and ends the session above it', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(12);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);

    expect(AGENT_RELAY_MAX_FRAME_BYTES).toBe(4 * 1024 * 1024 + 27);
    const largest = frame(AGENT_RELAY_MAX_FRAME_BYTES);
    await deliver(relays, slot, shim, largest);
    expect(tab.frames()).toEqual([largest]);

    await deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES + 1));
    expect(shim.frames()).toEqual([]);
    for (const socket of [shim, tab]) {
      expect(socket.closed).toEqual({
        code: AGENT_RELAY_CLOSE.frameTooLarge,
        reason: 'frame-too-large'
      });
    }
    expect((await relays.account('user_a').usageNow()).sessions).toBe(0);
  });

  it('refuses text messages and any frame before a tab claims the slot', async () => {
    const relays = new RelayNamespaces();
    const early = slotId(13);
    const shim = await openShim(relays, early);
    await deliver(relays, early, shim, frame(1252));
    expect(shim.closed).toEqual({
      code: AGENT_RELAY_CLOSE.protocol,
      reason: 'not-paired'
    });

    const slot = slotId(14);
    const paired = await pair(relays, slot);
    await deliver(relays, slot, paired.tab, '{"jsonrpc":"2.0"}');
    expect(paired.shim.frames()).toEqual([]);
    expect(paired.tab.closed?.code).toBe(AGENT_RELAY_CLOSE.protocol);
    expect(paired.shim.closed?.code).toBe(AGENT_RELAY_CLOSE.protocol);
  });

  it('never stores or logs a frame', async () => {
    const consoleCalls = (
      ['log', 'info', 'debug', 'warn', 'error'] as const
    ).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const relays = new RelayNamespaces();
    const slot = slotId(15);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const marker = 'OPENZCAD-SECRET-FRAME-MARKER';
    const payload = new TextEncoder().encode(marker.repeat(400)).buffer;
    for (let index = 0; index < 20; index += 1) {
      await deliver(relays, slot, index % 2 ? tab : shim, payload.slice(0));
    }
    // Hibernation and the alarm persist nothing more.
    relays.hibernate(slot);
    vi.setSystemTime(START + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    await clientCloses(relays, slot, shim);

    const contexts = [
      relays.relayContexts.get(slot)!,
      relays.accountContexts.get('user_a')!
    ];
    for (const context of contexts) {
      for (const write of context.writes) {
        // `refunds` (the slot's owed bytes) and `refund:<id>` (the ids the
        // account applied) hold counts and random ids only.
        expect(
          ['slot', 'refunds', 'account', 'sessions', 'usage'].includes(
            write.key
          ) || /^refund:[0-9a-f-]{36}$/.test(write.key)
        ).toBe(true);
        const serialized = JSON.stringify(write.value);
        expect(serialized).not.toContain(marker);
        expect(serialized.length).toBeLessThan(400);
        expect(containsBinary(write.value)).toBe(false);
      }
    }
    // The session's end records the unspent allowance it owes with the
    // ended record, and drops it once the account acknowledges it.
    expect(relays.relayContexts.get(slot)!.writes.map((w) => w.key)).toEqual([
      'slot',
      'slot',
      'refunds',
      'slot'
    ]);
    expect(relays.relayContexts.get(slot)!.values.has('refunds')).toBe(false);
    for (const spy of consoleCalls) expect(spy).not.toHaveBeenCalled();
    expect(tab.frames()).toHaveLength(10);
  });

  it('keeps forwarding across hibernation with the same budget', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(16);
    const { shim, tab } = await pair(relays, slot);
    await deliver(relays, slot, shim, frame(1000));
    relays.hibernate(slot);
    await deliver(relays, slot, tab, frame(2000));
    expect(shim.frames()).toHaveLength(1);
    await clientCloses(relays, slot, tab);
    // Only what crossed is charged once the session returns its allowance
    // (the 1000-byte frame at the 1 KiB floor).
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MIN_FRAME_CHARGE_BYTES + 2000
    });
  });
});

describe('agent relay session end', () => {
  it('ends both sides when either closes and releases the session', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(20);
    const { shim, tab } = await pair(relays, slot);
    expect((await relays.account('user_a').usageNow()).sessions).toBe(1);
    await clientCloses(relays, slot, tab);
    expect(shim.closed).toEqual({
      code: AGENT_RELAY_CLOSE.peerClosed,
      reason: 'peer-closed'
    });
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 0
    });
    const reclaimed = await claim(relays, slot);
    expect(reclaimed.status).toBe(404);
  });

  it('forwards what a closing shim sent before ending the session', async () => {
    // The channel's authenticated close is the last frame before a
    // socket close: the peer must get it even when forwarding it waits on
    // a reservation round trip while the close event arrives.
    const relays = new RelayNamespaces();
    const slot = slotId(26);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const frames = [
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 1),
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 2),
      frame(100, 3)
    ];
    const sent = frames.map((entry) => deliver(relays, slot, shim, entry));
    await Promise.all([...sent, clientCloses(relays, slot, shim)]);
    expect(tab.frames()).toEqual(frames);
    expect(tab.closed).toEqual({
      code: AGENT_RELAY_CLOSE.peerClosed,
      reason: 'peer-closed'
    });
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes:
        2 * AGENT_RELAY_MAX_FRAME_BYTES + AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
  });

  it('forwards and charges what a closing tab sent before ending the session', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(27);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const frames = [
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 4),
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 5),
      frame(100, 6)
    ];
    const sent = frames.map((entry) => deliver(relays, slot, tab, entry));
    await Promise.all([...sent, clientCloses(relays, slot, tab)]);
    expect(shim.frames()).toEqual(frames);
    expect(shim.closed).toEqual({
      code: AGENT_RELAY_CLOSE.peerClosed,
      reason: 'peer-closed'
    });
    // Charged for what crossed, the unspent rest returned.
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes:
        2 * AGENT_RELAY_MAX_FRAME_BYTES + AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
  });

  it('drops a frame for a closing end without cutting what that end sent', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(28);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const toShim = frame(300, 7);
    const lastFromShim = frame(100, 8);
    // Queued in this order: the tab's frame, then the shim's last frame,
    // then the shim closes (and is gone from the live list at once).
    await Promise.all([
      deliver(relays, slot, tab, toShim),
      deliver(relays, slot, shim, lastFromShim),
      clientCloses(relays, slot, shim)
    ]);
    expect(tab.frames()).toEqual([lastFromShim]);
    expect(shim.frames()).toEqual([]);
    expect(tab.closed).toEqual({
      code: AGENT_RELAY_CLOSE.peerClosed,
      reason: 'peer-closed'
    });
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
  });

  it('drops a refused frame for a closing end without cutting its last frame', async () => {
    const relays = new RelayNamespaces();
    const limits = { sessions: 1, monthlyBytes: 3000 };
    const slot = slotId(31);
    const { shim, tab } = await pair(relays, slot, 'user_a', limits);
    await deliver(relays, slot, tab, frame(1900, 14));
    // 1,100 bytes left: the shim's last frame fits, a 1,500-byte frame
    // to the shim needs a reservation the spent month refuses.
    const account = relays.account('user_a');
    const reserve = account.reserve.bind(account);
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spy = vi
      .spyOn(account, 'reserve')
      .mockImplementation(async (...args: Parameters<typeof reserve>) => {
        started();
        await gate;
        return reserve(...args);
      });
    try {
      const toShim = deliver(relays, slot, tab, frame(1500, 15));
      const last = frame(100, 16);
      const fromShim = deliver(relays, slot, shim, last);
      await inFlight;
      // The shim closes while the reservation is in flight.
      const closing = clientCloses(relays, slot, shim);
      release();
      await Promise.all([toShim, fromShim, closing]);
      expect(tab.frames()).toEqual([last]);
      expect(tab.closed).toEqual({
        code: AGENT_RELAY_CLOSE.peerClosed,
        reason: 'peer-closed'
      });
      expect(await relays.account('user_a').usageNow()).toEqual({
        sessions: 0,
        bytes: 1900 + AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('ends a session whose close drain stalls, from the alarm', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(32);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const account = relays.account('user_a');
    // A reservation that never settles holds the drain.
    const spy = vi
      .spyOn(account, 'reserve')
      .mockImplementation(() => new Promise(() => {}));
    try {
      void deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES, 17));
      void deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES, 18));
      const scheduled = nextAlarm(relays, slot);
      const closedAt = Date.now();
      void clientCloses(relays, slot, shim);
      // The close itself schedules the deadline; nothing else wakes the
      // object sooner than the session's own two-minute check.
      expect(await scheduled).toBe(closedAt + AGENT_RELAY_CLOSE_DRAIN_MS);
      await relays.relay(slot).alarm();
      expect(tab.closed).toBeNull();
      vi.setSystemTime(closedAt + AGENT_RELAY_CLOSE_DRAIN_MS);
      await relays.relay(slot).alarm();
      expect(tab.closed).toEqual({
        code: AGENT_RELAY_CLOSE.peerClosed,
        reason: 'peer-gone'
      });
      expect(await relays.account('user_a').usageNow()).toMatchObject({
        sessions: 0
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('ends a session whose closing tab stalls, from the alarm', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(33);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const account = relays.account('user_a');
    const spy = vi
      .spyOn(account, 'reserve')
      .mockImplementation(() => new Promise(() => {}));
    try {
      // The tab's second frame waits on a reservation that never settles,
      // then the tab closes; the shim stays open and the session is fresh.
      void deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 19));
      void deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 20));
      const scheduled = nextAlarm(relays, slot);
      const closedAt = Date.now();
      void clientCloses(relays, slot, tab);
      expect(await scheduled).toBe(closedAt + AGENT_RELAY_CLOSE_DRAIN_MS);
      vi.setSystemTime(closedAt + AGENT_RELAY_CLOSE_DRAIN_MS);
      await relays.relay(slot).alarm();
      expect(shim.closed).toEqual({
        code: AGENT_RELAY_CLOSE.peerClosed,
        reason: 'peer-gone'
      });
      expect(await relays.account('user_a').usageNow()).toMatchObject({
        sessions: 0
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('returns a grant for a closing end even when refunds fail mid-session', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(34);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const account = relays.account('user_a');
    const reserve = account.reserve.bind(account);
    const refund = account.refund.bind(account);
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const granted: number[] = [];
    const reserveSpy = vi
      .spyOn(account, 'reserve')
      .mockImplementation(async (...args: Parameters<typeof reserve>) => {
        started();
        await gate;
        const grant = await reserve(...args);
        granted.push(grant.granted);
        return grant;
      });
    // The account is unreachable for refunds until the session has ended.
    const refundSpy = vi
      .spyOn(account, 'refund')
      .mockImplementation(async (...args: Parameters<typeof refund>) => {
        const record = relays.relayContexts.get(slot)!.values.get('slot') as {
          state: string;
        };
        if (record.state !== 'ended') throw new Error('unavailable');
        return refund(...args);
      });
    try {
      // The first frame fits the claim's reservation; the second needs more.
      const toShim = [
        deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 21)),
        deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 22))
      ];
      const last = frame(100, 23);
      const fromShim = deliver(relays, slot, shim, last);
      await inFlight;
      // The shim closes while the reservation is in flight; it is granted.
      const closing = clientCloses(relays, slot, shim);
      release();
      await Promise.all([...toShim, fromShim, closing]);
      expect(granted).toEqual([AGENT_RELAY_RESERVATION_BYTES]);
      expect(shim.frames()).toHaveLength(1);
      expect(tab.frames()).toEqual([last]);
      expect(tab.closed).toEqual({
        code: AGENT_RELAY_CLOSE.peerClosed,
        reason: 'peer-closed'
      });
      // Only what crossed stays charged.
      expect(await relays.account('user_a').usageNow()).toEqual({
        sessions: 0,
        bytes: AGENT_RELAY_MAX_FRAME_BYTES + AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
      });
    } finally {
      reserveSpy.mockRestore();
      refundSpy.mockRestore();
    }
  });

  it('returns the allowance when both ends close while frames drain', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(29);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    await Promise.all([
      deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 9)),
      deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 10)),
      clientCloses(relays, slot, tab),
      clientCloses(relays, slot, shim)
    ]);
    // Nothing crossed (its receiver had closed), so nothing is charged.
    expect(shim.frames()).toEqual([]);
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 0
    });
  });

  it('lets an alarm during a close drain leave the close to end it', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(30);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    const frames = [
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 11),
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 12),
      frame(100, 13)
    ];
    const sent = frames.map((entry) => deliver(relays, slot, shim, entry));
    const closing = clientCloses(relays, slot, shim);
    await relays.relay(slot).alarm();
    await Promise.all([...sent, closing]);
    expect(tab.frames()).toEqual(frames);
    expect(tab.closed).toEqual({
      code: AGENT_RELAY_CLOSE.peerClosed,
      reason: 'peer-closed'
    });
  });

  it('releases the allowance once when two ends overlap', async () => {
    const relays = new RelayNamespaces();
    const first = await pair(relays, slotId(24), 'user_a', PREMIUM);
    await deliver(relays, slotId(24), first.shim, frame(5000));
    await clientCloses(relays, slotId(24), first.tab);
    expect((await relays.account('user_a').usageNow()).bytes).toBe(5000);

    const slot = slotId(25);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    tab.readyState = 3;
    await Promise.all([
      relays.relay(slot).webSocketClose(tab as unknown as WebSocket),
      deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES + 1)),
      relays.relay(slot).webSocketClose(tab as unknown as WebSocket)
    ]);
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 5000
    });
  });

  it('ends a session after thirty minutes without a frame', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(21);
    const { shim, tab } = await pair(relays, slot);
    const context = relays.relayContexts.get(slot)!;

    vi.setSystemTime(START + 20 * 60_000);
    await deliver(relays, slot, shim, frame(64));
    vi.setSystemTime(START + AGENT_RELAY_IDLE_MS + 60_000);
    await relays.relay(slot).alarm();
    expect(tab.closed).toBeNull();
    expect(context.alarm()).toBeLessThanOrEqual(
      START + 20 * 60_000 + AGENT_RELAY_IDLE_MS
    );

    vi.setSystemTime(START + 20 * 60_000 + AGENT_RELAY_IDLE_MS);
    await relays.relay(slot).alarm();
    for (const socket of [shim, tab]) {
      expect(socket.closed).toEqual({
        code: AGENT_RELAY_CLOSE.expired,
        reason: 'idle'
      });
    }
    expect((await relays.account('user_a').usageNow()).sessions).toBe(0);
  });

  it('ends a session whose claiming sign-in is no longer live', async () => {
    let live = true;
    const relays = new RelayNamespaces({
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => (live ? { live: 1 } : null)
          })
        })
      }
    });
    const slot = slotId(22);
    const { shim, tab } = await pair(relays, slot, 'user_a', FREE, {
      table: 'auth_sessions',
      tokenHash: 'a'.repeat(64)
    });
    vi.setSystemTime(START + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect(tab.closed).toBeNull();

    live = false;
    vi.setSystemTime(START + 2 * AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    for (const socket of [shim, tab]) {
      expect(socket.closed).toEqual({
        code: AGENT_RELAY_CLOSE.sessionEnded,
        reason: 'session-ended'
      });
    }
  });

  it('keeps the drain deadline when a close lands during the session check', async () => {
    let checking!: () => void;
    const checkStarted = new Promise<void>((resolve) => (checking = resolve));
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let paired = false;
    const relays = new RelayNamespaces({
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => {
              // The claim's own check answers at once.
              if (!paired) return { live: 1 };
              checking();
              await answered;
              return { live: 1 };
            }
          })
        })
      }
    });
    const slot = slotId(38);
    const { tab } = await pair(relays, slot, 'user_a', PREMIUM, {
      table: 'auth_sessions',
      tokenHash: 'a'.repeat(64)
    });
    paired = true;
    const account = relays.account('user_a');
    const spy = vi
      .spyOn(account, 'reserve')
      .mockImplementation(() => new Promise(() => {}));
    try {
      vi.setSystemTime(START + AGENT_RELAY_SESSION_RECHECK_MS);
      const alarm = relays.relay(slot).alarm();
      await checkStarted;
      // While the database answers, the tab sends a frame whose reservation
      // stalls and closes, which sets the drain deadline.
      void deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 24));
      void deliver(relays, slot, tab, frame(AGENT_RELAY_MAX_FRAME_BYTES, 25));
      const scheduled = nextAlarm(relays, slot);
      const closedAt = Date.now();
      void clientCloses(relays, slot, tab);
      expect(await scheduled).toBe(closedAt + AGENT_RELAY_CLOSE_DRAIN_MS);
      answer();
      await alarm;
      expect(relays.relayContexts.get(slot)!.alarm()).toBe(
        closedAt + AGENT_RELAY_CLOSE_DRAIN_MS
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('ends a paired slot whose sockets vanished without a close event', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(23);
    const { shim, tab } = await pair(relays, slot);
    shim.readyState = 3;
    tab.readyState = 3;
    vi.setSystemTime(START + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect((await relays.account('user_a').usageNow()).sessions).toBe(0);
  });
});

describe('agent relay budgets', () => {
  it('allows one concurrent session on Free and three on Premium', async () => {
    const relays = new RelayNamespaces();
    await pair(relays, slotId(30), 'user_free', FREE);
    await openShim(relays, slotId(31));
    const second = await claim(relays, slotId(31), 'user_free', FREE);
    expect(second.status).toBe(429);
    expect(await code(second)).toBe('AGENT_RELAY_SESSION_LIMIT');
    // The refused claim leaves the slot open for another account.
    expect((await claim(relays, slotId(31), 'user_other', FREE)).status).toBe(
      101
    );

    for (const seed of [32, 33, 34]) {
      await pair(relays, slotId(seed), 'user_premium', PREMIUM);
    }
    await openShim(relays, slotId(35));
    const fourth = await claim(relays, slotId(35), 'user_premium', PREMIUM);
    expect(fourth.status).toBe(429);

    // Ending one frees its place.
    const firstShim = relays.relayContexts
      .get(slotId(32))!
      .sockets.find((socket) => socket.tags.includes('shim'))!;
    await clientCloses(relays, slotId(32), firstShim);
    expect(
      (await claim(relays, slotId(35), 'user_premium', PREMIUM)).status
    ).toBe(101);
  });

  it('drops a listed session whose slot no longer holds it', async () => {
    const relays = new RelayNamespaces();
    const first = await pair(relays, slotId(36), 'user_a', FREE);
    // The slot lost both sockets without running its close handler.
    first.shim.readyState = 3;
    first.tab.readyState = 3;
    await openShim(relays, slotId(37));
    expect((await claim(relays, slotId(37), 'user_a', FREE)).status).toBe(101);
    expect((await relays.account('user_a').usageNow()).sessions).toBe(1);
  });

  it('ends the session when the monthly byte budget runs out', async () => {
    const relays = new RelayNamespaces();
    const limits = { sessions: 1, monthlyBytes: 3000 };
    const slot = slotId(40);
    const { shim, tab } = await pair(relays, slot, 'user_a', limits);
    expect((await relays.account('user_a').usageNow()).bytes).toBe(3000);

    await deliver(relays, slot, shim, frame(1252));
    await deliver(relays, slot, tab, frame(1188));
    await deliver(relays, slot, shim, frame(1000));
    expect(tab.frames()).toHaveLength(1);
    expect(shim.frames()).toHaveLength(1);
    for (const socket of [shim, tab]) {
      expect(socket.closed).toEqual({
        code: AGENT_RELAY_CLOSE.budgetExhausted,
        reason: 'budget-exhausted'
      });
    }
    // The unspent 560 bytes went back; what crossed stays charged.
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 2440
    });

    // A spent month refuses the claim itself.
    const spent = { sessions: 1, monthlyBytes: 2440 };
    await openShim(relays, slotId(41));
    const refused = await claim(relays, slotId(41), 'user_a', spent);
    expect(refused.status).toBe(429);
    expect(await code(refused)).toBe('AGENT_RELAY_BUDGET_EXHAUSTED');
    expect((await relays.account('user_a').usageNow()).sessions).toBe(0);

    // The next UTC month starts over.
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 0, 1));
    await openShim(relays, slotId(42));
    expect((await claim(relays, slotId(42), 'user_a', spent)).status).toBe(101);
  });

  it('reserves in chunks and charges only what crossed', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(43);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    expect((await relays.account('user_a').usageNow()).bytes).toBe(
      AGENT_RELAY_RESERVATION_BYTES
    );
    const sizes = [
      AGENT_RELAY_MAX_FRAME_BYTES,
      AGENT_RELAY_MAX_FRAME_BYTES,
      100
    ];
    for (const size of sizes) await deliver(relays, slot, shim, frame(size));
    await clientCloses(relays, slot, tab);
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: sizes.reduce(
        (sum, size) => sum + Math.max(size, AGENT_RELAY_MIN_FRAME_CHARGE_BYTES),
        0
      )
    });
  });

  it('ends the session on a message shorter than any channel message', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(45);
    const { shim, tab } = await pair(relays, slot);
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MIN_FRAME_BYTES));
    expect(tab.frames()).toHaveLength(1);
    await deliver(relays, slot, shim, new ArrayBuffer(0));
    expect(tab.frames()).toHaveLength(1);
    expect(shim.closed).toEqual({
      code: AGENT_RELAY_CLOSE.protocol,
      reason: 'frame-too-small'
    });
    // The 27-byte frame counted the 1 KiB floor.
    expect((await relays.account('user_a').usageNow()).bytes).toBe(
      AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    );
  });

  it('funds frames from the new month once the month has closed', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 59, 0));
    const relays = new RelayNamespaces();
    const slot = slotId(46);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 0, 1));
    expect((await relays.account('user_a').usageNow()).bytes).toBe(0);
    // December's unspent reservation does not carry this frame.
    await deliver(relays, slot, shim, frame(2048));
    expect(tab.frames()).toHaveLength(1);
    expect((await relays.account('user_a').usageNow()).bytes).toBe(
      AGENT_RELAY_RESERVATION_BYTES
    );
    await clientCloses(relays, slot, tab);
    expect((await relays.account('user_a').usageNow()).bytes).toBe(2048);
  });

  it('tops up a short allowance with only what the frame lacks', async () => {
    const relays = new RelayNamespaces();
    const MIB = 1024 * 1024;
    const limits = {
      sessions: 3,
      monthlyBytes: 2 * AGENT_RELAY_RESERVATION_BYTES + MIB
    };
    const first = await pair(relays, slotId(47), 'user_a', limits);
    await pair(relays, slotId(48), 'user_a', limits);
    // Two claims took 16 MiB: 1 MiB of the month is left.
    await deliver(relays, slotId(47), first.shim, frame(4 * MIB));
    await deliver(relays, slotId(47), first.shim, frame(2 * MIB));
    // 2 MiB left on the socket and 1 MiB in the account cover 3 MiB.
    await deliver(relays, slotId(47), first.shim, frame(3 * MIB));
    expect(first.tab.frames()).toHaveLength(3);
    expect(first.shim.closed).toBeNull();
  });

  it('clears an idle account record once its month has closed', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(44);
    const { tab } = await pair(relays, slot);
    await clientCloses(relays, slot, tab);
    const context = relays.accountContexts.get('user_a')!;
    expect(context.alarm()).toBe(Date.UTC(2027, 0, 1));
    vi.setSystemTime(Date.UTC(2027, 0, 1));
    await relays.account('user_a').alarm();
    expect(context.values.size).toBe(0);
  });

  it('forgets an erased account, whatever its ending session still reports', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(45);
    const { shim, tab } = await pair(relays, slot);
    await deliver(relays, slot, shim, frame(4096));
    const account = relays.account('user_a');
    expect(await account.usageNow()).toMatchObject({ sessions: 1 });

    await account.erase('user_a');
    const context = relays.accountContexts.get('user_a')!;
    expect(context.values.size).toBe(0);
    expect(context.alarm()).toBeNull();

    // The open session's next reservation ends it as signed out, not as out
    // of allowance. That, its refund and its release store nothing, and its
    // slot owes no retry.
    const large = AGENT_RELAY_MAX_FRAME_BYTES;
    await deliver(relays, slot, shim, frame(large));
    expect(tab.closed).toBeNull();
    await deliver(relays, slot, shim, frame(large));
    expect(tab.closed).toEqual({
      code: AGENT_RELAY_CLOSE.sessionEnded,
      reason: 'session-ended'
    });
    expect(context.values.size).toBe(0);
    expect(context.alarm()).toBeNull();
    expect(relays.relayContexts.get(slot)!.values.has('refunds')).toBe(false);
    await account.erase('user_a');

    // The same account can connect an agent again after signing in.
    await pair(relays, slotId(46));
    expect(await account.usageNow()).toMatchObject({ sessions: 1 });
  });

  it('erases an account whose claim is still being admitted', async () => {
    let answer!: (row: { live: number }) => void;
    const checked = new Promise<{ live: number }>((resolve) => {
      answer = resolve;
    });
    const relays = new RelayNamespaces({
      DB: { prepare: () => ({ bind: () => ({ first: () => checked }) }) }
    });
    const account = relays.account('user_a');
    const admitted = account.admit('user_a', slotId(48), 1, {
      table: 'auth_sessions',
      tokenHash: 'a'.repeat(64)
    });
    // The claim read its sign-in as live just before the deletion began.
    const erased = account.erase('user_a');
    answer({ live: 1 });
    await Promise.all([admitted, erased]);
    expect(relays.accountContexts.get('user_a')!.values.size).toBe(0);
  });

  it('clears the month-start alarm with the account', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(49);
    const { tab } = await pair(relays, slot);
    await clientCloses(relays, slot, tab);
    const context = relays.accountContexts.get('user_a')!;
    expect(context.alarm()).not.toBeNull();
    await relays.account('user_a').erase('user_a');
    expect(context.alarm()).toBeNull();
  });

  it('refuses a claim it cannot check, or of another account', async () => {
    const account = new RelayNamespaces().account('user_a');
    await expect(
      account.admit('user_a', slotId(50), 1, {
        table: 'auth_sessions',
        tokenHash: 'a'.repeat(64)
      })
    ).rejects.toThrow('no longer signed in');
    expect(await account.admit('user_a', slotId(50), 1)).toBe(true);
    await expect(account.admit('user_b', slotId(51), 1)).rejects.toThrow(
      'account mismatch'
    );
  });

  it('starts no record for a claim whose sign-in ended on the way', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let live = true;
    const relays = new RelayNamespaces({
      DB: {
        prepare: () => ({
          bind: () => ({ first: async () => (live ? { live: 1 } : null) })
        })
      }
    });
    const credential = {
      table: 'auth_sessions' as const,
      tokenHash: 'a'.repeat(64)
    };
    const slot = slotId(47);
    await openShim(relays, slot);
    live = false;
    const refused = await claim(relays, slot, 'user_a', FREE, credential);
    expect(refused.status).toBe(503);
    expect(relays.accountContexts.get('user_a')!.values.size).toBe(0);
    live = true;
    expect((await claim(relays, slot, 'user_a', FREE, credential)).status).toBe(
      101
    );
  });
});

function containsBinary(value: unknown): boolean {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return true;
  if (value && typeof value === 'object') {
    return Object.values(value).some(containsBinary);
  }
  return false;
}
describe('agent relay budgets across midnight', () => {
  const MIB = 1024 * 1024;
  const DECEMBER_END = Date.UTC(2026, 11, 31, 23, 59, 59);
  const JANUARY = Date.UTC(2027, 0, 1, 0, 0, 1);

  /** The month closes while the account answers a reservation. */
  function closeMonthDuring(
    relays: RelayNamespaces,
    when: 'before' | 'after',
    times = 1
  ): void {
    const account = relays.account('user_a');
    const reserve = account.reserve.bind(account);
    let remaining = times;
    vi.spyOn(account, 'reserve').mockImplementation(async (...args) => {
      const moves = remaining > 0;
      remaining -= 1;
      if (moves && when === 'before') vi.setSystemTime(JANUARY);
      const grant = await reserve(...args);
      if (moves && when === 'after') vi.setSystemTime(JANUARY);
      return grant;
    });
  }

  it('does not forward on a grant whose month closed during the round trip', async () => {
    vi.setSystemTime(DECEMBER_END);
    const relays = new RelayNamespaces();
    const slot = slotId(60);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES));
    closeMonthDuring(relays, 'after');
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES));
    expect(tab.frames()).toHaveLength(2);
    // January funded the second frame.
    expect((await relays.account('user_a').usageNow()).bytes).toBe(
      AGENT_RELAY_RESERVATION_BYTES
    );
  });

  it('asks the new month when the closed month refused', async () => {
    vi.setSystemTime(DECEMBER_END);
    const relays = new RelayNamespaces();
    const slot = slotId(61);
    const limits = { sessions: 1, monthlyBytes: AGENT_RELAY_RESERVATION_BYTES };
    const { shim, tab } = await pair(relays, slot, 'user_a', limits);
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES));
    closeMonthDuring(relays, 'after');
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES));
    expect(tab.frames()).toHaveLength(2);
    expect(shim.closed).toBeNull();
  });

  it('returns a new-month grant when the frame still cannot be covered', async () => {
    vi.setSystemTime(DECEMBER_END);
    const relays = new RelayNamespaces();
    const slot = slotId(62);
    const limits = { sessions: 1, monthlyBytes: 3 * MIB };
    const { shim, tab } = await pair(relays, slot, 'user_a', limits);
    await deliver(relays, slot, shim, frame(MIB));
    closeMonthDuring(relays, 'before');
    // 2 MiB of December is left; January grants its 3 MiB, then nothing.
    await deliver(relays, slot, shim, frame(4 * MIB));
    expect(tab.frames()).toHaveLength(1);
    expect(shim.closed?.code).toBe(AGENT_RELAY_CLOSE.budgetExhausted);
    expect(await relays.account('user_a').usageNow()).toEqual({
      sessions: 0,
      bytes: 0
    });
  });
});

describe('agent relay durable refunds', () => {
  interface StoredRefund {
    id: string;
    accountId: string;
    period: string;
    bytes: number;
    attempts: number;
  }

  function pendingRefunds(
    relays: RelayNamespaces,
    slot: string
  ): StoredRefund[] | undefined {
    return relays.relayContexts.get(slot)!.values.get('refunds') as
      StoredRefund[] | undefined;
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  /**
   * For each refund the slot first records: whether the alarm that retries
   * it was set in the same synchronous step (writes with no await between
   * them land together, so a restart cannot keep one without the other),
   * and for what time.
   */
  function refundRecords(
    relays: RelayNamespaces,
    slot: string
  ): Map<string, { alarmed: boolean; alarm: number | null }> {
    const { storage } = relays.relayContexts.get(slot)!.context as {
      storage: {
        put(key: string, value: unknown): Promise<void>;
        setAlarm(time: number): Promise<void>;
      };
    };
    const put = storage.put.bind(storage);
    const setAlarm = storage.setAlarm.bind(storage);
    const records = new Map<
      string,
      { alarmed: boolean; alarm: number | null }
    >();
    let step: string[] = [];
    storage.put = (key, value) => {
      if (key === 'refunds') {
        const added = (value as StoredRefund[])
          .map((entry) => entry.id)
          .filter((id) => !records.has(id));
        for (const id of added)
          records.set(id, { alarmed: false, alarm: null });
        step = added;
        queueMicrotask(() => {
          if (step === added) step = [];
        });
      }
      return put(key, value);
    };
    storage.setAlarm = (time) => {
      for (const id of step) records.set(id, { alarmed: true, alarm: time });
      return setAlarm(time);
    };
    return records;
  }

  it('retries a refund the account did not acknowledge until it does', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(70);
    const { shim, tab } = await pair(relays, slot);
    await deliver(relays, slot, shim, frame(1000));
    const account = relays.account('user_a');
    const refund = vi
      .spyOn(account, 'refund')
      .mockRejectedValueOnce(new Error('unavailable'));
    await clientCloses(relays, slot, tab);
    expect(refund).toHaveBeenCalledTimes(1);
    // The whole reservation is still charged, and owed back durably.
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_RESERVATION_BYTES
    });
    expect(pendingRefunds(relays, slot)).toEqual([
      expect.objectContaining({
        accountId: 'user_a',
        period: '2026-12',
        bytes:
          AGENT_RELAY_RESERVATION_BYTES - AGENT_RELAY_MIN_FRAME_CHARGE_BYTES,
        attempts: 1
      })
    ]);
    const context = relays.relayContexts.get(slot)!;
    expect(context.alarm()).toBe(START + AGENT_RELAY_REFUND_RETRY_MS);

    // The object restarts before the retry; the refund is in its storage.
    relays.hibernate(slot);
    vi.setSystemTime(START + AGENT_RELAY_REFUND_RETRY_MS);
    await relays.relay(slot).alarm();
    expect(refund).toHaveBeenCalledTimes(2);
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
    expect(context.values.has('refunds')).toBe(false);
    expect(context.alarm()).toBe(START + AGENT_RELAY_SLOT_TOMBSTONE_MS);
  });

  it('credits a retried refund once when its acknowledgement was lost', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(71);
    const { shim, tab } = await pair(relays, slot);
    await deliver(relays, slot, shim, frame(1000));
    const account = relays.account('user_a');
    const original = account.refund.bind(account);
    const refund = vi
      .spyOn(account, 'refund')
      .mockImplementationOnce(async (...args: Parameters<typeof original>) => {
        // Applied, but the answer never reaches the slot.
        await original(...args);
        throw new Error('lost');
      });
    await clientCloses(relays, slot, tab);
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
    expect(pendingRefunds(relays, slot)).toHaveLength(1);

    vi.setSystemTime(START + AGENT_RELAY_REFUND_RETRY_MS);
    await relays.relay(slot).alarm();
    expect(refund).toHaveBeenCalledTimes(2);
    // The same id both times, and the account applied it once: a second
    // credit would have taken the month below what crossed.
    const [first, second] = refund.mock.calls;
    expect(first![3]).toEqual(expect.any(String));
    expect(second![3]).toBe(first![3]);
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MIN_FRAME_CHARGE_BYTES
    });
    expect(pendingRefunds(relays, slot)).toBeUndefined();
  });

  it('returns a grant that arrives after the session ended, retrying a failed refund', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(72);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES, 1));
    const account = relays.account('user_a');
    const reserve = account.reserve.bind(account);
    const refund = account.refund.bind(account);
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(account, 'reserve').mockImplementation(
      async (...args: Parameters<typeof reserve>) => {
        // Granted at once; the answer reaches the slot only after its end.
        const grant = await reserve(...args);
        started();
        await gate;
        return grant;
      }
    );
    let refunds = 0;
    const refundSpy = vi
      .spyOn(account, 'refund')
      .mockImplementation(async (...args: Parameters<typeof refund>) => {
        refunds += 1;
        // The session's own refund lands; the late grant's first does not.
        if (refunds === 2) throw new Error('unavailable');
        return refund(...args);
      });
    // The second frame needs a new reservation, which is still running
    // when the session ends.
    const sending = deliver(
      relays,
      slot,
      shim,
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 2)
    );
    await inFlight;
    await deliver(relays, slot, tab, 'not a frame');
    expect(tab.closed?.code).toBe(AGENT_RELAY_CLOSE.protocol);
    release();
    await sending;
    expect(tab.frames()).toHaveLength(1);
    // The late grant is charged and owed back.
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MAX_FRAME_BYTES + AGENT_RELAY_RESERVATION_BYTES
    });
    expect(pendingRefunds(relays, slot)).toEqual([
      expect.objectContaining({
        bytes: AGENT_RELAY_RESERVATION_BYTES,
        attempts: 1
      })
    ]);
    expect(relays.relayContexts.get(slot)!.alarm()).toBe(
      START + AGENT_RELAY_REFUND_RETRY_MS
    );

    vi.setSystemTime(START + AGENT_RELAY_REFUND_RETRY_MS);
    await relays.relay(slot).alarm();
    expect(refundSpy).toHaveBeenCalledTimes(3);
    // Only what crossed stays charged.
    expect(await account.usageNow()).toEqual({
      sessions: 0,
      bytes: AGENT_RELAY_MAX_FRAME_BYTES
    });
    expect(pendingRefunds(relays, slot)).toBeUndefined();
  });

  it('writes each refund with its retry alarm and keeps older refunds on their schedule', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(75);
    const { shim, tab } = await pair(relays, slot, 'user_a', PREMIUM);
    await deliver(relays, slot, shim, frame(AGENT_RELAY_MAX_FRAME_BYTES, 1));
    const records = refundRecords(relays, slot);
    const account = relays.account('user_a');
    const reserve = account.reserve.bind(account);
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(account, 'reserve').mockImplementation(
      async (...args: Parameters<typeof reserve>) => {
        const grant = await reserve(...args);
        started();
        await gate;
        return grant;
      }
    );
    // The account stays unreachable for refunds.
    const refund = vi
      .spyOn(account, 'refund')
      .mockRejectedValue(new Error('unavailable'));
    const sending = deliver(
      relays,
      slot,
      shim,
      frame(AGENT_RELAY_MAX_FRAME_BYTES, 2)
    );
    await inFlight;
    await deliver(relays, slot, tab, 'not a frame');
    // The late grant arrives ten seconds after the session's refund failed.
    vi.setSystemTime(START + 10_000);
    release();
    await sending;

    // Only the new refund was offered at once: the older one keeps its
    // first retry rather than being pushed back by an extra failure.
    expect(refund).toHaveBeenCalledTimes(2);
    expect(pendingRefunds(relays, slot)).toEqual([
      expect.objectContaining({
        bytes: AGENT_RELAY_RESERVATION_BYTES - AGENT_RELAY_MAX_FRAME_BYTES,
        attempts: 1,
        retryAt: START + AGENT_RELAY_REFUND_RETRY_MS
      }),
      expect.objectContaining({
        bytes: AGENT_RELAY_RESERVATION_BYTES,
        attempts: 1,
        retryAt: START + 10_000 + AGENT_RELAY_REFUND_RETRY_MS
      })
    ]);
    expect(relays.relayContexts.get(slot)!.alarm()).toBe(
      START + AGENT_RELAY_REFUND_RETRY_MS
    );
    // Each refund went to storage together with an alarm no later than its
    // retry.
    expect([...records.values()]).toEqual([
      { alarmed: true, alarm: START + AGENT_RELAY_REFUND_RETRY_MS },
      { alarmed: true, alarm: START + AGENT_RELAY_REFUND_RETRY_MS }
    ]);
  });

  it('offers a refund at once only if no earlier pass has tried it', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(76);
    const { tab } = await pair(relays, slot);
    const account = relays.account('user_a');
    const refund = vi
      .spyOn(account, 'refund')
      .mockRejectedValue(new Error('unavailable'));
    await clientCloses(relays, slot, tab);
    const [owed] = pendingRefunds(relays, slot)!;
    expect(owed).toEqual(expect.objectContaining({ attempts: 1 }));
    // A first offer that waited behind the pass which already tried this
    // refund (as one queued behind an alarm's pass does) leaves its backoff.
    const relay = relays.relay(slot) as unknown as {
      flushRefunds(now: readonly string[]): Promise<void>;
    };
    await relay.flushRefunds([owed!.id]);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(pendingRefunds(relays, slot)).toEqual([owed]);
    expect(relays.relayContexts.get(slot)!.alarm()).toBe(
      START + AGENT_RELAY_REFUND_RETRY_MS
    );
  });

  it('keeps the tombstone while a refund is owed, until its month closes', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(73);
    const { tab } = await pair(relays, slot);
    const account = relays.account('user_a');
    const refund = vi
      .spyOn(account, 'refund')
      .mockRejectedValue(new Error('unavailable'));
    await clientCloses(relays, slot, tab);
    const context = relays.relayContexts.get(slot)!;

    vi.setSystemTime(START + AGENT_RELAY_SLOT_TOMBSTONE_MS);
    await relays.relay(slot).alarm();
    expect(refund).toHaveBeenCalledTimes(2);
    expect(context.values.get('slot')).toEqual(
      expect.objectContaining({ state: 'ended' })
    );
    expect(pendingRefunds(relays, slot)).toEqual([
      expect.objectContaining({ attempts: 2 })
    ]);
    // Backing off: twice the first delay after the second failure.
    expect(context.alarm()).toBe(
      START + AGENT_RELAY_SLOT_TOMBSTONE_MS + 2 * AGENT_RELAY_REFUND_RETRY_MS
    );

    // December has closed: it takes no refund, so nothing is owed.
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 0, 1));
    await relays.relay(slot).alarm();
    expect(refund).toHaveBeenCalledTimes(2);
    expect(context.values.size).toBe(0);
    expect(context.alarm()).toBeNull();
  });

  it('applies each refund id once and forgets ids from closed months', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(74);
    const account = relays.account('user_a');
    expect(await account.admit('user_a', slot, 1)).toBe(true);
    await account.reserve('user_a', slot, 1, 5000, FREE.monthlyBytes);
    await account.refund('user_a', '2026-12', 3000, 'refund-a');
    await account.refund('user_a', '2026-12', 3000, 'refund-a');
    expect((await account.usageNow()).bytes).toBe(2000);
    // A different id is a different refund, and none goes below zero.
    await account.refund('user_a', '2026-12', 3000, 'refund-b');
    expect((await account.usageNow()).bytes).toBe(0);

    const context = relays.accountContexts.get('user_a')!;
    expect(context.values.get('refund:refund-a')).toBe('2026-12');
    expect(context.alarm()).toBe(Date.UTC(2027, 0, 1));
    // January's first call, before the month-start alarm runs, leaves that
    // alarm where it is rather than putting off the clean-up a month.
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 0, 1));
    await account.refund('user_a', '2027-01', 1, 'refund-c');
    expect(context.alarm()).toBe(Date.UTC(2027, 0, 1));
    await account.alarm();
    expect(context.alarm()).toBe(Date.UTC(2027, 1, 1));
    // The session is still listed, so the record stays; December's ids go,
    // January's stays.
    expect(context.values.has('sessions')).toBe(true);
    expect(
      [...context.values.keys()].filter((key) => key.startsWith('refund:'))
    ).toEqual(['refund:refund-c']);
  });
});

describe('consent protocol upgrade fences', () => {
  it.each(['shim', 'tab'] as const)(
    'refuses existing old %s sockets after hibernation',
    async (from) => {
      const relays = new RelayNamespaces();
      const slot = slotId(120);
      const { shim, tab } = await pair(relays, slot);
      const context = relays.relayContexts.get(slot)!;
      const row = context.values.get('slot') as Record<string, unknown>;
      delete row.consentProtocol;
      relays.hibernate(slot);
      await deliver(relays, slot, from === 'shim' ? shim : tab, frame(31));
      expect(shim.frames()).toEqual([]);
      expect(tab.frames()).toEqual([]);
      expect(shim.closed?.code).toBe(AGENT_RELAY_CLOSE.protocol);
    }
  );
  it.each(['shim', 'tab'] as const)(
    'does not forward stale in-flight %s work after the final durable read',
    async (from) => {
      const relays = new RelayNamespaces();
      const slot = slotId(122);
      const { shim, tab } = await pair(relays, slot);
      const context = relays.relayContexts.get(slot)!;
      const { storage } = context.context as {
        storage: { get(key: string): Promise<unknown> };
      };
      const get = storage.get.bind(storage);
      let entered!: () => void, release!: () => void;
      const reading = new Promise<void>((r) => {
        entered = r;
      });
      const held = new Promise<void>((r) => {
        release = r;
      });
      storage.get = async (key) => {
        if (key === 'slot') {
          entered();
          await held;
        }
        return get(key);
      };
      const inFlight = deliver(
        relays,
        slot,
        from === 'shim' ? shim : tab,
        frame(31)
      );
      await reading;
      delete (context.values.get('slot') as Record<string, unknown>)
        .consentProtocol;
      release();
      await inFlight;
      expect(shim.frames()).toEqual([]);
      expect(tab.frames()).toEqual([]);
      expect(shim.closed?.code).toBe(AGENT_RELAY_CLOSE.protocol);
    }
  );

  it('fails closed on a durable protocol lookup error', async () => {
    const relays = new RelayNamespaces();
    const slot = slotId(121);
    const { shim, tab } = await pair(relays, slot);
    const context = relays.relayContexts.get(slot)!;
    const { storage } = context.context as {
      storage: { get(key: string): Promise<unknown> };
    };
    const get = storage.get.bind(storage);
    storage.get = (key) =>
      key === 'slot'
        ? Promise.reject(new Error('synthetic lookup failure'))
        : get(key);
    await deliver(relays, slot, tab, frame(31));
    expect(shim.frames()).toEqual([]);
    expect(tab.closed).not.toBeNull();
  });
});
