/**
 * Per-project assistant consent on encrypted projects (ADR-024 Phase 6,
 * slice 6-1). The record `{userId, projectId, allowed, copyVersion, route,
 * sequence}` is MAC'd under a key the account key derives
 * (`@openzcad/crypto` assistant consent), stored by the Worker and pinned on
 * this device per project: a server copy whose MAC does not verify, that
 * names another account or project, or whose sequence is older than the pin
 * is refused, and the assistant then sends nothing. A server-forged consent
 * therefore never makes this browser send. Loaded on demand (it brings the
 * crypto package), only for an encrypted project.
 *
 * The record names no account key. When a rotation replaces the account
 * key (a device or passkey removal, a recovery-key replacement, the
 * post-quantum switch) a record that verifies only under a replaced key is
 * used, and MAC'd again under the current one, only when it is exactly the
 * record this device last verified (`ConsentPinStore.seen`): a removed
 * device, or a K₁ recovered from a Seal 1 copy, could MAC any other one, at
 * any sequence (#2618). Each device carries its own over when it next
 * unlocks (`resealConsentsAfterRotation`, `accountRecordRotation.ts`); a
 * consent no device vouches for reads as unverified, and choosing again
 * writes a fresh one.
 *
 * A live local agent's consent (L21 B5) is a record of its own kind
 * (`ConsentRecordKind`): its own MAC label, route, pins and sequence, read
 * through `liveAgentConsentContext`. The two never share a record, so
 * allowing or revoking one leaves the other as it was.
 */
import {
  encodeAssistantConsent,
  encodeLiveAgentConsent,
  fromBase64Url,
  macAssistantConsent,
  macLiveAgentConsent,
  openAssistantConsent,
  openLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import { attachSendCheck } from '../sendChecks';
import {
  ASSISTANT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE,
  LIVE_AGENT_CONSENTS_ROUTE,
  type E2eeAssistantConsentListResponse,
  type E2eeAssistantConsentRecord,
  type E2eeAssistantConsentResponse,
  type E2eeConfigResponse,
  type E2eeProjectAssistantConsentsResponse,
  type E2eeSaveAssistantConsentRequest
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import {
  raiseAssistantConsentFloor,
  type GrantStorage
} from './assistantConsentGrants';
import { E2eeApiError } from './e2eeApi';
import { unlockedAccount } from './unlockedKeys';
import {
  LiveAgentLocksUnavailableError,
  liveAgentConsentStops
} from '../agent/liveAgentConsentStops';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Which consent a context reads and writes: never the other's record. */
export type ConsentRecordKind = 'assistant' | 'live-agent';

const RECORDS = {
  assistant: {
    encode: encodeAssistantConsent,
    mac: macAssistantConsent,
    open: openAssistantConsent,
    copyVersion: ASSISTANT_CONSENT_COPY_VERSION,
    pin: 'openzcad:e2ee-assistant-consent-pin:v1:',
    seen: 'openzcad:e2ee-assistant-consent-seen:v1:',
    strictPins: false,
    unverified:
      'The account’s copy of your assistant choice for this project did not verify with your keys, so it is not trusted and nothing is sent.',
    rollback:
      'The account returned an older assistant choice for this project than this device has seen, so it is not trusted and nothing is sent.'
  },
  'live-agent': {
    encode: encodeLiveAgentConsent,
    mac: macLiveAgentConsent,
    open: openLiveAgentConsent,
    copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
    pin: 'openzcad:e2ee-live-agent-consent-pin:v1:',
    seen: 'openzcad:e2ee-live-agent-consent-seen:v1:',
    /**
     * The pin as it stands once the record verified, not as the read began
     * (another tab may have pinned a newer one meanwhile), and at the
     * pinned sequence only the record this device verified: two devices
     * can sign opposite choices from one floor, and the server holds both.
     */
    strictPins: true,
    unverified:
      'The account’s copy of your local agent choice for this project did not verify with your keys, so it is not trusted and nothing is sent.',
    rollback:
      'The account returned an older local agent choice for this project than this device has seen, so it is not trusted and nothing is sent.'
  }
} as const;

export interface AssistantConsentApi {
  list(): Promise<E2eeAssistantConsentListResponse>;
  load(projectId: string): Promise<E2eeAssistantConsentResponse>;
  save(
    projectId: string,
    request: E2eeSaveAssistantConsentRequest
  ): Promise<E2eeAssistantConsentResponse>;
  members(projectId: string): Promise<E2eeProjectAssistantConsentsResponse>;
  /**
   * The account's key config: the consent routes answer only while
   * encrypted projects are open to it, so Settings asks first.
   */
  config?(): Promise<E2eeConfigResponse>;
}

async function call<T>(
  fetcher: Fetch,
  path: string,
  method = 'GET',
  body?: unknown
): Promise<T> {
  // Built before the first await: a send check in effect goes with it.
  const init = attachSendCheck<RequestInit>({
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const response = await fetcher(path, init);
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    // A static host answers unknown routes with HTML; that is "not here".
  }
  if (!response.ok || payload === null || typeof payload !== 'object') {
    const details = (payload ?? {}) as { error?: unknown; code?: unknown };
    throw new E2eeApiError(
      response.ok ? 502 : response.status,
      typeof details.error === 'string'
        ? details.error
        : `${response.status} ${response.statusText}`,
      typeof details.code === 'string' ? details.code : undefined
    );
  }
  return payload as T;
}

const ROUTE = '/api/e2ee/assistant-consents';

export function createAssistantConsentApi(
  fetcher: Fetch = desktopFetch,
  route: string = ROUTE
): AssistantConsentApi {
  const one = (projectId: string) =>
    `${route}/${encodeURIComponent(projectId)}`;
  return {
    list: () => call(fetcher, route),
    load: (projectId) => call(fetcher, one(projectId)),
    save: (projectId, request) => call(fetcher, one(projectId), 'PUT', request),
    members: (projectId) => call(fetcher, `${one(projectId)}/members`),
    config: () => call(fetcher, '/api/e2ee/config')
  };
}

/** The live agent's records (no `/members`: nobody else is shown them). */
export function createLiveAgentConsentApi(
  fetcher: Fetch = desktopFetch
): AssistantConsentApi {
  return createAssistantConsentApi(fetcher, LIVE_AGENT_CONSENTS_ROUTE);
}

/** The highest consent sequence this device accepted, per account and project. */
export interface ConsentPinStore {
  read(userId: string, projectId: string): Promise<number | null>;
  write(userId: string, projectId: string, sequence: number): Promise<void>;
  /**
   * The record (base64url) this device last verified, with its sequence:
   * the one record a replaced account key may still vouch for. Optional:
   * without it no record under a replaced key is used.
   */
  seen?(
    userId: string,
    projectId: string
  ): Promise<{ readonly sequence: number; readonly record: string } | null>;
  remember?(
    userId: string,
    projectId: string,
    sequence: number,
    record: string
  ): Promise<void>;
}

const PIN_KEY = (userId: string, projectId: string) =>
  `${RECORDS.assistant.pin}${userId}:${projectId}`;

function parseSeen(
  raw: string | null | undefined
): { sequence: number; record: string } | null {
  try {
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    if (!value || typeof value !== 'object') return null;
    const { sequence, record } = value as Record<string, unknown>;
    return typeof sequence === 'number' &&
      Number.isSafeInteger(sequence) &&
      sequence >= 1 &&
      typeof record === 'string'
      ? { sequence, record }
      : null;
  } catch {
    return null;
  }
}

/**
 * Pins in localStorage. Storage that is blocked or cleared loses the pin,
 * which only weakens rollback detection back to first use; it never makes a
 * forged record verify.
 */
export function localStorageConsentPins(
  storage: GrantStorage | null = typeof window === 'undefined'
    ? null
    : window.localStorage,
  /** A live agent's pins are its own, and raise no assistant floor. */
  kind: ConsentRecordKind = 'assistant'
): ConsentPinStore {
  const PIN_KEY = (userId: string, projectId: string) =>
    `${RECORDS[kind].pin}${userId}:${projectId}`;
  const SEEN_KEY = (userId: string, projectId: string) =>
    `${RECORDS[kind].seen}${userId}:${projectId}`;
  return {
    async read(userId, projectId) {
      try {
        const value = Number(
          storage?.getItem(PIN_KEY(userId, projectId)) ?? NaN
        );
        return Number.isSafeInteger(value) && value >= 1 ? value : null;
      } catch {
        return null;
      }
    },
    async write(userId, projectId, sequence) {
      // The send gate's floor (`assistantConsentGrants.ts`): one key per
      // verified record, so no tab's write lowers it, unlike this pin's
      // read-then-write below, which serves only rollback detection.
      if (kind === 'assistant')
        raiseAssistantConsentFloor(userId, projectId, sequence, storage);
      try {
        const current = await this.read(userId, projectId);
        // A pin only moves forward, whichever tab writes it.
        if (current === null || sequence > current) {
          storage?.setItem(PIN_KEY(userId, projectId), String(sequence));
        }
      } catch {
        /* Best effort: see above. */
      }
    },
    async seen(userId, projectId) {
      try {
        return parseSeen(storage?.getItem(SEEN_KEY(userId, projectId)));
      } catch {
        return null;
      }
    },
    async remember(userId, projectId, sequence, record) {
      try {
        const current = parseSeen(
          storage?.getItem(SEEN_KEY(userId, projectId))
        );
        // A live agent's record: the first one remembered at a sequence
        // stays, so a rival record signed from the same floor never
        // replaces it (`strictPins`).
        if (
          current === null ||
          sequence > current.sequence ||
          (sequence === current.sequence && !RECORDS[kind].strictPins)
        ) {
          storage?.setItem(
            SEEN_KEY(userId, projectId),
            JSON.stringify({ sequence, record })
          );
        }
      } catch {
        /* Best effort: without it a replaced key vouches for nothing. */
      }
    }
  };
}

export function memoryConsentPins(
  kind: ConsentRecordKind = 'assistant'
): ConsentPinStore {
  const SEEN_KEY = (userId: string, projectId: string) =>
    `${RECORDS.assistant.seen}${userId}:${projectId}`;
  const pins = new Map<string, number>();
  const seen = new Map<string, { sequence: number; record: string }>();
  return {
    read: async (userId, projectId) =>
      pins.get(PIN_KEY(userId, projectId)) ?? null,
    write: async (userId, projectId, sequence) => {
      const key = PIN_KEY(userId, projectId);
      if (sequence > (pins.get(key) ?? 0)) pins.set(key, sequence);
    },
    seen: async (userId, projectId) =>
      seen.get(SEEN_KEY(userId, projectId)) ?? null,
    remember: async (userId, projectId, sequence, record) => {
      const key = SEEN_KEY(userId, projectId);
      const current = seen.get(key);
      if (
        !current ||
        sequence > current.sequence ||
        (sequence === current.sequence && !RECORDS[kind].strictPins)
      )
        seen.set(key, { sequence, record });
    }
  };
}

export interface AssistantConsentContext {
  readonly userId: string;
  /** The unlocked account key; never sent anywhere. */
  readonly accountKey: Uint8Array;
  readonly api: AssistantConsentApi;
  readonly pins: ConsentPinStore;
  /**
   * The account key as this page holds it now, as a copy the caller owns,
   * or null once it no longer holds the key `accountKey` was (a lock, a
   * rotation, a sign-out). Each operation takes its key from it when it
   * starts: the cached buffer `accountKey` names is zeroed in place, and a
   * context kept across an await (a load, then a save) would otherwise MAC
   * under zeros (#2618). Without it, a copy of `accountKey`.
   */
  readonly currentKey?: () => Uint8Array | null;
  /**
   * Runs one project's write outside a load or save (the reseal after a key
   * rotation) the way this kind's writes run: the live agent's under its
   * consent lock. Without it, as it is.
   */
  readonly serialize?: <T>(
    projectId: string,
    work: () => Promise<T>
  ) => Promise<T>;
  /**
   * This account's replaced keys, newest first (`olderAccountKeys`); the
   * caller zeroes each. Tried only for the record this device last
   * verified, which is then MAC'd again under `accountKey`.
   */
  readonly olderAccountKeys?: () => AsyncIterable<Uint8Array>;
  /**
   * The key this page held until a rotation, tried before the history for
   * the record this device last verified. A key source only: it vouches
   * for no other record.
   */
  readonly previousKey?: Uint8Array;
  /** The assistant's record unless set (`liveAgentConsentContext`). */
  readonly kind?: ConsentRecordKind;
}

/** The context's key changed since it was made: choose again. */
export const ASSISTANT_CONSENT_KEY_CHANGED_CODE = 'E2EE_ACCOUNT_KEY_CHANGED';

export type AssistantConsentState =
  /** Never answered (and this device saw no answer either). */
  | { readonly kind: 'none'; readonly floor: number }
  | {
      readonly kind: 'verified';
      readonly allowed: boolean;
      readonly copyVersion: number;
      readonly route: string;
      readonly sequence: number;
      readonly updatedAt: string;
    }
  | {
      readonly kind: 'refused';
      /** Bad MAC or malformed (`unverified`); older than the pin (`rollback`). */
      readonly reason: 'unverified' | 'rollback';
      readonly message: string;
      /** What a fresh write must exceed. */
      readonly floor: number;
    };

const recordsOf = (ctx: Pick<AssistantConsentContext, 'kind'>) =>
  RECORDS[ctx.kind ?? 'assistant'];

type OpenedConsent = Awaited<ReturnType<typeof openAssistantConsent>>;

/**
 * The record opened under the current key, or, when it is exactly the record
 * this device last verified, under the replaced key that MAC'd it (the
 * page's key until a rotation, else one from the history). A replaced key
 * vouches for nothing else, whatever its sequence. Throws when no key may
 * open it.
 */
async function openUnderAllowedKey(
  ctx: AssistantConsentContext,
  projectId: string,
  stored: E2eeAssistantConsentRecord
): Promise<{ opened: OpenedConsent; underOlderKey: boolean }> {
  const record = fromBase64Url(stored.record);
  const mac = fromBase64Url(stored.recordMac);
  const { open } = recordsOf(ctx);
  try {
    return {
      opened: await open(ctx.accountKey, record, mac),
      underOlderKey: false
    };
  } catch (error) {
    const seen = await ctx.pins.seen?.(ctx.userId, projectId);
    if (!seen || seen.record !== stored.record) throw error;
    if (ctx.previousKey) {
      try {
        return {
          opened: await open(ctx.previousKey, record, mac),
          underOlderKey: true
        };
      } catch {
        // MAC'd under an earlier key still: the history below.
      }
    }
    if (!ctx.olderAccountKeys) throw error;
    for await (const key of ctx.olderAccountKeys()) {
      try {
        return {
          opened: await open(key, record, mac),
          underOlderKey: true
        };
      } catch {
        // The next older key may have MAC'd it.
      } finally {
        key.fill(0);
      }
    }
    throw error;
  }
}

async function verify(
  ctx: AssistantConsentContext,
  projectId: string,
  stored: E2eeAssistantConsentRecord,
  pinned: number | null,
  /** Throw when a record under a replaced key could not be MAC'd again. */
  requireCurrentKey = false,
  /**
   * False only reads: no pin, no remembered record and no re-MAC of a
   * record under a replaced key are written.
   */
  writes = true
): Promise<AssistantConsentState> {
  const floor = Math.max(
    pinned ?? 0,
    Number.isSafeInteger(stored.sequence) ? stored.sequence : 0
  );
  let opened: OpenedConsent;
  let underOlderKey: boolean;
  try {
    ({ opened, underOlderKey } = await openUnderAllowedKey(
      ctx,
      projectId,
      stored
    ));
  } catch {
    return {
      kind: 'refused',
      reason: 'unverified',
      message: recordsOf(ctx).unverified,
      floor
    };
  }
  // Only the MAC'd record counts; the Worker's columns must agree with it.
  if (
    opened.userId !== ctx.userId ||
    opened.projectId !== projectId ||
    opened.sequence !== stored.sequence ||
    opened.allowed !== stored.allowed
  ) {
    return {
      kind: 'refused',
      reason: 'unverified',
      message: recordsOf(ctx).unverified,
      floor: Math.max(floor, opened.sequence)
    };
  }
  if (pinned !== null && opened.sequence < pinned) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message: recordsOf(ctx).rollback,
      floor
    };
  }
  const strict = recordsOf(ctx).strictPins;
  /**
   * A live agent's record against what this device holds now: no pin above
   * it, and no other record remembered at or above its sequence. Asked
   * before it is pinned and again before it is answered, since another tab
   * may pin or remember a newer one at any await in between.
   */
  const overtaken = async (): Promise<AssistantConsentState | null> => {
    if (!strict) return null;
    // The remembered record, the pin, then the record again. A
    // verification writes the pin, then the record: one landing between
    // the reads shows in the pin, or, when its pin write failed (storage
    // full), in the second record read.
    const first = await ctx.pins.seen?.(ctx.userId, projectId);
    const now = await ctx.pins.read(ctx.userId, projectId);
    const last = await ctx.pins.seen?.(ctx.userId, projectId);
    const newer = (
      seen: { sequence: number; record: string } | null | undefined
    ) =>
      !!seen &&
      (seen.sequence > opened.sequence ||
        (seen.sequence === opened.sequence && seen.record !== stored.record));
    return (now !== null && opened.sequence < now) ||
      newer(first) ||
      newer(last)
      ? {
          kind: 'refused',
          reason: 'rollback',
          message: recordsOf(ctx).rollback,
          floor: Math.max(
            floor,
            now ?? 0,
            first?.sequence ?? 0,
            last?.sequence ?? 0
          )
        }
      : null;
  };
  const before = await overtaken();
  if (before) return before;
  if (writes) await ctx.pins.write(ctx.userId, projectId, opened.sequence);
  const verified: AssistantConsentState = {
    kind: 'verified',
    allowed: opened.allowed,
    copyVersion: opened.copyVersion,
    route: opened.route,
    sequence: opened.sequence,
    updatedAt: stored.updatedAt
  };
  if (!writes) return (await overtaken()) ?? verified;
  if (!underOlderKey) {
    await ctx.pins.remember?.(
      ctx.userId,
      projectId,
      opened.sequence,
      stored.record
    );
    return (await overtaken()) ?? verified;
  }
  // Verified under a replaced key: MAC the same choice under the current
  // one now. A write that fails (offline, the project gone) keeps the
  // verified answer, and the next load tries again.
  try {
    const remaced = await writeConsent(ctx, projectId, {
      allowed: opened.allowed,
      copyVersion: opened.copyVersion,
      route: opened.route,
      sequence: Math.max(opened.sequence, pinned ?? 0) + 1
    });
    if (remaced.kind === 'verified') return remaced;
    if (requireCurrentKey) throw new Error('The consent was not MAC’d again.');
    return (await overtaken()) ?? verified;
  } catch (error) {
    if (requireCurrentKey) throw error;
    return (await overtaken()) ?? verified;
  }
}

function keyChanged(): E2eeApiError {
  return new E2eeApiError(
    409,
    'Your encryption keys changed while this was open. Try again.',
    ASSISTANT_CONSENT_KEY_CHANGED_CODE
  );
}

/**
 * Runs `work` with a copy of the context's account key that it owns: the
 * page's cached buffer is zeroed in place by a lock or a key rotation, and
 * a MAC computed from it after an await would be one under zeros (#2618).
 */
async function withOwnedKey<T>(
  ctx: AssistantConsentContext,
  work: (ctx: AssistantConsentContext) => Promise<T>
): Promise<T> {
  // Taken now, from the key the page holds now: a context made before a
  // rotation (a load, then a save) names a buffer the rotation zeroed.
  const accountKey = ctx.currentKey ? ctx.currentKey() : ctx.accountKey.slice();
  if (!accountKey || accountKey.every((byte) => byte === 0)) {
    accountKey?.fill(0);
    throw keyChanged();
  }
  const previousKey = ctx.previousKey?.slice();
  try {
    return await work({
      ...ctx,
      accountKey,
      ...(previousKey ? { previousKey } : {})
    });
  } finally {
    accountKey.fill(0);
    previousKey?.fill(0);
  }
}

/** Reads, verifies and pins this account's consent for one project. */
export async function loadAssistantConsent(
  ctx: AssistantConsentContext,
  projectId: string
): Promise<AssistantConsentState> {
  return withOwnedKey(ctx, async (ctx) => {
    const [{ consent }, pinned] = await Promise.all([
      ctx.api.load(projectId),
      ctx.pins.read(ctx.userId, projectId)
    ]);
    if (!consent) {
      // A record this device saw that the account no longer has is a
      // rollback; refusing it costs nothing, since refusing sends nothing.
      return pinned === null
        ? { kind: 'none', floor: 0 }
        : {
            kind: 'refused',
            reason: 'rollback',
            message: recordsOf(ctx).rollback,
            floor: pinned
          };
    }
    return verify(ctx, projectId, consent, pinned);
  });
}

/**
 * Verifies a record from the account's list (Settings › Encryption), with
 * the same pin. Never trusts the Worker's columns on their own.
 */
export async function verifyListedConsent(
  ctx: AssistantConsentContext,
  stored: E2eeAssistantConsentRecord,
  /**
   * False: write nothing, not the pin, the remembered record or the re-MAC
   * of a record under a replaced key. The live agent's list only reads, so
   * it never waits on the consent lock its writes take, nor writes outside
   * it.
   */
  writes = true
): Promise<AssistantConsentState> {
  return withOwnedKey(ctx, async (ctx) =>
    verify(
      ctx,
      stored.projectId,
      stored,
      await ctx.pins.read(ctx.userId, stored.projectId),
      false,
      writes
    )
  );
}

/**
 * Writes the next record, one past everything this device knows of: its
 * pin and the account's last sequence (`floor`). `allowed = false` is a
 * revocation. The answer must be the record just written.
 */
export async function saveAssistantConsent(
  ctx: AssistantConsentContext,
  projectId: string,
  choice: { allowed: boolean; route: string },
  floor: number
): Promise<AssistantConsentState> {
  return withOwnedKey(ctx, async (ctx) => {
    const pinned = await ctx.pins.read(ctx.userId, projectId);
    return writeConsent(ctx, projectId, {
      allowed: choice.allowed,
      copyVersion: recordsOf(ctx).copyVersion,
      route: choice.allowed ? choice.route : '',
      sequence: Math.max(pinned ?? 0, floor) + 1
    });
  });
}

/** MACs and stores one record under `ctx.accountKey`, which the caller owns. */
async function writeConsent(
  ctx: AssistantConsentContext,
  projectId: string,
  choice: {
    allowed: boolean;
    copyVersion: number;
    route: string;
    sequence: number;
  }
): Promise<AssistantConsentState> {
  const { encode, mac: macRecord } = recordsOf(ctx);
  const record = encode({
    userId: ctx.userId,
    projectId,
    allowed: choice.allowed,
    copyVersion: choice.copyVersion,
    route: choice.route,
    sequence: choice.sequence
  });
  const mac = await macRecord(ctx.accountKey, record);
  const { consent } = await ctx.api.save(projectId, {
    record: toBase64Url(record),
    recordMac: toBase64Url(mac)
  });
  if (!consent || consent.record !== toBase64Url(record)) {
    throw new E2eeApiError(
      502,
      'The account did not store this choice as sent. Try again.'
    );
  }
  // The record just written is under the current key: no replaced key and
  // no second re-MAC on its way back.
  const current: AssistantConsentContext = {
    userId: ctx.userId,
    accountKey: ctx.accountKey,
    api: ctx.api,
    pins: ctx.pins,
    ...(ctx.kind ? { kind: ctx.kind } : {})
  };
  return verify(
    current,
    projectId,
    consent,
    await ctx.pins.read(ctx.userId, projectId)
  );
}

/**
 * MACs this account's consents again under the current key after a
 * rotation (`accountRecordRotation.ts`): each one that is exactly the record
 * this device last verified, opened under `previousKey` (the key the page
 * held until then, when it saw the rotation) or the history. Any other
 * record under a replaced key is left alone: this device cannot vouch for
 * it. Resolves true once every consent was handled, false when one should
 * be tried again (offline, a refused write).
 */
export async function resealConsentsAfterRotation(
  ctx: AssistantConsentContext,
  previousKey?: Uint8Array | null
): Promise<boolean> {
  let consents: readonly E2eeAssistantConsentRecord[];
  try {
    ({ consents } = await ctx.api.list());
  } catch (caught) {
    // The live agent's records arrived later (migration 0086): a Worker
    // without its route or table (404, 503) holds none to carry.
    const status = (caught as { status?: unknown } | null)?.status;
    return ctx.kind === 'live-agent' && (status === 404 || status === 503);
  }
  let complete = true;
  for (const stored of consents) {
    try {
      const work = () =>
        withOwnedKey(
          previousKey ? { ...ctx, previousKey } : ctx,
          async (owned) =>
            verify(
              owned,
              stored.projectId,
              stored,
              await owned.pins.read(owned.userId, stored.projectId),
              true
            )
        );
      await (ctx.serialize ? ctx.serialize(stored.projectId, work) : work());
    } catch {
      complete = false;
    }
  }
  return complete;
}

/** What a write must exceed, from any state. */
export function consentFloor(state: AssistantConsentState): number {
  return state.kind === 'verified' ? state.sequence : state.floor;
}

/**
 * The one test before anything is sent: a verified record that allows this
 * project, for the current copy and for exactly this provider route.
 */
export function consentPermits(
  state: AssistantConsentState | null | undefined,
  route: string
): boolean {
  return (
    state?.kind === 'verified' &&
    state.allowed &&
    state.copyVersion === ASSISTANT_CONSENT_COPY_VERSION &&
    state.route === route
  );
}

/**
 * The live agent's test (L21 B5, decision D3): a verified record that
 * allows this project for the agent's current copy and its route. Never
 * true for an assistant record, and `consentPermits` never for this one.
 */
export function liveAgentConsentPermits(
  state: AssistantConsentState | null | undefined
): boolean {
  return (
    state?.kind === 'verified' &&
    state.allowed &&
    state.copyVersion === LIVE_AGENT_CONSENT_COPY_VERSION &&
    state.route === LIVE_AGENT_CONSENT_ROUTE
  );
}

/** The signed-in account's id, for views that are not handed one. */
export async function sessionUserId(
  fetcher: Fetch = desktopFetch
): Promise<string | null> {
  try {
    const response = await fetcher('/api/session', {
      credentials: 'same-origin'
    });
    if (!response.ok) return null;
    const session = (await response.json()) as { userId?: unknown };
    return typeof session.userId === 'string' ? session.userId : null;
  } catch {
    return null;
  }
}

/**
 * This page's context for the account's live agent consents (L21 B5): its
 * own records, route and pins, never the assistant's.
 */
export function liveAgentConsentContext(
  userId: string,
  api: AssistantConsentApi = createLiveAgentConsentApi(),
  pins: ConsentPinStore = localStorageConsentPins(undefined, 'live-agent')
): AssistantConsentContext | null {
  const ctx = assistantConsentContext(userId, api, pins);
  return ctx
    ? {
        ...ctx,
        kind: 'live-agent',
        // Under the consent lock; without Web Locks no Allow can run, so
        // the reseal runs as it is.
        serialize: (projectId, work) =>
          liveAgentConsentStops()
            .check(userId, projectId, work)
            .catch((caught: unknown) =>
              caught instanceof LiveAgentLocksUnavailableError
                ? work()
                : Promise.reject(caught as Error)
            )
      }
    : null;
}

/** This page's consent context for an account, when its keys are unlocked here. */
export function assistantConsentContext(
  userId: string,
  api: AssistantConsentApi = createAssistantConsentApi(),
  pins: ConsentPinStore = localStorageConsentPins()
): AssistantConsentContext | null {
  const account = unlockedAccount(userId);
  return account
    ? {
        userId,
        accountKey: account.accountKey,
        // The same unlock only: after a rotation the next action makes a
        // new context, rather than MAC under a key it did not read with.
        currentKey: () => {
          const now = unlockedAccount(userId);
          return now &&
            now.commitment === account.commitment &&
            now.generation === account.generation
            ? now.accountKey.slice()
            : null;
        },
        api,
        pins,
        olderAccountKeys: async function* () {
          const { olderAccountKeys } = await import('./projectPreferences');
          for await (const { key } of olderAccountKeys(userId)) yield key;
        }
      }
    : null;
}
