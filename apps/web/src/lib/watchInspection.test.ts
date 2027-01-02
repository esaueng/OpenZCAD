import { describe, expect, it } from 'vitest';
import {
  createProjectDocument,
  setParameter,
  setParameterExposed
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { watchReadings } from './watchInspection';

describe('Watch inspection readings', () => {
  it('keeps counts unitless, angles in degrees and lengths in display units', () => {
    let doc = createProjectDocument('Test', toUserId('local'));
    doc = setParameter(doc, {
      name: 'pitch',
      expression: '25.4',
      quantity: 'length'
    });
    doc = setParameter(doc, {
      name: 'tilt',
      expression: '30',
      quantity: 'angle'
    });
    doc = setParameter(doc, {
      name: 'holes',
      expression: '2 * 3',
      quantity: 'number'
    });
    expect(watchReadings({ ...doc, displayUnits: 'inch' })).toEqual([
      { label: 'Pitch', value: '1', unit: 'in' },
      { label: 'Tilt', value: '30', unit: '°' },
      { label: 'Holes', value: '6', unit: '' }
    ]);
    doc = setParameterExposed(doc, { name: 'pitch', exposed: false });
    doc = setParameterExposed(doc, { name: 'tilt', exposed: false });
    expect(watchReadings(doc)).toEqual([
      { label: 'Holes', value: '6', unit: '' }
    ]);
  });

  it('never guesses a length from a name or fabricates missing dimensions', () => {
    const doc = createProjectDocument('Test', toUserId('local'));
    expect(watchReadings(doc)).toEqual([]);
    expect(
      watchReadings(setParameter(doc, { name: 'height', expression: '1' }))
    ).toEqual([{ label: 'Height', value: '1', unit: '' }]);
  });
});
