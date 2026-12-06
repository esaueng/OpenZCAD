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
 * account record (ADR-024, Account-key rotation), and is MAC'd again under
 * the current key at once (the next load retries a write that fails).
 *
 * After the account's post-quantum floor, a key older than the floor (K₁ or
 * earlier) has Seal 1 copies, so a record that verifies only under one may
 * one day be forged. Trust is then asymmetric, so that a forgery can only
 * fail safe: such a record is used when it says "on", and one that says
 * "off" is refused as unverified with `encryptByDefault`, so new projects
 * are encrypted until the user chooses again. The switch itself MACs the
 * record under K₂ (`resealProjectPreference`), so this is rare.
 *
 * After the floor every record this browser writes names the account key
 * it is MAC'd under (version 2, #2618), and the Worker refuses one that
 * does not name the current post-floor key: a tab still holding K₁ cannot
 * store an "off" by accident. New projects are created in plaintext only
 * for an "off" that names its key and verified under the current one
 * (`api.ts`); a version 1 record found after the floor is MAC'd again.
 */
import {
  accountKeyCommitment,
  accountKeySequences,
  encodeProjectPreferences,
  fromBase64Url,
  macProjectPreferences,
  openProjectPreferences,
  toBase64Url,
  toHex,
  type ProjectPreferencesAccountKey
} from '@openzcad/crypto';
import { attachSendCheck, sendingWith } from '../sendChecks';
import type {
  E2eeConfigResponse,
  E2eeProjectPreferenceRecord,
  E2eeProjectPreferenceResponse,
  E2eeSaveProjectPreferenceRequest
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import type { E2eeContext } from './accountKeys';
import { E2eeApiError } from './e2eeApi';
import { floorSequenceOf, isPqSwitchedAccount } from './pqFloorMarker';
import type { AccountRecordWriteSigner } from './accountRecordSigning';

/** This page's device signs, loaded only when a write is made. */
const pageSigner: AccountRecordWriteSigner = async (write) =>
  (await import('./accountRecordSigning')).signAccountRecordWrite(write);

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
   * Account keys older than `accountKey`, newest first, each key a copy
   * this module zeroes: tried only when the record does not verify under
   * `accountKey`. `olderAccountKeys` gives this page's. Without it a record
   * MAC'd before a rotation is refused.
   */
  readonly olderAccountKeys?: () => AsyncIterable<OlderAccountKey>;
  /**
   * Which key `accountKey` is, `{generation, keySequence}`, named by every
   * record written after the account's post-quantum floor (#2618); null
   * when it is not the account's current key. The post-quantum switch
   * passes K₂'s; otherwise this page's verified account answers it.
   */
  readonly accountKeyId?: () => Promise<ProjectPreferencesAccountKey | null>;
  /**
   * The key operation's guard, when one runs this (the switch's reseal):
   * checked before each request and before the account key MACs a record,
   * so a lock meanwhile sends nothing. It throws to end the operation.
   */
  readonly assertActive?: () => void;
  /**
   * Signs the write for the Worker (#2667 question 4): a certified device's
   * account record write over the record and its MAC. This page's device
   * keys by default (`accountRecordSigning.ts`).
   */
  readonly signWrite?: AccountRecordWriteSigner;
}

/** The post-floor record write when `accountKey` is not the current key. */
export const PQ_PREFERENCE_KEY_STALE_CODE = 'E2EE_PQ_PREFERENCE_KEY_STALE';

/**
 * Which key the verified account holds as current, if it is `accountKey`:
 * its commitment is the one the verified device list's head names. Null
 * otherwise, or when the account cannot be read. This page's key context
 * by default, as for `olderAccountKeys`.
 */
export async function currentAccountKeyId(
  userId: string,
  accountKey: Uint8Array,
  e2ee?: E2eeContext
): Promise<ProjectPreferencesAccountKey | null> {
  try {
    const accountKeys = await import('./accountKeys');
    const state = await accountKeys.loadEncryption(
      e2ee ?? (await pageKeyContext(userId))
    );
    if (state.kind !== 'ready' || !state.account.unlocked) return null;
    const list = state.account.list;
    if (
      toHex(await accountKeyCommitment(accountKey)) !==
      toHex(list.head.accountKeyCommitment)
    ) {
      return null;
    }
    const keySequence = accountKeySequences(list).at(-1);
    return keySequence === undefined
      ? null
      : { generation: state.account.generation, keySequence };
  } catch {
    return null;
  }
}

export interface OlderAccountKey {
  readonly key: Uint8Array;
  /**
   * Older than the account's post-quantum floor (K₁ or earlier) on an
   * account that switched: it has Seal 1 copies, so a record that verifies
   * only under it is trusted only to say "on".
   */
  readonly preFloor: boolean;
}

/**
 * This page's account keys older than the current one, newest first,
 * through the account-key history: the current identity's earlier keys,
 * then those of identities a recovery-key replacement retired. Each is
 * opened only when asked for, and nothing when keys are locked or the
 * history cannot be read.
 */
export async function* olderAccountKeys(
  userId: string,
  /** The key context to use; this page's by default. */
  e2ee?: E2eeContext
): AsyncGenerator<OlderAccountKey> {
  let opened: {
    open: (keySequence: number, generation?: number) => Promise<Uint8Array>;
    ids: { generation: number; keySequence: number }[];
    preFloor: (id: { generation: number; keySequence: number }) => boolean;
  };
  try {
    const accountKeys = await import('./accountKeys');
    const ctx = e2ee ?? (await pageKeyContext(userId));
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
    // The floor from the verified list, else from this browser's marker.
    const floor = floorSequenceOf(
      userId,
      account.list as { readonly floor?: { readonly sequence: number } | null }
    );
    opened = {
      open: (keySequence, generation) =>
        accountKeys.openAccountKeyChain(ctx, account, keySequence, generation),
      ids: [...own, ...retired],
      preFloor: (id) =>
        floor !== null &&
        (id.generation < account.generation || id.keySequence < floor)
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
    yield { key, preFloor: opened.preFloor(id) };
  }
}

/**
 * After the account's post-quantum floor, reloads it so this page's cached
 * account key is the one the verified list names: a K₁ cached before
 * another tab's switch is reopened as the current key or dropped
 * (`loadEncryption`). Throws when the account cannot be read, which the
 * caller treats as no answer.
 */
export async function refreshAccountAfterFloor(userId: string): Promise<void> {
  const accountKeys = await import('./accountKeys');
  const state = await accountKeys.loadEncryption(await pageKeyContext(userId));
  if (state.kind !== 'ready') {
    throw new Error('The account could not be read after its floor.');
  }
}

/** This page's key context for the account, bound to the key session. */
async function pageKeyContext(userId: string): Promise<E2eeContext> {
  const [{ createE2eeApi }, { deviceKeyStore }, keySession] = await Promise.all(
    [
      import('./e2eeApi'),
      import('./keychainDeviceKeys'),
      import('./keySession')
    ]
  );
  const revision = keySession.getKeySessionRevision();
  // A revision already blocked (a sign-out under way) is not current.
  if (!keySession.isCurrentKeySession(revision)) {
    throw new DOMException(
      'The encryption session ended. Sign in again.',
      'AbortError'
    );
  }
  return {
    userId,
    api: createE2eeApi(),
    store: deviceKeyStore(),
    isCurrent: () => keySession.isCurrentKeySession(revision)
  };
}

/**
 * Opens the record under the current key, else under an older one, and
 * says which: `older` is null for the current key.
 */
async function openUnderAnyKey(
  ctx: ProjectPreferenceContext,
  stored: E2eeProjectPreferenceRecord
): Promise<{
  opened: Awaited<ReturnType<typeof openProjectPreferences>>;
  older: { readonly preFloor: boolean } | null;
}> {
  const record = fromBase64Url(stored.record);
  const mac = fromBase64Url(stored.recordMac);
  try {
    return {
      opened: await openProjectPreferences(ctx.accountKey, record, mac),
      older: null
    };
  } catch (error) {
    if (!ctx.olderAccountKeys) throw error;
    for await (const { key, preFloor } of ctx.olderAccountKeys()) {
      try {
        return {
          opened: await openProjectPreferences(key, record, mac),
          older: { preFloor }
        };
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
      /** The account key a version 2 record names (#2618). */
      readonly accountKey?: ProjectPreferencesAccountKey;
      /** Verified only under a key older than the current one. */
      readonly olderKey?: true;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ProjectPreferenceRefusal;
      readonly message: string;
      /** What a fresh write must exceed: the server's and the pin's sequence. */
      readonly floor: number;
      /**
       * A record that says "off" and verifies only under a key older than
       * the account's post-quantum floor: new projects are encrypted until
       * the user chooses again.
       */
      readonly encryptByDefault?: true;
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
  return (await verifyRecord(ctx, stored, pinned)).state;
}

/** `verify`, and whether the record was verified under an older key. */
async function verifyRecord(
  ctx: ProjectPreferenceContext,
  stored: E2eeProjectPreferenceRecord,
  pinned: number | null
): Promise<{ state: ProjectPreferenceState; underOlderKey: boolean }> {
  const floor = Math.max(
    pinned ?? 0,
    Number.isSafeInteger(stored.sequence) ? stored.sequence : 0
  );
  let opened;
  let older: { readonly preFloor: boolean } | null;
  try {
    ({ opened, older } = await openUnderAnyKey(ctx, stored));
  } catch {
    // A wrong key, altered bytes or a malformed record: none is trusted.
    return {
      state: {
        kind: 'refused',
        reason: 'unverified',
        message: UNVERIFIED_MESSAGE,
        floor
      },
      underOlderKey: false
    };
  }
  return {
    state: await checkOpened(ctx, stored, pinned, floor, opened, older),
    underOlderKey: older !== null
  };
}

async function checkOpened(
  ctx: ProjectPreferenceContext,
  stored: E2eeProjectPreferenceRecord,
  pinned: number | null,
  floor: number,
  opened: Awaited<ReturnType<typeof openProjectPreferences>>,
  older: { readonly preFloor: boolean } | null
): Promise<ProjectPreferenceState> {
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
  // After the floor, a key with Seal 1 copies vouches only for "on": an
  // "off" it signed may be forged, so it fails safe to encrypted (and is
  // not pinned) until the user chooses again.
  if (older?.preFloor && !opened.encryptNewProjects) {
    return {
      kind: 'refused',
      reason: 'unverified',
      message: UNVERIFIED_MESSAGE,
      floor: Math.max(floor, opened.sequence),
      encryptByDefault: true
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
    sequence: opened.sequence,
    ...(opened.accountKey ? { accountKey: opened.accountKey } : {}),
    ...(older ? { olderKey: true as const } : {})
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
  ctx.assertActive?.();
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
  const { state, underOlderKey } = await verifyRecord(ctx, preference, pinned);
  if (state.kind !== 'verified') return state;
  // After the floor a record names its key (#2618): one that does not was
  // written by an older build or before the switch, and is MAC'd again.
  const unnamed =
    state.accountKey === undefined && isPqSwitchedAccount(ctx.userId);
  if (!underOlderKey && !unnamed) return state;
  // Verified under a key a rotation replaced: MAC it under the current
  // one now. A write that fails (another tab won, offline, a read-only
  // device) leaves the verified state, and the next load tries again.
  try {
    const resealed = await saveOwnedProjectPreference(
      ctx,
      state.encryptNewProjects,
      state.sequence
    );
    return resealed.kind === 'verified' ? resealed : state;
  } catch {
    return state;
  }
}

/**
 * MACs the account's record under `accountKey` once it verifies under
 * `previousKey`, the key it replaced: the post-quantum switch calls it with
 * K₂ and K₁ right after the floor, so browsers find a record no Seal 1 copy
 * of a key can forge. Whatever K₁ verified is carried over, "off"
 * included: this browser held K₁ as its current key a moment ago. Null when
 * there is nothing to carry over; never throws.
 */
export async function resealProjectPreference(
  ctx: Omit<ProjectPreferenceContext, 'olderAccountKeys'>,
  previousKey: Uint8Array
): Promise<ProjectPreferenceState | null> {
  try {
    const state = await loadProjectPreference({
      ...ctx,
      olderAccountKeys: async function* () {
        yield { key: previousKey.slice(), preFloor: false };
      }
    });
    return state.kind === 'unset' ? null : state;
  } catch {
    return null;
  }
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
  // After the floor the record names the key it is MAC'd under, which must
  // be the current one: the Worker refuses any other (#2618).
  let accountKey: ProjectPreferencesAccountKey | null | undefined;
  if (ctx.accountKeyId) accountKey = await ctx.accountKeyId();
  else if (isPqSwitchedAccount(ctx.userId)) {
    accountKey = await currentAccountKeyId(ctx.userId, ctx.accountKey);
  }
  if (accountKey === null) {
    throw new E2eeApiError(
      409,
      'This page holds an account key that is no longer current, so the setting was not saved. Reload, then choose it again.',
      PQ_PREFERENCE_KEY_STALE_CODE
    );
  }
  const record = encodeProjectPreferences({
    userId: ctx.userId,
    encryptNewProjects,
    sequence,
    ...(accountKey ? { accountKey } : {})
  });
  ctx.assertActive?.();
  const mac = await macProjectPreferences(ctx.accountKey, record);
  const check = ctx.assertActive ?? (() => undefined);
  check();
  const recordSignature = await (ctx.signWrite ?? pageSigner)({
    userId: ctx.userId,
    record: 'project-preferences',
    content: record,
    mac,
    expectedRevision: 0,
    accountKeyCommitment: await accountKeyCommitment(ctx.accountKey)
  });
  check();
  // Checked again where the transport hands the request off.
  const { preference } = await sendingWith(check, () =>
    ctx.api.save({
      record: toBase64Url(record),
      recordMac: toBase64Url(mac),
      recordSignature
    })
  );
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
