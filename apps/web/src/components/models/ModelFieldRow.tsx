import { useId } from 'react';
import {
  fieldUnit,
  sliderStep,
  validDimension,
  type ModelField
} from '../../lib/publicModels';

/** One setting: a slider for feel, and a box for the exact size. */
export default function ModelFieldRow({
  field,
  value,
  disabled,
  onChange
}: {
  field: ModelField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const valid = validDimension(field, value);
  const unit = fieldUnit(field);
  return (
    <div className="model-field">
      <label htmlFor={id}>{field.label}</label>
      <div className="model-value">
        <input
          id={id}
          type="number"
          min={field.min}
          max={field.max}
          step={field.integer ? 1 : 'any'}
          inputMode={field.integer ? 'numeric' : 'decimal'}
          required
          value={value}
          aria-invalid={!valid}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        {unit && <span aria-hidden="true">{unit.trim()}</span>}
      </div>
      <div className="model-slider">
        <small>{field.min}</small>
        <input
          type="range"
          aria-label={'Adjust ' + field.label.toLowerCase()}
          aria-valuetext={valid ? value + unit : 'Not set'}
          min={field.min}
          max={field.max}
          step={sliderStep(field)}
          // Out of range, the handle waits where Reset would put it.
          value={valid ? value : field.initial}
          disabled={disabled}
          // Some browsers report 10.1 as 10.100000000000001.
          onChange={(e) =>
            onChange(String(Number(Number(e.target.value).toFixed(2))))
          }
        />
        <small>{field.max}</small>
      </div>
    </div>
  );
}
