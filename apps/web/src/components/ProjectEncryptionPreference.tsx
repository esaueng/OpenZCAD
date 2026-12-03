import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { unlockedAccount } from '../lib/e2ee/unlockedKeys';
import {
  encryptionStateChanged,
  subscribeEncryptionState
} from '../lib/e2ee/encryptionStateEvents';
import {
  isSupportedProjectFormat,
  PROJECT_STORAGE_FORMAT_E2EE_V1
} from '@openzcad/shared';
import { Group, Notice, SettingRow, Toggle } from './settingsControls';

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
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [required, setRequired] = useState(false);
  const [state, setState] = useState<ProjectPreferenceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
    try {
      const config = await api.config();
      const open = config.enabled && config.projectsEnabled === true;
      setEnabled(open);
      setRequired(config.defaultOn === true);
      const ctx = context();
      if (!open || !ctx) return;
      setState(await loadProjectPreference(ctx));
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'The encryption setting is unavailable right now.'
      );
    }
  }, [api, context]);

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
  useEffect(() => {
    onEncryptNewChange?.(known);
  }, [known, onEncryptNewChange]);

  if (!unlocked || enabled !== true || !context()) return null;

  const choose = async (encryptNewProjects: boolean) => {
    const ctx = context();
    if (!ctx || !state || (required && !encryptNewProjects)) return;
    setBusy(true);
    setError(null);
    try {
      setState(
        await saveProjectPreference(
          ctx,
          encryptNewProjects,
          preferenceFloor(state)
        )
      );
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
