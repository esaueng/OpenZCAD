import { useState } from 'react';
import type { AppSettingsResponse } from '@openzcad/shared';
import { api } from '../lib/api';
import { useConfirm } from './ConfirmDialog';
import { Group, Notice, SettingRow } from './settingsControls';

/**
 * Settings › Encryption › "Reset cloud settings" (#2667 question 9). When
 * the account's encrypted settings cannot be opened on any device (a forged
 * record, or one sealed under a key no device can reach), devices keep
 * their private settings to themselves and never overwrite the record on
 * their own. This replaces it, as a signed write from this device, with
 * this device's settings, only after the user confirms what is lost.
 * Shown only on a device certified in the account's device list, the only
 * kind the Worker takes such a write from.
 */
export function ResetCloudSettings({
  userId,
  reset = (accountId) => api.resetCloudSettings(accountId)
}: {
  userId: string;
  /** The reset itself; the page's API by default. */
  reset?(accountId: string): Promise<AppSettingsResponse>;
}) {
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{
    tone: 'success' | 'warning';
    message: string;
  } | null>(null);

  const run = async () => {
    setOutcome(null);
    const confirmed = await confirm({
      title: 'Reset cloud settings?',
      body: (
        <>
          <p>
            Your account’s encrypted settings are replaced with this device’s:
            appearance, units, shortcuts, assistant instructions and the rest.
            Whatever another device saved there is overwritten and cannot be
            recovered.
          </p>
          <p>
            Projects, files and your sharing and assistant connection settings
            are not changed.
          </p>
        </>
      ),
      confirmLabel: 'Reset cloud settings'
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await reset(userId);
      setOutcome({
        tone: 'success',
        message: 'Your cloud settings now match this device.'
      });
    } catch (caught) {
      setOutcome({
        tone: 'warning',
        message:
          caught instanceof Error
            ? caught.message
            : 'Your cloud settings could not be reset. Try again.'
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group>
      {outcome ? (
        <Notice
          tone={outcome.tone}
          role={outcome.tone === 'warning' ? 'alert' : 'status'}
        >
          {outcome.message}
        </Notice>
      ) : null}
      <SettingRow
        title="Reset cloud settings"
        hint="If your private settings stay on this device because your account’s copy can’t be opened, replace that copy with this device’s settings."
      >
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? 'Resetting…' : 'Reset…'}
        </button>
      </SettingRow>
      {dialog}
    </Group>
  );
}
