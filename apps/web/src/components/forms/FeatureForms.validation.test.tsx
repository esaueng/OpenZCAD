import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { toBodyId, type BodyId } from '@openzcad/shared';
import { DisplayUnitsProvider } from '../../lib/displayUnits';
import { SketchForm, TransformForm } from './FeatureForms';

const bodies = [
  { bodyId: toBodyId('body_a'), name: 'Box', consumed: false }
] as const;

function field(name: string): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>('textbox', { name });
}

describe('values the geometry refuses are refused in the form', () => {
  it('sketch: polygon sides must be a whole number from 3', () => {
    render(<SketchForm scope={{}} submitLabel="Create" onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Shape' }), {
      target: { value: 'polygon' }
    });
    const sides = field('Sides');
    fireEvent.change(sides, { target: { value: '2.5' } });
    expect(sides).toHaveAccessibleDescription(
      'Must be a whole number from 3 to 64.'
    );
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(sides, { target: { value: '5' } });
    fireEvent.change(field('Radius'), { target: { value: '0' } });
    expect(field('Radius')).toHaveAccessibleDescription(
      'Must be greater than zero.'
    );
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(field('Radius'), { target: { value: '4' } });
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
  });

  it('move: a scale of zero is refused beside the field', () => {
    render(
      <TransformForm
        scope={{}}
        bodies={[...bodies]}
        initial={{
          name: 'Move',
          targetBodyId: 'body_a' as BodyId,
          translation: { x: 0, y: 0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 }
        }}
        units="mm"
        submitLabel="Apply"
        onSubmit={vi.fn()}
      />
    );
    const scale = field('Scale ×');
    fireEvent.change(scale, { target: { value: '0' } });
    expect(scale).toHaveAccessibleDescription('Must be greater than zero.');
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});

describe('the sketch form names the unit of every length', () => {
  const labels = () =>
    Array.from(
      document.querySelectorAll('.expr-field label'),
      (label) => label.textContent
    );
  const form = (units: 'mm' | 'inch', shown = units) => (
    <DisplayUnitsProvider units={shown}>
      <SketchForm
        scope={{}}
        units={units}
        submitLabel="Create"
        onSubmit={vi.fn()}
      />
    </DisplayUnitsProvider>
  );

  it('on its label, with the field keeping its plain name', () => {
    render(form('mm'));
    expect(labels()).toEqual([
      'Width (mm)',
      'Height (mm)',
      'Center X (mm)',
      'Center Y (mm)',
      'Plane offset (mm)'
    ]);
    expect(field('Width')).toHaveValue('32');
    // A unit typed into a field is still read, and never named twice.
    fireEvent.change(field('Height'), { target: { value: '1 in' } });
    expect(field('Height')).toHaveAccessibleDescription('= 25.4');
    expect(document.querySelector('[data-unit="mm"]')).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Shape' }), {
      target: { value: 'polygon' }
    });
    expect(labels().slice(0, 2)).toEqual(['Radius (mm)', 'Sides']);
  });

  it('in the display unit where the document is shown in another', () => {
    render(form('mm', 'inch'));
    expect(labels()).toEqual([
      'Width (in)',
      'Height (in)',
      'Center X (in)',
      'Center Y (in)',
      'Plane offset (in)'
    ]);
    fireEvent.change(field('Width'), { target: { value: '2' } });
    expect(field('Width')).toHaveValue('2');
  });
});
