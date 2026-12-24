import {
  useEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent
} from 'react';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  readTypedNumber,
  type TypedNumber
} from '../../lib/typedNumber';
import { useTypedRefusal, type TypedRefusal } from '../typedRefusal';

/** Binary noise off a stepped value: 0.1 + 0.2 shows 0.3. */
const tidy = (value: number) => Number(value.toFixed(9));

interface NumberAttributes extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  | 'type'
  | 'role'
  | 'inputMode'
  | 'value'
  | 'onChange'
  | 'min'
  | 'max'
  | 'step'
  | 'aria-valuenow'
> {
  min?: number;
  max?: number;
  /** What an arrow key moves the value by; 1 by default. */
  step?: number;
  /** A count or a size in pixels: digits only. */
  whole?: boolean;
}

/**
 * A plain number's field. `<input type="number">` keeps only what the
 * browser reads as a number and says nothing of the rest: on an English page
 * Chromium drops the comma of `2,5`, and the field holds 25. This one hands
 * the text on as typed, for `readTypedNumber` to read or refuse with a
 * reason, and keeps what the number type gave: the arrow keys' step within
 * the bounds, a number keyboard and the spin button role.
 */
export function NumberInput({
  value,
  onText,
  min,
  max,
  step = 1,
  whole = false,
  onKeyDown,
  ...rest
}: NumberAttributes & {
  /** What the field shows: the entry in progress, or the value it holds. */
  value: string;
  /** Everything typed, pasted or stepped to, as text. */
  onText(text: string): void;
}) {
  const held = readTypedNumber(value, { whole });
  const stepBy = (event: KeyboardEvent<HTMLInputElement>, by: number) => {
    // The caret stays where it is, and nothing behind the field moves.
    event.preventDefault();
    const text = event.currentTarget.value;
    const typed = readTypedNumber(text, { whole });
    // An empty field steps from zero; an entry it cannot read stays.
    if (!typed.ok && text.trim() !== '') return;
    const from = typed.ok ? typed.value : 0;
    const next = Math.min(
      max ?? Infinity,
      Math.max(min ?? -Infinity, tidy(from + by))
    );
    if (next !== from || !typed.ok) onText(String(next));
  };
  return (
    <input
      {...EXPRESSION_FIELD_PROPS}
      {...rest}
      type="text"
      role="spinbutton"
      inputMode={whole ? 'numeric' : numberKeyboard({ min })}
      value={value}
      aria-valuenow={held.ok ? held.value : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      onChange={(event) => onText(event.currentTarget.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === 'ArrowUp') stepBy(event, step);
        else if (event.key === 'ArrowDown') stepBy(event, -step);
      }}
    />
  );
}

/** `typed`, refused with the range it must be in when it is outside it. */
function withinBounds(
  typed: TypedNumber,
  { min, max }: Pick<NumberAttributes, 'min' | 'max'>
): TypedNumber {
  if (
    !typed.ok ||
    (typed.value >= (min ?? -Infinity) && typed.value <= (max ?? Infinity))
  )
    return typed;
  return {
    ok: false,
    reason:
      min === undefined
        ? `Enter ${max} or less.`
        : max === undefined
          ? `Enter ${min} or more.`
          : `Enter ${min} to ${max}.`
  };
}

/** The refusal's marks, or the caller's own while there is none. */
function withRefusal(
  { inputProps }: TypedRefusal,
  own: Pick<NumberAttributes, 'aria-invalid' | 'aria-describedby'>
) {
  return {
    'aria-invalid': inputProps['aria-invalid'] ?? own['aria-invalid'],
    'aria-describedby':
      inputProps['aria-describedby'] ?? own['aria-describedby']
  };
}

interface NumberEntryProps extends Omit<NumberAttributes, 'onBlur'> {
  /** Where the refusal shows, when not right after the field. */
  refusal?: TypedRefusal;
}

/**
 * A number applied as it is typed. The entry stays in the field while it is
 * on its way to one ("-", "1," before "1,5"): bound straight to the value, a
 * lone "-" read as 0 and rewrote the field, so typing -5 produced 05. One it
 * cannot read, or outside the bounds, is explained once the user stops at
 * it, on Enter or on leaving the field, and stays there to be corrected;
 * what was applied on the way to it (1.23, before `1,234`) is taken back.
 * Neither outlives the value it was typed over: one set from elsewhere (the
 * Move gizmo, another selection) replaces it.
 */
export function LiveNumberInput({
  value,
  onValue,
  min,
  max,
  whole = false,
  refusal: shared,
  onKeyDown,
  ...rest
}: NumberEntryProps & {
  value: number;
  /** Each value typed that is a number within the bounds. */
  onValue(next: number): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  /** The value the entry in progress began at. */
  const before = useRef(value);
  /** The values handed on and not yet seen back as `value`, oldest first. */
  const sent = useRef<number[]>([]);
  const own = useTypedRefusal();
  const refusal = shared ?? own;
  const { refuse } = refusal;
  const read = (text: string) =>
    withinBounds(readTypedNumber(text, { whole }), { min, max });
  /** The value as it stands once everything handed on is back. */
  const standing = () => sent.current.at(-1) ?? value;
  const send = (next: number) => {
    if (tidy(next) !== tidy(standing())) sent.current.push(next);
    onValue(next);
  };
  useEffect(() => {
    const at = sent.current.findIndex((next) => tidy(next) === tidy(value));
    if (at >= 0) {
      sent.current.splice(0, at + 1);
      return;
    }
    // Not this field's own: an entry kept over it would be written back on
    // the next blur, and undo a drag without a word.
    sent.current = [];
    setDraft(null);
    refuse(null);
  }, [value, refuse]);
  /** Whether the entry could not be taken; says why. */
  const refused = () => {
    if (draft === null || draft.trim() === '') return false;
    const typed = read(draft);
    if (typed.ok) return false;
    refuse(typed.reason);
    if (tidy(standing()) !== tidy(before.current)) send(before.current);
    return true;
  };
  return (
    <>
      <NumberInput
        {...rest}
        {...withRefusal(refusal, rest)}
        min={min}
        max={max}
        whole={whole}
        // A value that is no number shows as an empty field.
        value={draft ?? (Number.isFinite(value) ? String(value) : '')}
        onText={(text) => {
          if (draft === null) before.current = value;
          setDraft(text);
          refuse(null);
          const typed = read(text);
          if (typed.ok) send(typed.value);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === 'Enter') {
            // An emptied or half-typed field holds no value of its own;
            // Enter would apply the last one, which it no longer shows.
            if (refused() || draft?.trim() === '') event.preventDefault();
            // Applied: a later entry that is refused goes back to this one.
            else before.current = standing();
          } else if (event.key === 'Escape' && refusal.reason !== null) {
            // The entry is given up first; the next Escape is the card's.
            event.preventDefault();
            event.stopPropagation();
            refuse(null);
            setDraft(null);
          }
        }}
        onBlur={() => {
          if (!refused()) setDraft(null);
        }}
      />
      {shared ? null : refusal.note}
    </>
  );
}

/**
 * A number applied on Enter or on leaving the field, which then shows the
 * value it holds again: the new one once it comes back, or the old one if it
 * was not taken. An entry that cannot be read stays, with its reason.
 */
export function CommittedNumberInput({
  shown,
  onCommit,
  whole = false,
  refusal: shared,
  onKeyDown,
  ...rest
}: NumberEntryProps & {
  /** The value it holds, as the field shows it. */
  shown: string;
  /** What was typed; null when the field was emptied. */
  onCommit(value: number | null): void;
}) {
  const [draft, setDraft] = useState(shown);
  const own = useTypedRefusal();
  const refusal = shared ?? own;
  const { refuse } = refusal;
  const reset = () => {
    refuse(null);
    setDraft(shown);
  };
  useEffect(() => {
    refuse(null);
    setDraft(shown);
  }, [shown, refuse]);
  const commit = () => {
    if (draft === shown) return;
    const typed =
      draft.trim() === '' ? null : readTypedNumber(draft, { whole });
    if (typed && !typed.ok) {
      refuse(typed.reason);
      return;
    }
    onCommit(typed && typed.value);
    reset();
  };
  return (
    <>
      <NumberInput
        {...rest}
        {...withRefusal(refusal, rest)}
        whole={whole}
        value={draft}
        onText={(text) => {
          refuse(null);
          setDraft(text);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === 'Enter') commit();
          // Escape with an entry to give up does only that; marked handled,
          // it does not also step the sheet that holds the field back.
          if (event.key === 'Escape' && draft !== shown) {
            event.preventDefault();
            reset();
          }
        }}
      />
      {shared ? null : refusal.note}
    </>
  );
}
