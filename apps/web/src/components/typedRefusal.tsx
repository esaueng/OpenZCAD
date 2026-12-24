import { useCallback, useId, useState, type ReactNode } from 'react';

export interface TypedRefusal {
  reason: string | null;
  /** Shows a reason, or clears it with null. */
  refuse(reason: string | null): void;
  /** For the input. */
  inputProps: {
    'aria-invalid': true | undefined;
    'aria-describedby': string | undefined;
  };
  /** Under the input, in the same `.assembly-number` or `.field`. */
  note: ReactNode;
}

/**
 * A plain-number field's refusal: what was typed stays, the field is marked,
 * and the reason stands under it until the entry is changed or given up.
 * These fields used to put the old number back without a word, so a comma
 * typed for the decimal mark looked like a field that did not work.
 */
export function useTypedRefusal(): TypedRefusal {
  const id = useId();
  const [reason, refuse] = useState<string | null>(null);
  return {
    reason,
    refuse: useCallback((next: string | null) => refuse(next), []),
    inputProps: {
      'aria-invalid': reason !== null || undefined,
      'aria-describedby': reason !== null ? id : undefined
    },
    note:
      reason !== null ? (
        <small id={id} className="typed-refusal" role="alert">
          {reason}
        </small>
      ) : null
  };
}
