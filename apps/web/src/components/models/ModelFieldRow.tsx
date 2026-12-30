import { useId } from 'react';
import {
  fieldUnit,
  sliderStep,
  validDimension,
  type ModelField
} from '../../lib/publicModels';
import ModelSlider from './ModelSlider';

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
      <ModelSlider
        label={'Adjust ' + field.label.toLowerCase()}
        min={field.min}
        max={field.max}
        step={sliderStep(field)}
        notched={!!field.integer}
        // Out of range, the handle waits where Reset would put it.
        value={valid ? Number(value) : field.initial}
        valueText={valid ? value + unit : 'Not set'}
        unset={!valid}
        disabled={disabled}
        onChange={(next) => onChange(String(next))}
      />
    </div>
  );
}
