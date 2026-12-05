// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { IDLE, interactionReducer } from './machine';
import { sketchEnterAction } from './sketchEnter';

const plane = { type: 'canonical', plane: 'XY', offset: 0 } as const;
const entered = interactionReducer(IDLE, { type: 'enter-sketch', plane });

function enterOn(target: HTMLElement, options?: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', ...options });
  target.dispatchEvent(event);
  return event;
}

describe('sketch Enter', () => {
  it('ends a line chain before finishing the sketch', () => {
    const canvas = document.createElement('canvas');
    const drawing = interactionReducer(entered, {
      type: 'sketch-drawing',
      drawing: true
    });
    expect(sketchEnterAction(drawing, enterOn(canvas), false)).toBe(
      'end-chain'
    );
    const stopped = interactionReducer(drawing, {
      type: 'sketch-drawing',
      drawing: false
    });
    expect(sketchEnterAction(stopped, enterOn(canvas), false)).toBe('finish');
    expect(interactionReducer(stopped, { type: 'exit-sketch' })).toBe(IDLE);
  });

  it('allows Finish from a reopened sketch in Select', () => {
    const reopened = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane,
      sketchId: 'sketch_1'
    });
    expect(reopened.mode === 'sketch' && reopened.session.tool).toBe('select');
    expect(sketchEnterAction(reopened, enterOn(document.body), false)).toBe(
      'finish'
    );
  });

  it('leaves Enter to inputs, focused controls and open value entry', () => {
    const input = document.createElement('input');
    document.body.append(input);
    try {
      input.focus();
      expect(document.activeElement).toBe(input);
      expect(sketchEnterAction(entered, enterOn(input), false)).toBeNull();
    } finally {
      input.remove();
    }
    expect(
      sketchEnterAction(
        entered,
        enterOn(document.createElement('button')),
        false
      )
    ).toBeNull();
    const ownEnter = document.createElement('div');
    ownEnter.setAttribute('data-own-enter', '');
    expect(sketchEnterAction(entered, enterOn(ownEnter), false)).toBeNull();
    expect(sketchEnterAction(entered, enterOn(document.body), true)).toBeNull();
  });

  it('keeps an unfinished shape or active pick sequence in the sketch', () => {
    const rectangle = interactionReducer(entered, {
      type: 'sketch-tool',
      tool: 'rectangle'
    });
    const drawing = interactionReducer(rectangle, {
      type: 'sketch-drawing',
      drawing: true
    });
    const fillet = interactionReducer(entered, {
      type: 'sketch-edit-tool',
      kind: 'fillet'
    });
    const dimension = interactionReducer(entered, {
      type: 'sketch-constraint-tool',
      kind: 'distance'
    });
    for (const state of [drawing, fillet, dimension]) {
      expect(
        sketchEnterAction(state, enterOn(document.body), false)
      ).toBeNull();
    }
  });

  it('ignores a consumed Enter, key repeat and modifiers', () => {
    const consumed = enterOn(document.body, { cancelable: true });
    consumed.preventDefault();
    expect(sketchEnterAction(entered, consumed, false)).toBeNull();
    for (const options of [{ repeat: true }, { shiftKey: true }]) {
      expect(
        sketchEnterAction(entered, enterOn(document.body, options), false)
      ).toBeNull();
    }
  });
});
