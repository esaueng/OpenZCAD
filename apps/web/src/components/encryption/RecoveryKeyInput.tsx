import { useState, type ComponentProps } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import '../../styles/components/encryption.css';

/**
 * Where a whole recovery key is typed or pasted: hidden, since it opens
 * everything and screens are shared, with a button that shows it to check
 * for typos. `className` lays the field out in its row.
 *
 * Hidden, it is a real password field: dots drawn by CSS on a text field
 * still give screen readers the key. `one-time-code` tells browsers it is not
 * a password to save: the key belongs in no synced password list its owner
 * did not choose.
 */
export function RecoveryKeyInput({
  className,
  ...input
}: Omit<
  ComponentProps<'input'>,
  'type' | 'style' | 'autoComplete' | 'spellCheck'
>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  // Not "recovery key": the field beside it already has that name.
  const action = shown ? 'Hide key' : 'Show key';
  return (
    <span className={`recovery-key-input${className ? ` ${className}` : ''}`}>
      <input
        {...input}
        type={shown ? 'text' : 'password'}
        autoComplete={shown ? 'off' : 'one-time-code'}
        spellCheck={false}
      />
      <button
        className="icon-button"
        type="button"
        aria-label={action}
        title={action}
        onClick={() => setShown((current) => !current)}
      >
        <Icon size={14} aria-hidden="true" />
      </button>
    </span>
  );
}
