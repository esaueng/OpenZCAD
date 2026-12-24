import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useModalFocus } from '../useModalFocus';
import { useOptionsEscape } from './optionsEscape';

function Options() {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(true);
  useOptionsEscape(ref, open);
  return (
    <details
      ref={ref}
      open
      data-testid="options"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Options</summary>
      <input aria-label="Radius" />
    </details>
  );
}

/** Settings as it stands over the workspace: its Escape is the window's. */
function Overlay({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { autoFocus: true });
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);
  return (
    <div ref={ref} role="dialog" aria-label="Settings">
      <button type="button">General</button>
    </div>
  );
}

const options = () => screen.getByTestId<HTMLDetailsElement>('options');

describe('Escape with a command’s Options open', () => {
  const cancelCommand = vi.fn();
  afterEach(() => {
    window.removeEventListener('keydown', cancelCommand);
    cancelCommand.mockReset();
  });

  it('closes them, and leaves the command to the next press', () => {
    window.addEventListener('keydown', cancelCommand);
    render(<Options />);
    screen.getByLabelText('Radius').focus();
    fireEvent.keyDown(screen.getByLabelText('Radius'), { key: 'Escape' });
    expect(options().open).toBe(false);
    expect(document.activeElement?.tagName).toBe('SUMMARY');
    expect(cancelCommand).not.toHaveBeenCalled();
  });

  it('leaves the press to a dialog over the workspace', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Options />);
    rerender(
      <>
        <Options />
        <Overlay onClose={onClose} />
      </>
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'General' }), {
      key: 'Escape'
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(options().open).toBe(true);
  });
});
