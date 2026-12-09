import { describe, expect, it } from 'vitest';
import { toBodyId, transformOperations } from '@openzcad/shared';
import { commandFactories } from './index';

const targetBodyId = toBodyId('body_box');
const zero = { x: 0, y: 0, z: 0 };

describe('transform command labels (#2395)', () => {
  it('names a pure Scale for what it does, not as a move', () => {
    expect(
      commandFactories.transformBody({
        name: 'Scale 1',
        targetBodyId,
        translation: zero,
        scale: 2,
        pivot: { x: 5, y: 5, z: 5 }
      }).label
    ).toBe('Scale body');
  });

  it('keeps a pure Move as Transform body', () => {
    expect(
      commandFactories.transformBody({
        name: 'Move 1',
        targetBodyId,
        translation: { x: 10, y: 0, z: 0 },
        rotationDeg: zero
      }).label
    ).toBe('Transform body');
    expect(
      commandFactories.transformBody({
        name: 'Move 2',
        targetBodyId,
        translation: zero,
        rotationDeg: { x: 0, y: 0, z: 90 },
        scale: 1
      }).label
    ).toBe('Transform body');
  });

  it('names both halves of a combined move, turn and scale', () => {
    expect(
      commandFactories.transformBody({
        name: 'Move 3',
        targetBodyId,
        translation: { x: 10, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 45 },
        scale: 2
      }).label
    ).toBe('Move and scale body');
  });

  it('keeps a copy labelled as a copy whatever it authors', () => {
    expect(
      commandFactories.transformBody({
        name: 'Copy 1',
        targetBodyId,
        translation: zero,
        scale: 2,
        copy: true
      }).label
    ).toBe('Copy body');
  });
});

describe('transformOperations', () => {
  it('counts only components that are not the identity', () => {
    expect(
      transformOperations({
        translation: { x: 0, y: '0', z: ' 0 ' },
        rotationDeg: zero,
        scale: '1'
      })
    ).toEqual({ moves: false, rotates: false, scales: false });
    expect(transformOperations({ translation: zero, scale: 'factor' })).toEqual(
      { moves: false, rotates: false, scales: true }
    );
    expect(
      transformOperations({
        translation: { x: 'dx', y: 0, z: 0 },
        axisRotation: { axis: 'x', angleDeg: 30 }
      })
    ).toEqual({ moves: true, rotates: true, scales: false });
  });
});
