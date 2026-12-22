import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  convertLength,
  type ParamValue,
  type UnitSystem
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  readTypedExpression
} from '../lib/typedNumber';
import { displayedValue } from '../lib/inPlace/tools';
import { evaluateEntryWithStored } from '../lib/keypad';
import { formatNumber } from '../lib/model';
import {
  BEND_POSITIONS,
  bendOptionId,
  bendTableTitle,
  type BendField,
  type BendRow
} from '../lib/inPlace/sheetMetal';
import type { CurvePick } from '../lib/inPlace/tools';

/**
 * M16: Bend's table, beside its command bar. One row per picked line: its
 * angle, up or down, where the bend sits on the line, and its own radius,
 * K-factor and relief over the sheet's. Every change is a session option
 * (see `bendRows`), so the preview and Done read the table as shown. The
 * fold slider only moves the view: 0 % is the flat sheet the lines are
 * picked on, 100 % the part as Done stores it.
 */
export interface SheetMetalBendPanelProps {
  rows: readonly BendRow[];
  /** The display length unit's name, after a radius. */
  unitLabel: string;
  /** The unit lengths are stored in: the document's own. */
  units: UnitSystem;
  /**
   * #2159: the unit lengths are shown and typed in (the display unit), as
   * the Options fields beside the table read theirs.
   */
  shownUnits: UnitSystem;
  /** The parameters an expression may name, in stored units. */
  scope: Record<string, number>;
  /** A typed number or expression as a number, or null when it is not one. */
  evaluate(text: string): number | null;
  onOption(optionId: string, value: string): void;
  /**
   * An entry that does not evaluate, refused through the command, which
   * holds Done while it stands (as a refused Options value does).
   */
  onRefuse?(optionId: string, message: string): void;
  /** A refused entry given up or replaced by one that evaluates. */
  onRestore?(optionId: string): void;
  onRemove(line: CurvePick): void;
  /** Rows whose line the sketch no longer has, by line id. */
  missingLines?: ReadonlySet<string>;
  /** View only, 0 to 100. */
  fold: number;
  onFold(percent: number): void;
  /** The clicked fixed point, if any (else the largest region stays put). */
  fixedPoint: readonly [number, number] | undefined;
  onClearFixed(): void;
  locked?: boolean;
}

function text(value: ParamValue | undefined): string {
  return value === undefined ? '' : String(value);
}

/**
 * #2159: a stored length as its field shows it. A number reads in the
 * display unit, rounded as an Options length reads (`panelValueText`), and
 * is `rounded` when that text is short of the number held; an expression
 * stays as typed (parameters are stored lengths, as in every expression
 * field). In the stored unit the number shows exactly, as before.
 */
function lengthText(
  value: ParamValue | undefined,
  units: UnitSystem,
  shownUnits: UnitSystem
): { text: string; rounded: boolean } {
  if (typeof value !== 'number' || units === shownUnits)
    return { text: text(value), rounded: false };
  const shown = formatNumber(
    convertLength(displayedValue(undefined, value), units, shownUnits)
  );
  return {
    text: shown,
    rounded: Number(shown) !== convertLength(value, units, shownUnits)
  };
}

/**
 * A row's number or expression: applied on Enter or leaving the field,
 * refused (and kept for correcting) when it does not evaluate. Empty puts an
 * optional override back to the sheet's own.
 */
function ExprField({
  label,
  value,
  placeholder,
  rounded = false,
  optional,
  read,
  onCommit,
  onRefuse,
  onRestore,
  locked
}: {
  label: string;
  value: string;
  placeholder?: string;
  /**
   * The text is short of the value held (3 mm shown as 0.118 in): that
   * text typed in is then a new entry, as in an Options field.
   */
  rounded?: boolean;
  optional: boolean;
  /** An entry as the option stores it, or null when it does not evaluate. */
  read(text: string): string | null;
  onCommit(text: string): void;
  onRefuse?(message: string): void;
  onRestore?(): void;
  locked: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [refused, setRefused] = useState(false);
  // Typed into since the field last showed its value.
  const [typed, setTyped] = useState(false);
  // The command holds a refusal by its value id while the row exists, not
  // while this field is shown: a field hidden with its draft refused (a
  // relief set to none) must give the refusal up, or Done stays held by a
  // value nobody can see or correct.
  const restoreRef = useRef(onRestore);
  restoreRef.current = onRestore;
  const refusedRef = useRef(false);
  refusedRef.current = refused;
  useEffect(() => {
    // A refused draft replaced by the value shown (the display unit
    // changed under it) gives its refusal up too, or Done stays held.
    if (refusedRef.current) restoreRef.current?.();
    setDraft(value);
    setRefused(false);
    setTyped(false);
  }, [value]);
  useEffect(
    () => () => {
      if (refusedRef.current) restoreRef.current?.();
    },
    []
  );
  // Releasing is idempotent, so Escape and every accepted value release
  // unconditionally rather than trusting this field's own memory.
  const restore = () => {
    onRestore?.();
    setRefused(false);
  };
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed === value.trim() && !(rounded && typed)) {
      restore();
      return;
    }
    const reading = readTypedExpression(trimmed);
    const stored =
      trimmed === ''
        ? optional
          ? ''
          : null
        : reading.ok
          ? read(reading.text)
          : null;
    if (stored === null) {
      setRefused(true);
      // Through the command, so Done waits rather than saving the value
      // the field no longer shows.
      onRefuse?.(
        trimmed === ''
          ? `${label} needs a value.`
          : `${label}: ${
              reading.ok
                ? `${trimmed} is not a number or a known expression.`
                : reading.reason
            }`
      );
      return;
    }
    restore();
    // Shown as the value again: an entry that stores what was held already
    // (`3 mm` for 0.118 in) changes no value to show it.
    setDraft(value);
    setTyped(false);
    onCommit(stored);
  };
  return (
    <input
      className={`sheet-bend-field${refused ? ' is-refused' : ''}`}
      aria-label={label}
      aria-invalid={refused || undefined}
      title={refused ? `${draft} is not a number or a known expression` : label}
      value={draft}
      placeholder={placeholder}
      disabled={locked}
      {...EXPRESSION_FIELD_PROPS}
      onInput={(event) => {
        // Every keystroke, paste or cut, as an Options field takes it: React
        // holds onChange back when the text ends up as it was (0.118 pasted
        // over a selected 0.118), which is a new entry of a rounded value.
        setDraft(event.currentTarget.value);
        setTyped(true);
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          commit();
        } else if (event.key === 'Escape') {
          event.stopPropagation();
          setDraft(value);
          setTyped(false);
          restore();
        }
      }}
    />
  );
}

export function SheetMetalBendPanel({
  rows,
  unitLabel,
  units,
  shownUnits,
  scope,
  evaluate,
  onOption,
  onRefuse,
  onRestore,
  onRemove,
  missingLines,
  fold,
  onFold,
  fixedPoint,
  onClearFixed,
  locked = false
}: SheetMetalBendPanelProps) {
  // An angle or K-factor is stored as typed.
  const asTyped = (entry: string) => (evaluate(entry) === null ? null : entry);
  // #2159: a length is typed in the display unit and stored in the
  // document's, through the evaluation every Options length uses; an
  // expression stays parametric.
  const asLength = (entry: string) => {
    const evaluation = evaluateEntryWithStored(entry, shownUnits, units, scope);
    if (!evaluation.ok || evaluation.value === undefined) return null;
    return evaluation.isExpression
      ? (evaluation.normalizedRaw ?? entry)
      : String(evaluation.value);
  };
  const length = (value: ParamValue | undefined) => {
    const shown = lengthText(value, units, shownUnits);
    return { value: shown.text, rounded: shown.rounded };
  };
  const set = (row: BendRow, field: BendField, value: string) =>
    onOption(bendOptionId(row.line.entityId, field), value);
  const guards = (row: BendRow, field: BendField) => {
    const id = bendOptionId(row.line.entityId, field);
    return {
      onRefuse: (message: string) => onRefuse?.(id, message),
      onRestore: () => onRestore?.(id)
    };
  };
  return (
    <section className="sheet-bend-panel" aria-label="Bend table">
      <header className="sheet-bend-header">
        <span className="sheet-bend-title">{bendTableTitle(rows)}</span>
        <label className="sheet-bend-fold">
          <span>Fold</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={fold}
            aria-label="Fold preview"
            aria-valuetext={`${fold} % folded`}
            onChange={(event) => onFold(Number(event.target.value))}
          />
          <span className="sheet-bend-fold-value mono">{fold} %</span>
        </label>
      </header>
      <p className="sheet-bend-fixed">
        {fixedPoint ? (
          <>
            Fixed where clicked ({fixedPoint[0]}, {fixedPoint[1]})
            <button
              type="button"
              className="sheet-bend-link"
              disabled={locked}
              onClick={onClearFixed}
            >
              Largest
            </button>
          </>
        ) : (
          'The largest region stays fixed · click another to hold it'
        )}
      </p>
      {rows.length > 0 ? (
        <ol className="sheet-bend-rows">
          {rows.map((row, index) => {
            const name = `Bend ${index + 1}`;
            return (
              <li key={`${row.line.sketchId}|${row.line.entityId}`}>
                {missingLines?.has(row.line.entityId) ? (
                  <p className="sheet-bend-missing" role="alert">
                    {name}: its line is gone from the sketch · remove this bend
                    or restore the line
                  </p>
                ) : null}
                <div className="sheet-bend-row">
                  <span className="sheet-bend-index mono">{index + 1}</span>
                  <ExprField
                    label={`${name} angle`}
                    value={text(row.angle)}
                    optional={false}
                    read={asTyped}
                    locked={locked}
                    onCommit={(value) => set(row, 'angle', value)}
                    {...guards(row, 'angle')}
                  />
                  <span className="sheet-bend-unit">°</span>
                  <span
                    className="sheet-bend-direction"
                    role="group"
                    aria-label={`${name} direction`}
                  >
                    {(['up', 'down'] as const).map((direction) => (
                      <button
                        key={direction}
                        type="button"
                        className="in-place-option-choice"
                        aria-pressed={row.direction === direction}
                        disabled={locked}
                        onClick={() => set(row, 'direction', direction)}
                      >
                        {direction === 'up' ? 'Up' : 'Down'}
                      </button>
                    ))}
                  </span>
                  <button
                    type="button"
                    className="edge-pick-remove"
                    aria-label={`Remove ${name}`}
                    title="Remove this bend"
                    disabled={locked}
                    onClick={() => onRemove(row.line)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
                <div className="sheet-bend-row sheet-bend-row-more">
                  <select
                    className="sheet-bend-select"
                    aria-label={`${name} position`}
                    value={row.position}
                    disabled={locked}
                    onChange={(event) =>
                      set(row, 'position', event.target.value)
                    }
                  >
                    {BEND_POSITIONS.map((position) => (
                      <option key={position.value} value={position.value}>
                        {position.label}
                      </option>
                    ))}
                  </select>
                  <ExprField
                    label={`${name} inside radius (${unitLabel})`}
                    {...length(row.radius)}
                    placeholder="R"
                    optional
                    read={asLength}
                    locked={locked}
                    onCommit={(value) => set(row, 'radius', value)}
                    {...guards(row, 'radius')}
                  />
                  <ExprField
                    label={`${name} K-factor`}
                    value={text(row.kFactor)}
                    placeholder="K"
                    optional
                    read={asTyped}
                    locked={locked}
                    onCommit={(value) => set(row, 'kFactor', value)}
                    {...guards(row, 'kFactor')}
                  />
                </div>
                {/* The relief has its own rows: beside position, radius and K
                    it ran past the panel's right edge (#2309). They keep to
                    the panel's right, clear of the Tools drawer that can
                    stand over its left. */}
                <div className="sheet-bend-row sheet-bend-row-more sheet-bend-row-relief">
                  <span className="sheet-bend-unit">Relief</span>
                  <select
                    className="sheet-bend-select"
                    aria-label={`${name} relief`}
                    value={row.relief?.shape ?? ''}
                    disabled={locked}
                    onChange={(event) => set(row, 'relief', event.target.value)}
                  >
                    <option value="">Sheet relief</option>
                    <option value="rectangular">Rectangular</option>
                    <option value="obround">Obround</option>
                    <option value="none">No relief</option>
                  </select>
                </div>
                {row.relief && row.relief.shape !== 'none' ? (
                  <div className="sheet-bend-row sheet-bend-row-more sheet-bend-row-relief">
                    <ExprField
                      label={`${name} relief width (${unitLabel})`}
                      {...length(row.relief.width)}
                      placeholder="Width = T"
                      optional
                      read={asLength}
                      locked={locked}
                      onCommit={(value) => set(row, 'reliefWidth', value)}
                      {...guards(row, 'reliefWidth')}
                    />
                    <ExprField
                      label={`${name} relief extension (${unitLabel})`}
                      {...length(row.relief.extension)}
                      placeholder="Extension = T"
                      optional
                      read={asLength}
                      locked={locked}
                      onCommit={(value) => set(row, 'reliefExtension', value)}
                      {...guards(row, 'reliefExtension')}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      <p className="sheet-bend-note">
        Blank radius, K and relief follow the sheet. K and minimum radii are
        estimates.
      </p>
    </section>
  );
}
