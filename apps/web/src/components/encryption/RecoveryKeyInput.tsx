import { useState, type ComponentProps, type CSSProperties } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import '../../styles/components/encryption.css';

/**
 * Inline, so the key is dots even where a stylesheet has not loaded. A text
 * field drawn as dots rather than `type="password"`: browsers offer to save
 * a password field, and the recovery key belongs in no synced password list
 * its owner did not choose.
 */
const MASKED = { WebkitTextSecurity: 'disc' } as CSSProperties;

/**
 * Where a whole recovery key is typed or pasted: hidden, since it opens
 * everything and screens are shared, with a button that shows it to check
 * for typos. `className` lays the field out in its row.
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
    <span
      className={`recovery-key-input${className ? ` ${className}` : ''}`}
      data-masked={!shown}
    >
      <input
        {...input}
        type="text"
        style={shown ? undefined : MASKED}
        autoComplete="off"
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
