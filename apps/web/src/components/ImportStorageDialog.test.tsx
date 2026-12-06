import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportStorageDialog } from './ImportStorageDialog';

afterEach(cleanup);

function renderDialog() {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(
    <ImportStorageDialog
      projectName="bracket"
      onChoose={onChoose}
      onCancel={onCancel}
    />
  );
  return {
    onChoose,
    onCancel,
    dialog: screen.getByRole('dialog', {
      name: 'Where should bracket be kept?'
    })
  };
}

// #2099: a signed-in Library import asks where its project goes first.
describe('ImportStorageDialog', () => {
  it('starts on the choice that sends nothing off the device', () => {
    renderDialog();
    expect(
      screen.getByRole('button', { name: 'On this device only' })
    ).toHaveFocus();
  });

  it('reports each destination', () => {
    const { onChoose } = renderDialog();
    fireEvent.click(
      screen.getByRole('button', { name: 'On this device only' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save to my account' }));
    expect(onChoose.mock.calls).toEqual([['device'], ['account']]);
  });

  it('cancels on Cancel and Escape without choosing', () => {
    const { dialog, onChoose, onCancel } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onChoose).not.toHaveBeenCalled();
  });
});
