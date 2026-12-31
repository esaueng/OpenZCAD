import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react';
import {
  Fingerprint,
  KeyRound,
  Lock,
  QrCode,
  RefreshCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff
} from 'lucide-react';
import {
  addPasskey,
  advanceApprovalAsNewDevice,
  awaitingApprovalGrant,
  cancelApprovalRequest,
  confirmApprovalCode,
  defaultDeviceLabel,
  enrollWithPasskey,
  enrollWithRecoveryKey,
  EncryptionFlowError,
  earlierAccountTrustOffer,
  forgetEarlierAccountTrust,
  forgetThisDevice,
  isPqPendingDevice,
  loadEncryption,
  checkPqDeviceKeys,
  needsPqCredentialUnlock,
  replaceThisDevice,
  unlockedByCredentialOnly,
  removeDevice,
  removeDevices,
  removePasskey,
  requestApproval,
  revokeReadOnlyDevices,
  type AccountView,
  type E2eeContext,
  type EarlierAccountTrust,
  type EncryptionState,
  type NewDeviceApprovalStep
} from '../lib/e2ee/accountKeys';
import { hostWords } from '../lib/hostWords';
import type { RemovalOutcome } from '../lib/e2ee/deviceRemoval';
import { createE2eeApi } from '../lib/e2ee/e2eeApi';
import { projectRemovalStep } from '../lib/e2ee/projectRemovalStep';
import { notifyContactsChanged } from '../lib/e2ee/contactFocus';
import {
  deviceKeyFactory,
  deviceKeyStore
} from '../lib/e2ee/keychainDeviceKeys';
import {
  passkeyEnrollmentCleanup,
  passkeysAvailable
} from '../lib/e2ee/passkeys';
import { keepShown, lastShown } from '../lib/e2ee/shownEncryption';
import {
  invalidateAccountKeyReads,
  unlockedAccount
} from '../lib/e2ee/unlockedKeys';
import { announcePqDeviceKeysInPassing } from '../lib/e2ee/pqAnnouncement';
import {
  encryptionStateChanged,
  encryptionStateKey,
  observeEncryptionState
} from '../lib/e2ee/encryptionStateEvents';
import {
  getKeySessionRevision,
  getKeySessionVersion,
  isCurrentKeySession,
  isKeySessionActive,
  requestKeySessionRecheck,
  subscribeKeySessionVersion
} from '../lib/e2ee/keySession';
import {
  Group,
  MoreGroups,
  Notice,
  SettingRow,
  Status,
  Summary
} from './settingsControls';
import { MoreText } from './MoreText';
import { useHoldReveal } from './RevealTogether';
import { ProjectEncryptionPreference } from './ProjectEncryptionPreference';
import { ExistingProjectEncryption } from './ExistingProjectEncryption';
import { StopProjectEncryption } from './StopProjectEncryption';
import { EncryptedPinRecovery } from './EncryptedPinReset';
import { EncryptedProjectRecovery } from './EncryptedProjectRecovery';
import { EncryptionContacts, OwnContactCode } from './EncryptionContacts';
import { EncryptedInvitations } from './EncryptedInvitations';
import { AssistantAccessSettings } from './AssistantAccessSettings';
import {
  AuthorizeDialog,
  type AuthorizeRequest
} from './encryption/AuthorizeDialog';
import {
  ApprovalRequests,
  PendingLinkNotice
} from './encryption/ApprovalRequests';
import {
  ReplaceRecoveryKeyDialog,
  SetupDialog
} from './encryption/SetupDialog';
import { QrScanner, ScanCodeDisplay } from './encryption/qr';
import { AddDeviceDialog, DevicesGroup } from './encryption/DevicesGroup';
import { PostQuantumSettings } from './encryption/PostQuantumSettings';
import {
  formatDate,
  messageFor,
  type RunOptions,
  type Shared
} from './encryption/flow';
import '../styles/components/encryption.css';

/** Where Settings › Encryption › Encrypt existing projects starts. */
const EXISTING_PROJECTS_ID = 'encryption-existing-projects';

/**
 * Settings › Encryption (ADR-024; simplified in the L11 plans of 2026-11-16
 * and 2026-11-25, §6). One status line, then this device's unlock options;
 * cards only for what needs doing (requests to join, invitations, projects
 * not yet encrypted); "Encrypt new projects"; the ways in (passkeys,
 * recovery key); the devices, most recently used first; people; and
 * everything rare, Refresh included, folded under Advanced. Setup, adding a
 * device, recovery-key replacement and every key-authorized action are
 * dialogs. Loaded lazily with its crypto, only when the section opens.
 */
export function EncryptionSettings({ userId }: { userId: string }) {
  const version = useSyncExternalStore(
    subscribeKeySessionVersion,
    getKeySessionVersion,
    () => 0
  );
  if (!isKeySessionActive())
    return (
      <Group>
        <Notice
          tone="warning"
          role="status"
          action={<RetryButton onClick={requestKeySessionRecheck} />}
        >
          Encryption keys are locked while the account session is checked.
        </Notice>
      </Group>
    );
  return (
    <AccountEncryptionSettings key={`${userId}:${version}`} userId={userId} />
  );
}

type Dialog =
  | null
  | { kind: 'setup' }
  | { kind: 'replace' }
  | { kind: 'add-device' }
  | { kind: 'authorize'; request: AuthorizeRequest };

function AccountEncryptionSettings({ userId }: { userId: string }) {
  const lifetime = useMemo(
    () => ({ userId, active: false, generation: 0 }),
    [userId]
  );
  const ctx = useMemo<E2eeContext>(() => {
    const revision = getKeySessionRevision();
    const context: E2eeContext = {
      userId,
      readScope: lifetime,
      api: createE2eeApi(),
      store: deviceKeyStore(),
      createDeviceKeys: deviceKeyFactory(),
      isCurrent: () => lifetime.active && isCurrentKeySession(revision),
      // L11 (D4): every action authorized here renews the share delegation
      // in passing when it is due.
      afterIdentityKey: (step) =>
        import('../lib/e2ee/shareDelegationInPassing').then((page) =>
          page.renewShareDelegationInPassing(context, step)
        )
    };
    return context;
  }, [userId, lifetime]);
  // Kept only while its keys stay unlocked on this page (`shownEncryption`),
  // so a locked, forked or replaced account is never drawn from memory.
  const [last] = useState(() => lastShown<EncryptionState>(userId, 'account'));
  const [state, setState] = useState<EncryptionState | null>(last ?? null);
  /** The page still shows its last opening, not an answer of its own. */
  const unread = useRef(last !== undefined);
  /** The scope of the reload behind it, while one runs (`readBehind`). */
  const behind = useRef<object | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The failure was a reload's: Retry reloads. */
  const [reloadFailed, setReloadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [request, setRequest] = useState<NewDeviceApprovalStep | null>(null);

  const perform = useCallback(
    async (
      work: () => Promise<EncryptionState | void>,
      options: RunOptions = {}
    ) => {
      const generation = lifetime.generation;
      const scope = behind.current;
      const isCurrent = () =>
        lifetime.active &&
        lifetime.generation === generation &&
        (!options.behind || behind.current === scope);
      if (!isCurrent()) return false;
      // The read behind the page leaves a failed action's message standing.
      if (!options.behind) {
        setBusy(true);
        setError(null);
      }
      try {
        const next = await work();
        if (!isCurrent()) return false;
        if (next) {
          unread.current = false;
          setState(next);
          // A dialog opened over the remembered page signs for the account
          // it was opened with: it goes once that turns out refused, or
          // changed elsewhere.
          if (
            options.behind &&
            (!last || encryptionStateKey(next) !== encryptionStateKey(last))
          ) {
            setDialog((open) =>
              next.kind === 'fork' || open?.kind === 'authorize' ? null : open
            );
          }
          // The load is itself what unlocks the account: the keys held now.
          keepShown(unlockedAccount(userId), 'account', next);
          // A change made here (setup, unlock, a device added or removed,
          // a key replaced, a recovery) always retires the page's
          // encrypted-project clients. A plain reload does so only when it
          // found the account changed: retiring them drops their verified
          // caches, and the shelf's next listing then reads every
          // project's authority and device lists again.
          const changed = observeEncryptionState(userId, next);
          if (!options.readOnly || changed) encryptionStateChanged(userId);
        }
        return true;
      } catch (caught) {
        if (!isCurrent()) return false;
        const cleanup = passkeyEnrollmentCleanup(caught);
        const message = `${messageFor(caught)}${cleanup ? ` ${cleanup}` : ''}`;
        if (options.onError) options.onError(message);
        else {
          setError(message);
          setReloadFailed(options.readOnly === true);
        }
        return false;
      } finally {
        if (!options.behind && isCurrent()) setBusy(false);
      }
    },
    [last, lifetime, userId]
  );

  // A page drawn from its last opening is read again behind it, with its
  // buttons live. The read must not overlap a change made meanwhile: an
  // answer from before the change, checked against the device list it left,
  // reads as a fork and locks the keys. So any other work cancels it first,
  // and it runs again if that work brought no newer state.
  const readBehind = useCallback(() => {
    const scope = {};
    behind.current = scope;
    void perform(() => loadEncryption({ ...ctx, readScope: scope }), {
      readOnly: true,
      behind: true
    });
  }, [ctx, perform]);
  const cancelBehind = useCallback(() => {
    if (behind.current) invalidateAccountKeyReads(userId, behind.current);
    behind.current = null;
  }, [userId]);
  const run = useCallback<Shared['run']>(
    async (work, options) => {
      cancelBehind();
      const done = await perform(work, options);
      if (unread.current && lifetime.active) readBehind();
      return done;
    },
    [cancelBehind, lifetime, perform, readBehind]
  );

  const reload = useCallback(
    () => run(() => loadEncryption(ctx), { readOnly: true }),
    [ctx, run]
  );

  // Before any effect of the cards: a page drawn from its last opening has
  // them from the start, and their first reads ask whether it is active.
  useLayoutEffect(() => {
    lifetime.active = true;
    lifetime.generation++;
    return () => {
      lifetime.active = false;
      lifetime.generation++;
      cancelBehind();
      invalidateAccountKeyReads(userId, lifetime);
    };
  }, [cancelBehind, lifetime, userId]);

  useEffect(() => {
    if (unread.current) readBehind();
    else void reload();
  }, [readBehind, reload]);

  useHoldReveal(state === null && error === null, true);

  // ADR-024 stage (a): this device's PQ keys and their announcement.
  useEffect(() => {
    if (state?.kind === 'ready')
      announcePqDeviceKeysInPassing(ctx, state.account);
  }, [ctx, state]);

  const shared: Shared = { ctx, busy, run };
  const closeDialog = () => setDialog(null);
  const dialogs =
    dialog?.kind === 'setup' ? (
      <SetupDialog
        {...shared}
        userId={userId}
        onClose={closeDialog}
        onEncryptExisting={() => {
          closeDialog();
          window.requestAnimationFrame(() =>
            document
              .getElementById(EXISTING_PROJECTS_ID)
              ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
          );
        }}
      />
    ) : dialog?.kind === 'replace' &&
      state &&
      (state.kind === 'ready' || state.kind === 'identity-changed') ? (
      <ReplaceRecoveryKeyDialog
        {...shared}
        account={state.account}
        onClose={closeDialog}
      />
    ) : dialog?.kind === 'authorize' ? (
      <AuthorizeDialog
        busy={busy}
        run={run}
        request={dialog.request}
        onClose={closeDialog}
      />
    ) : dialog?.kind === 'add-device' &&
      state?.kind === 'ready' &&
      state.account.unlocked ? (
      <AddDeviceDialog
        {...shared}
        account={state.account}
        passkey={
          passkeysAvailable() &&
          state.account.list.unlockTargets.some((t) => t.kind === 'passkey')
        }
        onAuthorize={(request) => setDialog({ kind: 'authorize', request })}
        onClose={closeDialog}
      />
    ) : null;

  if (!state) {
    // Behind the section's placeholder until there is something to show.
    return error ? (
      <Group>
        <Notice
          tone="warning"
          role="alert"
          action={<RetryButton onClick={() => void reload()} />}
        >
          {error}
        </Notice>
      </Group>
    ) : null;
  }

  const unlocked = state.kind === 'ready' && state.account.unlocked;
  return (
    <div className="encryption-settings">
      {error ? (
        <Group>
          <Notice
            tone="warning"
            role="alert"
            action={
              reloadFailed ? (
                <RetryButton onClick={() => void reload()} />
              ) : undefined
            }
          >
            {error}
          </Notice>
        </Group>
      ) : null}
      {state.kind === 'fork' ? (
        <Group>
          <Summary
            icon={<ShieldAlert size={18} />}
            tone="warning"
            title="Device list did not verify"
            action={<RetryButton onClick={() => void reload()} />}
            alert
          >
            {state.message} Nothing was unlocked.
          </Summary>
          <Notice tone="warning">
            If this keeps happening, compare your fingerprint (under Advanced
            encryption settings) on another device before trusting this one.
          </Notice>
          <ForgetEarlierKeys {...shared} state={state} />
        </Group>
      ) : state.kind === 'not-set-up' ? (
        <>
          <Group>
            <Summary
              icon={<ShieldOff size={18} />}
              tone="off"
              title="Encryption is off"
              action={
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => setDialog({ kind: 'setup' })}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  Set up encryption
                </button>
              }
            >
              Turn it on so only your devices can read your cloud projects.
            </Summary>
            <ForgetEarlierKeys {...shared} state={state} />
            <PendingLinkNotice />
          </Group>
          <EncryptedInvitations ready={false} />
        </>
      ) : (
        <AccountPanel
          {...shared}
          userId={userId}
          account={state.account}
          identityChanged={state.kind === 'identity-changed'}
          request={request}
          setRequest={setRequest}
          onReload={reload}
          openDialog={setDialog}
          actions={
            <>
              {state.kind === 'ready' ? (
                <EncryptedInvitations ready={state.account.unlocked} />
              ) : null}
              <div
                id={EXISTING_PROJECTS_ID}
                className="encryption-existing-projects"
              >
                <ExistingProjectEncryption
                  userId={userId}
                  unlocked={unlocked}
                />
              </div>
              <EncryptedPinRecovery />
            </>
          }
          contacts={
            state.kind === 'ready' ? (
              <EncryptionContacts
                keys={ctx}
                account={state.account}
                Scanner={QrScanner}
                onConfirmFromDevice={
                  state.account.device &&
                  (state.account.deviceStatus === 'certified' ||
                    state.account.deviceStatus === 'approved')
                    ? () =>
                        void run(async () => {
                          // The approval exchange hands this device the
                          // approver's contacts head (ADR-024).
                          setRequest(
                            await requestApproval(
                              ctx,
                              state.account,
                              state.account.device?.label ??
                                defaultDeviceLabel(navigator.userAgent)
                            )
                          );
                        })
                    : undefined
                }
              />
            ) : null
          }
          advanced={
            <>
              <AssistantAccessSettings userId={userId} unlocked={unlocked} />
              <AssistantAccessSettings
                userId={userId}
                unlocked={unlocked}
                kind="live-agent"
              />
              <StopProjectEncryption userId={userId} unlocked={unlocked} />
            </>
          }
        />
      )}
      {dialogs}
    </div>
  );
}

/**
 * The user's explicit reset of the encryption keys this browser remembers
 * from an earlier version of the account (ADR-024, Anti-downgrade): offered
 * only while that trust cannot be satisfied, run only by a click here and a
 * confirmation. Nothing a server answers forgets them. The offer holds the
 * trust it was shown for, read from storage for this `state`; the reset
 * forgets exactly that, or refuses if another tab has changed it since.
 */
function ForgetEarlierKeys({
  ctx,
  busy,
  run,
  state
}: Shared & { state: EncryptionState }) {
  const [offer, setOffer] = useState<EarlierAccountTrust | null>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    let live = true;
    setOffer(null);
    setConfirming(false);
    earlierAccountTrustOffer(ctx, state).then(
      (next) => {
        if (live) setOffer(next);
      },
      () => {
        // Unreadable trust offers nothing.
      }
    );
    return () => {
      live = false;
    };
  }, [ctx, state]);
  if (!offer) return null;
  const host = hostWords();
  const capitalized = `T${host.name.slice(1)}`;
  if (!confirming) {
    return (
      <Notice
        tone="info"
        action={
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Forget on {host.name}…
          </button>
        }
      >
        {capitalized} remembers encryption keys that your account no longer
        shows.
        <MoreText summary="Details">
          If you erased this account and are setting it up again, forget them on
          {host.name}. If you didn’t, stop and check: compare your fingerprint
          on another device first.
        </MoreText>
      </Notice>
    );
  }
  return (
    <Notice
      tone="warning"
      role="alert"
      action={
        <div className="settings-button-row">
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
          <button
            className="secondary danger"
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirming(false);
              void run(() => forgetEarlierAccountTrust(ctx, offer));
            }}
          >
            Forget keys on {host.name}
          </button>
        </div>
      }
    >
      {capitalized} will trust whatever keys the server shows next, and its own
      device keys for this account are deleted. Do this only if you erased this
      account and set it up again, or are about to.
      <MoreText summary="Details">
        It stops checking your account against the keys it remembers, as a new
        browser does. Your other devices are not changed.
      </MoreText>
    </Notice>
  );
}

function RetryButton({ onClick }: { onClick(): void }) {
  return (
    <button className="secondary" type="button" onClick={onClick}>
      <RefreshCcw size={13} aria-hidden="true" />
      Retry
    </button>
  );
}

/** What a removal left for the other devices, in plain words. */
function removalNotice(
  outcome: RemovalOutcome,
  removed: 'device' | 'devices' = 'device'
): string | null {
  const left = outcome.left.filter((item) => item.projectId !== '*').length;
  if (outcome.left.length === 0) return null;
  const done =
    removed === 'devices'
      ? 'The devices were removed'
      : 'The device was removed';
  if (left === 0)
    return `${done}, but ${removed === 'devices' ? 'their' : 'its'} encrypted projects could not be updated yet. Your other devices update each one before their next save.`;
  return `${done}. ${left} encrypted ${left === 1 ? 'project gets' : 'projects get'} new keys the next time another of your devices saves ${left === 1 ? 'it' : 'them'}.`;
}

interface StatusLine {
  tone: 'good' | 'warning';
  icon: ReactNode;
  title: string;
  text: string;
  alert?: true;
}

/** Where this device stands, in one headline and one sentence (plan §4.6). */
/** A pending device after the switch (ADR-024, Offline and un-upgraded devices). */
/** Quiet: unlocked for this page by a credential the device needs each load. */
export const CREDENTIAL_EACH_TIME_TEXT =
  'This device needs your passkey or recovery key each time it opens.';

export const PQ_PENDING_DEVICE_TEXT =
  'This device was away when your account switched to post-quantum protection. Unlock it with your recovery key or a passkey added since to upgrade it here.';

/** Listed by an approval whose grant never reached this device (#2618). */
export const AWAITING_GRANT_TEXT =
  'Another device added this one, but the approval didn’t finish here, so it stays locked until it does. Resume the approval, or ask again.';

/** Certified with post-quantum keys this browser no longer holds (#2618). */
export const PQ_KEYS_LOST_TEXT =
  'This browser lost this device’s post-quantum keys, so it can’t unlock by itself or be approved under its old name. Replace it: this browser gets new keys and joins as a new device. Then remove the old entry from Devices.';

export function statusLine(
  account: AccountView,
  identityChanged: boolean,
  encryptNew: boolean | null
): StatusLine {
  const label = account.device?.label ?? 'This device';
  const warning = (title: string, text: string, alert?: true): StatusLine => ({
    tone: 'warning',
    icon: <ShieldAlert size={18} />,
    title,
    text,
    alert
  });
  if (identityChanged)
    return warning(
      'Keys changed on another device',
      'Your keys were replaced on another device. Approve this one again from there, or use the new recovery key.',
      true
    );
  // ADR-024 stage (b): an un-migrated passkey's read-only historical
  // unlock. Re-enrolling the passkey (after a full unlock) ends it. A
  // pending device's own unlock error is expected there, so this comes first.
  if (account.historical)
    return warning(
      'Older projects only',
      'This passkey was set up before the post-quantum upgrade, so this device can open what was saved before it but nothing newer, and can’t save. Unlock with your recovery key or a passkey added since, then re-enroll this passkey.'
    );
  if (!account.unlocked && isPqPendingDevice(account))
    return {
      ...warning('Upgrade this device', PQ_PENDING_DEVICE_TEXT, true),
      icon: <Lock size={18} />
    };
  if (account.unlockError)
    return {
      ...warning(
        'Locked on this device',
        `This device could not unlock your keys: ${account.unlockError}`,
        true
      ),
      icon: <Lock size={18} />
    };
  switch (account.deviceStatus) {
    case 'certified':
      return encryptNew === false
        ? warning(
            'Keys ready · new projects aren’t encrypted',
            'Your keys are set up, but new cloud projects are still saved without encryption. Turn on Encrypt new projects below.'
          )
        : {
            tone: 'good',
            icon: <ShieldCheck size={18} />,
            title: 'Encryption is on',
            text: unlockedByCredentialOnly(account)
              ? `${label} encrypts your cloud projects before they leave it, and can open the ones you already encrypted. ${CREDENTIAL_EACH_TIME_TEXT}`
              : `${label} encrypts your cloud projects before they leave it, and can open the ones you already encrypted.`
          };
    case 'approved':
      return warning(
        'Finish setting up this device',
        'This device can open encrypted projects but can’t save them yet. Confirm with a passkey or your recovery key, or ask another device to approve it again.'
      );
    case 'pending':
      return awaitingApprovalGrant(account)
        ? warning('Finish approving this device', AWAITING_GRANT_TEXT)
        : warning(
            'Waiting for approval',
            'Approve this device from one that is already unlocked.'
          );
    case 'removed':
      return warning(
        'Removed from your account',
        'This device’s keys no longer open anything new.'
      );
    default:
      return {
        ...warning(
          'Locked on this device',
          'Unlock it to open and save encrypted projects here.'
        ),
        icon: <Lock size={18} />
      };
  }
}

function AccountPanel({
  userId,
  account,
  identityChanged,
  request,
  setRequest,
  onReload,
  openDialog,
  actions,
  contacts,
  advanced,
  ...shared
}: Shared & {
  userId: string;
  account: AccountView;
  identityChanged: boolean;
  request: NewDeviceApprovalStep | null;
  setRequest(step: NewDeviceApprovalStep | null): void;
  onReload(): Promise<boolean>;
  openDialog(dialog: Dialog): void;
  /**
   * What needs doing, each part shown only when it does: invitations,
   * projects not yet encrypted and this device's pin problems.
   */
  actions: ReactNode;
  /** The people list, once this device holds keys. */
  contacts: ReactNode;
  /** Assistant access and other rare project tools, under Advanced. */
  advanced: ReactNode;
}) {
  const { ctx, busy, run } = shared;
  const thisDevice = account.device;
  const certified = account.deviceStatus === 'certified' && account.unlocked;
  const enrolled =
    account.deviceStatus === 'certified' || account.deviceStatus === 'approved';
  const passkeys = account.list.unlockTargets.filter(
    (t) => t.kind === 'passkey'
  );
  const canUsePasskey =
    passkeysAvailable() && !identityChanged && passkeys.length > 0;
  const [removalLeft, setRemovalLeft] = useState<string | null>(null);
  const [encryptNew, setEncryptNew] = useState<boolean | null>(null);
  const projectStep = (removed: 'device' | 'devices' = 'device') =>
    projectRemovalStep(ctx, (outcome) =>
      setRemovalLeft(removalNotice(outcome, removed))
    );
  const authorize = (request: AuthorizeRequest) =>
    openDialog({ kind: 'authorize', request });
  const waiting =
    request !== null &&
    (request.step === 'waiting' || request.step === 'compare');
  const status: StatusLine =
    waiting && account.deviceStatus !== 'certified'
      ? {
          tone: 'warning',
          icon: <QrCode size={18} />,
          title: 'Waiting for approval',
          text: 'Approve this device from one that is already unlocked: scan its code, or compare the digits.'
        }
      : statusLine(account, identityChanged, encryptNew);
  const pqPending = !account.unlocked && isPqPendingDevice(account);
  // Pending, or certified with PQ keys this page cannot open (a Keychain
  // Mac without the post-quantum host commands): its credential still
  // unlocks it.
  const pqCredential = needsPqCredentialUnlock(account);
  // Certified with post-quantum keys this browser lost (#2618): offered a
  // replacement device instead of an approval under its old id.
  const mayHaveLostPqKeys =
    !identityChanged &&
    (awaitingApprovalGrant(account) ||
      (account.deviceStatus === 'certified' &&
        (!account.unlocked || unlockedByCredentialOnly(account))));
  const [lostPqKeys, setLostPqKeys] = useState<{
    readonly account: AccountView;
    readonly lost: boolean;
  } | null>(null);
  useEffect(() => {
    if (!mayHaveLostPqKeys) return;
    let stopped = false;
    void checkPqDeviceKeys(ctx, account).then(
      (keys) => {
        if (stopped) return;
        setLostPqKeys({ account, lost: keys === 'lost' });
        // A desktop cache rebuilt from the Keychain: the reload opens K₂
        // by device, with no replacement.
        if (keys === 'restored') void onReload();
      },
      () => {
        if (!stopped) setLostPqKeys({ account, lost: false });
      }
    );
    return () => {
      stopped = true;
    };
  }, [ctx, account, mayHaveLostPqKeys, onReload]);
  const pqKeysLost =
    mayHaveLostPqKeys && lostPqKeys?.account === account && lostPqKeys.lost;
  const replaceDevice = () =>
    void run(async () => {
      setRequest(null);
      return replaceThisDevice(ctx, account, label);
    });
  const removeOne = (device: { deviceId: string; label: string }) =>
    authorize({
      title: `Remove ${device.label}`,
      body: 'It won’t open anything new. Your keys are replaced; your other devices keep working, and devices that aren’t finished setting up must be approved again.',
      actionLabel: 'Remove device',
      danger: true,
      passkey: canUsePasskey,
      work: (authorization) =>
        removeDevice(
          ctx,
          account,
          device.deviceId,
          authorization,
          projectStep()
        )
    });
  // The entry this device replaced, while it is still listed.
  const replacedEntry =
    certified && thisDevice?.replacesDeviceId
      ? account.list.devices.find(
          (d) => d.deviceId === thisDevice.replacesDeviceId
        )
      : undefined;
  const showUnlock =
    identityChanged ||
    pqCredential ||
    !enrolled ||
    waiting ||
    account.deviceStatus === 'approved';
  const label = thisDevice?.label ?? defaultDeviceLabel(navigator.userAgent);

  return (
    <>
      <Group>
        <Summary
          icon={status.icon}
          tone={status.tone}
          title={status.title}
          alert={status.alert}
          action={
            <>
              <DeviceStatusBadge
                account={account}
                identityChanged={identityChanged}
              />
              {thisDevice && account.deviceStatus === 'removed' ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await forgetThisDevice(ctx);
                      return loadEncryption(ctx);
                    })
                  }
                >
                  Forget this device’s keys
                </button>
              ) : null}
            </>
          }
        >
          {status.text}
        </Summary>
        {removalLeft ? <Notice tone="warning">{removalLeft}</Notice> : null}
        {certified ? null : <PendingLinkNotice />}
      </Group>

      {pqKeysLost && account.unlocked ? (
        <Group title="Replace this device">
          <Notice tone="warning">{PQ_KEYS_LOST_TEXT}</Notice>
          <ReplaceDeviceRow busy={busy} onReplace={replaceDevice} />
        </Group>
      ) : null}
      {replacedEntry ? (
        <Group title="Remove the device this one replaced">
          <SettingRow
            title={replacedEntry.label}
            hint="This browser’s previous device. It lost its keys but stays listed until you remove it."
          >
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => removeOne(replacedEntry)}
            >
              Remove old entry
            </button>
          </SettingRow>
        </Group>
      ) : null}

      {showUnlock ? (
        <EnrollPanel
          {...shared}
          account={account}
          identityChanged={identityChanged}
          pqPending={pqPending}
          pqCredential={pqCredential}
          pqKeysLost={pqKeysLost}
          onReplace={replaceDevice}
          step={request}
          setStep={setRequest}
          passkey={canUsePasskey}
          onUnlock={(method) =>
            authorize({
              title:
                account.deviceStatus === 'approved'
                  ? 'Finish setting up this device'
                  : pqPending
                    ? 'Upgrade this device'
                    : 'Unlock this device',
              body:
                method === 'passkey'
                  ? 'Your browser asks for the passkey you saved for OpenZCAD encryption.'
                  : 'Your recovery key unlocks this device on its own.',
              actionLabel: 'Unlock this device',
              passkey: method === 'passkey',
              recoveryKey: method === 'recovery',
              work: (authorization) =>
                authorization === 'passkey'
                  ? enrollWithPasskey(ctx, account, label)
                  : enrollWithRecoveryKey(ctx, account, authorization, label)
            })
          }
        />
      ) : null}

      {/* Needs attention: each card only while something waits. */}
      {certified ? (
        <ApprovalRequests
          {...shared}
          account={account}
          passkey={canUsePasskey}
          onAuthorize={authorize}
        />
      ) : null}
      {actions}

      <ProjectEncryptionPreference
        userId={userId}
        unlocked={account.unlocked && !identityChanged}
        onEncryptNewChange={setEncryptNew}
      />

      {enrolled && !identityChanged ? (
        <Group title="Unlock">
          <SettingRow
            title="Passkeys"
            hint={
              !passkeysAvailable()
                ? 'Not available here. Add one from a browser that supports passkeys.'
                : passkeys.length === 0
                  ? 'Unlock and confirm with one touch, not the recovery key.'
                  : `${passkeys.length} saved. Unlock and confirm with one touch.`
            }
          >
            <button
              className={passkeys.length === 0 ? 'primary' : 'secondary'}
              type="button"
              disabled={busy || !certified || !passkeysAvailable()}
              onClick={() =>
                authorize({
                  title: 'Add a passkey',
                  body:
                    passkeys.length > 0
                      ? 'Confirm with a passkey you already have or your recovery key. Your browser then asks where to save the new one.'
                      : 'Confirm with your recovery key. Your browser then asks where to save the passkey.',
                  actionLabel: 'Create passkey',
                  passkey: canUsePasskey,
                  work: (authorization) =>
                    addPasskey(ctx, account, authorization)
                })
              }
            >
              <Fingerprint size={14} aria-hidden="true" />
              Add passkey
            </button>
          </SettingRow>
          {passkeys.map((target, index) => (
            <SettingRow
              key={target.targetId}
              title={`Passkey ${index + 1}`}
              hint={`Added ${formatDate(target.addedAt)} · ${target.targetId.slice(3, 15)}`}
              compact
            >
              <button
                className="secondary"
                type="button"
                disabled={busy || !certified}
                aria-label={`Remove passkey ${index + 1}`}
                onClick={() =>
                  authorize({
                    title: 'Remove passkey',
                    body: 'Your keys are replaced so it opens nothing new. Delete it from your password manager separately.',
                    actionLabel: 'Remove passkey',
                    danger: true,
                    passkey: canUsePasskey,
                    work: (authorization) =>
                      removePasskey(
                        ctx,
                        account,
                        target.targetId,
                        authorization,
                        projectStep()
                      )
                  })
                }
              >
                Remove
              </button>
            </SettingRow>
          ))}
          <SettingRow
            title="Recovery key"
            hint={`Saved ${formatDate(account.createdAt)}. Opens your keys on any device.`}
          >
            {certified ? (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => openDialog({ kind: 'replace' })}
              >
                <KeyRound size={14} aria-hidden="true" />
                Replace…
              </button>
            ) : (
              <Status tone="good">Confirmed</Status>
            )}
          </SettingRow>
        </Group>
      ) : null}

      {enrolled && !identityChanged ? (
        <PostQuantumSettings
          {...shared}
          account={account}
          certified={certified}
          canUsePasskey={canUsePasskey}
        />
      ) : null}

      <DevicesGroup
        account={account}
        certified={certified}
        busy={busy}
        onAddDevice={() => openDialog({ kind: 'add-device' })}
        onRemove={removeOne}
        onRemoveStale={(devices) =>
          authorize({
            title: `Remove ${devices.length} unused ${devices.length === 1 ? 'device' : 'devices'}`,
            body: `${devices.map((device) => device.label).join(', ')}. ${devices.length === 1 ? 'It won’t' : 'They won’t'} open anything new. Your keys are replaced once; your other devices keep working, and devices that aren’t finished setting up must be approved again.`,
            actionLabel:
              devices.length === 1 ? 'Remove device' : 'Remove devices',
            danger: true,
            passkey: canUsePasskey,
            work: (authorization) =>
              removeDevices(
                ctx,
                account,
                devices.map((device) => device.deviceId),
                authorization,
                projectStep(devices.length === 1 ? 'device' : 'devices')
              )
          })
        }
      />

      {/* Contacts sign with this device's keys; a locked one has none yet. */}
      {enrolled && !identityChanged ? contacts : null}

      <MoreGroups title="Advanced encryption settings">
        <Group title="Identity">
          <SettingRow
            title="Your fingerprint"
            hint="Changes only when you replace your keys."
            details={{
              summary: 'More',
              body: 'Compare it on your own devices if one says its device list did not verify. People verify you with your contact code instead.'
            }}
          >
            <code className="encryption-code" aria-label="Your fingerprint">
              {account.fingerprint}
            </code>
          </SettingRow>
          {enrolled && !identityChanged ? (
            <OwnContactCode account={account} />
          ) : null}
        </Group>
        {advanced}
        {account.approvedDevices.length > 0 ? (
          <Group
            title="Read-only devices"
            note="From before approval certified"
          >
            <SettingRow
              title="Revoke read-only access"
              hint="Replaces your keys; other devices keep working."
              details={{
                summary: 'More',
                body: 'Devices that aren’t finished setting up must ask to join again.'
              }}
            >
              <button
                className="secondary"
                type="button"
                disabled={busy || !certified}
                onClick={() =>
                  authorize({
                    title: 'Revoke read-only devices',
                    body: 'All devices that aren’t finished setting up will need approval again. Your other devices keep working.',
                    actionLabel: 'Revoke read-only access',
                    danger: true,
                    passkey: canUsePasskey,
                    work: (authorization) =>
                      revokeReadOnlyDevices(
                        ctx,
                        account,
                        authorization,
                        projectStep()
                      )
                  })
                }
              >
                Revoke read-only devices
              </button>
            </SettingRow>
          </Group>
        ) : null}
        {certified ? (
          <EncryptedProjectRecovery
            ctx={ctx}
            account={account}
            canUsePasskey={canUsePasskey}
          />
        ) : null}
        <PreviousKeySets previous={account.previous} />
        <Group title="Reload">
          <SettingRow
            title="Reload encryption keys"
            hint="Usually automatic when they change."
          >
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => void onReload()}
            >
              <RefreshCcw size={13} aria-hidden="true" />
              Refresh
            </button>
          </SettingRow>
        </Group>
      </MoreGroups>
    </>
  );
}

/** This device's state in a word or two, beside the status line. */
function DeviceStatusBadge({
  account,
  identityChanged
}: {
  account: AccountView;
  identityChanged: boolean;
}) {
  if (identityChanged) return <Status tone="warning">Keys changed</Status>;
  switch (account.deviceStatus) {
    case 'certified':
      return account.unlocked ? (
        <Status tone="good">Unlocked</Status>
      ) : (
        <Status tone="warning">Locked</Status>
      );
    case 'approved':
      return <Status tone="warning">Not finished</Status>;
    case 'pending':
      return <Status tone="warning">Waiting for approval</Status>;
    case 'removed':
      return <Status tone="warning">Removed</Status>;
    default:
      return <Status>Locked</Status>;
  }
}

/**
 * The first-sight freshness limit of passkey and recovery-key unlock
 * (ADR-024, Unlock and devices; accepted for passkey-first unlock in the
 * amendment of 2026-11-25, D3), said once under the choices.
 */
export const UNLOCK_FRESHNESS_NOTE =
  'A passkey or the recovery key can’t confirm this browser got your newest device list. Approval from another device can, so prefer it if you removed a device recently.';

/**
 * This device's way in, in order: a passkey when the account has one this
 * browser can use (one touch: L11 decision D3), approval from another device
 * (which hands over the newest verified device list), and the recovery key;
 * and, while a request is open, the QR code and digits to show.
 */
function EnrollPanel({
  account,
  identityChanged = false,
  pqPending = false,
  pqCredential = pqPending,
  pqKeysLost = false,
  onReplace,
  step,
  setStep,
  passkey,
  onUnlock,
  ...shared
}: Shared & {
  account: AccountView;
  identityChanged?: boolean;
  /** Listed without post-quantum keys after the switch (`isPqPendingDevice`). */
  pqPending?: boolean;
  /** Unlocks only by credential after the switch (`needsPqCredentialUnlock`). */
  pqCredential?: boolean;
  /** Certified with PQ keys this browser lost (`pqDeviceKeysLost`). */
  pqKeysLost?: boolean;
  /** Replaces this device with a new one (`replaceThisDevice`). */
  onReplace?(): void;
  step: NewDeviceApprovalStep | null;
  setStep(step: NewDeviceApprovalStep | null): void;
  /** The account has a passkey this browser can use. */
  passkey: boolean;
  onUnlock(method: 'passkey' | 'recovery'): void;
}) {
  const { ctx, busy, run } = shared;
  const label =
    account.device?.label ?? defaultDeviceLabel(navigator.userAgent);
  const finishing = account.deviceStatus === 'approved';
  const awaiting = awaitingApprovalGrant(account);

  // Poll the approval request while this device waits.
  useEffect(() => {
    if (!step || step.step === 'done' || step.step === 'expired') return;
    let stopped = false;
    const timer = window.setInterval(() => {
      void advanceApprovalAsNewDevice(ctx)
        .then((next) => {
          if (stopped) return;
          if (next.step === 'done') {
            setStep(null);
            void run(async () => next.state);
            // The grant may have confirmed this device's contacts list.
            notifyContactsChanged();
          } else {
            setStep(next);
          }
        })
        .catch((caught: unknown) => {
          if (stopped) return;
          if (
            caught instanceof EncryptionFlowError &&
            caught.code === 'grant-invalid'
          ) {
            window.clearInterval(timer);
          }
          void run(async () => {
            throw caught;
          });
        });
    }, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [ctx, run, setStep, step]);

  const ask = () =>
    void run(async () => {
      setStep(await requestApproval(ctx, account, label));
    });

  if (step && (step.step === 'waiting' || step.step === 'compare')) {
    return (
      <Group title="Approve this device">
        {step.step === 'waiting' ? (
          <div className="encryption-waiting">
            <ScanCodeDisplay code={step.scanCode} />
            <ol className="encryption-steps">
              <li>
                <strong>With a phone:</strong> point its camera at this code and
                open the link. Approve there.
              </li>
              <li>
                <strong>With another computer:</strong> open Settings ›
                Encryption there. This device appears under Requests to join:
                choose Scan code, or Compare codes.
              </li>
            </ol>
          </div>
        ) : (
          <SettingRow
            title="Compare these digits"
            hint={
              step.confirmed
                ? 'Confirmed. Waiting for the other device to approve.'
                : 'Confirm only if the other device shows exactly the same six digits.'
            }
          >
            <div className="encryption-recovery">
              <output className="encryption-sas" aria-label="Approval code">
                {step.code}
              </output>
              {step.confirmed ? null : (
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const next = await confirmApprovalCode(
                        ctx,
                        step.approval
                      );
                      if (next.step === 'done') {
                        setStep(null);
                        notifyContactsChanged();
                        return next.state;
                      }
                      setStep(next);
                    })
                  }
                >
                  Codes match
                </button>
              )}
            </div>
          </SettingRow>
        )}
        <div className="settings-button-row">
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await cancelApprovalRequest(ctx);
                setStep(null);
                return loadEncryption(ctx);
              })
            }
          >
            Cancel request
          </button>
        </div>
      </Group>
    );
  }
  // A certified device here is only asking another to confirm its contacts,
  // unless it is pending after the switch and needs a credential.
  if (account.deviceStatus === 'certified' && !identityChanged && !pqCredential)
    return null;
  return (
    <Group
      title={
        finishing
          ? 'Finish setting up this device'
          : awaiting
            ? 'Finish approving this device'
            : pqPending
              ? 'Upgrade this device'
              : 'Unlock this device'
      }
    >
      {pqKeysLost ? <Notice tone="warning">{PQ_KEYS_LOST_TEXT}</Notice> : null}
      {step?.step === 'expired' ? (
        <Notice tone="warning" role="status">
          That approval request expired. Ask again.
        </Notice>
      ) : null}
      {account.device?.approval ? (
        <SettingRow
          title="Continue your approval request"
          hint="Pick up where this device left off."
        >
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const next = await advanceApprovalAsNewDevice(ctx);
                if (next.step === 'done') {
                  setStep(null);
                  notifyContactsChanged();
                  return next.state;
                }
                setStep(next);
              })
            }
          >
            Resume approval
          </button>
        </SettingRow>
      ) : null}
      {passkey ? (
        <SettingRow
          title="Unlock with your passkey"
          hint={`One touch, if ${hostWords().name} can reach your passkey.`}
        >
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => onUnlock('passkey')}
          >
            <Fingerprint size={14} aria-hidden="true" />
            Unlock with passkey
          </button>
        </SettingRow>
      ) : null}
      {pqKeysLost && onReplace ? (
        <ReplaceDeviceRow busy={busy} onReplace={onReplace} />
      ) : (
        <SettingRow
          title="Approve from another device"
          hint={`${passkey ? '' : 'Recommended. '}Scan a QR code or compare six digits.`}
        >
          <button
            className={passkey ? 'secondary' : 'primary'}
            type="button"
            disabled={busy}
            onClick={ask}
          >
            <QrCode size={14} aria-hidden="true" />
            Ask for approval
          </button>
        </SettingRow>
      )}
      <SettingRow
        title="Use your recovery key"
        hint="For when no other device is at hand."
      >
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => onUnlock('recovery')}
        >
          <KeyRound size={14} aria-hidden="true" />
          Enter recovery key
        </button>
      </SettingRow>
      <Notice tone="info">{UNLOCK_FRESHNESS_NOTE}</Notice>
    </Group>
  );
}

export { EnrollPanel };

/**
 * Replaces a device that lost its post-quantum keys with a new one, which
 * then joins by approval, recovery key or passkey (#2618).
 */
function ReplaceDeviceRow({
  busy,
  onReplace
}: {
  busy: boolean;
  onReplace(): void;
}) {
  return (
    <SettingRow
      title="Replace this device"
      hint="New keys and a new name in your device list. Your other devices keep working."
    >
      <button
        className="primary"
        type="button"
        disabled={busy}
        onClick={onReplace}
      >
        <RefreshCcw size={14} aria-hidden="true" />
        Replace this device
      </button>
    </SettingRow>
  );
}

function PreviousKeySets({ previous }: { previous: AccountView['previous'] }) {
  if (previous.length === 0) return null;
  return (
    <Group title="Devices from replaced keys" note="Approve again to trust">
      {previous.flatMap((set) =>
        set.devices.map((device) => (
          <SettingRow
            key={`${set.generation}:${device.deviceId}`}
            title={device.label}
            hint={`Added ${formatDate(device.addedAt)} · key set from ${formatDate(set.createdAt)}`}
            compact
          />
        ))
      )}
    </Group>
  );
}
