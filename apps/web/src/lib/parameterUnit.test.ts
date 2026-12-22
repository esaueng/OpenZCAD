import {
  addPrimitiveFeature,
  createProjectDocument,
  setParameter
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import { parametersMeasuringLength, parameterUnit } from './parameterUnit';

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
