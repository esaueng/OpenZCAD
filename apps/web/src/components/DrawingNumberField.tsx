import { useState } from 'react';
import { convertLength, type UnitSystem } from '@openzcad/shared';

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
 * focus change alone commits nothing, a blank or unreadable entry is
 * dropped, and once committed — accepted or refused — the field shows the
 * stored value again, so it never reads as a value the document refused.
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
}) {
  const scale = props.scale ?? 1;
  const resting = drawingFieldText(
    props.value * scale,
    props.decimals ?? 1,
    props.trim ?? false
  );
  /** What was typed since the last commit; null while nothing was. */
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const typed = draft.trim();
    if (typed === '') return;
    const value = Number(typed);
    // Unreadable, or the value it shows typed back: nothing to change.
    if (!Number.isFinite(value) || value === Number(resting)) return;
    const stored = scale === 1 ? value : value / scale;
    if (stored !== props.value) props.onCommit(stored);
  };
  return (
    <label className="drawing-field">
      <span>{props.label}</span>
      <input
        type="number"
        step={props.step ?? 0.5}
        value={draft ?? resting}
        disabled={props.disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') setDraft(null);
        }}
      />
    </label>
  );
}
