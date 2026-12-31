import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { RefreshCcw } from 'lucide-react';
import {
  createProjectPreferenceApi,
  loadProjectPreference,
  localStoragePreferencePins,
  olderAccountKeys,
  preferenceFloor,
  saveProjectPreference,
  type PreferencePinStore,
  type ProjectPreferenceApi,
  type ProjectPreferenceState
} from '../lib/e2ee/projectPreferences';
import { keepShown, lastShown } from '../lib/e2ee/shownEncryption';
import { unlockedAccount } from '../lib/e2ee/unlockedKeys';
import {
  encryptionStateChanged,
  subscribeEncryptionState
} from '../lib/e2ee/encryptionStateEvents';
import {
  isSupportedProjectFormat,
  PROJECT_STORAGE_FORMAT_E2EE_V1
} from '@openzcad/shared';
import { useHoldReveal } from './RevealTogether';
import { Group, Notice, SettingRow, Toggle } from './settingsControls';

/** What the row showed: kept for the section's next opening. */
interface ShownPreference {
  enabled: boolean;
  required: boolean;
  state: ProjectPreferenceState | null;
}

/** This build can write encrypted projects only once it can open them. */
const CAN_CREATE_ENCRYPTED = isSupportedProjectFormat(
  PROJECT_STORAGE_FORMAT_E2EE_V1
);

/**
 * Settings › Encryption › "Encrypt new projects" (ADR-024 Phase 4, decision
 * D2). Shown only when the Worker opens encrypted projects to this account
 * (E2EE_PROJECTS_ENABLED and migration 0031) and this device holds the
 * unlocked account key, which MACs the record. Kept apart from
 * EncryptionSettings so it mounts there with one line.
 */
export function ProjectEncryptionPreference({
  userId,
  unlocked,
  onEncryptNewChange,
  api: injectedApi,
  pins: injectedPins
}: {
  userId: string;
  /** This device holds the account key (keys set up and unlocked here). */
  unlocked: boolean;
  /**
   * Reports whether new projects are encrypted once known (null while
   * unknown), so the page's status line never says "Encryption is on" above
   * new projects still created unencrypted (design review I75). Setup itself
   * asks the question, ticked by default (`SetupDialog`).
   */
  onEncryptNewChange?(encryptNew: boolean | null): void;
  api?: ProjectPreferenceApi;
  pins?: PreferencePinStore;
}) {
  const api = useMemo(
    () => injectedApi ?? createProjectPreferenceApi(),
    [injectedApi]
  );
  const pins = useMemo(
    () => injectedPins ?? localStoragePreferencePins(),
    [injectedPins]
  );
  const [last] = useState(() =>
    unlocked ? lastShown<ShownPreference>(userId, 'new-projects') : undefined
  );
  const [enabled, setEnabled] = useState<boolean | null>(last?.enabled ?? null);
  const [required, setRequired] = useState(last?.required ?? false);
  const [state, setState] = useState<ProjectPreferenceState | null>(
    last?.state ?? null
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * Counts the reads begun and choices saved here: only the newest shows,
   * so a slow read never replaces a later answer or a choice.
   */
  const turn = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const context = useCallback(() => {
    const account = unlockedAccount(userId);
    return account
      ? {
          userId,
          accountKey: account.accountKey,
          api,
          pins,
          olderAccountKeys: () => olderAccountKeys(userId)
        }
      : null;
  }, [api, pins, userId]);

  const reload = useCallback(async () => {
    setError(null);
    const mine = ++turn.current;
    const isCurrent = () => mounted.current && turn.current === mine;
    const account = unlockedAccount(userId);
    let open = false;
    let required = false;
    const show = (next: ProjectPreferenceState | null) => {
      setEnabled(open);
      setRequired(required);
      if (next) setState(next);
    };
    try {
      const config = await api.config();
      open = config.enabled && config.projectsEnabled === true;
      required = config.defaultOn === true;
      const ctx = context();
      // Shown with its value: a row drawn before it read as off, then
      // switched itself on.
      const next = open && ctx ? await loadProjectPreference(ctx) : null;
      if (!isCurrent()) return;
      show(next);
      const shown: ShownPreference = { enabled: open, required, state: next };
      keepShown(account, 'new-projects', shown);
    } catch (caught) {
      if (!isCurrent()) return;
      // The row says what failed, once the server is known to offer it.
      if (open) show(null);
      setError(
        caught instanceof Error
          ? caught.message
          : 'The encryption setting is unavailable right now.'
      );
    }
  }, [api, context, userId]);

  useHoldReveal(unlocked && enabled === null && error === null);

  useEffect(() => {
    if (unlocked) void reload();
  }, [reload, unlocked]);

  // Setup's last step saves this choice from outside this row; any change
  // announced for the account reads it again.
  useEffect(() => {
    if (!unlocked) return;
    return subscribeEncryptionState(userId, () => void reload());
  }, [reload, unlocked, userId]);

  const known: boolean | null =
    !unlocked || enabled !== true
      ? null
      : required
        ? true
        : state?.kind === 'verified'
          ? state.encryptNewProjects
          : state?.kind === 'unset'
            ? false
            : null;
  // Before the paint, so the status line never first says otherwise.
  useLayoutEffect(() => {
    onEncryptNewChange?.(known);
  }, [known, onEncryptNewChange]);

  if (!unlocked || enabled !== true || !context()) return null;

  const choose = async (encryptNewProjects: boolean) => {
    const ctx = context();
    if (!ctx || !state || (required && !encryptNewProjects)) return;
    const account = unlockedAccount(userId);
    setBusy(true);
    setError(null);
    try {
      const saved = await saveProjectPreference(
        ctx,
        encryptNewProjects,
        preferenceFloor(state)
      );
      turn.current++;
      setState(saved);
      const shown: ShownPreference = { enabled: true, required, state: saved };
      keepShown(account, 'new-projects', shown);
      encryptionStateChanged(userId);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'The encryption setting could not be saved.'
      );
      // A newer record elsewhere, or a refused write: show what is stored.
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const checked =
    required ||
    (state?.kind === 'verified' && state.encryptNewProjects) ||
    (state?.kind === 'refused' && state.encryptByDefault === true);
  return (
    <Group>
      {error ? (
        <Notice
          tone="warning"
          role="alert"
          action={
            <button
              className="secondary"
              type="button"
              onClick={() => void reload()}
            >
              <RefreshCcw size={13} aria-hidden="true" />
              Retry
            </button>
          }
        >
          {error}
        </Notice>
      ) : null}
      {state?.kind === 'refused' ? (
        <Notice
          tone="warning"
          role="alert"
          action={
            required ? (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => void choose(true)}
              >
                Confirm encryption
              </button>
            ) : undefined
          }
        >
          {state.message}
        </Notice>
      ) : null}
      <SettingRow
        title="Encrypt new projects"
        hint={
          required
            ? 'Encryption is required for new cloud projects on this server.'
            : state?.kind === 'refused'
              ? state.encryptByDefault
                ? 'Unknown: the stored setting was not trusted, so new projects are encrypted until you choose again.'
                : 'Unknown: the stored setting was not trusted.'
              : CAN_CREATE_ENCRYPTED
                ? 'Applies to new cloud projects. The assistant asks before reading one.'
                : 'This version can’t create encrypted projects; new ones are refused while on.'
        }
      >
        <Toggle
          label="Encrypt new projects"
          checked={checked}
          disabled={required || busy || state === null}
          onChange={(next) => void choose(next)}
        />
      </SettingRow>
    </Group>
  );
}
