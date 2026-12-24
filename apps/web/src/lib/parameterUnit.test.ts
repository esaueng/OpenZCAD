import {
  addPrimitiveFeature,
  createProjectDocument,
  setParameter
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import {
  namesOwnUnit,
  parametersMeasuringLength,
  parameterUnit
} from './parameterUnit';

function table(
  parameters: Record<string, string>,
  dimensions: Record<string, string | number>
): ProjectDocument {
  let document = createProjectDocument('Units', toUserId('local'));
  for (const [name, expression] of Object.entries(parameters))
    document = setParameter(document, { name, expression });
  return addPrimitiveFeature(document, {
    name: 'Block',
    primitiveKind: 'box',
    dimensions
  });
}
const measured = (document: ProjectDocument) =>
  [...parametersMeasuringLength(document)].sort();

describe('parametersMeasuringLength', () => {
  it('takes the parameters a length reads together', () => {
    expect(
      measured(
        table(
          { width: '80', inset: '16', spare: '3' },
          {
            width: 'width / 2 - inset',
            depth: 'max(width, 2 * inset)',
            height: 5
          }
        )
      )
    ).toEqual(['inset', 'width']);
  });

  it('reads a bare number among lengths as one, and never a count', () => {
    expect(
      measured(
        table(
          { width: '80', wall: '3', holes: '4' },
          {
            width: 'width - 2',
            depth: 'max(wall * 2 + .5, 10)',
            height: '(holes - 1) * 5'
          }
        )
      )
    ).toEqual(['wall', 'width']);
  });

  it('claims nothing for a count, or for what it multiplies', () => {
    expect(
      measured(
        table(
          { holes: '4', pitch: '12', depth: '9' },
          { width: 'holes * pitch', depth: 'depth', height: 5 }
        )
      )
    ).toEqual(['depth']);
  });

  it('claims nothing for a count times a plain number, however it is written', () => {
    // Read as lengths these are lengths too, 12 mm to a hole: "holes 4 mm".
    for (const expression of [
      'holes * 12',
      '12 * holes',
      'holes * 42 - 0.5',
      '(holes + 2) * 12 + 5',
      '(holes + rows) * 12 + wall',
      'holes / rows * 10',
      '100 / holes'
    ])
      expect(
        measured(
          table(
            { holes: '4', rows: '2', wall: '3' },
            { width: expression, depth: 'wall', height: 5 }
          )
        ),
        expression
      ).toEqual(['wall']);
  });

  it('still takes a length that is scaled where a count would not do', () => {
    for (const expression of [
      'width * 2',
      '0.5 * width',
      'width / 4',
      'width * 3 - width',
      'gap * 12 + width'
    ])
      expect(
        measured(
          table(
            { width: '80', gap: '4' },
            { width: expression, depth: 5, height: 5 }
          )
        ),
        expression
      ).toEqual(['width']);
    // One use that needs a length is enough, whatever the others do.
    expect(
      measured(
        table(
          { width: '80' },
          { width: 'width', depth: 'width * 3', height: 5 }
        )
      )
    ).toEqual(['width']);
  });

  it('follows a parameter that another one is worked out from', () => {
    expect(
      measured(
        table(
          { width: '80', half: 'width / 2', square: 'width * width' },
          { width: 'width', depth: 'half', height: 5 }
        )
      )
    ).toEqual(['half', 'width']);
  });
});

describe('parameterUnit', () => {
  it('names the stored unit, and nothing where it would be a guess', () => {
    expect(parameterUnit({ quantity: 'length' }, 'inch')).toBe('in');
    expect(parameterUnit({ quantity: 'angle' }, 'mm')).toBe('°');
    expect(parameterUnit({ quantity: 'number' }, 'mm', true)).toBe('');
    expect(parameterUnit({}, 'mm')).toBe('');
    expect(parameterUnit({}, 'mm', true)).toBe('mm');
  });
});

describe('namesOwnUnit', () => {
  it('finds a unit written on a number, and nothing else', () => {
    for (const text of ['2 in', '2in', `1' 2"`, '90°', 'gap + .5 mm', '2. cm'])
      expect(namesOwnUnit(text), text).toBe(true);
    for (const text of [
      '80',
      '1e3',
      '1.5e-3 * a',
      'width * 2',
      'r2d2 + 4',
      'x2 '
    ])
      expect(namesOwnUnit(text), text).toBe(false);
  });
});
