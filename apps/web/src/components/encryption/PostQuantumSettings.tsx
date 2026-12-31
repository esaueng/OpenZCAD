import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import { Fingerprint, KeyRound, ShieldCheck } from 'lucide-react';
import type { Bytes } from '@openzcad/crypto';
import type {
  AccountView,
  E2eeContext,
  EncryptionState
} from '../../lib/e2ee/accountKeys';
import type {
  PqAccountStatus,
  PqCredential,
  PqFloorSlot,
  PqSwitchActions,
  PqSwitchPrepareProgress,
  PreparedPqSwitch,
  StagedPqSwitchSummary
} from '../../lib/e2ee/pagePqSwitch';
import { Group, Meter, Notice, SettingRow, Status } from '../settingsControls';
import { MoreText } from '../MoreText';
import { preSwitchDeletion } from '../../lib/e2ee/pqDeletionGate';
import { realmStorageName } from '../../lib/deploymentRealm';
import { keepShown, lastShown } from '../../lib/e2ee/shownEncryption';
import { unlockedAccount } from '../../lib/e2ee/unlockedKeys';
import { useHoldReveal } from '../RevealTogether';
import { EncryptionDialog } from './EncryptionDialog';
import {
  isWrongRecoveryKey,
  messageFor,
  readRecoveryKey,
  type Shared
} from './flow';
import { RecoveryKeyInput } from './RecoveryKeyInput';

/**
 * ADR-024 amendment 2026-12-02 says exactly this for a switched account.
 * Nothing else in Settings calls a project post-quantum.
 */
export const SWITCHED_ACCOUNT_TEXT =
  'Account keys and the account’s own signed records are post-quantum, and project content, project records and membership changes are not yet.';

/** What the ADR has Settings say to someone without their recovery key. */
export const FIND_RECOVERY_KEY_TEXT =
  'Find your recovery key to turn on post-quantum protection.';

/** The switch and migration errors carry user-facing messages. */
const PQ_ERRORS = new Set([
  'PqSwitchError',
  'PqSwitchPrepareError',
  'PqDowngradeError',
  'PqDeviceKeysError'
]);

export function pqMessageFor(error: unknown): string {
  if (error instanceof Error && PQ_ERRORS.has(error.name)) return error.message;
  return messageFor(error);
}

const isCancelled = (error: unknown) =>
  error instanceof Error &&
  (error.name === 'AbortError' ||
    (error.name === 'PqSwitchPrepareError' &&
      (error as { code?: unknown }).code === 'cancelled'));

/** The page module, and whether the rollout lets this account switch. */
export interface LoadedPqActions {
  readonly actions: PqSwitchActions;
  /** `E2EE_PQ_SWITCH_ENABLED` admits the account: it may start the switch. */
  readonly canSwitch: boolean;
  /** The same for another opening of the page, with nothing to load. */
  rebind?(ctx: E2eeContext): LoadedPqActions;
}

/**
 * The panel's view of the server's switch flag and the page module. The
 * flag only decides whether an unswitched account may start: an account
 * that already switched keeps its post-quantum management (passkey
 * upgrades, the fingerprint) while the rollout is paused, as the Worker
 * keeps accepting post-floor migrations.
 */
export async function loadPqActions(
  ctx: E2eeContext,
  { switched }: { switched: boolean }
): Promise<LoadedPqActions | null> {
  let canSwitch = false;
  try {
    const config = await ctx.api.config();
    canSwitch = config.enabled === true && config.pqSwitchEnabled === true;
  } catch {
    // Unknown counts as closed.
  }
  if (!canSwitch && !switched) return null;
  const { pagePqSwitchActions } = await import('../../lib/e2ee/pagePqSwitch');
  const bind = (page: E2eeContext): LoadedPqActions => ({
    actions: pagePqSwitchActions(page),
    canSwitch,
    rebind: bind
  });
  return bind(ctx);
}

/** The verified list carries a floor: the account has switched. */
const hasFloor = (account: AccountView) =>
  Boolean((account.list as { floor?: unknown }).floor);

/**
 * The commit sent the append and cannot say whether it was stored
 * (`PqSwitchUnansweredError`): no answer, whatever shape the transport
 * rejected with, or a failure on this device after the Worker stored it.
 * Failures before the append and refusals store nothing.
 */
const isUnanswered = (error: unknown) =>
  error instanceof Error && error.name === 'PqSwitchUnanswered';

/**
 * The Worker refused the append because the list moved meanwhile: this
 * switch was not stored, but another device's may have been.
 */
const isListConflict = (error: unknown) =>
  error instanceof Error &&
  error.name === 'E2eeApiError' &&
  (error as { code?: unknown }).code === 'E2EE_DEVICE_LIST_CONFLICT';

/**
 * One switch attempt whose append was sent (`onAppend`): in flight
 * (`sending`), or sent with an outcome nothing settled yet (`unknown`).
 * `slot` is where its entry goes.
 *
 * The Worker stores an append's entry in one statement, only while the
 * head is the one it extends (`MAX(sequence)` is `slot.sequence - 1`) in
 * the same identity generation. So after a lost answer only a verified
 * read-back settles an attempt: a floor means switched; another head or
 * generation without a floor means that append can never land. A refusal
 * of a later attempt, elapsed time, or a read-back of the same head
 * proves nothing: the first append may be stalled past the Worker's
 * checks and commit later.
 */
interface PendingAttempt {
  readonly id: string;
  /**
   * `refused`: the Worker refused it because the list moved (409), so it
   * can never land, but another device's floor may be on the list: it
   * keeps the switch pending until a read-back settles that, and never
   * counts as an append that may still land.
   */
  readonly kind: 'sending' | 'unknown' | 'refused';
  readonly slot: PqFloorSlot;
  /** The page load that sent it: another page's `sending` may be orphaned. */
  readonly page: string;
}

/**
 * The account's pending switch as a panel shows it: `sending` while an
 * attempt of this page's is in flight, otherwise `unknown`; `attempts` are
 * every attempt that may still land.
 */
export interface PendingSwitch {
  readonly kind: 'sending' | 'unknown';
  readonly attempts: readonly PendingAttempt[];
}

/**
 * Pending switch attempts by account, one entry per attempt (#2662
 * re-check). Every mounted panel subscribes, so one that opened while
 * another's append was in flight shows it and its outcome, and none offers
 * a new switch meanwhile.
 *
 * They are kept in device storage, so a reload or another tab does not
 * start from the same classical head with nothing pending and call a
 * refusal of its own attempt "not switched" while an earlier append can
 * still land. Storage holds only slots (an identity generation and a
 * sequence), never a key. Each attempt writes and removes only its own
 * entry, and a read-back removes only the entries whose slots it found
 * closed, so no tab's or attempt's write can drop another's (storage has
 * no compare-and-set across tabs). Only a verified floor clears them all.
 *
 * An attempt stays until a read-back settles it, through a sign-out too:
 * its append can still land meanwhile, and the next read-back after its
 * head moves settles it. A browser that refuses device storage keeps this
 * page's own attempts.
 */
const PENDING_PREFIX = `${realmStorageName('openzcad.e2ee.pqPendingSwitch.v2')}:`;
/** This page load, so a reload or another tab knows a `sending` is not its own. */
let pageId = randomId();
/** This page's own attempts; all there is once device storage failed. */
const ownAttempts = new Map<string, Map<string, PendingAttempt>>();
let storageFailed = false;
const pendingListeners = new Set<() => void>();
let storageListening = false;
/** The last answer per account, so an unchanged one is the same object. */
const snapshots = new Map<
  string,
  { readonly key: string; readonly value: PendingSwitch | null }
>();

function randomId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

const userPrefix = (userId: string) =>
  `${PENDING_PREFIX}${encodeURIComponent(userId)}:`;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function parseAttempt(id: string, text: string | null): PendingAttempt | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as {
      kind?: unknown;
      slot?: { generation?: unknown; sequence?: unknown } | null;
      page?: unknown;
    } | null;
    if (
      !value ||
      (value.kind !== 'sending' &&
        value.kind !== 'unknown' &&
        value.kind !== 'refused') ||
      typeof value.page !== 'string' ||
      !value.slot ||
      !isCount(value.slot.generation) ||
      !isCount(value.slot.sequence)
    )
      return null;
    return {
      id,
      kind: value.kind,
      slot: {
        generation: value.slot.generation,
        sequence: value.slot.sequence
      },
      page: value.page
    };
  } catch {
    return null;
  }
}

function storage(): Storage | null {
  if (storageFailed) return null;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Every pending attempt of the account, here and in other tabs. */
function listAttempts(userId: string): PendingAttempt[] {
  const own = [...(ownAttempts.get(userId)?.values() ?? [])];
  const store = storage();
  if (!store) return own;
  try {
    const prefix = userPrefix(userId);
    const found: PendingAttempt[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const attempt = parseAttempt(id, store.getItem(key));
      if (attempt) found.push(attempt);
    }
    return found.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } catch {
    return own;
  }
}

function notifyPending(): void {
  for (const listener of pendingListeners) listener();
}

/** Records this attempt (its own entry only). */
function putAttempt(
  userId: string,
  attempt: Omit<PendingAttempt, 'page'>
): void {
  const entry: PendingAttempt = { ...attempt, page: pageId };
  const own = ownAttempts.get(userId) ?? new Map<string, PendingAttempt>();
  own.set(entry.id, entry);
  ownAttempts.set(userId, own);
  const store = storage();
  try {
    store?.setItem(
      userPrefix(userId) + entry.id,
      JSON.stringify({ kind: entry.kind, slot: entry.slot, page: entry.page })
    );
  } catch {
    // Quota or a revoked permission: this page's own attempts from now on.
    storageFailed = true;
  }
  notifyPending();
}

/** Removes these attempts: each one settled, or never sent. */
function removeAttempts(userId: string, ids: readonly string[]): void {
  const own = ownAttempts.get(userId);
  const store = storage();
  for (const id of ids) {
    own?.delete(id);
    try {
      store?.removeItem(userPrefix(userId) + id);
    } catch {
      // Nothing stored to remove.
    }
  }
  notifyPending();
}

/** A verified floor settles every attempt of the account. */
function clearAttempts(userId: string): void {
  removeAttempts(
    userId,
    listAttempts(userId).map((attempt) => attempt.id)
  );
}

/** The account's pending switch, if any. */
function pendingSwitchOf(userId: string): PendingSwitch | null {
  const attempts = listAttempts(userId);
  const kind = attempts.some(
    (attempt) => attempt.kind === 'sending' && attempt.page === pageId
  )
    ? 'sending'
    : 'unknown';
  const key = attempts.length ? `${kind}:${JSON.stringify(attempts)}` : '';
  const cached = snapshots.get(userId);
  // The same object while nothing changed (`useSyncExternalStore`).
  if (cached?.key === key) return cached.value;
  const value: PendingSwitch | null = attempts.length
    ? { kind, attempts }
    : null;
  snapshots.set(userId, { key, value });
  return value;
}

function subscribePendingSwitches(listener: () => void): () => void {
  pendingListeners.add(listener);
  // Another tab's attempts, as it records them.
  if (!storageListening && typeof window !== 'undefined') {
    storageListening = true;
    window.addEventListener('storage', (event) => {
      if (event.key === null || event.key.startsWith(PENDING_PREFIX))
        notifyPending();
    });
  }
  return () => {
    pendingListeners.delete(listener);
  };
}

function usePendingSwitch(userId: string): PendingSwitch | null {
  return useSyncExternalStore(subscribePendingSwitches, () =>
    pendingSwitchOf(userId)
  );
}

/**
 * For tests: what a reload (or another tab) starts from, a new page with
 * only what device storage kept.
 */
export function reloadPendingSwitches(): void {
  ownAttempts.clear();
  snapshots.clear();
  pageId = randomId();
  notifyPending();
}

/** For tests: forget every pending switch, here and in device storage. */
export function resetPendingSwitches(): void {
  ownAttempts.clear();
  snapshots.clear();
  storageFailed = false;
  try {
    const store = globalThis.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(PENDING_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // Nothing stored.
  }
  notifyPending();
}

type SwitchOutcome =
  | { kind: 'switched'; state: EncryptionState }
  | { kind: 'not-switched'; state: EncryptionState }
  | { kind: 'unknown'; message: string };

const STILL_FINISHING =
  'No switch is stored yet, but it may still be finishing. Refresh in a moment, or try again.';

/**
 * Reads the account back against `attempts`. A verified floor settles it
 * as switched. No floor settles it as not switched only when none of them
 * can still land: the verified head or generation is no longer the one
 * any of them extends.
 */
async function readOutcome(
  actions: PqSwitchActions,
  account: AccountView,
  attempts: readonly PendingAttempt[]
): Promise<SwitchOutcome> {
  let state: Extract<EncryptionState, { kind: 'ready' }>;
  try {
    state = await actions.readBack(account);
  } catch {
    // A lock meanwhile included: the switch stays unsettled.
    return {
      kind: 'unknown',
      message: 'Your account could not be checked. Refresh to try again.'
    };
  }
  if (hasFloor(state.account)) return { kind: 'switched', state };
  const open = attempts.some(
    ({ kind, slot }) =>
      kind !== 'refused' &&
      state.account.generation === slot.generation &&
      state.account.list.head.sequence === slot.sequence - 1
  );
  if (!open) return { kind: 'not-switched', state };
  return { kind: 'unknown', message: STILL_FINISHING };
}

/**
 * Reads the account back against every pending attempt, and records what
 * it found: a floor settles them all; "not switched" removes only the
 * attempts it read against (all closed), and becomes unknown when another
 * attempt was recorded meanwhile, here or in another tab, since that one
 * may still land (#2662 re-check).
 */
async function checkPending(
  actions: PqSwitchActions,
  account: AccountView
): Promise<SwitchOutcome> {
  const userId = account.userId;
  const attempts = listAttempts(userId);
  const outcome = await readOutcome(actions, account, attempts);
  if (outcome.kind === 'switched') {
    clearAttempts(userId);
    return outcome;
  }
  if (outcome.kind === 'unknown') return outcome;
  removeAttempts(
    userId,
    attempts.map((attempt) => attempt.id)
  );
  return listAttempts(userId).length
    ? { kind: 'unknown', message: STILL_FINISHING }
    : outcome;
}

type PqDialog =
  | null
  | { kind: 'switch' }
  | { kind: 'migrate'; targetId: string; name: string };

/**
 * Settings › Encryption › Post-quantum protection (ADR-024, Per-account
 * switch and the PQ floor). Shown while the deployment turns the switch
 * on (`E2EE_PQ_SWITCH_ENABLED`) or once the account has switched; with the
 * switch off for an unswitched account this renders nothing and loads none
 * of the post-quantum code.
 */
export function PostQuantumSettings({
  account,
  certified,
  canUsePasskey,
  load = loadPqActions,
  ...shared
}: Shared & {
  account: AccountView;
  /** This device is certified and unlocked: it may switch or migrate. */
  certified: boolean;
  canUsePasskey: boolean;
  /** The flag check and the page actions; injectable for tests. */
  load?: (
    ctx: E2eeContext,
    account: { switched: boolean }
  ) => Promise<LoadedPqActions | null>;
}) {
  const { ctx, busy, run } = shared;
  const { userId } = account;
  // The card, or its absence, when the section was last open.
  const [last] = useState(() =>
    lastShown<LoadedPqActions | null>(userId, 'post-quantum')
  );
  const [loaded, setLoaded] = useState<LoadedPqActions | null>(
    () => last?.rebind?.(ctx) ?? null
  );
  const [dialog, setDialog] = useState<PqDialog>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [fingerprintError, setFingerprintError] = useState<string | null>(null);
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  const pending = usePendingSwitch(account.userId);

  const switchedList = hasFloor(account);
  useEffect(() => {
    // A verified floor settles a pending switch.
    if (switchedList) {
      if (pendingSwitchOf(account.userId)) clearAttempts(account.userId);
      return;
    }
    // So does a verified list already past an attempt's head without a
    // floor: the Worker stores that append only on its own head, so it can
    // never land (an attempt from before a sign-out or an erasure, say).
    // Only past it: an older view proves nothing.
    const closed = listAttempts(account.userId).filter(
      ({ slot }) =>
        account.generation > slot.generation ||
        (account.generation === slot.generation &&
          account.list.head.sequence >= slot.sequence)
    );
    if (closed.length)
      removeAttempts(
        account.userId,
        closed.map((attempt) => attempt.id)
      );
  }, [account, switchedList]);

  // The page waits for this card's first answer, unless it is drawn as it
  // last was.
  const [answered, setAnswered] = useState(last === null || loaded !== null);
  useHoldReveal(!answered);

  const unsettled = pending !== null && !switchedList;
  useEffect(() => {
    let live = true;
    const held = unlockedAccount(userId);
    const show = (next: LoadedPqActions | null) => {
      setLoaded(next);
      setAnswered(true);
    };
    load(ctx, { switched: switchedList || unsettled }).then(
      (next) => {
        if (!live) return;
        show(next);
        keepShown(held, 'post-quantum', next);
      },
      () => {
        if (live) show(null);
      }
    );
    return () => {
      live = false;
    };
  }, [ctx, load, switchedList, unsettled, userId]);

  useEffect(() => {
    setFingerprint(null);
    setFingerprintError(null);
  }, [account]);

  if (!loaded) return null;
  const { actions, canSwitch } = loaded;
  const status = actions.status(account);
  // A paused rollout offers no new switch, but an open dialog finishes and
  // an unanswered one can still be checked.
  if (!status.switched && !canSwitch && !unsettled && dialog?.kind !== 'switch')
    return null;
  /** Reads back a pending switch, and clears it once that settles it. */
  const refreshOutcome = () => checkPending(actions, account);
  const passkeys = account.list.unlockTargets.filter(
    (target) => target.kind === 'passkey'
  );
  const passkeyName = (targetId: string) => {
    const index = passkeys.findIndex((t) => t.targetId === targetId);
    return index >= 0 ? `Passkey ${index + 1}` : 'Removed passkey';
  };
  const labelOf = (deviceId: string) =>
    account.list.devices.find((d) => d.deviceId === deviceId)?.label ??
    'A device';
  const pendingDevices = status.devices.filter((d) => !d.postQuantum);
  // The commit appends the floor only after its recovery test passed.
  const deletion = preSwitchDeletion(status, {
    recoveryTested: status.switched
  });
  const thisDevicePending =
    status.switched &&
    account.device !== null &&
    pendingDevices.some((d) => d.deviceId === account.device?.deviceId);

  return (
    <Group title="Post-quantum protection">
      {status.switched ? (
        <>
          <SettingRow title="Status" hint={SWITCHED_ACCOUNT_TEXT}>
            <Status tone="good">On</Status>
          </SettingRow>
          {status.credentials.map((credential) => (
            <SettingRow
              key={credential.targetId}
              title={
                credential.kind === 'recovery-key'
                  ? 'Recovery key'
                  : passkeyName(credential.targetId)
              }
              hint={credentialHint(credential.state)}
              compact
            >
              {credential.state === 'pending' &&
              credential.kind === 'passkey' ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy || !certified}
                  aria-label={`Upgrade ${passkeyName(credential.targetId)}`}
                  onClick={() =>
                    setDialog({
                      kind: 'migrate',
                      targetId: credential.targetId,
                      name: passkeyName(credential.targetId)
                    })
                  }
                >
                  Upgrade…
                </button>
              ) : (
                <Status
                  tone={credential.state === 'migrated' ? 'good' : undefined}
                >
                  {credentialLabel(credential.state)}
                </Status>
              )}
            </SettingRow>
          ))}
          {deletion.pendingTargetIds.length > 0 ? (
            <SettingRow
              title="Keys from before the switch"
              hint="Kept while a passkey is not upgraded: it still opens what you had before the switch. Upgrade or remove it to retire them."
            >
              <Status>Kept</Status>
            </SettingRow>
          ) : null}
          {thisDevicePending ? (
            <Notice tone="warning">
              This device has no post-quantum keys yet. Approve it again from an
              upgraded device, or unlock it with your recovery key.
            </Notice>
          ) : null}
          {pendingDevices.length > 0 ? (
            <SettingRow
              title="Devices waiting for post-quantum keys"
              hint={pendingDevices
                .map((device) => labelOf(device.deviceId))
                .join(', ')}
              details={{
                summary: 'More',
                body: 'They receive nothing new until they are upgraded: approve each again from an upgraded device, or unlock it with your recovery key or an upgraded passkey.'
              }}
            >
              <Status tone="warning">{pendingDevices.length}</Status>
            </SettingRow>
          ) : null}
          <SettingRow
            title="Post-quantum fingerprint"
            hint="Optional. Compare it on your own devices to check both halves of your keys."
          >
            {fingerprint ? (
              <code
                className="encryption-code"
                aria-label="Your post-quantum fingerprint"
              >
                {fingerprint}
              </code>
            ) : (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setFingerprintError(null);
                  actions.fingerprintV2(account).then(
                    (code) =>
                      code
                        ? setFingerprint(code)
                        : setFingerprintError(
                            'This account has no post-quantum fingerprint yet.'
                          ),
                    (caught) => setFingerprintError(pqMessageFor(caught))
                  );
                }}
              >
                <Fingerprint size={14} aria-hidden="true" />
                Show
              </button>
            )}
          </SettingRow>
          {fingerprintError ? (
            <Notice tone="warning" role="alert">
              {fingerprintError}
            </Notice>
          ) : null}
        </>
      ) : unsettled && pending.kind === 'sending' ? (
        <SettingRow
          title="Switch to post-quantum"
          hint="A switch is being sent. Keep this page open."
        >
          <Status>Switching…</Status>
        </SettingRow>
      ) : unsettled ? (
        <>
          <SettingRow
            title="Switch to post-quantum"
            hint="The last switch got no answer from the server. Your account may have switched."
          >
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(
                  async (): Promise<EncryptionState | void> => {
                    setOutcomeNote(null);
                    const outcome = await refreshOutcome();
                    if (outcome.kind === 'unknown')
                      return setOutcomeNote(outcome.message);
                    if (outcome.kind === 'not-switched')
                      setOutcomeNote(
                        'Your account was not switched. You can switch again.'
                      );
                    return outcome.state;
                  },
                  { onError: setOutcomeNote }
                )
              }
            >
              Refresh
            </button>
            {canSwitch ? (
              <button
                className="secondary"
                type="button"
                disabled={busy || !certified}
                onClick={() => {
                  setOutcomeNote(null);
                  setDialog({ kind: 'switch' });
                }}
              >
                Try again…
              </button>
            ) : null}
          </SettingRow>
          {outcomeNote ? <Notice tone="warning">{outcomeNote}</Notice> : null}
        </>
      ) : (
        <>
          <SettingRow
            title="Switch to post-quantum"
            hint="Protects your account keys against future quantum computers. Starts with your existing recovery key."
            details={{
              summary: 'More',
              body: `${SWITCHED_ACCOUNT_TEXT.replace('are post-quantum', 'become post-quantum')} ${FIND_RECOVERY_KEY_TEXT}`
            }}
          >
            <button
              className="secondary"
              type="button"
              disabled={busy || !certified}
              onClick={() => setDialog({ kind: 'switch' })}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              Switch…
            </button>
          </SettingRow>
        </>
      )}
      {dialog?.kind === 'switch' ? (
        <PqSwitchDialog
          {...shared}
          actions={actions}
          account={account}
          canUsePasskey={canUsePasskey}
          passkeyName={passkeyName}
          onClose={() => setDialog(null)}
        />
      ) : dialog?.kind === 'migrate' ? (
        <PqMigrateDialog
          {...shared}
          actions={actions}
          account={account}
          status={status}
          targetId={dialog.targetId}
          name={dialog.name}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </Group>
  );
}

function credentialLabel(state: 'migrated' | 'pending' | 'retired'): string {
  return state === 'migrated'
    ? 'Upgraded'
    : state === 'pending'
      ? 'Not upgraded'
      : 'Removed';
}

function credentialHint(state: 'migrated' | 'pending' | 'retired'): string {
  return state === 'migrated'
    ? 'Opens your post-quantum keys.'
    : state === 'pending'
      ? 'Still opens what you had before the switch. Upgrade it to open what comes after.'
      : 'Removed after the switch. It opens nothing new.';
}

/** A recovery-key field with its own error, as `AuthorizeDialog` has it. */
function RecoveryKeyField({
  label,
  value,
  error,
  hint,
  onChange,
  onSubmit
}: {
  label: string;
  value: string;
  error: string | null;
  hint: string;
  onChange(value: string): void;
  onSubmit(): void;
}) {
  const fieldId = useId();
  const errorId = useId();
  return (
    <div className="encryption-key-field">
      <label htmlFor={fieldId}>{label}</label>
      <RecoveryKeyInput
        id={fieldId}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="XXXX-XXXX-…"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && value.trim()) onSubmit();
        }}
      />
      <small>{hint}</small>
      {error ? (
        <small id={errorId} className="settings-field-error" role="alert">
          {error}
        </small>
      ) : null}
    </div>
  );
}

type SwitchStep =
  | { kind: 'recovery' }
  | { kind: 'preparing'; progress: PqSwitchPrepareProgress | null }
  | { kind: 'review'; prepared: PreparedPqSwitch }
  | { kind: 'committing' }
  | { kind: 'recovery-test'; staged: StagedPqSwitchSummary }
  | { kind: 'done' }
  /** The commit got no answer: reading the account back. */
  | { kind: 'checking' }
  /** It got no answer and the read-back failed too. */
  | { kind: 'unknown'; message: string }
  | { kind: 'failed'; message: string; committed: boolean };

const STEP_NUMBER: Record<SwitchStep['kind'], number> = {
  recovery: 1,
  preparing: 2,
  review: 3,
  committing: 4,
  'recovery-test': 4,
  done: 4,
  checking: 4,
  unknown: 4,
  failed: 4
};

const NOT_COVERED_REASON: Record<string, string> = {
  'newest-epoch-unreached':
    'Its newest changes reached none of the keys this device can open.',
  'wrap-unopenable': 'A stored key for it does not open.',
  'below-group-base': 'Changes from before its group was reset are missing.',
  'archive-unreachable': 'Earlier changes are no longer reachable.',
  'no-access': 'You no longer have access to it.'
};

/**
 * The switch (ADR-024 two phases): the recovery key, then the prepare
 * phase's project check with progress, then its coverage for review, then
 * the commit with its recovery test. Before the commit appends the floor
 * nothing is switched, and every refusal says so. A commit that got no
 * answer may have landed: the account is read back before saying either.
 */
function PqSwitchDialog({
  actions,
  account,
  canUsePasskey,
  passkeyName,
  onClose,
  busy,
  run
}: Shared & {
  actions: PqSwitchActions;
  account: AccountView;
  canUsePasskey: boolean;
  passkeyName(targetId: string): string;
  onClose(): void;
}) {
  const userId = account.userId;
  const [step, setStep] = useState<SwitchStep>({ kind: 'recovery' });
  const [text, setText] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [testText, setTestText] = useState('');
  const [testError, setTestError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const secret = useRef<Bytes | null>(null);
  const passkeys = useRef(new Map<string, Bytes>());
  const [passkeyIds, setPasskeyIds] = useState<readonly string[]>([]);
  const abort = useRef<AbortController | null>(null);
  const answer = useRef<{
    resolve(credential: PqCredential): void;
    reject(error: unknown): void;
  } | null>(null);

  const forget = () => {
    secret.current?.fill(0);
    secret.current = null;
    for (const value of passkeys.current.values()) value.fill(0);
    passkeys.current.clear();
  };
  useEffect(
    () => () => {
      abort.current?.abort();
      answer.current?.reject(new DOMException('Closed', 'AbortError'));
      forget();
    },
    []
  );

  const close = () => {
    abort.current?.abort();
    answer.current?.reject(new DOMException('Closed', 'AbortError'));
    answer.current = null;
    forget();
    onClose();
  };

  const prepare = async () => {
    const key = secret.current;
    if (!key) return setStep({ kind: 'recovery' });
    const controller = new AbortController();
    abort.current = controller;
    setStep({ kind: 'preparing', progress: null });
    try {
      const prepared = await actions.prepare(account, key.slice(), {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted)
            setStep({ kind: 'preparing', progress });
        }
      });
      if (controller.signal.aborted) return;
      setAcknowledged(false);
      setStep({ kind: 'review', prepared });
    } catch (caught) {
      if (controller.signal.aborted || isCancelled(caught)) return;
      if (isWrongRecoveryKey(caught) || wrongPrepareKey(caught)) {
        forget();
        setKeyError((caught as Error).message);
        setStep({ kind: 'recovery' });
        return;
      }
      const pending = pendingSwitchOf(userId);
      if (pending?.kind === 'unknown') {
        // A Try again that cannot prepare (the view is stale once the
        // earlier switch landed): read the account back instead.
        void run(
          async () => {
            setStep({ kind: 'checking' });
            return settle(await checkPending(actions, account), caught);
          },
          { onError: setError }
        );
        return;
      }
      setStep({
        kind: 'failed',
        message: pqMessageFor(caught),
        committed: false
      });
    } finally {
      if (abort.current === controller) abort.current = null;
    }
  };

  const start = async () => {
    setKeyError(null);
    try {
      secret.current = await readRecoveryKey(text);
    } catch (caught) {
      setKeyError(pqMessageFor(caught));
      return;
    }
    setText('');
    await prepare();
  };

  const addPasskey = () =>
    void (async () => {
      setError(null);
      try {
        const selected = await actions.passkey();
        if (
          !account.list.unlockTargets.some(
            (t) => t.kind === 'passkey' && t.targetId === selected.targetId
          )
        ) {
          selected.secret.fill(0);
          setError('That passkey is not one of this account’s.');
          return;
        }
        passkeys.current.get(selected.targetId)?.fill(0);
        passkeys.current.set(selected.targetId, selected.secret);
        setPasskeyIds([...passkeys.current.keys()]);
      } catch (caught) {
        setError(pqMessageFor(caught));
      }
    })();

  /**
   * Shows what a read-back (`checkPending`, which records it) found:
   * switched or not switched hands the page the reloaded state; unknown
   * keeps the switch pending for every panel, with Refresh and Try again.
   */
  const settle = (
    outcome: SwitchOutcome,
    original: unknown
  ): EncryptionState | void => {
    if (outcome.kind === 'switched') {
      forget();
      setStep({ kind: 'done' });
      return outcome.state;
    }
    if (outcome.kind === 'unknown') {
      setStep({ kind: 'unknown', message: outcome.message });
      return;
    }
    setStep({
      kind: 'failed',
      message:
        original !== null
          ? pqMessageFor(original)
          : 'Your account changed, so that switch can no longer land.',
      committed: false
    });
    return outcome.state;
  };

  const checkAgain = () =>
    void run(
      async () => {
        setStep({ kind: 'checking' });
        return settle(await checkPending(actions, account), null);
      },
      { onError: setError }
    );

  const commit = (prepared: PreparedPqSwitch) =>
    void run(
      async (): Promise<EncryptionState | void> => {
        const key = secret.current;
        if (!key) return setStep({ kind: 'recovery' });
        setError(null);
        setStep({ kind: 'committing' });
        const credentials: PqCredential[] = [
          { kind: 'recovery-key', secret: key.slice() },
          ...[...passkeys.current].map(([targetId, value]) => ({
            kind: 'passkey' as const,
            targetId,
            secret: value.slice()
          }))
        ];
        /** This attempt's own entry: it writes and removes only that one. */
        const attempt = randomId();
        let sent = false;
        try {
          const next = await actions.commit(account, prepared, {
            credentials,
            acknowledgedNotCovered: acknowledged,
            onAppend: (slot) => {
              // Before the request leaves: a panel that opens meanwhile,
              // here, after a reload or in another tab, offers no new
              // switch.
              sent = true;
              putAttempt(userId, { id: attempt, kind: 'sending', slot });
            },
            recoveryTest: (staged) =>
              new Promise<PqCredential>((resolve, reject) => {
                answer.current = { resolve, reject };
                setTestText('');
                setTestError(null);
                setStep({ kind: 'recovery-test', staged });
              })
          });
          clearAttempts(userId);
          forget();
          setStep({ kind: 'done' });
          return next;
        } catch (caught) {
          const mine = listAttempts(userId).find((a) => a.id === attempt);
          if (isUnanswered(caught)) {
            // Recorded first: closing the dialog keeps it pending.
            if (mine) putAttempt(userId, { ...mine, kind: 'unknown' });
            // A lock after the send: keep no recovery key or passkey here.
            if (isCancelled((caught as { cause?: unknown }).cause)) forget();
            setStep({ kind: 'checking' });
            return settle(await checkPending(actions, account), caught);
          }
          if (isCancelled(caught)) {
            // Stopped before it was sent (`onAppend` runs before the
            // transport's own checks): nothing changed. A stop after the
            // send comes back unanswered, above.
            if (sent) removeAttempts(userId, [attempt]);
            return;
          }
          if (isListConflict(caught) && mine) {
            // The list moved, so this append can never land, but another
            // device's floor may be on it: pending until a read-back
            // settles that.
            putAttempt(userId, { ...mine, kind: 'refused' });
          } else if (sent) {
            // This attempt was refused: it is not stored and never will be.
            removeAttempts(userId, [attempt]);
          }
          // An earlier attempt (this page's, a reloaded one's or another
          // tab's, even one sent while this one waited its turn) may still
          // land, and a moved list may carry another device's floor, so
          // read back.
          if (listAttempts(userId).length > 0 || isListConflict(caught)) {
            setStep({ kind: 'checking' });
            return settle(await checkPending(actions, account), caught);
          }
          setStep({
            kind: 'failed',
            message: pqMessageFor(caught),
            committed: false
          });
        } finally {
          answer.current = null;
          for (const credential of credentials) credential.secret.fill(0);
        }
      },
      { onError: setError }
    );

  const answerTest = async (method: 'recovery' | 'passkey') => {
    const pending = answer.current;
    if (!pending) return;
    setTestError(null);
    try {
      if (method === 'passkey') {
        const selected = await actions.passkey();
        answer.current = null;
        setStep({ kind: 'committing' });
        pending.resolve({
          kind: 'passkey',
          targetId: selected.targetId,
          secret: selected.secret
        });
        return;
      }
      const typed = await readRecoveryKey(testText);
      setTestText('');
      answer.current = null;
      setStep({ kind: 'committing' });
      pending.resolve({ kind: 'recovery-key', secret: typed });
    } catch (caught) {
      setTestError(pqMessageFor(caught));
    }
  };

  const working =
    step.kind === 'preparing' ||
    step.kind === 'committing' ||
    step.kind === 'checking' ||
    busy;
  const footer = (() => {
    const cancel = (
      <button
        className="secondary"
        type="button"
        disabled={step.kind === 'committing' || step.kind === 'checking'}
        onClick={close}
      >
        {step.kind === 'done' ||
        step.kind === 'failed' ||
        step.kind === 'unknown'
          ? 'Close'
          : 'Cancel'}
      </button>
    );
    switch (step.kind) {
      case 'recovery':
        return (
          <>
            {cancel}
            <button
              className="primary"
              type="button"
              disabled={working || text.trim() === ''}
              onClick={() => void start()}
            >
              Continue
            </button>
          </>
        );
      case 'review': {
        const gaps = step.prepared.projects.some((p) => p.outcome === 'gap');
        const notCovered = step.prepared.projects.some(
          (p) => p.outcome === 'not-covered'
        );
        return (
          <>
            {cancel}
            {gaps || !step.prepared.ready ? (
              <button
                className="primary"
                type="button"
                disabled={working}
                onClick={() => void prepare()}
              >
                Check again
              </button>
            ) : (
              <button
                className="primary"
                type="button"
                disabled={working || (notCovered && !acknowledged)}
                onClick={() => commit(step.prepared)}
              >
                Switch to post-quantum
              </button>
            )}
          </>
        );
      }
      case 'recovery-test':
        return (
          <>
            {cancel}
            <button
              className="primary"
              type="button"
              disabled={testText.trim() === ''}
              onClick={() => void answerTest('recovery')}
            >
              Test and switch
            </button>
          </>
        );
      case 'unknown':
        return (
          <>
            {cancel}
            {secret.current ? (
              <button
                className="secondary"
                type="button"
                disabled={working}
                onClick={() => void prepare()}
              >
                Try again
              </button>
            ) : null}
            <button
              className="primary"
              type="button"
              disabled={working}
              onClick={checkAgain}
            >
              Refresh
            </button>
          </>
        );
      case 'failed':
        return (
          <>
            {cancel}
            {secret.current ? (
              <button
                className="primary"
                type="button"
                disabled={working}
                onClick={() => void prepare()}
              >
                Prepare again
              </button>
            ) : null}
          </>
        );
      default:
        return cancel;
    }
  })();

  return (
    <EncryptionDialog
      title="Switch to post-quantum"
      step={{ at: STEP_NUMBER[step.kind], of: 4 }}
      busy={working}
      onClose={close}
      footer={footer}
    >
      {error ? (
        <p className="encryption-dialog-error" role="alert">
          {error}
        </p>
      ) : null}
      {step.kind === 'recovery' ? (
        <>
          <p>
            Your account keys move to post-quantum encryption, starting with
            your recovery key.
          </p>
          <MoreText summary="Details">
            Your existing recovery key is upgraded first; your devices and
            passkeys keep opening what they open today.
          </MoreText>
          <RecoveryKeyField
            label="Your recovery key"
            value={text}
            error={keyError}
            hint={`Used for this switch only, then forgotten. ${FIND_RECOVERY_KEY_TEXT}`}
            onChange={(value) => {
              setKeyError(null);
              setText(value);
            }}
            onSubmit={() => void start()}
          />
        </>
      ) : step.kind === 'preparing' ? (
        <>
          <p role="status">{preparingText(step.progress)}</p>
          <Meter
            used={progressDone(step.progress)}
            limit={progressTotal(step.progress)}
            label="Projects checked"
            valueText={preparingText(step.progress)}
          />
          <p className="encryption-dialog-warning">
            Nothing is switched yet. Keys a project is missing are uploaded
            again as they are.
          </p>
        </>
      ) : step.kind === 'review' ? (
        <CoverageReview
          prepared={step.prepared}
          acknowledged={acknowledged}
          onAcknowledge={setAcknowledged}
          passkeyIds={passkeyIds}
          allPasskeys={account.list.unlockTargets
            .filter((t) => t.kind === 'passkey')
            .map((t) => t.targetId)}
          passkeyName={passkeyName}
          canUsePasskey={canUsePasskey}
          onAddPasskey={addPasskey}
          busy={working}
        />
      ) : step.kind === 'committing' ? (
        <p role="status">Switching… keep this page open.</p>
      ) : step.kind === 'recovery-test' ? (
        <>
          <p>
            Before anything is switched, show that you can still get in if this
            device is lost: type your recovery key again
            {canUsePasskey && step.staged.migratedTargetIds.length > 1
              ? ', or use a passkey you upgraded in this switch'
              : ''}
            .
          </p>
          <RecoveryKeyField
            label="Recovery key, again"
            value={testText}
            error={testError}
            hint="Nothing is switched until this works."
            onChange={(value) => {
              setTestError(null);
              setTestText(value);
            }}
            onSubmit={() => void answerTest('recovery')}
          />
          {canUsePasskey && step.staged.migratedTargetIds.length > 1 ? (
            <button
              className="encryption-link-button"
              type="button"
              onClick={() => void answerTest('passkey')}
            >
              <Fingerprint size={13} aria-hidden="true" />
              Test with a passkey instead
            </button>
          ) : null}
        </>
      ) : step.kind === 'checking' ? (
        <p role="status">Checking your account…</p>
      ) : step.kind === 'unknown' ? (
        <>
          <p className="encryption-dialog-error" role="alert">
            The server did not confirm the switch. Your account may have
            switched.
          </p>
          <p>{step.message}</p>
        </>
      ) : step.kind === 'done' ? (
        <>
          <p role="status">Post-quantum protection is on.</p>
          <p>{SWITCHED_ACCOUNT_TEXT}</p>
        </>
      ) : (
        <>
          <p className="encryption-dialog-error" role="alert">
            {step.message}
          </p>
          <p>Your account was not switched.</p>
        </>
      )}
    </EncryptionDialog>
  );
}

function wrongPrepareKey(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'PqSwitchPrepareError' &&
    (error as { code?: unknown }).code === 'wrong-recovery-key'
  );
}

function progressTotal(progress: PqSwitchPrepareProgress | null): number {
  return progress?.step === 'project' ? Math.max(1, progress.total) : 1;
}

function progressDone(progress: PqSwitchPrepareProgress | null): number {
  if (progress?.step === 'project') return progress.index;
  return progress?.step === 'done' ? 1 : 0;
}

function preparingText(progress: PqSwitchPrepareProgress | null): string {
  if (!progress || progress.step === 'recovery-key')
    return 'Checking your recovery key…';
  if (progress.step === 'project')
    return `Checking project ${progress.index + 1} of ${progress.total}…`;
  return 'Every project checked.';
}

function CoverageReview({
  prepared,
  acknowledged,
  onAcknowledge,
  passkeyIds,
  allPasskeys,
  passkeyName,
  canUsePasskey,
  onAddPasskey,
  busy
}: {
  prepared: PreparedPqSwitch;
  acknowledged: boolean;
  onAcknowledge(value: boolean): void;
  passkeyIds: readonly string[];
  allPasskeys: readonly string[];
  passkeyName(targetId: string): string;
  canUsePasskey: boolean;
  onAddPasskey(): void;
  busy: boolean;
}) {
  const covered = prepared.projects.filter(
    (p) => p.outcome === 'covered' || p.outcome === 'repaired'
  ).length;
  const repaired = prepared.projects.filter(
    (p) => p.outcome === 'repaired'
  ).length;
  const notCovered = prepared.projects.filter(
    (p) => p.outcome === 'not-covered'
  );
  const gaps = prepared.projects.filter((p) => p.outcome === 'gap');
  const remaining = allPasskeys.filter((id) => !passkeyIds.includes(id));
  return (
    <>
      <p role="status">
        {prepared.projects.length === 0
          ? 'You have no encrypted projects to check.'
          : `${covered} of ${prepared.projects.length} ${prepared.projects.length === 1 ? 'project is' : 'projects are'} ready${repaired > 0 ? ` (${repaired} repaired)` : ''}.`}
      </p>
      {gaps.length > 0 ? (
        <div className="encryption-dialog-warning" role="alert">
          <p>
            {gaps.length === 1
              ? 'One project could not be checked.'
              : `${gaps.length} projects could not be checked.`}{' '}
            Nothing was switched. Check again when you are online.
          </p>
          <ul className="encryption-requirements">
            {gaps.map((project) => (
              <li key={project.projectId}>
                <span className="encryption-project-id">
                  <code>{project.projectId}</code>
                </span>
                {project.outcome === 'gap' ? project.detail : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {notCovered.length > 0 ? (
        <>
          <div className="encryption-dialog-warning">
            <p>
              {notCovered.length === 1
                ? 'One project has changes this device cannot reach yet.'
                : `${notCovered.length} projects have changes this device cannot reach yet.`}{' '}
              After the switch, only upgraded passkeys and your recovery key
              read their later changes.
            </p>
            <ul className="encryption-requirements">
              {notCovered.map((project) =>
                project.outcome === 'not-covered' ? (
                  <li key={project.projectId}>
                    <span className="encryption-project-id">
                      <code>{project.projectId}</code>
                    </span>
                    {NOT_COVERED_REASON[project.reason] ?? project.reason}
                  </li>
                ) : null
              )}
            </ul>
          </div>
          <label className="encryption-acknowledge">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => onAcknowledge(event.target.checked)}
            />
            I understand
          </label>
        </>
      ) : null}
      {gaps.length === 0 && allPasskeys.length > 0 ? (
        <>
          <p>
            Upgrade your passkeys now, or later from Settings. A passkey not
            upgraded still opens what you had before the switch.
          </p>
          {passkeyIds.length > 0 ? (
            <p>
              Upgrading with this switch:{' '}
              {passkeyIds.map((id) => passkeyName(id)).join(', ')}
            </p>
          ) : null}
          {canUsePasskey && remaining.length > 0 ? (
            <button
              className="encryption-link-button"
              type="button"
              disabled={busy}
              onClick={onAddPasskey}
            >
              <KeyRound size={13} aria-hidden="true" />
              Add a passkey to this switch
            </button>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * Upgrades one passkey after the switch (ADR-024, Per-credential
 * migration): an upgraded credential first, for both halves of the
 * identity, then the passkey itself in its own ceremony.
 */
function PqMigrateDialog({
  actions,
  account,
  status,
  targetId,
  name,
  onClose,
  busy,
  run
}: Shared & {
  actions: PqSwitchActions;
  account: AccountView;
  status: PqAccountStatus;
  targetId: string;
  name: string;
  onClose(): void;
}) {
  const [text, setText] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recoveryMigrated = status.credentials.some(
    (c) => c.kind === 'recovery-key' && c.state === 'migrated'
  );

  const upgrade = () =>
    void run(
      async () => {
        setError(null);
        setKeyError(null);
        let migrated: Bytes;
        try {
          migrated = await readRecoveryKey(text);
        } catch (caught) {
          setKeyError(pqMessageFor(caught));
          return;
        }
        let passkey: Bytes | null = null;
        try {
          const selected = await actions.passkey();
          passkey = selected.secret;
          if (selected.targetId !== targetId) {
            throw new Error(`Choose ${name} when your browser asks.`);
          }
          const next = await actions.migrate(
            account,
            { kind: 'recovery-key', secret: migrated.slice() },
            { kind: 'passkey', targetId, secret: passkey.slice() }
          );
          setText('');
          onClose();
          return next;
        } catch (caught) {
          if (isWrongRecoveryKey(caught)) {
            setKeyError(caught.message);
            return;
          }
          setError(
            caught instanceof Error && caught.message.startsWith('Choose ')
              ? caught.message
              : pqMessageFor(caught)
          );
        } finally {
          migrated.fill(0);
          passkey?.fill(0);
        }
      },
      { onError: setError }
    );

  return (
    <EncryptionDialog
      title={`Upgrade ${name}`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="primary"
            type="button"
            disabled={busy || !recoveryMigrated || text.trim() === ''}
            onClick={upgrade}
          >
            <Fingerprint size={14} aria-hidden="true" />
            Upgrade with passkey
          </button>
        </>
      }
    >
      <p>
        Confirm with your recovery key, then choose {name} when your browser
        asks. It then opens your post-quantum keys too.
      </p>
      {error ? (
        <p className="encryption-dialog-error" role="alert">
          {error}
        </p>
      ) : null}
      {recoveryMigrated ? (
        <RecoveryKeyField
          label="Recovery key"
          value={text}
          error={keyError}
          hint="Used for this change only, then forgotten."
          onChange={(value) => {
            setKeyError(null);
            setText(value);
          }}
          onSubmit={upgrade}
        />
      ) : (
        <p className="encryption-dialog-warning">
          Your recovery key is not upgraded, so this passkey cannot be either.
        </p>
      )}
    </EncryptionDialog>
  );
}
