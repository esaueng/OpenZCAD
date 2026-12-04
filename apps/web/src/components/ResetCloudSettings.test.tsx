import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettingsResponse
} from '@openzcad/shared';
import { ResetCloudSettings } from './ResetCloudSettings';

/** #2667 question 9: the reset runs only after the user confirms it. */
const answer = {
  settings: DEFAULT_APP_SETTINGS,
  revision: 2
} as unknown as AppSettingsResponse;

async function openDialog() {
  const user = userEvent.setup();
  const reset = vi.fn(async () => answer);
  render(<ResetCloudSettings userId="user_1" reset={reset} />);
  await user.click(screen.getByRole('button', { name: 'Reset…' }));
  const dialog = screen.getByRole('alertdialog', {
    name: 'Reset cloud settings?'
  });
  return { user, reset, dialog };
}

describe('ResetCloudSettings', () => {
  it('says what is overwritten before anything happens', async () => {
    const { reset, dialog } = await openDialog();
    expect(dialog).toHaveTextContent(
      /replaced with this device’s.*overwritten and cannot be recovered/
    );
    expect(dialog).toHaveTextContent(/Projects, files .* are not changed/);
    expect(reset).not.toHaveBeenCalled();
  });

  it('resets this account once confirmed and says so', async () => {
    const { user, reset, dialog } = await openDialog();
    await user.click(
      within(dialog).getByRole('button', { name: 'Reset cloud settings' })
    );
    expect(reset).toHaveBeenCalledExactlyOnceWith('user_1');
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your cloud settings now match this device.'
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does nothing when cancelled, by button or Escape', async () => {
    const { user, reset, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reset…' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(reset).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows why a reset failed', async () => {
    const user = userEvent.setup();
    const reset = vi.fn(async () => {
      throw new Error(
        'Only a device in your device list can reset your cloud settings.'
      );
    });
    render(<ResetCloudSettings userId="user_1" reset={reset} />);
    await user.click(screen.getByRole('button', { name: 'Reset…' }));
    await user.click(
      screen.getByRole('button', { name: 'Reset cloud settings' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only a device in your device list can reset your cloud settings.'
    );
  });
});
