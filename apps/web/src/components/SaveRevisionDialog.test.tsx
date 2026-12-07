import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SaveRevisionDialog,
  type SaveRevisionDestination
} from './SaveRevisionDialog';

afterEach(cleanup);

function renderDialog(destination: SaveRevisionDestination) {
  const onSave = vi.fn();
  render(
    <SaveRevisionDialog
      projectName="Bracket"
      destination={destination}
      onCancel={vi.fn()}
      onSave={onSave}
    />
  );
  return { onSave, dialog: screen.getByRole('dialog') };
}

// #2084: the dialog says where the save point goes before it is submitted.
describe('SaveRevisionDialog destination', () => {
  it('tells a signed-in user a device-only save stays off the account', () => {
    const { dialog, onSave } = renderDialog('device-only');
    expect(dialog).toHaveAccessibleDescription(
      'Saved on this device only — not to your account. Use Save to my account to keep it there.'
    );
    fireEvent.change(screen.getByLabelText('Save name'), {
      target: { value: 'Before upload' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith('Before upload');
  });

  it.each([
    ['device', 'Saved on this device only.'],
    ['account', 'Saved with this project in your account.'],
    ['shared', 'Saved with this shared project.']
  ] as const)('names the %s destination', (destination, text) => {
    const { dialog } = renderDialog(destination);
    expect(dialog).toHaveAccessibleDescription(text);
  });
});
