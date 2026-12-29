/**
 * The live agent bridge relay (roadmap L21, slice B3): two Durable Objects
 * and the Worker routes in front of them. The relay carries the end-to-end
 * encrypted channel (`docs/plans/l21-agent-channel-protocol.md`) between the
 * local MCP shim (`openzcad-mcp --live`) and the signed-in app tab. It never
 * holds a key and never reads, stores or logs a frame: every binary message
 * goes to the other end unchanged, in order.
 *
 * - {@link AgentRelay}, one per slot. The shim opens the slot without an
 *   account (rate-limited per client address) and is bound to it: a second
 *   shim is refused, and so is any slot id used before. The slot waits at
 *   most {@link AGENT_RELAY_UNPAIRED_MS} for one signed-in tab to claim it.
 *   The paired session ends when either end closes, after
 *   {@link AGENT_RELAY_IDLE_MS} without a frame, when the claiming session
 *   signs out or is revoked, or when the account's byte budget runs out.
 * - {@link AgentRelayAccount}, one per account: its concurrent sessions and
 *   its monthly relay bytes (owner decision D5 under L10), kept in Durable
 *   Object storage rather than D1.
 *
 * What the server sees: the slot id (not the pairing secret, which stays in
 * the connect link's fragment), the client address that opened the slot, the
 * account that claimed it, connection times, and each frame's size and time.
 */
import { DurableObject } from 'cloudflare:workers';
import type { CloudflareEnv } from '@openzcad/cloudflare-adapters';
import { accountTier } from '@openzcad/cloudflare-adapters';
import type { AccountTier, AuthSession } from '@openzcad/shared';
import { enforceApiRateLimit, publicRequestBucket } from './apiRateLimit';
import { credentialIsLive } from './e2eeWriteAuthorization';
import {
  iosAppAttestPolicy,
  sessionWriteCredential
} from './sessionCredentials';

// --- Limits ------------------------------------------------------------------

/**
 * The largest channel payload (`AGENT_CHANNEL_MAX_PAYLOAD_BYTES`, 4 MiB) plus
 * a frame's 11-byte header and 16-byte GCM tag: the protocol's
 * `AGENT_CHANNEL_MAX_FRAME_BYTES`. A handshake message (1252, 1188 or 35
 * bytes) is far below it. A larger message ends the session unforwarded.
 */
export const AGENT_RELAY_MAX_FRAME_BYTES = 4 * 1024 * 1024 + 11 + 16;
/**
 * The protocol's smallest message, a close frame (header and tag). Anything
 * shorter is not a channel message and ends the session.
 */
export const AGENT_RELAY_MIN_FRAME_BYTES = 11 + 16;
/**
 * Each frame counts at least this much against the byte budget, so tiny
 * frames cannot spend the relay's per-message capacity for free.
 */
export const AGENT_RELAY_MIN_FRAME_CHARGE_BYTES = 1024;
/** How long an opened slot waits for a tab's claim. */
export const AGENT_RELAY_UNPAIRED_MS = 5 * 60_000;
/** A paired session ends after this long without a frame either way. */
export const AGENT_RELAY_IDLE_MS = 30 * 60_000;
/**
 * How long a closed end's last frames may take to cross before the alarm
 * ends the session anyway (only a stalled reservation takes this long).
 */
export const AGENT_RELAY_CLOSE_DRAIN_MS = 30_000;
/**
 * How often a paired session re-checks that the claiming session is still
 * signed in (and the account not being erased). Sign-out ends the relay
 * session within this interval.
 */
export const AGENT_RELAY_SESSION_RECHECK_MS = 2 * 60_000;
/**
 * How long an ended slot's id stays refused, so a connect link cannot be
 * replayed against a new shim on the same slot. Shims draw a fresh random
 * slot for every pairing, so only a reused (leaked) id meets this.
 */
export const AGENT_RELAY_SLOT_TOMBSTONE_MS = 24 * 60 * 60_000;
/** Slots one client address may open per minute (the API limiter). */
export const AGENT_RELAY_SLOT_OPENS_PER_MINUTE = 10;
/**
 * Relay bytes a session reserves from its account at a time. The unspent
 * part goes back when the session ends.
 */
export const AGENT_RELAY_RESERVATION_BYTES = 8 * 1024 * 1024;
/**
 * Frames that may wait behind a reservation before the relay gives up on a
 * sender that outruns it (four full frames).
 */
export const AGENT_RELAY_MAX_QUEUED_BYTES = 4 * AGENT_RELAY_MAX_FRAME_BYTES;
/**
 * How soon a slot retries a refund its account did not acknowledge. Each
 * further failure doubles the wait, up to {@link AGENT_RELAY_REFUND_RETRY_MAX_MS}.
 */
export const AGENT_RELAY_REFUND_RETRY_MS = 60_000;
/** The longest wait between two attempts at one pending refund. */
export const AGENT_RELAY_REFUND_RETRY_MAX_MS = 60 * 60_000;

export interface AgentRelayLimits {
  /** Paired sessions the account may hold at once. */
  sessions: number;
  /**
   * Bytes relayed per UTC calendar month, both directions counted, each
   * frame at least {@link AGENT_RELAY_MIN_FRAME_CHARGE_BYTES}.
   */
  monthlyBytes: number;
}

const GIB = 1024 ** 3;

/**
 * D5: one concurrent session on Free and three on Premium. Byte budgets
 * (judgment, owner to approve): Free 1 GiB and Premium 10 GiB a month,
 * about 250 and 2,500 full 4 MiB `get_document` replies. Ordinary tool
 * traffic is kilobytes per call.
 */
export const AGENT_RELAY_TIER_LIMITS: Readonly<
  Record<AccountTier, AgentRelayLimits>
> = Object.freeze({
  free: Object.freeze({ sessions: 1, monthlyBytes: GIB }),
  premium: Object.freeze({ sessions: 3, monthlyBytes: 10 * GIB })
});

/** Close codes the relay sends either end. */
export const AGENT_RELAY_CLOSE = Object.freeze({
  /** The other end closed or went away. */
  peerClosed: 1000,
  /** A text message, or a frame before the tab claimed the slot. */
  protocol: 4400,
  /** The claiming session signed out, expired or was revoked. */
  sessionEnded: 4401,
  /** The slot was not claimed within five minutes, or the session idled. */
  expired: 4408,
  /** A frame over {@link AGENT_RELAY_MAX_FRAME_BYTES}. */
  frameTooLarge: 4413,
  /** The account's relay byte budget ran out. */
  budgetExhausted: 4429,
  /** The sender outran the relay's reservation queue. */
  overloaded: 4503
});

/** A 128-bit slot id as canonical unpadded base64url (22 characters). */
export const AGENT_RELAY_ROUTE =
  /^\/api\/agent-relay\/slots\/([A-Za-z0-9_-]{21}[AQgw])\/(shim|tab)$/;

// --- Worker routes ---------------------------------------------------------

export interface AgentRelayEnv extends CloudflareEnv {
  AGENT_RELAY?: DurableObjectNamespace<AgentRelay>;
  AGENT_RELAY_ACCOUNTS?: DurableObjectNamespace<AgentRelayAccount>;
}

const SLOT_HEADER = 'x-openzcad-agent-relay-slot';
const ACCOUNT_HEADER = 'x-openzcad-agent-relay-account';
const LIMITS_HEADER = 'x-openzcad-agent-relay-limits';
const CREDENTIAL_HEADER = 'x-openzcad-agent-relay-credential';

function refusal(status: number, code: string, error: string): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function isUpgrade(request: Request): boolean {
  return request.headers.get('upgrade')?.toLowerCase() === 'websocket';
}

function relayDisabled(env: AgentRelayEnv): Response | null {
  return env.AGENT_RELAY && env.AGENT_RELAY_ACCOUNTS
    ? null
    : refusal(
        501,
        'FEATURE_DISABLED',
        'The agent relay is disabled for this deployment.'
      );
}

/** Only the headers the slot needs: never the caller's cookies or tokens. */
function slotRequest(
  path: 'shim' | 'tab',
  slot: string,
  extra: Record<string, string> = {}
): Request {
  return new Request(`https://agent-relay.internal/${path}`, {
    method: 'GET',
    headers: { upgrade: 'websocket', [SLOT_HEADER]: slot, ...extra }
  });
}

/**
 * `GET /api/agent-relay/slots/<slot>/shim`: the shim opens its slot. No
 * account. A browser always sends `Origin` on a WebSocket and the Node shim
 * does not, so a web page cannot open a slot (and then lure the user into
 * claiming it).
 */
export async function openAgentRelaySlot(
  request: Request,
  env: AgentRelayEnv,
  slot: string
): Promise<Response> {
  const disabled = relayDisabled(env);
  if (disabled) return disabled;
  if (!isUpgrade(request)) {
    return refusal(426, 'UPGRADE_REQUIRED', 'Open the slot as a WebSocket.');
  }
  if (request.headers.has('origin')) {
    return refusal(
      403,
      'AGENT_RELAY_BROWSER_REFUSED',
      'Only the local agent bridge opens a slot.'
    );
  }
  await enforceApiRateLimit(
    env,
    await publicRequestBucket(request, env, 'agent-relay-slot'),
    AGENT_RELAY_SLOT_OPENS_PER_MINUTE
  );
  return env.AGENT_RELAY!.getByName(slot).fetch(slotRequest('shim', slot));
}

/**
 * `GET /api/agent-relay/slots/<slot>/tab`: the signed-in tab claims a slot.
 * The caller has authenticated `session` and checked the same origin; this
 * attaches the account, its tier's limits and the session credential the
 * slot re-checks.
 */
export async function claimAgentRelaySlot(
  request: Request,
  env: AgentRelayEnv,
  slot: string,
  session: AuthSession
): Promise<Response> {
  const disabled = relayDisabled(env);
  if (disabled) return disabled;
  if (new URL(request.url).searchParams.get('consentProtocol') !== '2')
    return refusal(
      409,
      'E2EE_CONSENT_UPGRADE_REQUIRED',
      'Reload OpenZCAD before connecting an agent.'
    );
  if (!isUpgrade(request)) {
    return refusal(426, 'UPGRADE_REQUIRED', 'Claim the slot as a WebSocket.');
  }
  const credential =
    session.mode === 'development'
      ? null
      : await sessionWriteCredential(request);
  const limits = AGENT_RELAY_TIER_LIMITS[accountTier(env, session.email)];
  return env.AGENT_RELAY!.getByName(slot).fetch(
    slotRequest('tab', slot, {
      [ACCOUNT_HEADER]: session.userId,
      'x-openzcad-consent-protocol': '2',
      [LIMITS_HEADER]: JSON.stringify(limits),
      ...(credential ? { [CREDENTIAL_HEADER]: JSON.stringify(credential) } : {})
    })
  );
}

// --- Durable Object plumbing -------------------------------------------------

interface RelayStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string | string[]): Promise<unknown>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
  deleteAll(): Promise<void>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

interface RelayContext {
  storage: RelayStorage;
  acceptWebSocket(socket: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

interface RelaySocket {
  send(data: ArrayBuffer | string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

function relaySocket(socket: WebSocket): RelaySocket {
  return socket as unknown as RelaySocket;
}

type Role = 'shim' | 'tab';

interface Credential {
  table: 'auth_sessions' | 'desktop_access_tokens';
  tokenHash: string;
}

/** The only thing the slot stores: its lifecycle, never a frame. */
interface SlotRecord {
  v: 1;
  slot: string;
  state: 'open' | 'paired' | 'ended';
  openedAt: number;
  /** While open: when an unclaimed slot ends. */
  expiresAt: number;
  /** While paired: the claiming account. */
  accountId?: string;
  consentProtocol?: 2;
  /** Once ended: when the tombstone is deleted. */
  deleteAt?: number;
}

/**
 * Bytes a slot owes back to its account, kept in the slot's storage (key
 * `refunds`) from before the first attempt until the account acknowledges
 * them. `id` is random and the account applies each id at most once, so a
 * retry after a lost acknowledgement never credits twice.
 */
interface PendingRefund {
  id: string;
  accountId: string;
  /** The month (`YYYY-MM`, UTC) the bytes were charged to. */
  period: string;
  bytes: number;
  /** Failed attempts so far. */
  attempts: number;
  /** When the next attempt is due. */
  retryAt: number;
}

function refundRetryDelay(attempts: number): number {
  return Math.min(
    AGENT_RELAY_REFUND_RETRY_MS * 2 ** Math.max(0, attempts - 1),
    AGENT_RELAY_REFUND_RETRY_MAX_MS
  );
}

function isPendingRefund(value: unknown): value is PendingRefund {
  const entry = value as Partial<PendingRefund> | null;
  return (
    typeof entry?.id === 'string' &&
    typeof entry.accountId === 'string' &&
    typeof entry.period === 'string' &&
    Number.isSafeInteger(entry.bytes) &&
    entry.bytes! > 0 &&
    Number.isSafeInteger(entry.attempts) &&
    typeof entry.retryAt === 'number'
  );
}

/** The tab socket's attachment: the session's counters survive hibernation. */
interface TabSession {
  role: 'tab';
  accountId: string;
  limits: AgentRelayLimits;
  credential: Credential | null;
  /** Bytes reserved from the account and not yet forwarded. */
  allowance: number;
  /** The month (`YYYY-MM`, UTC) `allowance` was charged to. */
  allowancePeriod: string;
  lastFrameAt: number;
  checkedAt: number;
}

function utcPeriod(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

function parseLimits(raw: string | null): AgentRelayLimits | null {
  try {
    const value = JSON.parse(raw ?? '') as Partial<AgentRelayLimits>;
    return Number.isSafeInteger(value.sessions) &&
      value.sessions! > 0 &&
      Number.isSafeInteger(value.monthlyBytes) &&
      value.monthlyBytes! >= 0
      ? { sessions: value.sessions!, monthlyBytes: value.monthlyBytes! }
      : null;
  } catch {
    return null;
  }
}

function parseCredential(raw: string | null): Credential | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Credential>;
    return (value.table === 'auth_sessions' ||
      value.table === 'desktop_access_tokens') &&
      typeof value.tokenHash === 'string'
      ? { table: value.table, tokenHash: value.tokenHash }
      : null;
  } catch {
    return null;
  }
}

// --- AgentRelay: one slot ----------------------------------------------------

/**
 * One relay slot. Its storage holds {@link SlotRecord} and, while the account
 * has not acknowledged them, the {@link PendingRefund}s it owes; frames pass
 * through memory only, one direction at a time in arrival order.
 */
export class AgentRelay extends DurableObject {
  private readonly relayContext: RelayContext;
  private readonly relayEnv: AgentRelayEnv;
  private record: SlotRecord | null | undefined;
  /** Refunds not yet acknowledged, mirrored in storage (`refunds`). */
  private refunds: PendingRefund[] | undefined;
  /** Refund passes run one at a time, in order. */
  private refunding: Promise<void> = Promise.resolve();
  /** Serializes forwarding so a reservation round trip cannot reorder. */
  private forwarding: Promise<void> = Promise.resolve();
  private queuedBytes = 0;
  /**
   * Ends that closed while what they sent before closing still crosses
   * (`webSocketClose`). They may be gone from the live socket list already.
   */
  private readonly closing = new Set<WebSocket>();
  /** When the first of `closing` closed. */
  private closingSince = 0;
  /** The account whose claim is between admission and pairing. */
  private claiming: string | null = null;

  constructor(ctx: unknown, env: unknown) {
    super(ctx, env);
    this.relayContext = ctx as RelayContext;
    this.relayEnv = env as AgentRelayEnv;
  }

  private async load(): Promise<SlotRecord | null> {
    if (this.record === undefined) {
      this.record =
        (await this.relayContext.storage.get<SlotRecord>('slot')) ?? null;
    }
    await this.loadRefunds();
    return this.record;
  }

  private async loadRefunds(): Promise<PendingRefund[]> {
    if (this.refunds === undefined) {
      const stored = await this.relayContext.storage.get<unknown[]>('refunds');
      // Another load may have filled the cache (or queued) meanwhile.
      this.refunds ??= Array.isArray(stored)
        ? stored.filter(isPendingRefund)
        : [];
    }
    return this.refunds;
  }

  private persistRefunds(): Promise<unknown> {
    const pending = this.refunds ?? [];
    return pending.length > 0
      ? this.relayContext.storage.put('refunds', pending)
      : this.relayContext.storage.delete('refunds');
  }

  /**
   * Records that `bytes` charged to `period` go back to the account, without
   * awaiting (the caller awaits the write it returns), so it can sit in the
   * same synchronous step as the change that frees the bytes and the alarm
   * that retries it: writes with no await between them land together. The
   * cache must be loaded ({@link load}).
   */
  private queueRefund(
    accountId: string,
    period: string,
    bytes: number
  ): { id: string; written: Promise<unknown> } | null {
    if (bytes <= 0) return null;
    const id = crypto.randomUUID();
    this.refunds = [
      ...(this.refunds ?? []),
      {
        id,
        accountId,
        period,
        bytes,
        attempts: 0,
        // Offered at once by the caller; this is the retry should that
        // attempt never report back (the object restarted meanwhile).
        retryAt: Date.now() + AGENT_RELAY_REFUND_RETRY_MS
      }
    ];
    return { id, written: this.persistRefunds() };
  }

  /**
   * Owes `bytes` back to the account (outside {@link end}): recorded and
   * scheduled first, then offered at once. The cache must be loaded.
   */
  private async returnBytes(
    accountId: string,
    period: string,
    bytes: number
  ): Promise<void> {
    if (bytes <= 0) return;
    const current = await this.relayContext.storage.getAlarm();
    // The refund and the alarm that retries it are written in one step.
    const queued = this.queueRefund(accountId, period, bytes)!;
    const alarmed = this.relayContext.storage.setAlarm(
      Math.min(current ?? Infinity, this.refundDueAt()!)
    );
    await queued.written;
    await alarmed;
    await this.flushRefunds([queued.id]);
  }

  /** When the earliest pending refund is due, if any is pending. */
  private refundDueAt(): number | null {
    let due: number | null = null;
    for (const entry of this.refunds ?? []) {
      due = due === null ? entry.retryAt : Math.min(due, entry.retryAt);
    }
    return due;
  }

  /** Sets the alarm for `time`, or earlier when a pending refund is due. */
  private async setAlarm(time: number): Promise<void> {
    const due = this.refundDueAt();
    await this.relayContext.storage.setAlarm(
      due === null ? time : Math.min(time, due)
    );
  }

  /**
   * Offers every due refund, and those in `now` not yet tried at all, to
   * its account. An acknowledged one, or one charged to a month that has
   * closed (which takes no refund), is dropped; a failed one waits for its
   * next attempt on the alarm. Refunds not due keep their schedule.
   */
  private flushRefunds(now: readonly string[] = []): Promise<void> {
    const run = this.refunding
      .then(() => this.flushRefundsOnce(new Set(now)))
      .catch((error: unknown) => {
        // Storage failed: what is cached is retried by the next pass.
        console.error('Agent relay refund pass failed.', errorName(error));
      });
    this.refunding = run;
    return run;
  }

  private async flushRefundsOnce(forced: ReadonlySet<string>): Promise<void> {
    const now = Date.now();
    const period = utcPeriod(now);
    const settled = new Set<string>();
    const failed = new Map<string, PendingRefund>();
    for (const entry of await this.loadRefunds()) {
      if (entry.period !== period) {
        settled.add(entry.id);
        continue;
      }
      // `now` is a refund's first offer only: once any pass has tried it
      // (an earlier pass this one waited behind), its backoff holds.
      const first = forced.has(entry.id) && entry.attempts === 0;
      if (entry.retryAt > now && !first) continue;
      try {
        await this.accounts(entry.accountId).refund(
          entry.accountId,
          entry.period,
          entry.bytes,
          entry.id
        );
        settled.add(entry.id);
      } catch (error) {
        console.error('Agent relay refund failed.', errorName(error));
        const attempts = entry.attempts + 1;
        failed.set(entry.id, {
          ...entry,
          attempts,
          retryAt: Date.now() + refundRetryDelay(attempts)
        });
      }
    }
    if (settled.size === 0 && failed.size === 0) return;
    const current = await this.relayContext.storage.getAlarm();
    // Refunds queued while this pass awaited stay as they are. What is left
    // and the alarm that retries it are written in one step.
    this.refunds = (this.refunds ?? [])
      .filter((entry) => !settled.has(entry.id))
      .map((entry) => failed.get(entry.id) ?? entry);
    const written = this.persistRefunds();
    const due = this.refundDueAt();
    const alarmed =
      due !== null && (current === null || current > due)
        ? this.relayContext.storage.setAlarm(due)
        : null;
    await written;
    await alarmed;
  }

  private async save(record: SlotRecord): Promise<void> {
    this.record = record;
    await this.relayContext.storage.put('slot', record);
  }

  private socket(role: Role): WebSocket | null {
    return this.relayContext.getWebSockets(role)[0] ?? null;
  }

  /** The end of `role` that closed and is still draining, if any. */
  private closingEnd(role: Role): WebSocket | null {
    for (const socket of this.closing)
      if (this.roleOf(socket) === role) return socket;
    return null;
  }

  private roleOf(socket: WebSocket): Role | null {
    const attachment = relaySocket(socket).deserializeAttachment() as {
      role?: unknown;
    } | null;
    return attachment?.role === 'shim' || attachment?.role === 'tab'
      ? attachment.role
      : null;
  }

  private tabSession(
    closing?: WebSocket
  ): { socket: WebSocket; session: TabSession } | null {
    // A closing tab may already be gone from the live list; its attachment
    // still holds the session's unspent allowance.
    const socket =
      this.socket('tab') ??
      (closing && this.roleOf(closing) === 'tab' ? closing : null) ??
      this.closingEnd('tab');
    if (!socket) return null;
    const session = relaySocket(
      socket
    ).deserializeAttachment() as TabSession | null;
    return session?.role === 'tab' ? { socket, session } : null;
  }

  private accounts(accountId: string): AgentRelayAccount {
    return this.relayEnv.AGENT_RELAY_ACCOUNTS!.getByName(accountId);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const slot = request.headers.get(SLOT_HEADER) ?? '';
    if (!isUpgrade(request) || !slot) {
      return refusal(426, 'UPGRADE_REQUIRED', 'Expected a WebSocket.');
    }
    if (path === '/shim') return this.openShim(slot);
    if (path === '/tab') return this.claimTab(request);
    return refusal(404, 'NOT_FOUND', 'Not found.');
  }

  private async openShim(slot: string): Promise<Response> {
    if (await this.load()) {
      // Bound to its first shim, and never reopened after it ended.
      return refusal(
        409,
        'AGENT_RELAY_SLOT_TAKEN',
        'This slot is already in use. Start a new pairing.'
      );
    }
    const now = Date.now();
    const record: SlotRecord = {
      v: 1,
      slot,
      state: 'open',
      openedAt: now,
      expiresAt: now + AGENT_RELAY_UNPAIRED_MS
    };
    await this.save(record);
    await this.setAlarm(record.expiresAt);
    const pair = new WebSocketPair();
    const server = pair[1];
    this.relayContext.acceptWebSocket(server, ['shim']);
    relaySocket(server).serializeAttachment({ role: 'shim' });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private async claimTab(request: Request): Promise<Response> {
    const accountId = request.headers.get(ACCOUNT_HEADER);
    const limits = parseLimits(request.headers.get(LIMITS_HEADER));
    if (!accountId || !limits) {
      return refusal(401, 'AUTH_REQUIRED', 'Sign in to connect an agent.');
    }
    if (request.headers.get('x-openzcad-consent-protocol') !== '2')
      return refusal(
        409,
        'E2EE_CONSENT_UPGRADE_REQUIRED',
        'Reload OpenZCAD before connecting an agent.'
      );
    const credential = parseCredential(request.headers.get(CREDENTIAL_HEADER));
    const unavailable = () =>
      refusal(
        404,
        'AGENT_RELAY_SLOT_UNAVAILABLE',
        'This connect link has expired or ended. Start a new pairing.'
      );
    const record = await this.load();
    const now = Date.now();
    if (!record || record.state === 'ended') return unavailable();
    if (record.state === 'paired' || this.claiming !== null) {
      return refusal(
        409,
        'AGENT_RELAY_SLOT_CLAIMED',
        'Another tab already claimed this connect link.'
      );
    }
    if (now >= record.expiresAt || !this.socket('shim')) {
      await this.end('slot-expired', AGENT_RELAY_CLOSE.expired);
      return unavailable();
    }

    this.claiming = accountId;
    let reserved = 0;
    let attached = false;
    let period = utcPeriod(now);
    const accounts = this.accounts(accountId);
    try {
      if (
        !(await accounts.admit(
          accountId,
          record.slot,
          limits.sessions,
          credential
        ))
      ) {
        return refusal(
          429,
          'AGENT_RELAY_SESSION_LIMIT',
          `Your plan allows ${limits.sessions} live agent session${limits.sessions === 1 ? '' : 's'} at a time. Disconnect one first.`
        );
      }
      const grant = await accounts.reserve(
        accountId,
        record.slot,
        1,
        AGENT_RELAY_RESERVATION_BYTES,
        limits.monthlyBytes
      );
      reserved = grant.granted;
      period = grant.period;
      if (reserved <= 0) {
        await accounts.finish(accountId, record.slot);
        return refusal(
          429,
          'AGENT_RELAY_BUDGET_EXHAUSTED',
          'Your plan’s agent relay allowance for this month is used up.'
        );
      }
      // The shim may have gone, or the slot expired, while admission ran.
      const current = await this.load();
      if (
        current?.state !== 'open' ||
        Date.now() >= current.expiresAt ||
        !this.socket('shim')
      ) {
        // Owed back from here on by the pending refund, never again below.
        const owed = reserved;
        reserved = 0;
        await this.returnBytes(accountId, period, owed);
        await accounts.finish(accountId, record.slot);
        if (current?.state === 'open') {
          await this.end('slot-expired', AGENT_RELAY_CLOSE.expired);
        }
        return unavailable();
      }
      const pairedAt = Date.now();
      await this.save({
        v: 1,
        slot: current.slot,
        state: 'paired',
        consentProtocol: 2,
        openedAt: current.openedAt,
        expiresAt: current.expiresAt,
        accountId
      });
      const pair = new WebSocketPair();
      const server = pair[1];
      this.relayContext.acceptWebSocket(server, ['tab']);
      relaySocket(server).serializeAttachment({
        role: 'tab',
        accountId,
        limits,
        credential,
        allowance: reserved,
        allowancePeriod: period,
        lastFrameAt: pairedAt,
        checkedAt: pairedAt
      } satisfies TabSession);
      // The session holds the reservation now; its end returns it.
      reserved = 0;
      attached = true;
      await this.setAlarm(
        Math.min(
          pairedAt + AGENT_RELAY_IDLE_MS,
          pairedAt + AGENT_RELAY_SESSION_RECHECK_MS
        )
      );
      // The shim waits for this before it sends its handshake `hello`.
      relaySocket(this.socket('shim')!).send(
        JSON.stringify({ type: 'paired' })
      );
      return new Response(null, { status: 101, webSocket: pair[0] });
    } catch (error) {
      console.error('Agent relay claim failed.', errorName(error));
      if (attached) {
        // The paired session owns the reservation: ending it returns that
        // once and releases the account's session.
        await this.end('relay-error', AGENT_RELAY_CLOSE.overloaded).catch(
          () => {}
        );
      } else if (reserved > 0) {
        try {
          await this.load();
          await this.returnBytes(accountId, period, reserved);
        } catch {
          // Storage itself failed; nothing more can be kept.
        }
        await accounts.finish(accountId, record.slot).catch(() => {});
      }
      return refusal(503, 'AGENT_RELAY_UNAVAILABLE', 'Try connecting again.');
    } finally {
      this.claiming = null;
    }
  }

  /**
   * For {@link AgentRelayAccount}: whether this slot holds (or is admitting)
   * a session for `accountId`.
   */
  async holdsSessionFor(accountId: string): Promise<boolean> {
    if (this.claiming === accountId) return true;
    const record = await this.load();
    return (
      record?.state === 'paired' &&
      record.accountId === accountId &&
      this.socket('shim') !== null &&
      this.socket('tab') !== null
    );
  }

  async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    const role = this.roleOf(socket);
    if (!role) {
      relaySocket(socket).close(AGENT_RELAY_CLOSE.protocol, 'unknown-socket');
      return;
    }
    if (typeof message === 'string') {
      await this.end('text-message', AGENT_RELAY_CLOSE.protocol);
      return;
    }
    const size = message.byteLength;
    if (size > AGENT_RELAY_MAX_FRAME_BYTES) {
      await this.end('frame-too-large', AGENT_RELAY_CLOSE.frameTooLarge);
      return;
    }
    if (size < AGENT_RELAY_MIN_FRAME_BYTES) {
      await this.end('frame-too-small', AGENT_RELAY_CLOSE.protocol);
      return;
    }
    if (this.queuedBytes + size > AGENT_RELAY_MAX_QUEUED_BYTES) {
      await this.end('overloaded', AGENT_RELAY_CLOSE.overloaded);
      return;
    }
    this.queuedBytes += size;
    const run = this.forwarding.then(() => this.forward(role, message));
    this.forwarding = run.then(
      () => {
        this.queuedBytes -= size;
      },
      () => {
        this.queuedBytes -= size;
      }
    );
    try {
      await run;
    } catch (error) {
      console.error('Agent relay forwarding failed.', errorName(error));
      await this.end('relay-error', AGENT_RELAY_CLOSE.overloaded);
    }
  }

  /** Sends `frame` to the other end unchanged, charging the account. */
  private async forward(from: Role, frame: ArrayBuffer): Promise<void> {
    const record = await this.load();
    if (
      record?.state !== 'paired' ||
      !record.accountId ||
      record.consentProtocol !== 2
    ) {
      // Nothing crosses before a tab has claimed the slot.
      await this.end('not-paired', AGENT_RELAY_CLOSE.protocol);
      return;
    }
    // The sender may have closed after sending (its frames still cross);
    // only the session and the receiving end must still be there.
    const tab = this.tabSession();
    const to: Role = from === 'shim' ? 'tab' : 'shim';
    if (!tab || !this.socket(to)) {
      // A frame for an end that is closing goes nowhere; that end's close
      // ends the session once what it sent itself has crossed.
      if (tab && this.closingEnd(to)) return;
      await this.end('peer-gone', AGENT_RELAY_CLOSE.peerClosed);
      return;
    }
    const size = frame.byteLength;
    const charge = Math.max(size, AGENT_RELAY_MIN_FRAME_CHARGE_BYTES);
    let { session } = tab;
    for (let reservations = 0; ; reservations += 1) {
      // Checked again after every round trip: a remainder charged to a month
      // that has closed stays charged there (a closed month takes no refund)
      // and funds nothing in the new one.
      const period = utcPeriod(Date.now());
      if (session.allowancePeriod !== period) {
        session = { ...session, allowance: 0, allowancePeriod: period };
      }
      if (session.allowance >= charge) break;
      // A month can close while a reservation runs; beyond that, give up.
      if (reservations >= 3) {
        await this.end('budget-exhausted', AGENT_RELAY_CLOSE.budgetExhausted);
        return;
      }
      const need = charge - session.allowance;
      const grant = await this.accounts(session.accountId).reserve(
        session.accountId,
        record.slot,
        need,
        Math.max(need, AGENT_RELAY_RESERVATION_BYTES),
        session.limits.monthlyBytes
      );
      // The session may have ended while the reservation ran.
      const after = this.tabSession();
      if (this.record?.state !== 'paired' || !after) {
        await this.returnBytes(session.accountId, grant.period, grant.granted);
        return;
      }
      if (grant.granted > 0) {
        session = {
          ...after.session,
          allowance:
            (grant.period === session.allowancePeriod ? session.allowance : 0) +
            grant.granted,
          allowancePeriod: grant.period
        };
        // Held by the socket at once, so an end before this frame crosses
        // returns the grant to its month.
        relaySocket(after.socket).serializeAttachment(session);
      }
      if (!this.socket(to) && this.closingEnd(to)) {
        // The receiver closed while the reservation ran: this frame goes
        // nowhere (and must not end the session before what the closing
        // end sent has crossed). Its grant stays with the session, whose
        // end returns it.
        return;
      }
      if (grant.unlisted) {
        await this.end('session-ended', AGENT_RELAY_CLOSE.sessionEnded);
        return;
      }
      if (grant.granted <= 0) {
        // Refused for the month it was asked in. If that month has since
        // closed, ask the new one; otherwise the budget is spent.
        if (grant.period !== utcPeriod(Date.now())) continue;
        await this.end('budget-exhausted', AGENT_RELAY_CLOSE.budgetExhausted);
        return;
      }
    }
    // Durable re-read after all asynchronous reservations. A hibernated old
    // socket and in-flight work from a retired protocol cannot forward either
    // direction, even if the object's earlier cached row was paired.
    const latest = await this.relayContext.storage.get<SlotRecord>('slot');
    if (
      latest?.state !== 'paired' ||
      latest.consentProtocol !== 2 ||
      latest.accountId !== record.accountId
    ) {
      await this.end('client-upgrade-required', AGENT_RELAY_CLOSE.protocol);
      return;
    }
    const target = this.socket(to);
    if (!target) {
      if (this.closingEnd(to)) return;
      await this.end('peer-gone', AGENT_RELAY_CLOSE.peerClosed);
      return;
    }
    relaySocket(target).send(frame);
    const tabSocket = this.tabSession()?.socket;
    if (tabSocket) {
      relaySocket(tabSocket).serializeAttachment({
        ...session,
        allowance: session.allowance - charge,
        lastFrameAt: Date.now()
      } satisfies TabSession);
    }
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    if (!this.roleOf(socket)) return;
    // What this end sent before it closed still crosses, in order, before
    // the session ends: its last frame is usually the channel's
    // authenticated close, which tells the other end the session ended on
    // purpose rather than being cut. Forwarding never rejects.
    const first = this.closing.size === 0;
    if (first) this.closingSince = Date.now();
    this.closing.add(socket);
    if (first && (await this.load())?.state === 'paired') {
      // A drain that stalls (a reservation that never settles) is ended by
      // the alarm at this deadline.
      await this.setAlarm(this.closingSince + AGENT_RELAY_CLOSE_DRAIN_MS);
    }
    await this.forwarding;
    await this.end('peer-closed', AGENT_RELAY_CLOSE.peerClosed, socket);
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    await this.webSocketClose(socket);
  }

  async alarm(): Promise<void> {
    const record = await this.load();
    if (!record) return;
    // Refunds the account has not acknowledged are retried first.
    if ((this.refunds ?? []).length > 0) await this.flushRefunds();
    const now = Date.now();
    if (record.state === 'ended') {
      // The tombstone outlives its deadline while a refund is still owed
      // (at most until the refund's month closes).
      const deleteAt = record.deleteAt ?? 0;
      const due = this.refundDueAt();
      if (now >= deleteAt && due === null) {
        this.record = null;
        this.refunds = [];
        await this.relayContext.storage.deleteAll();
        await this.relayContext.storage.deleteAlarm();
      } else {
        await this.setAlarm(now >= deleteAt ? due! : deleteAt);
      }
      return;
    }
    if (record.state === 'open') {
      if (now >= record.expiresAt) {
        await this.end('slot-expired', AGENT_RELAY_CLOSE.expired);
      } else {
        await this.setAlarm(record.expiresAt);
      }
      return;
    }
    // A close is draining what its end sent; that close ends the session,
    // unless the drain stalls (a reservation that never settles): then the
    // alarm ends it after AGENT_RELAY_CLOSE_DRAIN_MS.
    if (this.closing.size > 0) {
      if (now - this.closingSince < AGENT_RELAY_CLOSE_DRAIN_MS) {
        await this.setAlarm(this.closingSince + AGENT_RELAY_CLOSE_DRAIN_MS);
      } else {
        // The closing end's attachment would still pass for a live
        // session below; a stalled drain ends here.
        await this.end('peer-gone', AGENT_RELAY_CLOSE.peerClosed);
      }
      return;
    }
    const tab = this.tabSession();
    if (!tab || !this.socket('shim')) {
      await this.end('peer-gone', AGENT_RELAY_CLOSE.peerClosed);
      return;
    }
    const { session } = tab;
    if (now - session.lastFrameAt >= AGENT_RELAY_IDLE_MS) {
      await this.end('idle', AGENT_RELAY_CLOSE.expired);
      return;
    }
    if (
      session.credential &&
      now - session.checkedAt >= AGENT_RELAY_SESSION_RECHECK_MS
    ) {
      let live = true;
      try {
        live = this.relayEnv.DB
          ? await credentialIsLive(
              this.relayEnv.DB,
              session.credential,
              session.accountId,
              iosAppAttestPolicy(this.relayEnv)
            )
          : false;
      } catch (error) {
        // A failed read is not a sign-out; the next check decides.
        console.error('Agent relay session check failed.', errorName(error));
      }
      if (!live) {
        await this.end('session-ended', AGENT_RELAY_CLOSE.sessionEnded);
        return;
      }
      const current = this.tabSession();
      if (current) {
        relaySocket(current.socket).serializeAttachment({
          ...current.session,
          checkedAt: now
        } satisfies TabSession);
      }
    }
    // The session check waited on the database: the session may have ended
    // (its end set the alarm) or an end may have started closing (its close
    // set the drain deadline) meanwhile.
    if (this.record?.state !== 'paired') return;
    const latest = this.tabSession()?.session ?? session;
    let next = Math.min(
      latest.lastFrameAt + AGENT_RELAY_IDLE_MS,
      now + AGENT_RELAY_SESSION_RECHECK_MS
    );
    if (this.closing.size > 0) {
      next = Math.min(next, this.closingSince + AGENT_RELAY_CLOSE_DRAIN_MS);
    }
    await this.setAlarm(next);
  }

  /**
   * Ends the slot for good: both sockets close with `code`, the account gets
   * its unspent allowance and session back, and a tombstone keeps the slot
   * id refused for {@link AGENT_RELAY_SLOT_TOMBSTONE_MS}.
   */
  private async end(
    reason: string,
    code: number,
    closing?: WebSocket
  ): Promise<void> {
    await this.load();
    // Read, checked and replaced with no await in between, so of two
    // overlapping ends only the first releases the account's allowance.
    const record = this.record;
    // A tab that closed may be waiting on its last frames (`closing`).
    const tab = this.tabSession(closing);
    const sockets = this.relayContext.getWebSockets();
    let deleteAt: number | null = null;
    let owed: string | null = null;
    if (record && record.state !== 'ended') {
      const now = Date.now();
      deleteAt = now + AGENT_RELAY_SLOT_TOMBSTONE_MS;
      // The unspent allowance moves from the tab's attachment to a pending
      // refund in the same step, and is written with the ended record and
      // the alarm that retries it, so it is owed back exactly once whatever
      // fails after this.
      const queued =
        record.state === 'paired' && record.accountId && tab
          ? this.queueRefund(
              record.accountId,
              tab.session.allowancePeriod,
              tab.session.allowance
            )
          : null;
      if (tab) {
        relaySocket(tab.socket).serializeAttachment({
          ...tab.session,
          allowance: 0
        } satisfies TabSession);
      }
      const saved = this.save({
        v: 1,
        slot: record.slot,
        state: 'ended',
        openedAt: record.openedAt,
        expiresAt: record.expiresAt,
        deleteAt
      });
      // Early enough to retry the refund should the offer below never
      // report back (its storage call is made before `setAlarm` awaits).
      const alarmed = this.setAlarm(deleteAt);
      owed = queued?.id ?? null;
      await queued?.written;
      await saved;
      await alarmed;
    }
    for (const socket of sockets) {
      try {
        relaySocket(socket).close(code, reason);
      } catch {
        // Already closed.
      }
    }
    if (record?.state === 'paired' && record.accountId) {
      // A refund that fails here stays pending and is retried on the alarm.
      await this.flushRefunds(owed ? [owed] : []);
      if (
        deleteAt !== null &&
        this.refundDueAt() === null &&
        this.record?.state === 'ended'
      ) {
        // Every refund was acknowledged: back to the tombstone's deadline.
        await this.relayContext.storage.setAlarm(deleteAt);
      }
      try {
        await this.accounts(record.accountId).finish(
          record.accountId,
          record.slot
        );
      } catch (error) {
        // The account re-checks its sessions against their slots when it
        // is full, so a lost release only delays the next admission.
        console.error('Agent relay release failed.', errorName(error));
      }
    }
  }
}

// --- AgentRelayAccount: one account's budgets --------------------------------

interface AccountUsage {
  period: string;
  bytes: number;
}

/** Where the account records a refund id it has applied (value: its month). */
const REFUND_ID_PREFIX = 'refund:';

/**
 * One account's live agent sessions and monthly relay bytes. Storage holds
 * the account id, the slot ids of its live sessions, one month's byte count
 * and the ids of the refunds applied to that month (`refund:<id>`, so a
 * retried refund credits once); an account with no session clears it at the
 * next month's start, and older months' refund ids go then too. Deleting the
 * account clears it at once ({@link AgentRelayAccount.erase}).
 */
export class AgentRelayAccount extends DurableObject {
  private readonly accountContext: RelayContext;
  private readonly accountEnv: AgentRelayEnv;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: unknown, env: unknown) {
    super(ctx, env);
    this.accountContext = ctx as RelayContext;
    this.accountEnv = env as AgentRelayEnv;
  }

  /** One operation at a time, even across the slot round trips in admit. */
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Whether the account has a record here. Only {@link admit} starts one:
   * what an ending session still reports after {@link erase} does not.
   */
  private async bound(accountId: string): Promise<boolean> {
    const stored = await this.accountContext.storage.get<string>('account');
    if (stored !== undefined && stored !== accountId) {
      throw new Error('Agent relay account mismatch.');
    }
    return stored !== undefined;
  }

  private async sessions(): Promise<string[]> {
    return (await this.accountContext.storage.get<string[]>('sessions')) ?? [];
  }

  private async usage(now: number): Promise<AccountUsage> {
    const period = utcPeriod(now);
    const stored = await this.accountContext.storage.get<AccountUsage>('usage');
    return stored?.period === period ? stored : { period, bytes: 0 };
  }

  private async scheduleCleanup(now: number, running = false): Promise<void> {
    const next = new Date(now);
    const at = Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 1);
    if (!running) {
      // A month-start alarm that has not run yet stays: it clears what the
      // closed month left (its refund ids among them).
      const current = await this.accountContext.storage.getAlarm();
      if (current !== null && current <= at) return;
    }
    await this.accountContext.storage.setAlarm(at);
  }

  /**
   * Admits `slot` as one of the account's sessions if fewer than
   * `maxSessions` are live. A listed slot that no longer holds a session
   * (its release was lost) is dropped first.
   */
  async admit(
    accountId: string,
    slot: string,
    maxSessions: number,
    credential: Credential | null = null
  ): Promise<boolean> {
    return this.serial(async () => {
      // Checked in the step that writes: a claim that was on its way when
      // the account was erased must not start its record again.
      if (
        credential &&
        !(
          this.accountEnv.DB &&
          (await credentialIsLive(
            this.accountEnv.DB,
            credential,
            accountId,
            iosAppAttestPolicy(this.accountEnv)
          ))
        )
      ) {
        throw new Error('Agent relay claim is no longer signed in.');
      }
      if (!(await this.bound(accountId))) {
        await this.accountContext.storage.put('account', accountId);
      }
      const listed = await this.sessions();
      if (listed.includes(slot)) return true;
      let live = listed;
      if (listed.length >= maxSessions) {
        live = [];
        for (const other of listed) {
          let holds = true;
          try {
            holds = await this.accountEnv
              .AGENT_RELAY!.getByName(other)
              .holdsSessionFor(accountId);
          } catch {
            // Unknown counts as live: refusing beats exceeding the plan.
          }
          if (holds) live.push(other);
        }
      }
      if (live.length >= maxSessions) {
        if (live.length !== listed.length) {
          await this.accountContext.storage.put('sessions', live);
        }
        return false;
      }
      await this.accountContext.storage.put('sessions', [...live, slot]);
      return true;
    });
  }

  /**
   * Charges up to `want` bytes (at least `min`, or nothing) of this month's
   * `monthlyBytes` to a session of the account. A slot that is not one
   * (`unlisted`) was erased with the account's record.
   */
  async reserve(
    accountId: string,
    slot: string,
    min: number,
    want: number,
    monthlyBytes: number
  ): Promise<{ granted: number; period: string; unlisted?: true }> {
    return this.serial(async () => {
      const bound = await this.bound(accountId);
      const now = Date.now();
      const usage = await this.usage(now);
      if (!bound || !(await this.sessions()).includes(slot)) {
        return { granted: 0, period: usage.period, unlisted: true };
      }
      const remaining = Math.max(0, monthlyBytes - usage.bytes);
      if (remaining < min) return { granted: 0, period: usage.period };
      const granted = Math.min(want, remaining);
      await this.accountContext.storage.put('usage', {
        period: usage.period,
        bytes: usage.bytes + granted
      } satisfies AccountUsage);
      return { granted, period: usage.period };
    });
  }

  /**
   * Returns unspent bytes charged to `period`; a past month is closed. With
   * `refundId`, a refund already applied under that id is acknowledged
   * without crediting again, so its sender may retry until it hears back.
   */
  async refund(
    accountId: string,
    period: string,
    bytes: number,
    refundId?: string
  ): Promise<void> {
    await this.serial(async () => {
      if (!(await this.bound(accountId))) return;
      const now = Date.now();
      const usage = await this.usage(now);
      if (usage.period !== period || bytes <= 0) return;
      const key =
        refundId === undefined ? null : `${REFUND_ID_PREFIX}${refundId}`;
      if (key && (await this.accountContext.storage.get(key)) !== undefined) {
        return;
      }
      // Both writes in one step, so they land together or not at all.
      const writes = [
        this.accountContext.storage.put('usage', {
          period,
          bytes: Math.max(0, usage.bytes - bytes)
        } satisfies AccountUsage),
        ...(key ? [this.accountContext.storage.put(key, period)] : [])
      ];
      await Promise.all(writes);
      // The month's end clears the ids it no longer needs.
      if (key) await this.scheduleCleanup(now);
    });
  }

  /** Ends `slot`'s session. */
  async finish(accountId: string, slot: string): Promise<void> {
    await this.serial(async () => {
      if (!(await this.bound(accountId))) return;
      const listed = await this.sessions();
      if (listed.includes(slot)) {
        await this.accountContext.storage.put(
          'sessions',
          listed.filter((entry) => entry !== slot)
        );
      }
      await this.scheduleCleanup(Date.now());
    });
  }

  /**
   * Forgets the account (its cloud data is being deleted). A live session's
   * slot ends itself once its sign-in is gone.
   */
  async erase(accountId: string): Promise<void> {
    await this.serial(async () => {
      if (!(await this.bound(accountId))) return;
      await this.accountContext.storage.deleteAll();
      await this.accountContext.storage.deleteAlarm();
    });
  }

  /** What the account has used this month, for tests and the app later. */
  async usageNow(): Promise<{ sessions: number; bytes: number }> {
    return this.serial(async () => ({
      sessions: (await this.sessions()).length,
      bytes: (await this.usage(Date.now())).bytes
    }));
  }

  async alarm(): Promise<void> {
    await this.serial(async () => {
      const now = Date.now();
      // A refund to a closed month credits nothing, so its id can go.
      const period = utcPeriod(now);
      const applied = await this.accountContext.storage.list<string>({
        prefix: REFUND_ID_PREFIX
      });
      const stale = [...applied]
        .filter(([, month]) => month !== period)
        .map(([key]) => key);
      // The runtime deletes at most 128 keys per call.
      for (let index = 0; index < stale.length; index += 128) {
        await this.accountContext.storage.delete(
          stale.slice(index, index + 128)
        );
      }
      if ((await this.sessions()).length > 0) {
        await this.scheduleCleanup(now, true);
        return;
      }
      const stored =
        await this.accountContext.storage.get<AccountUsage>('usage');
      if (stored && stored.period === utcPeriod(now)) {
        await this.scheduleCleanup(now, true);
        return;
      }
      await this.accountContext.storage.deleteAll();
      await this.accountContext.storage.deleteAlarm();
    });
  }
}

/** An error's class name only: never its message, which might quote data. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
