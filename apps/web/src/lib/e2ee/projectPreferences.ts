/**
 * The "Encrypt new projects" opt-in (ADR-024 Phase 4, decision D2). The
 * record `{userId, encryptNewProjects, sequence}` is MAC'd under a key the
 * account key derives (`@openzcad/crypto` account records), stored by the
 * Worker, and pinned on this device: a server copy whose MAC does not verify,
 * that names another account, or whose sequence is older than the pin is
 * refused, and the setting is shown as unknown rather than as off.
 *
 * The record names no account key. One MAC'd before an account-key rotation
 * (a device or passkey removal, or the post-quantum switch's K₂) verifies
 * under the older key, opened through the account-key history like any
 * account record (ADR-024, Account-key rotation), and the next write MACs
 * it under the current key.
 */
import {
  accountKeySequences,
  encodeProjectPreferences,
  fromBase64Url,
  macProjectPreferences,
  openProjectPreferences,
  toBase64Url
} from '@openzcad/crypto';
import type {
  E2eeConfigResponse,
  E2eeProjectPreferenceRecord,
  E2eeProjectPreferenceResponse,
  E2eeSaveProjectPreferenceRequest
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import { E2eeApiError } from './e2eeApi';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProjectPreferenceApi {
  config(): Promise<E2eeConfigResponse>;
  load(): Promise<E2eeProjectPreferenceResponse>;
  save(
    request: E2eeSaveProjectPreferenceRequest
  ): Promise<E2eeProjectPreferenceResponse>;
}

async function call<T>(
  fetcher: Fetch,
  path: string,
  method = 'GET',
  body?: unknown
): Promise<T> {
  const response = await fetcher(path, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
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

export function createProjectPreferenceApi(
  fetcher: Fetch = desktopFetch
): ProjectPreferenceApi {
  return {
    config: () => call(fetcher, '/api/e2ee/config'),
    load: () => call(fetcher, '/api/e2ee/project-preferences'),
    save: (request) =>
      call(fetcher, '/api/e2ee/project-preferences', 'PUT', request)
  };
}

import type { PreferencePinStore } from './preferencePins';
export {
  localStoragePreferencePins,
  memoryPreferencePins,
  type PreferencePinStore
} from './preferencePins';

export interface ProjectPreferenceContext {
  readonly userId: string;
  /** The unlocked account key; never sent anywhere. */
  readonly accountKey: Uint8Array;
  readonly api: ProjectPreferenceApi;
  readonly pins: PreferencePinStore;
  /**
   * Account keys older than `accountKey`, newest first, each a copy the
   * caller of `next` zeroes: tried only when the record does not verify
   * under `accountKey`. `olderAccountKeys` gives this page's. Without it a
   * record MAC'd before a rotation is refused.
   */
  readonly olderAccountKeys?: () => AsyncIterable<Uint8Array>;
}

/**
 * This page's account keys older than the current one, newest first,
 * through the account-key history: the current identity's earlier keys,
 * then those of identities a recovery-key replacement retired. Each is
 * opened only when asked for, and nothing when keys are locked or the
 * history cannot be read.
 */
export async function* olderAccountKeys(
  userId: string
): AsyncGenerator<Uint8Array> {
  let opened: {
    open: (keySequence: number, generation?: number) => Promise<Uint8Array>;
    ids: { generation: number; keySequence: number }[];
  };
  try {
    const [accountKeys, { createE2eeApi }, { deviceKeyStore }, keySession] =
      await Promise.all([
        import('./accountKeys'),
        import('./e2eeApi'),
        import('./keychainDeviceKeys'),
        import('./keySession')
      ]);
    const revision = keySession.getKeySessionRevision();
    const ctx = {
      userId,
      api: createE2eeApi(),
      store: deviceKeyStore(),
      isCurrent: () => keySession.getKeySessionRevision() === revision
    };
    const state = await accountKeys.loadEncryption(ctx);
    if (state.kind !== 'ready' || !state.account.unlocked) return;
    const account = state.account;
    const own = accountKeySequences(account.list)
      .slice(0, -1)
      .reverse()
      .map((keySequence) => ({ generation: account.generation, keySequence }));
    const retired = (await ctx.api.accountKeyHistory()).history
      .filter((row) => row.generation < account.generation)
      .sort(
        (a, b) => b.generation - a.generation || b.keySequence - a.keySequence
      )
      .map(({ generation, keySequence }) => ({ generation, keySequence }));
    opened = {
      open: (keySequence, generation) =>
        accountKeys.openAccountKeyChain(ctx, account, keySequence, generation),
      ids: [...own, ...retired]
    };
  } catch {
    return;
  }
  for (const id of opened.ids) {
    let key: Uint8Array;
    try {
      key = await opened.open(id.keySequence, id.generation);
    } catch {
      continue; // Not reachable from here: the next older key may be.
    }
    yield key;
  }
}

/** Opens the record under the current key, else under an older one. */
async function openUnderAnyKey(
  ctx: ProjectPreferenceContext,
  stored: E2eeProjectPreferenceRecord
): Promise<Awaited<ReturnType<typeof openProjectPreferences>>> {
  const record = fromBase64Url(stored.record);
  const mac = fromBase64Url(stored.recordMac);
  try {
    return await openProjectPreferences(ctx.accountKey, record, mac);
  } catch (error) {
    if (!ctx.olderAccountKeys) throw error;
    for await (const key of ctx.olderAccountKeys()) {
      try {
        return await openProjectPreferences(key, record, mac);
      } catch {
        // Not this key.
      } finally {
        key.fill(0);
      }
    }
    throw error;
  }
}

export type ProjectPreferenceRefusal =
  /** The MAC did not verify under this account key, or the record is malformed. */
  | 'unverified'
  /** Older than the sequence this device already accepted, or withdrawn. */
  | 'rollback';

export type ProjectPreferenceState =
  | { readonly kind: 'unset'; readonly pinned: number | null }
  | {
      readonly kind: 'verified';
      readonly encryptNewProjects: boolean;
      readonly sequence: number;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ProjectPreferenceRefusal;
      readonly message: string;
      /** What a fresh write must exceed: the server's and the pin's sequence. */
      readonly floor: number;
    };

const UNVERIFIED_MESSAGE =
  'The account’s copy of this setting did not verify with your keys, so it is not trusted. Choose the setting again to replace it.';
const FORK_MESSAGE =
  'The account returned a different copy of this setting than this device has already seen at the same point, so it is not trusted. Choose the setting again to replace it.';
const ROLLBACK_MESSAGE =
  'The account returned an older copy of this setting than this device has already seen, so it is not trusted. Choose the setting again to replace it.';

async function verify(
  ctx: ProjectPreferenceContext,
  stored: E2eeProjectPreferenceRecord,
  pinned: number | null
): Promise<ProjectPreferenceState> {
  const floor = Math.max(
    pinned ?? 0,
    Number.isSafeInteger(stored.sequence) ? stored.sequence : 0
  );
  let opened;
  try {
    opened = await openUnderAnyKey(ctx, stored);
  } catch {
    // A wrong key, altered bytes or a malformed record: none is trusted.
    return {
      kind: 'refused',
      reason: 'unverified',
      message: UNVERIFIED_MESSAGE,
      floor
    };
  }
  // The Worker's own reading of the record decides its refusals (D2); a copy
  // whose columns disagree with the MAC'd record is not trusted either.
  if (
    opened.userId !== ctx.userId ||
    opened.sequence !== stored.sequence ||
    opened.encryptNewProjects !== stored.encryptNewProjects
  ) {
    return {
      kind: 'refused',
      reason: 'unverified',
      message: UNVERIFIED_MESSAGE,
      floor: Math.max(floor, opened.sequence)
    };
  }
  if (pinned !== null && opened.sequence < pinned) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message: ROLLBACK_MESSAGE,
      floor
    };
  }
  await ctx.pins.write(ctx.userId, opened.sequence, opened.encryptNewProjects);
  // Another tab may have pinned a newer record since this one was read: an
  // older record is then a rollback, however it verified.
  const after = await ctx.pins.read(ctx.userId);
  if (after !== null && after > opened.sequence) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message: ROLLBACK_MESSAGE,
      floor: Math.max(floor, after)
    };
  }
  // Two authentic records at one sequence (two tabs wrote at once): the
  // one this device pinned first stands, and the other is not an update.
  const pinnedValue = await ctx.pins.pinnedValue(ctx.userId);
  if (
    after === opened.sequence &&
    pinnedValue !== null &&
    pinnedValue !== opened.encryptNewProjects
  ) {
    return {
      kind: 'refused',
      reason: 'rollback',
      message: FORK_MESSAGE,
      floor: Math.max(floor, after)
    };
  }
  return {
    kind: 'verified',
    encryptNewProjects: opened.encryptNewProjects,
    sequence: opened.sequence
  };
}

/** Reads, verifies and pins the account's opt-in. */
export async function loadProjectPreference(
  ctx: ProjectPreferenceContext
): Promise<ProjectPreferenceState> {
  const accountKey = ctx.accountKey.slice();
  try {
    return await loadOwnedProjectPreference({ ...ctx, accountKey });
  } finally {
    accountKey.fill(0);
  }
}

async function loadOwnedProjectPreference(
  ctx: ProjectPreferenceContext
): Promise<ProjectPreferenceState> {
  const [{ preference }, pinned] = await Promise.all([
    ctx.api.load(),
    ctx.pins.read(ctx.userId)
  ]);
  if (!preference) {
    // A record this device saw that the account no longer has is a rollback
    // too: withdrawing it would quietly turn the opt-in off.
    return pinned === null
      ? { kind: 'unset', pinned }
      : {
          kind: 'refused',
          reason: 'rollback',
          message: ROLLBACK_MESSAGE,
          floor: pinned
        };
  }
  return verify(ctx, preference, pinned);
}

/**
 * Writes a new record one past everything this device knows of: its pin and
 * the account's last sequence (`floor`). The answer must be the record just
 * written; it is verified and pinned like a load.
 */
export async function saveProjectPreference(
  ctx: ProjectPreferenceContext,
  encryptNewProjects: boolean,
  floor: number
): Promise<ProjectPreferenceState> {
  const accountKey = ctx.accountKey.slice();
  try {
    return await saveOwnedProjectPreference(
      { ...ctx, accountKey },
      encryptNewProjects,
      floor
    );
  } finally {
    accountKey.fill(0);
  }
}

async function saveOwnedProjectPreference(
  ctx: ProjectPreferenceContext,
  encryptNewProjects: boolean,
  floor: number
): Promise<ProjectPreferenceState> {
  const pinned = await ctx.pins.read(ctx.userId);
  const sequence = Math.max(pinned ?? 0, floor) + 1;
  const record = encodeProjectPreferences({
    userId: ctx.userId,
    encryptNewProjects,
    sequence
  });
  const mac = await macProjectPreferences(ctx.accountKey, record);
  const { preference } = await ctx.api.save({
    record: toBase64Url(record),
    recordMac: toBase64Url(mac)
  });
  if (!preference || preference.record !== toBase64Url(record)) {
    throw new E2eeApiError(
      502,
      'The account did not store this setting as sent. Try again.'
    );
  }
  return verify(ctx, preference, await ctx.pins.read(ctx.userId));
}

/** What a toggle shows: the floor a write must exceed, from any state. */
export function preferenceFloor(state: ProjectPreferenceState): number {
  return state.kind === 'verified'
    ? state.sequence
    : state.kind === 'refused'
      ? state.floor
      : (state.pinned ?? 0);
}
