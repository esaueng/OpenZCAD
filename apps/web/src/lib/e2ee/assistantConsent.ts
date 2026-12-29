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
  accountKeyCommitment,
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
  CONSENT_SEQUENCE_CEILING,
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
import { type GrantStorage } from './assistantConsentGrants';
import { E2eeApiError } from './e2eeApi';
import { unlockedAccount } from './unlockedKeys';
import {
  LiveAgentLocksUnavailableError,
  liveAgentConsentStops
} from '../agent/liveAgentConsentStops';

import {
  consentFence,
  consentScope,
  consentStorage,
  invalidateConsentGeneration,
  observeConsentGeneration,
  readConsentGeneration,
  storeConsentGeneration,
  withConsentState
} from './consentGenerationState';
import {
  consentMarkerBank,
  consentMarkersHealthy,
  consentMinimumPermits,
  initializeConsentMarkers,
  publishConsentMinimum,
  removeRetiredConsentMarkers
} from './consentFloorMarkers';
import {
  signAccountRecordWrite,
  type AccountRecordWriteSigner
} from './accountRecordSigning';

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
  readonly storage?: GrantStorage | null;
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
    storage,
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
        // The first record remembered at a sequence stays.
        if (current === null || sequence > current.sequence) {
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
    `${RECORDS[kind].seen}${userId}:${projectId}`;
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
      if (!current || sequence > current.sequence)
        seen.set(key, { sequence, record });
    }
  };
}

export interface AssistantConsentContext {
  readonly signWrite?: AccountRecordWriteSigner;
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
      readonly consentGeneration?: string;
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
  const floor = pinned ?? 0;
  void requireCurrentKey;
  void writes;
  let opened: OpenedConsent;
  let underOlderKey: boolean;
  try {
    ({ opened, underOlderKey } = await openUnderAllowedKey(
      ctx,
      projectId,
      stored
    ));
  } catch {
    if (
      readConsentGeneration(
        ctx.kind ?? 'assistant',
        ctx.userId,
        projectId,
        ctx.pins.storage ?? consentStorage()
      )
    )
      invalidateConsentGeneration(
        ctx.kind ?? 'assistant',
        ctx.userId,
        projectId,
        ctx.pins.storage ?? consentStorage()
      );
    return {
      kind: 'refused',
      reason: 'unverified',
      message: recordsOf(ctx).unverified,
      floor
    };
  }
  if (
    opened.userId !== ctx.userId ||
    opened.projectId !== projectId ||
    opened.sequence > CONSENT_SEQUENCE_CEILING
  ) {
    return {
      kind: 'refused',
      reason: 'unverified',
      message: recordsOf(ctx).unverified,
      floor: 0
    };
  }
  if (!opened.consentGeneration) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message:
        'Renew this permission to upgrade access on this browser. Your previous Stop remains in effect.',
      floor: 0
    };
  }
  if (underOlderKey) {
    invalidateConsentGeneration(
      ctx.kind ?? 'assistant',
      ctx.userId,
      projectId,
      ctx.pins.storage ?? consentStorage()
    );
    return {
      kind: 'refused',
      reason: 'unverified',
      message: 'Your encryption keys changed. Renew this permission.',
      floor: 0
    };
  }
  const accepted = await observeConsentGeneration(
    ctx.kind ?? 'assistant',
    ctx.userId,
    projectId,
    { ...opened, consentGeneration: opened.consentGeneration },
    stored.record,
    ctx.pins.storage ?? consentStorage()
  );
  if (
    !accepted ||
    opened.sequence !== stored.sequence ||
    opened.allowed !== stored.allowed
  ) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message: 'This permission changed or needs renewal. Nothing is sent.',
      floor: 0
    };
  }
  return {
    kind: 'verified',
    allowed: opened.allowed,
    route: opened.route,
    copyVersion: opened.copyVersion,
    sequence: opened.sequence,
    consentGeneration: opened.consentGeneration,
    updatedAt: stored.updatedAt
  };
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
   * False: publish only the grant floor. The live agent’s list defers
   * pinning, remembering and re-MAC to the consent lock.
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
  void floor;
  return withOwnedKey(ctx, async (owned) =>
    saveGenerationChoice(owned, projectId, choice)
  );
}

async function signedConsent(ctx: AssistantConsentContext, record: Uint8Array) {
  const mac = await recordsOf(ctx).mac(ctx.accountKey, record);
  return {
    record: toBase64Url(record),
    recordMac: toBase64Url(mac),
    recordSignature: await (ctx.signWrite ?? signAccountRecordWrite)({
      userId: ctx.userId,
      record:
        ctx.kind === 'live-agent' ? 'live-agent-consent' : 'assistant-consent',
      content: record,
      mac,
      expectedRevision: 0,
      accountKeyCommitment: await accountKeyCommitment(ctx.accountKey)
    })
  };
}

const CONSENT_GENERATION = /^[a-f0-9]{32}$/;

/**
 * The generation a renewal must name as the one it replaces. The Worker
 * compares it with its own column, which leads here: a row that an older
 * Worker wrote after migration 0088 (a rollback, or a request in flight)
 * holds a version 1 record under the generation it had before. The record's
 * own field serves an answer without the column. Neither is authenticated,
 * and a wrong one is only refused: the new record is always a Stop.
 */
function storedConsentGeneration(
  remote: E2eeAssistantConsentRecord | null
): string {
  if (!remote) return 'legacy';
  if (remote.consentGeneration !== undefined)
    return CONSENT_GENERATION.test(remote.consentGeneration)
      ? remote.consentGeneration
      : 'legacy';
  const raw = JSON.parse(
    new TextDecoder().decode(fromBase64Url(remote.record))
  ) as { consentGeneration?: unknown } | null;
  const generation = raw?.consentGeneration;
  return typeof generation === 'string' && CONSENT_GENERATION.test(generation)
    ? generation
    : 'legacy';
}

/** Every upgrade/recovery starts with an explicit authenticated Stop. A later
 * click is required for Allow. No legacy floor/pin/seen/grant key is removed. */
async function saveGenerationChoice(
  ctx: AssistantConsentContext,
  projectId: string,
  choice: { allowed: boolean; route: string }
): Promise<AssistantConsentState> {
  const kind = ctx.kind ?? 'assistant';
  const storage = ctx.pins.storage ?? consentStorage();
  if (!storage) throw new Error('Browser storage is unavailable.');
  const { consent: remote } = await ctx.api.load(projectId);
  let local = readConsentGeneration(kind, ctx.userId, projectId, storage);
  let current: OpenedConsent | null = null;
  if (remote) {
    try {
      current = await recordsOf(ctx).open(
        ctx.accountKey,
        fromBase64Url(remote.record),
        fromBase64Url(remote.recordMac)
      );
    } catch {
      /* An authenticated Stop may replace a damaged row. */
    }
    if (
      current &&
      (current.userId !== ctx.userId || current.projectId !== projectId)
    )
      throw new Error('The permission names another project.');
  }
  if (current && current.sequence > CONSENT_SEQUENCE_CEILING) current = null;
  if (
    current?.consentGeneration &&
    current.consentGeneration === local?.consentGeneration &&
    !local.pending &&
    consentMarkersHealthy(
      storage,
      consentScope(kind, ctx.userId, projectId),
      local.consentGeneration
    )
  ) {
    await observeConsentGeneration(
      kind,
      ctx.userId,
      projectId,
      { ...current, consentGeneration: current.consentGeneration },
      remote!.record,
      storage
    );
    local = readConsentGeneration(kind, ctx.userId, projectId, storage);
  }
  const renew =
    !local ||
    local.pending ||
    !current?.consentGeneration ||
    current.consentGeneration !== local.consentGeneration ||
    local.sequence >= CONSENT_SEQUENCE_CEILING ||
    local.conflict ||
    consentFence(kind, ctx.userId, projectId, storage) !== local.fence ||
    !consentMinimumPermits(
      storage,
      consentScope(kind, ctx.userId, projectId),
      local.consentGeneration,
      Math.min(local.sequence + 1, CONSENT_SEQUENCE_CEILING)
    );
  if (renew) {
    const pending = await withConsentState(
      kind,
      ctx.userId,
      projectId,
      async () => {
        const now = readConsentGeneration(kind, ctx.userId, projectId, storage);
        // The Worker takes a renewal only from the generation its row holds.
        const previousConsentGeneration = storedConsentGeneration(remote);
        if (
          now?.pending &&
          // Its answer may have been lost: the same Stop is safe to send.
          (now.previousConsentGeneration === previousConsentGeneration ||
            (current !== null && remote?.record === now.pending.record))
        )
          return now;
        // Another device's renewal replaced the one a pending Stop names, so
        // that Stop can never be stored. A new one takes its place here.
        let consentGeneration: string;
        do {
          consentGeneration = Array.from(
            crypto.getRandomValues(new Uint8Array(16)),
            (b) => b.toString(16).padStart(2, '0')
          ).join('');
        } while (
          now &&
          consentMarkerBank(consentGeneration) ===
            consentMarkerBank(now.consentGeneration)
        );
        const record = recordsOf(ctx).encode({
          userId: ctx.userId,
          projectId,
          allowed: false,
          route: '',
          copyVersion: recordsOf(ctx).copyVersion,
          sequence: 1,
          consentGeneration,
          previousConsentGeneration
        });
        const request = await signedConsent(ctx, record);
        const fence = invalidateConsentGeneration(
          kind,
          ctx.userId,
          projectId,
          storage
        );
        initializeConsentMarkers(
          storage,
          consentScope(kind, ctx.userId, projectId),
          consentGeneration
        );
        const state = {
          consentGeneration,
          previousConsentGeneration,
          sequence: 0,
          minimum: 2,
          record: '',
          conflict: false,
          fence,
          pending: { record: request.record, recordMac: request.recordMac }
        };
        storeConsentGeneration(kind, ctx.userId, projectId, state, storage);
        return state;
      }
    );
    const bytes = fromBase64Url(pending.pending!.record);
    const request = await signedConsent(ctx, bytes);
    const { consent } = await ctx.api.save(projectId, request);
    if (
      !consent ||
      consent.record !== request.record ||
      consent.recordMac !== request.recordMac
    )
      throw new Error('The renewal was not stored. Try again.');
    await withConsentState(kind, ctx.userId, projectId, () => {
      const now = readConsentGeneration(kind, ctx.userId, projectId, storage);
      if (now?.pending?.record !== request.record)
        throw new Error('The permission changed during renewal.');
      let markersFailed = false;
      try {
        publishConsentMinimum(
          storage,
          consentScope(kind, ctx.userId, projectId),
          now.consentGeneration,
          2
        );
      } catch {
        markersFailed = true;
      }
      const { pending: discarded, ...settled } = now;
      void discarded;
      storeConsentGeneration(
        kind,
        ctx.userId,
        projectId,
        {
          ...settled,
          conflict: settled.conflict || markersFailed,
          sequence: Math.max(1, settled.sequence),
          record: settled.sequence > 1 ? settled.record : request.record
        },
        storage
      );
      removeRetiredConsentMarkers(
        storage,
        consentScope(kind, ctx.userId, projectId),
        settled.previousConsentGeneration
      );
      if (markersFailed)
        throw new Error(
          'Access is stopped. Free browser storage and renew this permission again.'
        );
    });
    return verify(ctx, projectId, consent, null);
  }
  if (!local || !current) throw new Error('Renew this project permission.');
  const record = recordsOf(ctx).encode({
    userId: ctx.userId,
    projectId,
    ...choice,
    route: choice.allowed ? choice.route : '',
    copyVersion: recordsOf(ctx).copyVersion,
    sequence: Math.max(local.sequence, current.sequence) + 1,
    consentGeneration: local.consentGeneration,
    previousConsentGeneration: local.previousConsentGeneration
  });
  const request = await signedConsent(ctx, record);
  const { consent } = await ctx.api.save(projectId, request);
  if (
    !consent ||
    consent.record !== request.record ||
    consent.recordMac !== request.recordMac
  )
    throw new Error('The permission was not stored. Try again.');
  return verify(ctx, projectId, consent, null);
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
    !!state.consentGeneration &&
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
    !!state.consentGeneration &&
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
