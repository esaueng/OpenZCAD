import { Fragment, useEffect, useState, type KeyboardEvent } from 'react';
import {
  MATERIAL_PRESET_PROPERTIES,
  MATERIAL_PROPERTY_LABELS,
  MATERIAL_PROPERTY_NAMES,
  MAX_MATERIAL_SOURCE_LENGTH,
  isMaterialPropertyValue,
  materialProperties,
  materialPropertyDisplay,
  materialPropertyRange,
  materialPropertyText,
  resolveDensityKgPerM3,
  type MassDensitySelection,
  type MaterialProperties,
  type MaterialPropertyName,
  type UnitSystem
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  typedExpressionText
} from '../lib/typedNumber';
import { MoreText } from './MoreText';

/**
 * L16: the stiffness, strength and thermal values of a body's material, each
 * with its source. A preset's are read only, and can be taken into a custom
 * material to change them.
 */
export function MaterialStrength({
  bodyId,
  selection,
  units,
  locked,
  onChange
}: {
  bodyId: string;
  selection: Exclude<MassDensitySelection, { kind: 'unit' }>;
  /** The unit lengths are shown in: ksi goes with inches. */
  units: UnitSystem;
  /** Why nothing can be changed here; null when it can. */
  locked: string | null;
  onChange(next: MassDensitySelection): void;
}) {
  const preset =
    selection.kind === 'preset'
      ? MATERIAL_PRESET_PROPERTIES[selection.presetId]
      : undefined;
  const properties = materialProperties(selection);
  const density = resolveDensityKgPerM3(selection);
  const editable = selection.kind === 'custom' && locked === null;
  const [problem, setProblem] = useState<{
    name: MaterialPropertyName;
    text: string;
  } | null>(null);
  const sourced = MATERIAL_PROPERTY_NAMES.filter((name) => properties[name]);

  function store(next: MaterialProperties): void {
    if (density === null) return;
    onChange({
      kind: 'custom',
      densityKgPerM3: density,
      ...(Object.keys(next).length > 0 ? { properties: next } : {})
    });
  }
  function storeValue(name: MaterialPropertyName, value: number | null): void {
    const { [name]: _replaced, ...others } = properties;
    // The source named the old value, so it does not go with a new one.
    store(value === null ? others : { ...others, [name]: { value } });
  }
  function storeSource(name: MaterialPropertyName, source: string): void {
    const value = properties[name]?.value;
    if (value === undefined) return;
    store({
      ...properties,
      [name]: source === '' ? { value } : { value, source }
    });
  }

  return (
    <>
      {preset?.grade && <p className="muted">{preset.grade}</p>}
      <div className="kv-grid">
        {MATERIAL_PROPERTY_NAMES.map((name) => {
          const label = MATERIAL_PROPERTY_LABELS[name];
          const { unit } = materialPropertyDisplay(name, units);
          const entry = properties[name];
          const text = entry
            ? materialPropertyText(name, entry.value, units)
            : '';
          return (
            <Fragment key={name}>
              <b>{label}</b>
              <span>
                {editable ? (
                  <>
                    <ValueField
                      key={bodyId}
                      name={name}
                      text={text}
                      units={units}
                      onProblem={(text) =>
                        setProblem(text === null ? null : { name, text })
                      }
                      onStore={(value) => storeValue(name, value)}
                    />
                    {unit && ` ${unit}`}
                  </>
                ) : entry ? (
                  `${text} ${unit}`.trim()
                ) : (
                  'Not set'
                )}
              </span>
              {problem?.name === name && (
                <p
                  className="form-error"
                  role="alert"
                  style={{ gridColumn: '1 / -1' }}
                >
                  {problem.text}
                </p>
              )}
              {editable && entry && (
                <>
                  <b>source</b>
                  <span>
                    <SourceField
                      key={bodyId}
                      label={label}
                      source={entry.source ?? ''}
                      onStore={(source) => storeSource(name, source)}
                    />
                  </span>
                </>
              )}
            </Fragment>
          );
        })}
      </div>
      {preset?.note && <p className="muted">{preset.note}</p>}
      {!editable && sourced.length > 0 && (
        <MoreText summary="Sources">
          {sourced.map((name) => (
            <span key={name} style={{ display: 'block' }}>
              {MATERIAL_PROPERTY_LABELS[name]}:{' '}
              {properties[name]?.source ?? 'no source given'}
            </span>
          ))}
        </MoreText>
      )}
      {selection.kind === 'preset' && locked === null && (
        <button
          type="button"
          className="secondary"
          onClick={() => store(structuredClone(properties))}
        >
          Change as custom material
        </button>
      )}
    </>
  );
}

/** Enter stores what is typed, like leaving the field: one step, not one a key. */
function onEnter(commit: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commit();
  };
}

function ValueField({
  name,
  text,
  units,
  onProblem,
  onStore
}: {
  name: MaterialPropertyName;
  /** The stored value as shown; empty when there is none. */
  text: string;
  units: UnitSystem;
  /** Why what is typed cannot be stored; null once it can. */
  onProblem(problem: string | null): void;
  onStore(value: number | null): void;
}) {
  const [draft, setDraft] = useState(text);
  // The field follows the stored value: an undo or someone else's edit
  // replaces what is typed.
  useEffect(() => setDraft(text), [text]);
  const { unit, toStored } = materialPropertyDisplay(name, units);
  const label = MATERIAL_PROPERTY_LABELS[name];

  /** The typed value, null for none, undefined while it is not one. */
  function parsed(typed: string): number | null | undefined {
    if (typed.trim() === '') return null;
    const value = toStored(Number(typedExpressionText(typed)));
    return isMaterialPropertyValue(name, value) ? value : undefined;
  }
  function onType(typed: string): void {
    setDraft(typed);
    onProblem(
      parsed(typed) === undefined
        ? `${label[0]!.toUpperCase()}${label.slice(1)} takes a value ${materialPropertyRange(name, units)}.`
        : null
    );
  }
  function commit(): void {
    const value = parsed(draft);
    if (value === undefined) return;
    // The number shown, which is rounded to six figures, typed again in any
    // way is no change: it would drop the source and the other figures.
    if (
      value === null
        ? text === ''
        : Number(typedExpressionText(draft)) === Number(text || Number.NaN)
    )
      setDraft(text);
    else onStore(value);
  }
  /** Left with something that is no value: back to the stored one. */
  function leave(): void {
    if (parsed(draft) === undefined) {
      setDraft(text);
      onProblem(null);
    } else commit();
  }
  return (
    <input
      aria-label={unit ? `${label} in ${unit}` : label}
      inputMode={numberKeyboard(
        name === 'thermalExpansionPerK' ? {} : { min: 0 }
      )}
      {...EXPRESSION_FIELD_PROPS}
      placeholder="Not set"
      value={draft}
      onChange={(event) => onType(event.target.value)}
      onBlur={leave}
      onKeyDown={onEnter(commit)}
    />
  );
}

function SourceField({
  label,
  source,
  onStore
}: {
  label: string;
  source: string;
  onStore(source: string): void;
}) {
  const [draft, setDraft] = useState(source);
  useEffect(() => setDraft(source), [source]);
  function commit(): void {
    const next = draft.trim();
    if (next !== source) onStore(next);
    setDraft(next);
  }
  return (
    <input
      aria-label={`Source of ${label}`}
      placeholder="No source given"
      maxLength={MAX_MATERIAL_SOURCE_LENGTH}
      title={draft || undefined}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={onEnter(commit)}
    />
  );
}
