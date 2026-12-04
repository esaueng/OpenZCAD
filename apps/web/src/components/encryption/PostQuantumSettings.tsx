import { useEffect, useId, useRef, useState } from 'react';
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
  PqSwitchActions,
  PqSwitchPrepareProgress,
  PreparedPqSwitch,
  StagedPqSwitchSummary
} from '../../lib/e2ee/pagePqSwitch';
import { Group, Meter, Notice, SettingRow, Status } from '../settingsControls';
import { preSwitchDeletion } from '../../lib/e2ee/pqDeletionGate';
import { EncryptionDialog } from './EncryptionDialog';
import {
  isWrongRecoveryKey,
  messageFor,
  readRecoveryKey,
  type Shared
} from './flow';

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
  return { actions: pagePqSwitchActions(ctx), canSwitch };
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
 * How long an unanswered append may still be landing on the Worker. A
 * read-back that finds no floor sooner proves only what was visible then;
 * after this long (an approximation: no Worker request runs that long) it
 * settles the switch as not stored.
 */
export const UNANSWERED_SETTLE_MS = 60_000;

/**
 * Unanswered switches by account, with when each failed. Kept for the
 * page's life, across this panel's remounts, until a read-back settles
 * them: a switch may have landed though the view still shows the old list.
 */
const unsettledSwitches = new Map<string, number>();

/** For tests: forget every unsettled switch. */
export function resetUnsettledSwitches(): void {
  unsettledSwitches.clear();
}

type SwitchOutcome =
  | { kind: 'switched'; state: EncryptionState }
  | { kind: 'not-switched' }
  | { kind: 'unknown'; message: string };

/**
 * Reads the account back. A verified floor settles it as switched. No
 * floor settles it as not switched only after a definite refusal (`since`
 * null) or once an unanswered append can no longer land.
 */
async function readOutcome(
  actions: PqSwitchActions,
  account: AccountView,
  since: number | null
): Promise<SwitchOutcome> {
  let state: EncryptionState | null;
  try {
    state = await actions.readBack(account);
  } catch {
    // A lock meanwhile included: the switch stays unsettled.
    return {
      kind: 'unknown',
      message: 'Your account could not be checked. Refresh to try again.'
    };
  }
  if (state) return { kind: 'switched', state };
  if (since === null || Date.now() - since >= UNANSWERED_SETTLE_MS)
    return { kind: 'not-switched' };
  return {
    kind: 'unknown',
    message: 'The switch may still be finishing. Refresh in a moment.'
  };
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
  const [loaded, setLoaded] = useState<LoadedPqActions | null>(null);
  const [dialog, setDialog] = useState<PqDialog>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [fingerprintError, setFingerprintError] = useState<string | null>(null);
  const [unsettledSince, setUnsettledSince] = useState<number | null>(
    () => unsettledSwitches.get(account.userId) ?? null
  );
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  const markUnsettled = (since: number | null) => {
    if (since === null) unsettledSwitches.delete(account.userId);
    else unsettledSwitches.set(account.userId, since);
    setUnsettledSince(since);
  };

  const switchedList = hasFloor(account);
  useEffect(() => {
    // A verified floor settles an unanswered switch.
    if (switchedList) unsettledSwitches.delete(account.userId);
    setUnsettledSince(unsettledSwitches.get(account.userId) ?? null);
  }, [account.userId, switchedList]);

  const unsettled = unsettledSince !== null && !switchedList;
  useEffect(() => {
    let live = true;
    load(ctx, { switched: switchedList || unsettled }).then(
      (next) => {
        if (live) setLoaded(next);
      },
      () => {
        if (live) setLoaded(null);
      }
    );
    return () => {
      live = false;
    };
  }, [ctx, load, switchedList, unsettled]);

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
  /** Reads back an unanswered switch; settles it unless still unknown. */
  const refreshOutcome = async (): Promise<SwitchOutcome> => {
    const outcome = await readOutcome(
      actions,
      account,
      unsettledSwitches.get(account.userId) ?? Date.now()
    );
    if (outcome.kind !== 'unknown') markUnsettled(null);
    return outcome;
  };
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
                    if (outcome.kind === 'switched') return outcome.state;
                    setOutcomeNote(
                      outcome.kind === 'unknown'
                        ? outcome.message
                        : 'Your account was not switched. You can switch again.'
                    );
                  },
                  { onError: setOutcomeNote }
                )
              }
            >
              Refresh
            </button>
          </SettingRow>
          {outcomeNote ? <Notice tone="warning">{outcomeNote}</Notice> : null}
        </>
      ) : (
        <>
          {outcomeNote ? <Notice tone="info">{outcomeNote}</Notice> : null}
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
          onUnsettled={markUnsettled}
          refreshOutcome={refreshOutcome}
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
      <input
        id={fieldId}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoComplete="off"
        spellCheck={false}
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
  onUnsettled,
  refreshOutcome,
  onClose,
  busy,
  run
}: Shared & {
  actions: PqSwitchActions;
  account: AccountView;
  canUsePasskey: boolean;
  passkeyName(targetId: string): string;
  /** Records (a time) or settles (null) an unanswered switch for the panel. */
  onUnsettled(since: number | null): void;
  refreshOutcome(): Promise<SwitchOutcome>;
  onClose(): void;
}) {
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
   * Shows what a read-back found: switched hands the page the reloaded
   * state; not switched says so with the commit's error; unknown keeps
   * the switch unsettled, with Refresh and no new preparation.
   */
  const settle = (
    outcome: SwitchOutcome,
    original: unknown
  ): EncryptionState | void => {
    if (outcome.kind === 'switched') {
      onUnsettled(null);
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
          : 'The switch did not reach the server.',
      committed: false
    });
  };

  const checkAgain = () =>
    void run(
      async () => {
        setStep({ kind: 'checking' });
        return settle(await refreshOutcome(), null);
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
        try {
          const next = await actions.commit(account, prepared, {
            credentials,
            acknowledgedNotCovered: acknowledged,
            recoveryTest: (staged) =>
              new Promise<PqCredential>((resolve, reject) => {
                answer.current = { resolve, reject };
                setTestText('');
                setTestError(null);
                setStep({ kind: 'recovery-test', staged });
              })
          });
          forget();
          setStep({ kind: 'done' });
          return next;
        } catch (caught) {
          if (isCancelled(caught)) return;
          if (isUnanswered(caught)) {
            // Recorded first: closing the dialog keeps it unsettled.
            const since = Date.now();
            onUnsettled(since);
            setStep({ kind: 'checking' });
            return settle(await readOutcome(actions, account, since), caught);
          }
          if (isListConflict(caught)) {
            // Not this switch; another device's floor may have won. A
            // failed read leaves today's refusal.
            setStep({ kind: 'checking' });
            const outcome = await readOutcome(actions, account, null);
            return settle(
              outcome.kind === 'unknown' ? { kind: 'not-switched' } : outcome,
              caught
            );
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
            Your account keys move to post-quantum encryption. It starts with
            your existing recovery key, which is upgraded first; your devices
            and passkeys keep opening what they open today.
          </p>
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
