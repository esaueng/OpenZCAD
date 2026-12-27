import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { convertLength, type UnitSystem } from '@openzcad/shared';
import { readTypedNumber } from '../lib/typedNumber';
import { NumberInput } from './forms/NumberInput';
import { useTypedRefusal } from './typedRefusal';

/**
 * A model length's field in Draw (a section's cut, its steps, a detail's
 * radius), per the unit it is shown in: its arrow-key nudge (about half a
 * millimetre in every unit, so one press moves a metre or an inch part as
 * far as a millimetre one), the decimals it shows, trailing zeros dropped
 * (to a tenth of a micrometre, so a cut at 3.96 mm reads 3.96, not a
 * rounded 4.0 that looks like where it is), and the decimals of a position
 * Draw picks itself (a new step's), about a tenth of a millimetre.
 */
export const MODEL_LENGTH_FIELD: Readonly<
  Record<UnitSystem, { step: number; decimals: number; placed: number }>
> = {
  mm: { step: 0.5, decimals: 4, placed: 1 },
  cm: { step: 0.05, decimals: 5, placed: 2 },
  m: { step: 0.0005, decimals: 7, placed: 4 },
  inch: { step: 0.02, decimals: 6, placed: 3 }
};

/** How a model-length field shows a `stored` length in `shown` units. */
export function modelLengthFieldProps(
  stored: UnitSystem,
  shown: UnitSystem
): { scale: number; step: number; decimals: number; trim: true } {
  const { step, decimals } = MODEL_LENGTH_FIELD[shown];
  return { scale: convertLength(1, stored, shown), step, decimals, trim: true };
}

/** `value` to `decimals`, trailing zeros dropped when `trim`; never -0. */
export function drawingFieldText(
  value: number,
  decimals: number,
  trim: boolean
): string {
  const fixed = value.toFixed(decimals);
  const text =
    trim && fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
  return /^-0(\.0*)?$/.test(text) ? text.slice(1) : text;
}

/**
 * A number the drawing properties edit. It commits only what was typed: a
 * focus change alone commits nothing, a blank entry is dropped, one that
 * cannot be read stays with its reason, the text it shows typed back commits
 * nothing, any other typed value commits unless it is the stored value (even
 * when it rounds to the text shown), and once committed — accepted or
 * refused — the field shows the stored value again, so it never reads as a
 * value the document refused.
 *
 * A field is bound to what it edits: key it by that (a view's id), so
 * selecting another view makes a new field. A value typed and not yet
 * committed when it goes (a click on another view on the canvas selects it
 * before the field's blur) commits to the one it was typed for, never to
 * the next one shown, and only while `canCommitOnLeave` says that one is
 * still there to edit (an undo that takes it away drops the value).
 */
export function DrawingNumberField(props: {
  label: string;
  /** In stored units. */
  value: number;
  disabled: boolean;
  /** The value typed, in stored units. */
  onCommit: (value: number) => void;
  /** Shown per stored unit (the display unit's factor); 1 by default. */
  scale?: number;
  /** The arrow-key nudge, in shown units. */
  step?: number;
  /** The decimals the field shows; 1 by default. */
  decimals?: number;
  /** Drop trailing zeros from what it shows. */
  trim?: boolean;
  /**
   * Whether a value still pending as the field goes may commit: what it
   * edits is still there, and the field did not go because of an undo or
   * a redo. Always, by default.
   */
  canCommitOnLeave?: () => boolean;
}) {
  const scale = props.scale ?? 1;
  const resting = drawingFieldText(
    props.value * scale,
    props.decimals ?? 1,
    props.trim ?? false
  );
  /** What was typed since the last commit; null while nothing was. */
  const [draft, setDraftState] = useState<string | null>(null);
  // The draft and the props it was last shown with, for a commit as the
  // field goes (after its last render, before any blur).
  const pending = useRef<string | null>(null);
  const latest = useRef(props);
  const refusal = useTypedRefusal();
  useLayoutEffect(() => {
    latest.current = props;
  });
  const setDraft = (next: string | null) => {
    pending.current = next;
    setDraftState(next);
  };
  const commit = () => {
    const text = pending.current;
    if (text === null) return;
    const typed = text.trim() === '' ? null : readTypedNumber(text);
    if (typed && !typed.ok) {
      refusal.refuse(typed.reason);
      return;
    }
    setDraft(null);
    commitTyped(text, latest.current);
  };
  useEffect(
    () => () => {
      const text = pending.current;
      pending.current = null;
      const last = latest.current;
      if (
        text !== null &&
        !last.disabled &&
        (last.canCommitOnLeave?.() ?? true)
      )
        commitTyped(text, last);
    },
    []
  );
  return (
    <label className="drawing-field">
      <span>{props.label}</span>
      <NumberInput
        {...refusal.inputProps}
        // Its name alone: the label holds the reason too, while one shows.
        aria-label={props.label}
        step={props.step ?? 0.5}
        value={draft ?? resting}
        disabled={props.disabled}
        onText={(text) => {
          refusal.refuse(null);
          setDraft(text);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') {
            refusal.refuse(null);
            setDraft(null);
          }
        }}
      />
      {refusal.note}
    </label>
  );
}

/** Commits `text` typed in a field shown with `props`, when it changes it. */
function commitTyped(
  text: string,
  props: {
    value: number;
    scale?: number;
    decimals?: number;
    trim?: boolean;
    onCommit: (value: number) => void;
  }
): void {
  const typed = text.trim();
  if (typed === '') return;
  const scale = props.scale ?? 1;
  // The text it shows, typed back: unchanged (a value shown in another
  // unit, 7.62 mm for a stored 0.3 in, or 39370.123456 in for a stored
  // 1000001.1357824 mm, converts back a float off what is stored).
  const resting = drawingFieldText(
    props.value * scale,
    props.decimals ?? 1,
    props.trim ?? false
  );
  if (typed === resting) return;
  const reading = readTypedNumber(typed);
  if (!reading.ok) return;
  const { value } = reading;
  const stored = scale === 1 ? value : value / scale;
  // Any other value commits unless it is the stored value itself, even
  // when it reads like the rounded text shown (0 typed over 0.04 shown as
  // 0.0).
  if (stored !== props.value) props.onCommit(stored);
}
